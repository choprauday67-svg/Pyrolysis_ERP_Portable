"""Checks for the invoice PDF in the plant's own format and the dispatch fields
(migration 008), 2026-12-18.

Run from backend_py/:   .venv\\Scripts\\python -m unittest tests.test_invoice_pdf -v

Guarded fake database (same pattern as test_audit_fixes.py): DATABASE_URL points
at a blocked host, app.db's create_engine raises, and the app's engine is an
in-memory SQLite database holding just the tables these endpoints use. No real
database (and no Zoho organisation) is reachable.
"""

from __future__ import annotations

import logging
import os
import re
import sys
import unittest
from pathlib import Path
from unittest import mock

os.environ["DATABASE_URL"] = "postgresql://blocked:blocked@blocked.invalid:1/blocked"
os.environ["JWT_SECRET"] = "t" * 48 + "-invoice-pdf-tests-only"
os.environ["DISABLE_STARTUP_TASKS"] = "true"
for _k in [k for k in os.environ if k.startswith("ZOHO_") or k.startswith("PG") or k == "POSTGRES_URL"]:
    del os.environ[_k]
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
logging.getLogger("httpx").setLevel(logging.WARNING)

import pymupdf  # noqa: E402  (PyMuPDF, in requirements-dev)
from sqlalchemy import create_engine, event, text  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

import app.db as db  # noqa: E402

TRANSPORT = ("transport_name", "vehicle_number", "station", "eway_bill_number", "gr_rr_number")
INVOICE_COLUMNS = """id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_number TEXT NOT NULL UNIQUE, customer_id INTEGER,
    customer_name TEXT NOT NULL, gst_number TEXT NOT NULL, address TEXT NOT NULL, phone TEXT, invoice_date TEXT NOT NULL,
    taxable_amount NUMERIC DEFAULT 0, cgst NUMERIC DEFAULT 0, sgst NUMERIC DEFAULT 0, igst NUMERIC DEFAULT 0,
    total_amount NUMERIC DEFAULT 0, payment_status TEXT DEFAULT 'Pending', booking_id INTEGER, order_ref TEXT,
    place_of_supply TEXT, cancelled_at TEXT, cancel_reason TEXT, zoho_invoice_id TEXT, zoho_contact_id TEXT,
    zoho_status TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP"""
SCHEMA = f"""
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT, password TEXT, role TEXT,
                    is_active INTEGER DEFAULT 1, token_version INTEGER DEFAULT 0,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT);
CREATE TABLE invoice_sequences (prefix TEXT PRIMARY KEY, last_value INTEGER NOT NULL DEFAULT 0);
CREATE TABLE invoices ({INVOICE_COLUMNS}, {", ".join(f"{c} TEXT" for c in TRANSPORT)});
CREATE TABLE invoice_items (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL,
    product_description TEXT NOT NULL, quantity NUMERIC, rate NUMERIC, taxable_amount NUMERIC, cgst NUMERIC,
    sgst NUMERIC, igst NUMERIC, total_amount NUMERIC, hsn_code TEXT, unit TEXT);
CREATE TABLE bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, order_ref TEXT, user_id INTEGER NOT NULL,
    product_type TEXT, quantity NUMERIC, unit_price NUMERIC, taxable_amount NUMERIC, tax_amount NUMERIC,
    grand_total NUMERIC, payment_status TEXT, payment_method TEXT, payment_reference TEXT, payment_amount NUMERIC,
    status TEXT, invoice_id INTEGER, invoice_number TEXT, delivery_address TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)
"""
USERS = {"Admin": 1, "Accountant": 2, "Buyer": 3}
SETTINGS = {"COMPANY_NAME": "HARIT MANGAL BIO FUELS", "COMPANY_GST": "23AASFH6370E1ZA",
            "COMPANY_ADDRESS": "Antari, Gwalior\nMadhya Pradesh, 475001", "COMPANY_PHONE": "9425309109",
            "COMPANY_EMAIL": "accounts@test.invalid", "BANK_NAME": "ICICI", "BANK_IFSC": "ICIC0001438",
            "BANK_ACCOUNT_NO": "143805002552", "BANK_ACCOUNT_HOLDER": "HARIT MANGAL BIO FUELS"}


