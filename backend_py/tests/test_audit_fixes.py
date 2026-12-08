"""Focused checks for the final-audit fixes M3–M8 and L1–L6 (2026-12-07).

Run from backend_py/:   .venv\\Scripts\\python -m unittest tests.test_audit_fixes -v

Guarded fake database (same pattern as test_payroll.py): DATABASE_URL points at
a blocked host, app.db's create_engine raises, and the app's engine is an
in-memory SQLite database holding just the tables these endpoints use. No real
database (and no Zoho organisation) is reachable.
"""

from __future__ import annotations

import logging
import os
import sys
import unittest
from pathlib import Path

os.environ["DATABASE_URL"] = "postgresql://blocked:blocked@blocked.invalid:1/blocked"
os.environ["JWT_SECRET"] = "t" * 48 + "-audit-tests-only"
os.environ["DISABLE_STARTUP_TASKS"] = "true"
for _k in [k for k in os.environ if k.startswith("ZOHO_") or k.startswith("PG") or k == "POSTGRES_URL"
           or k.startswith("LOGIN_MAX")]:
    del os.environ[_k]
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
logging.getLogger("httpx").setLevel(logging.WARNING)

from sqlalchemy import create_engine, event, text  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

import app.db as db  # noqa: E402

SCHEMA = """
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT, password TEXT, role TEXT,
                    is_active INTEGER DEFAULT 1, token_version INTEGER DEFAULT 0,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE auth_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, email_hash TEXT, ip TEXT,
                            attempted_at INTEGER NOT NULL);
CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, amount NUMERIC NOT NULL,
                       date TEXT NOT NULL);
CREATE TABLE payroll_records (id INTEGER PRIMARY KEY AUTOINCREMENT, expense_id INTEGER);
CREATE TABLE suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
CREATE TABLE inventory (id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_id INTEGER, weight NUMERIC NOT NULL,
                        type TEXT NOT NULL, date TEXT NOT NULL);
CREATE TABLE batches (id INTEGER PRIMARY KEY AUTOINCREMENT, batch_number TEXT, input_tyres NUMERIC NOT NULL,
                      oil_output NUMERIC, gas_output NUMERIC, carbon_output NUMERIC, steel_output NUMERIC,
                      status TEXT NOT NULL, date TEXT NOT NULL);
CREATE TABLE sales (id INTEGER PRIMARY KEY AUTOINCREMENT, product_type TEXT NOT NULL, quantity NUMERIC NOT NULL,
                    price_per_unit NUMERIC NOT NULL, buyer TEXT NOT NULL, date TEXT NOT NULL, booking_id INTEGER,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_number TEXT, payment_status TEXT);
CREATE TABLE bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, order_ref TEXT, user_id INTEGER NOT NULL,
    product_type TEXT, quantity NUMERIC, unit_price NUMERIC, taxable_amount NUMERIC, tax_amount NUMERIC,
    grand_total NUMERIC, payment_status TEXT, payment_method TEXT, payment_reference TEXT, payment_amount NUMERIC,
    status TEXT, invoice_id INTEGER, invoice_number TEXT, rejection_reason TEXT, refund_due INTEGER DEFAULT 0,
    refund_reference TEXT, refund_date TEXT, refund_note TEXT, refunded_at TEXT, refunded_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE booking_events (id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL, action TEXT NOT NULL,
    from_status TEXT, to_status TEXT, from_payment_status TEXT, to_payment_status TEXT, actor_id INTEGER, note TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE zoho_void_failures (zoho_invoice_id TEXT PRIMARY KEY, last_error TEXT, attempts INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP, resolved_at TEXT)
"""

USERS = {"Admin": 1, "Accountant": 2, "Buyer": 3}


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

from app import security, zoho  # noqa: E402
from app.main import create_app  # noqa: E402
from app.security import generate_token, hash_password  # noqa: E402

CLIENT = TestClient(create_app())
TOKENS = {role: generate_token(uid, role, 0) for role, uid in USERS.items()}
PASSWORD = "correct-horse-battery"


def auth(role: str) -> dict:
    return {"Authorization": f"Bearer {TOKENS[role]}"}


def run_sql(sql: str, params: dict | None = None):
    with db._engine.begin() as conn:
        result = conn.execute(text(sql), params or {})
        return [dict(r) for r in result.mappings()] if result.returns_rows else None


class Base(unittest.TestCase):
    def setUp(self):
        with db._engine.begin() as conn:
            for stmt in [s for s in SCHEMA.split(";") if s.strip()]:
                name = stmt.split("TABLE")[1].split("(")[0].strip()
                conn.execute(text(f"DROP TABLE IF EXISTS {name}"))
                conn.exec_driver_sql(stmt)
            hashed = hash_password(PASSWORD)
            for role, uid in USERS.items():
                conn.execute(text("INSERT INTO users (id, name, email, password, role) VALUES (:i, :n, :e, :p, :r)"),
                             {"i": uid, "n": role, "e": f"{role.lower()}@test.invalid", "p": hashed, "r": role})