def _fake_engine():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def _functions(dbapi_conn, _record):
        dbapi_conn.create_function("hashtext", 1, lambda s: hash(s) & 0x7FFFFFFF)
        dbapi_conn.create_function("pg_advisory_xact_lock", 1, lambda _n: None)

    return engine


def _blocked(*_a, **_k):
    raise RuntimeError("tests: real database access is blocked")


db.create_engine = _blocked  # target guard
db._engine = _fake_engine()

from fastapi.testclient import TestClient  # noqa: E402

import app.routers.invoices as invoices_router  # noqa: E402
from app.main import create_app  # noqa: E402
from app.pdf.invoice import amount_in_words, generate_invoice_pdf, party_pan, party_pincode  # noqa: E402
from app.security import generate_token  # noqa: E402

CLIENT = TestClient(create_app())
TOKENS = {role: generate_token(uid, role, 0) for role, uid in USERS.items()}


def auth(role: str) -> dict:
    return {"Authorization": f"Bearer {TOKENS[role]}"}


def run_sql(sql: str, params: dict | None = None):
    with db._engine.begin() as conn:
        result = conn.execute(text(sql), params or {})
        return [dict(r) for r in result.mappings()] if result.returns_rows else None


def pdf_text(body: bytes) -> str:
    doc = pymupdf.open(stream=body, filetype="pdf")
    return "\n".join(p.get_text() for p in doc)


def invoice_body(**extra) -> dict:
    return {"customer_name": "A H BRICKS WORKS", "gst_number": "09AACFA3429P1Z6",
            "address": "MEHLAKPUR MAFI, DELHI ROAD, PAKBARA\nMoradabad, Uttar Pradesh, 244001",
            "invoice_date": "2026-12-16", "payment_status": "Pending",
            "items": [{"product_description": "CARBON BLACK POWDER", "quantity": 25520, "rate": 1.5,
                       "tax_percent": 18, "hsn_code": "28030010", "unit": "Kgs."}], **extra}


class Base(unittest.TestCase):
    def setUp(self, schema: str = SCHEMA):
        with db._engine.begin() as conn:
            for stmt in [s for s in schema.split(";") if s.strip()]:
                name = stmt.split("TABLE")[1].split("(")[0].strip()
                conn.execute(text(f"DROP TABLE IF EXISTS {name}"))
                conn.exec_driver_sql(stmt)
            for role, uid in USERS.items():
                conn.execute(text("INSERT INTO users (id, name, email, password, role) VALUES (:i, :n, :e, 'x', :r)"),
                             {"i": uid, "n": role, "e": f"{role.lower()}@test.invalid", "r": role})
            for k, v in SETTINGS.items():
                conn.execute(text("INSERT INTO settings (setting_key, setting_value) VALUES (:k, :v)"), {"k": k, "v": v})


class DispatchFields(Base):
    def test_stored_and_printed(self):
        r = CLIENT.post("/api/invoices", headers=auth("Accountant"),
                        json=invoice_body(transport_name=" SELF ", vehicle_number="MP06HC2431", station="PAKBARA"))
        self.assertEqual(r.status_code, 201, r.text)
        inv = r.json()["invoice"]
        self.assertEqual((inv["transport_name"], inv["vehicle_number"], inv["station"], inv["eway_bill_number"]),
                         ("SELF", "MP06HC2431", "PAKBARA", None))
        pdf = CLIENT.get(f"/api/invoices/{inv['id']}/pdf", headers=auth("Accountant"))
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(pdf.headers["content-type"], "application/pdf")
        t = pdf_text(pdf.content)
        for s in ("TAX INVOICE", "HARIT MANGAL BIO FUELS", "GSTIN : 23AASFH6370E1ZA", "MP06HC2431", "PAKBARA",
                  ": SELF", "Uttar Pradesh (09)", "AACFA3429P", "244001", "28030010", "25,520.00", "38,280.00",
                  "IGST", "6,890.40", "45,170.40", "Rupees Forty Five Thousand One Hundred Seventy and Forty Paise Only",
                  "IFS CODE:ICIC0001438", "A/C NO :143805002552", "Authorised Signatory"):
            self.assertIn(s, t)
        self.assertNotIn("CANCELLED", t)

    def test_validation(self):
        r = CLIENT.post("/api/invoices", headers=auth("Accountant"), json=invoice_body(vehicle_number="V" * 101))
        self.assertEqual(r.status_code, 400)
        self.assertIn("Vehicle number must be at most 100 characters", r.json()["message"])
        r = CLIENT.post("/api/invoices", headers=auth("Accountant"), json=invoice_body(station={"x": 1}))
        self.assertEqual(r.status_code, 400)
        self.assertIn("Station must be text", r.json()["message"])

    def test_issued_invoice_locked(self):
        inv = CLIENT.post("/api/invoices", headers=auth("Accountant"),
                          json=invoice_body(vehicle_number="MP06HC2431")).json()["invoice"]
        r = CLIENT.put(f"/api/invoices/{inv['id']}", headers=auth("Accountant"),
                       json=invoice_body(vehicle_number="MP07XX0001"))
        self.assertEqual(r.status_code, 409)
        # the same details (or none sent) only change the payment status
        r = CLIENT.put(f"/api/invoices/{inv['id']}", headers=auth("Accountant"),
                       json=invoice_body(vehicle_number="MP06HC2431", payment_status="Paid"))
        self.assertEqual(r.status_code, 200, r.text)
        r = CLIENT.put(f"/api/invoices/{inv['id']}", headers=auth("Accountant"), json=invoice_body(payment_status="Paid"))
        self.assertEqual(r.status_code, 200, r.text)

    def test_draft_edit_sets_and_clears(self):
        inv = CLIENT.post("/api/invoices", headers=auth("Accountant"),
                          json=invoice_body(payment_status="Draft", station="PAKBARA")).json()["invoice"]
        r = CLIENT.put(f"/api/invoices/{inv['id']}", headers=auth("Accountant"),
                       json=invoice_body(payment_status="Draft", station="", vehicle_number="MP06HC2431"))
        self.assertEqual(r.status_code, 200, r.text)
        row = run_sql("SELECT station, vehicle_number FROM invoices WHERE id = :i", {"i": inv["id"]})[0]
        self.assertEqual(row, {"station": None, "vehicle_number": "MP06HC2431"})
        t = pdf_text(CLIENT.get(f"/api/invoices/{inv['id']}/pdf", headers=auth("Accountant")).content)
        self.assertIn("DRAFT", t)