# ── M4: ledger validation and sales safeguards ────────────────────────────────
class LedgerValidation(Base):
    def test_expense_amount_and_date(self):
        for amount, date in ((-500, "2026-12-01"), ("abc", "2026-12-01"), (0, "2026-12-01"),
                             (100, "2026-13-01"), (100, "yesterday")):
            r = CLIENT.post("/api/expenses", json={"type": "Fuel", "amount": amount, "date": date},
                            headers=auth("Accountant"))
            self.assertEqual(r.status_code, 400, (amount, date, r.text))
        r = CLIENT.post("/api/expenses", json={"type": "Fuel", "amount": 1250.5, "date": "2026-12-01"},
                        headers=auth("Accountant"))
        self.assertEqual(r.status_code, 201, r.text)
        eid = r.json()["data"]["id"]
        r = CLIENT.put(f"/api/expenses/{eid}", json={"type": "Fuel", "amount": -1, "date": "2026-12-01"},
                       headers=auth("Accountant"))
        self.assertEqual(r.status_code, 400)
        self.assertEqual(run_sql("SELECT amount FROM expenses")[0]["amount"], 1250.5)

    def test_inventory_weight(self):
        r = CLIENT.post("/api/inventory", json={"weight": -10, "type": "Car tyres", "date": "2026-12-01"},
                        headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)
        r = CLIENT.post("/api/inventory", json={"weight": 900, "type": "Car tyres", "date": "2026-12-01"},
                        headers=auth("Admin"))
        self.assertEqual(r.status_code, 201, r.text)

    def _stock(self, oil=100):
        run_sql("INSERT INTO batches (input_tyres, oil_output, carbon_output, steel_output, gas_output, status, date) "
                "VALUES (1000, :o, 50, 20, 5, 'Completed', '2026-12-01')", {"o": oil})

    def sale(self, **kw):
        body = {"product_type": "Oil", "quantity": 40, "price_per_unit": 45, "buyer": "Walk-in", "date": "2026-12-02",
                **kw}
        return CLIENT.post("/api/sales", json=body, headers=auth("Admin"))

    def test_sale_checks_stock_and_values(self):
        self._stock(100)
        self.assertEqual(self.sale(quantity=150).status_code, 400)          # more than stock
        self.assertEqual(self.sale(quantity=-5).status_code, 400)
        self.assertEqual(self.sale(price_per_unit=-1).status_code, 400)
        self.assertEqual(self.sale(product_type="Diesel").status_code, 400)  # not stock-tracked
        self.assertEqual(self.sale(date="2026-02-30").status_code, 400)
        r = self.sale(quantity=60)
        self.assertEqual(r.status_code, 201, r.text)
        self.assertEqual(self.sale(quantity=50).status_code, 400)           # only 40 left
        sid = r.json()["data"]["id"]
        r = CLIENT.put(f"/api/sales/{sid}", json={"quantity": 90}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 200, r.text)                         # 60 back + 40 left = 100 ≥ 90
        r = CLIENT.put(f"/api/sales/{sid}", json={"quantity": 101}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)
        r = CLIENT.put(f"/api/sales/{sid}", json={"buyer": "Depot"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 200)

    def test_order_sale_rows_locked(self):
        self._stock(100)
        run_sql("INSERT INTO sales (product_type, quantity, price_per_unit, buyer, date, booking_id) "
                "VALUES ('Oil', 10, 45, 'Order #BK-0001', '2026-12-02', 1)")
        self.assertEqual(CLIENT.put("/api/sales/1", json={"quantity": 1}, headers=auth("Admin")).status_code, 409)
        self.assertEqual(CLIENT.delete("/api/sales/1", headers=auth("Admin")).status_code, 409)
        self.assertEqual(len(run_sql("SELECT id FROM sales")), 1)


# ── M3: refund recording ──────────────────────────────────────────────────────
class Refunds(Base):
    def booking(self, refund_due=1, status="Rejected"):
        run_sql("INSERT INTO bookings (user_id, product_type, quantity, grand_total, payment_status, status, refund_due, "
                "payment_amount) VALUES (3, 'Oil', 10, 590, 'Paid', :s, :r, 590)", {"s": status, "r": refund_due})
        return run_sql("SELECT MAX(id) AS id FROM bookings")[0]["id"]

    def test_record_refund(self):
        bid = self.booking()
        url = f"/api/bookings/{bid}/refund"
        self.assertEqual(CLIENT.post(url, json={"refund_reference": "UTR123456"}, headers=auth("Accountant")).status_code,
                         403)
        self.assertEqual(CLIENT.post(url, json={"refund_reference": "bad ref!"}, headers=auth("Admin")).status_code, 400)
        self.assertEqual(CLIENT.post(url, json={"refund_reference": "UTR123456", "refund_date": "2999-01-01"},
                                     headers=auth("Admin")).status_code, 400)
        r = CLIENT.post(url, json={"refund_reference": "UTR123456", "note": "NEFT"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 200, r.text)
        row = run_sql("SELECT refund_due, refund_reference, refunded_by, refunded_at FROM bookings WHERE id = :i",
                      {"i": bid})[0]
        self.assertEqual((row["refund_due"], row["refund_reference"], row["refunded_by"]), (0, "UTR123456", 1))
        self.assertIsNotNone(row["refunded_at"])
        events = run_sql("SELECT action, note FROM booking_events WHERE booking_id = :i", {"i": bid})
        self.assertEqual(events[0]["action"], "refund")
        again = CLIENT.post(url, json={"refund_reference": "UTR999999"}, headers=auth("Admin"))
        self.assertEqual(again.status_code, 200)
        self.assertIn("already recorded", again.json()["message"])
        self.assertEqual(run_sql("SELECT refund_reference FROM bookings WHERE id = :i", {"i": bid})[0]
                         ["refund_reference"], "UTR123456")

    def test_no_refund_due(self):
        bid = self.booking(refund_due=0, status="Completed")
        r = CLIENT.post(f"/api/bookings/{bid}/refund", json={"refund_reference": "UTR123456"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 409)


# ── M5 / M6 / L1 / L2: sign-in ────────────────────────────────────────────────
class SignIn(Base):
    def login(self, email="buyer@test.invalid", password=PASSWORD, ip="198.51.100.7"):
        return CLIENT.post("/api/auth/login", json={"email": email, "password": password},
                           headers={"X-Forwarded-For": ip})

    def test_unknown_email_runs_bcrypt(self):
        calls = []
        original = security.verify_dummy_password
        import app.routers.auth as auth_router
        auth_router.verify_dummy_password = lambda p: calls.append(p) or original(p)
        try:
            self.assertEqual(self.login(email="nobody@test.invalid").status_code, 401)
        finally:
            auth_router.verify_dummy_password = original
        self.assertEqual(len(calls), 1)

    def test_lockout_is_per_network(self):
        for _ in range(5):
            self.assertEqual(self.login(password="wrong-password").status_code, 401)
        self.assertEqual(self.login(password="wrong-password").status_code, 429)
        self.assertEqual(self.login().status_code, 429)                     # this network is blocked
        self.assertEqual(self.login(ip="203.0.113.9").status_code, 200)     # the owner elsewhere is not
        n = run_sql("SELECT COUNT(*) AS n FROM auth_attempts WHERE ip = '203.0.113.9'")[0]["n"]
        self.assertEqual(n, 0)                                              # success leaves no failure row

    def test_attempt_recorded_before_check(self):
        from app import throttle
        attempt, blocked = throttle.begin_login(type("R", (), {"headers": {"x-forwarded-for": "192.0.2.1"},
                                                               "client": None})(), "x@test.invalid")
        self.assertEqual(blocked, 0)
        self.assertEqual(run_sql("SELECT COUNT(*) AS n FROM auth_attempts")[0]["n"], 1)
        throttle.forget_attempt(attempt)
        self.assertEqual(run_sql("SELECT COUNT(*) AS n FROM auth_attempts")[0]["n"], 0)

    def test_damaged_hash_is_401(self):
        run_sql("UPDATE users SET password = NULL WHERE id = 3")
        self.assertEqual(self.login().status_code, 401)
        run_sql("UPDATE users SET password = :p WHERE id = 3", {"p": "x" * 60})
        self.assertEqual(self.login().status_code, 401)


# ── M7 / L3 / L5: middleware ──────────────────────────────────────────────────
class Middleware(Base):
    def test_csp_enforced(self):
        r = CLIENT.get("/api/health")
        self.assertIn("default-src 'self'", r.headers.get("content-security-policy", ""))
        self.assertNotIn("content-security-policy-report-only", r.headers)

    def test_query_string_guard(self):
        self.assertEqual(CLIENT.get("/api/health?q=%3Cscript%3E").status_code, 400)
        self.assertEqual(CLIENT.get("/api/health?q=ok").status_code, 200)

    def test_numeric_ids(self):
        self.assertEqual(CLIENT.get("/api/bookings/abc", headers=auth("Admin")).status_code, 400)
        self.assertEqual(CLIENT.get("/api/sales/1;drop", headers=auth("Admin")).status_code, 400)
        self.assertEqual(CLIENT.get("/api/bookings/999", headers=auth("Admin")).status_code, 404)
        self.assertEqual(CLIENT.get("/api/bookings/my", headers=auth("Buyer")).status_code, 200)


# ── M8: Zoho void failures ────────────────────────────────────────────────────
class ZohoVoidFailures(Base):
    def test_failed_void_is_recorded(self):
        original = zoho.void_invoice

        def refuse(_zid):
            raise zoho.ZohoError("Zoho is down")
        zoho.void_invoice = refuse
        try:
            self.assertFalse(zoho.void_quietly("ZINV-1"))
            self.assertFalse(zoho.void_quietly("ZINV-1"))
        finally:
            zoho.void_invoice = original
        rows = run_sql("SELECT * FROM zoho_void_failures")
        self.assertEqual((len(rows), rows[0]["zoho_invoice_id"], rows[0]["resolved_at"]), (1, "ZINV-1", None))
        r = CLIENT.get("/api/invoices/zoho-void-failures", headers=auth("Admin"))
        self.assertEqual((r.status_code, len(r.json()["data"])), (200, 1))
        self.assertEqual(CLIENT.get("/api/invoices/zoho-void-failures", headers=auth("Accountant")).status_code, 403)
        self.assertEqual(CLIENT.post("/api/invoices/zoho-void-failures/retry", headers=auth("Admin")).status_code,
                         400)  # Zoho not connected in tests


# ── L4: spreadsheet / PDF text ────────────────────────────────────────────────
class Exports(unittest.TestCase):
    def test_formula_text_neutralised(self):
        from app.routers.reports import _escape_csv
        from app.validation import spreadsheet_text
        self.assertEqual(_escape_csv("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"")
        self.assertEqual(_escape_csv("@SUM(A1)"), "'@SUM(A1)")
        self.assertEqual(_escape_csv("B-102"), "B-102")
        self.assertEqual(spreadsheet_text(-5), -5)

    def test_payroll_exports_with_hostile_text(self):
        import io

        from openpyxl import load_workbook

        from app.payroll_export import payroll_pdf, payroll_workbook
        worker = {"name": "=cmd|' /C calc'!A0", "designation": "R&D"}
        sheet = [{"worker": worker, "gross_salary": 12000, "advance_deduction": 0, "net_pay": 12000,
                  "approved": False, "pending_count": 1,
                  "items": [{"advance_date": "2026-11-20", "note": "Tom & Jerry", "amount": 3000,
                             "remaining_before": 3000, "installment_due": 3000, "action": None,
                             "action_amount": 0, "remaining": 3000}]}]
        totals = {"gross_salary": 12000, "advance_deduction": 0, "net_pay": 12000, "approved": 0, "workers": 1}
        self.assertTrue(payroll_pdf("2026-12", sheet, totals).startswith(b"%PDF"))
        ws = load_workbook(io.BytesIO(payroll_workbook("2026-12", sheet, totals)))["Payroll"]
        self.assertEqual(ws["A4"].data_type, "s")
        self.assertTrue(str(ws["A4"].value).startswith("'="))


# ── L6: create_admin ──────────────────────────────────────────────────────────
class CreateAdmin(Base):
    def run_script(self, *flags):
        import app.config as config
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
        import create_admin
        url = "postgresql://u:p@ep-test-only-000000-pooler.test.invalid/neondb"
        os.environ.update(TEST_TARGET_URL=url, ADMIN_EMAIL="buyer@test.invalid", ADMIN_NAME="X",
                          ADMIN_PASSWORD="another-strong-password")
        saved_url, saved_get = os.environ["DATABASE_URL"], config.get_settings
        config.get_settings = lambda: type("S", (), {"database_url": url})()
        try:
            return create_admin.main(["--url-env", "TEST_TARGET_URL", "--expect-host", "ep-test-only-000000",
                                      *flags])
        finally:
            config.get_settings = saved_get
            os.environ["DATABASE_URL"] = saved_url
            for k in ("TEST_TARGET_URL", "ADMIN_EMAIL", "ADMIN_NAME", "ADMIN_PASSWORD"):
                os.environ.pop(k, None)

    def test_existing_account_needs_flag(self):
        with self.assertRaises(ValueError):
            self.run_script()
        self.assertEqual(run_sql("SELECT role FROM users WHERE id = 3")[0]["role"], "Buyer")
        self.assertEqual(self.run_script("--promote-existing"), 0)
        self.assertEqual(run_sql("SELECT role FROM users WHERE id = 3")[0]["role"], "Admin")


if __name__ == "__main__":
    unittest.main()