class IssuedInvoiceIntegrity(Base):
    """Cleanup audit, 2026-12-22: issued invoices stay as issued, also when two people act at once."""

    def create(self, **extra) -> dict:
        r = CLIENT.post("/api/invoices", headers=auth("Accountant"), json=invoice_body(**extra))
        self.assertEqual(r.status_code, 201, r.text)
        return r.json()["invoice"]

    def put(self, inv: dict, body: dict):
        return CLIENT.put(f"/api/invoices/{inv['id']}", headers=auth("Accountant"), json=body)

    def meanwhile(self, sql: str, inv: dict):
        """Runs `sql` as another user would, after the request has read the invoice."""
        prepare = invoices_router._prepare

        def run(body):
            run_sql(sql, {"i": inv["id"]})
            return prepare(body)

        return mock.patch.object(invoices_router, "_prepare", run)

    def test_hsn_and_unit_are_locked(self):
        inv = self.create()
        before = run_sql("SELECT * FROM invoice_items")
        for key, value in (("hsn_code", "27101990"), ("unit", "MT")):
            body = invoice_body()
            body["items"][0][key] = value
            r = self.put(inv, body)
            self.assertEqual(r.status_code, 409, (key, r.text))
        body = invoice_body(payment_status="Paid")
        del body["items"][0]["hsn_code"], body["items"][0]["unit"]      # not sent: not a change
        self.assertEqual(self.put(inv, body).status_code, 200)
        self.assertEqual(run_sql("SELECT * FROM invoice_items"), before)

    def test_status_change_does_not_undo_a_cancellation(self):
        inv = self.create()
        with self.meanwhile("UPDATE invoices SET payment_status = 'Cancelled' WHERE id = :i", inv):
            r = self.put(inv, invoice_body(payment_status="Paid"))
        self.assertEqual(r.status_code, 409, r.text)
        self.assertEqual(run_sql("SELECT payment_status FROM invoices")[0]["payment_status"], "Cancelled")

    def test_draft_issued_once(self):
        inv = self.create(payment_status="Draft")
        with self.meanwhile("UPDATE invoices SET payment_status = 'Paid', invoice_number = 'INV-OTHER' WHERE id = :i", inv):
            r = self.put(inv, invoice_body(payment_status="Pending"))
        self.assertEqual(r.status_code, 409, r.text)
        self.assertEqual(run_sql("SELECT invoice_number, payment_status FROM invoices"),
                         [{"invoice_number": "INV-OTHER", "payment_status": "Paid"}])
        self.assertEqual(run_sql("SELECT * FROM invoice_sequences"), [])        # no number used up

    def test_draft_is_claimed_before_anything_is_written(self):
        """PostgreSQL makes a second request wait on this conditional UPDATE; a plain SELECT would let both through."""
        inv = self.create(payment_status="Draft")
        seen, execute = [], invoices_router.execute

        def record(conn, sql, params=()):
            seen.append(" ".join(sql.split()))
            return execute(conn, sql, params)

        with mock.patch.object(invoices_router, "execute", record):
            r = self.put(inv, invoice_body(payment_status="Pending"))
        self.assertEqual(r.status_code, 200, r.text)
        writes = [s for s in seen if not s.startswith("SELECT")]
        self.assertTrue(writes[0].startswith("UPDATE invoices SET payment_status")
                        and writes[0].endswith("AND payment_status = 'Draft'"), writes[0])


class BeforeMigration008(Base):
    """Code deployed before migration 008: invoices without dispatch details still save."""

    def setUp(self):
        super().setUp(SCHEMA.replace(f", {', '.join(f'{c} TEXT' for c in TRANSPORT)}", ""))

    def test_create_and_print_without_columns(self):
        r = CLIENT.post("/api/invoices", headers=auth("Accountant"), json=invoice_body())
        self.assertEqual(r.status_code, 201, r.text)
        inv = r.json()["invoice"]
        self.assertNotIn("vehicle_number", inv)
        r = CLIENT.put(f"/api/invoices/{inv['id']}", headers=auth("Accountant"),
                       json=invoice_body(payment_status="Paid", vehicle_number=""))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(CLIENT.get(f"/api/invoices/{inv['id']}/pdf", headers=auth("Accountant")).status_code, 200)


class OrderInvoicePdf(Base):
    def test_order_invoice_pdf(self):
        run_sql("""INSERT INTO invoices (id, invoice_number, customer_name, gst_number, address, phone, invoice_date,
                   taxable_amount, cgst, sgst, igst, total_amount, payment_status, booking_id, place_of_supply)
                   VALUES (7, 'INV202612-0007', 'Buyer Co', 'URP (Unregistered / Plant Booking)', 'Gwalior 474006',
                   'Contact On File', '2026-12-16', 1000, 90, 90, 0, 1180, 'Paid', 1, 'Madhya Pradesh (23)')""")
        run_sql("""INSERT INTO invoice_items (invoice_id, product_description, quantity, rate, taxable_amount, cgst,
                   sgst, igst, total_amount, hsn_code, unit)
                   VALUES (7, 'Carbon Black (Recovered Secondary Commodity)', 100, 10, 1000, 90, 90, 0, 1180, '28030010', NULL)""")
        run_sql("""INSERT INTO bookings (id, order_ref, user_id, product_type, quantity, unit_price, payment_status,
                   payment_method, status, invoice_id, invoice_number)
                   VALUES (1, 'ORD-1', 3, 'Carbon Black', 100, 10, 'Paid', 'UPI', 'Accepted', 7, 'INV202612-0007')""")
        r = CLIENT.get("/api/bookings/1/invoice", headers=auth("Buyer"))
        self.assertEqual(r.status_code, 200, r.text)
        t = pdf_text(r.content)
        for s in ("INV202612-0007", "Carbon Black (Recovered", "28030010", "kg", "CGST", "SGST", "@ 9.00 %"
                  .replace("@ ", "@   "), "1,180.00", "Party Pincode", "474006",
                  "Rupees One Thousand One Hundred Eighty Only"):
            self.assertIn(s, t)
        # cancelled order invoice carries the mark
        run_sql("UPDATE invoices SET payment_status = 'Cancelled' WHERE id = 7")
        self.assertIn("CANCELLED", pdf_text(CLIENT.get("/api/bookings/1/invoice", headers=auth("Admin")).content))


class Generator(unittest.TestCase):
    def test_words_pan_pincode(self):
        self.assertEqual(amount_in_words(45170), "Rupees Forty Five Thousand One Hundred Seventy Only")
        self.assertEqual(amount_in_words(0), "Rupees Zero Only")
        self.assertEqual(amount_in_words(123456789.05), "Rupees Twelve Crore Thirty Four Lakh Fifty Six Thousand "
                                                        "Seven Hundred Eighty Nine and Five Paise Only")
        self.assertEqual(party_pan("09aacfa3429p1z6"), "AACFA3429P")
        self.assertEqual(party_pan("URP (Unregistered)"), "")
        self.assertEqual(party_pincode("Moradabad, Uttar Pradesh, 244001"), "244001")
        self.assertEqual(party_pincode("Phone 9876543210"), "")

    def test_no_settings_no_invented_values(self):
        body = generate_invoice_pdf({"invoice_number": "X-1", "invoice_date": "2026-12-16", "customer_name": "B",
                                     "gst_number": "23ABCDE1234F1Z5", "address": "Gwalior", "total_amount": 0},
                                    [{"product_description": "Pyrolysis Oil", "quantity": 1, "rate": 10}], None)
        t = pdf_text(body)
        self.assertIn("Not configured", t)
        for invented in ("Harit Mangal Industries", "23AAACH7400M1ZZ", "9926308444", "3811"):
            self.assertNotIn(invented, t)

    def test_many_items_span_pages(self):
        items = [{"product_description": f"Item {n} " + "long words " * (n % 5), "quantity": 10, "rate": 5,
                  "taxable_amount": 50, "cgst": 4.5, "sgst": 4.5, "igst": 0, "hsn_code": "3811"} for n in range(80)]
        body = generate_invoice_pdf({"invoice_number": "M-1", "invoice_date": "2026-12-16", "customer_name": "B",
                                     "gst_number": "23ABCDE1234F1Z5", "address": "x", "total_amount": 4720,
                                     "taxable_amount": 4000, "cgst": 360, "sgst": 360, "igst": 0}, items, [])
        doc = pymupdf.open(stream=body, filetype="pdf")
        self.assertGreater(doc.page_count, 2)
        pages = [p.get_text() for p in doc]
        self.assertTrue(all("Continued on next page" in t for t in pages[:-1]))
        self.assertIn("Grand Total", pages[-1])
        self.assertTrue(all("Grand Total" not in t for t in pages[:-1]))
        printed = [m.group(1) for t in pages for m in re.finditer(r"^(\d+\.) Item ", t, re.M)]
        self.assertEqual(printed, [f"{n}." for n in range(1, 81)])  # every row once, in order


if __name__ == "__main__":
    unittest.main()
