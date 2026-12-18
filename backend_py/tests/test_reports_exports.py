"""Checks for the report downloads rebuilt on 2026-12-18: the monthly profit workbook
(app/reports_export.py) and the GST sales register PDF (app/pdf/gst_report.py).

Run from backend_py/:   .venv\\Scripts\\python -m unittest tests.test_reports_exports -v

Uses the guarded fake database of tests/test_invoice_pdf.py (DATABASE_URL blocked,
create_engine raising, an in-memory SQLite engine). No real database is reachable.
"""

from __future__ import annotations

import datetime as dt
import io
import re
import unittest

from tests.test_invoice_pdf import CLIENT, SCHEMA, Base, auth, pdf_text, run_sql  # noqa: I001  (sets up the guard)

from openpyxl import load_workbook

from app.pdf.gst_report import gst_sales_pdf
from app.reports_export import monthly_profit_workbook

NOW = dt.datetime(2026, 12, 18, 9, 0, tzinfo=dt.timezone.utc)
COMPANY = {"COMPANY_NAME": "HARIT MANGAL BIO FUELS", "COMPANY_GST": "23AASFH6370E1ZA",
           "COMPANY_ADDRESS": "Khasra No. 1338/1, Gram Antari, Ward No. 15, Tehsil Chinor, Gwalior\nMadhya Pradesh, 475001"}
EXTRA_SCHEMA = """;
CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, amount NUMERIC NOT NULL,
    date TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE sales (id INTEGER PRIMARY KEY AUTOINCREMENT, product_type TEXT, quantity NUMERIC, price_per_unit NUMERIC,
    date TEXT, booking_id INTEGER)
"""


def invoice(i: int, number: str, day: int, customer: str, gstin: str, taxable: float, inter: bool,
            status: str = "Paid", place: str | None = None) -> dict:
    igst = round(taxable * 0.18, 2) if inter else 0.0
    half = 0.0 if inter else round(taxable * 0.09, 2)
    return {"id": i, "invoice_number": number, "invoice_date": f"2026-12-{day:02d}", "customer_name": customer,
            "gst_number": gstin, "place_of_supply": place, "taxable_amount": taxable, "cgst": half, "sgst": half,
            "igst": igst, "total_amount": round(taxable + igst + 2 * half, 2), "payment_status": status,
            "cancel_reason": None}


def item(inv: dict, product: str, hsn: str, unit: str, price: float) -> dict:
    return {"invoice_id": inv["id"], "product_description": product, "hsn_code": hsn, "unit": unit,
            "quantity": round(inv["taxable_amount"] / price, 2), "rate": price,
            "taxable_amount": inv["taxable_amount"], "cgst": inv["cgst"], "sgst": inv["sgst"], "igst": inv["igst"],
            "total_amount": inv["total_amount"]}


URP = "URP (Unregistered / Plant Booking)"
DECEMBER = [invoice(1, "INV202612-0001", 17, "Tiger Rocks", URP, 9000, True, place="Rajasthan (08)"),
            invoice(2, "INV202612-0002", 17, "dhcb", URP, 30000, True, place="Uttar Pradesh (09)"),
            invoice(3, "INV202612-0003", 17, "Chopra Tyres", "23ABNPC8022E1Z4", 120000, False),
            invoice(4, "INV202612-0004", 18, "Tiger Rocks", URP, 175000, True, place="Rajasthan (08)")]
ITEMS = [item(DECEMBER[0], "Carbon Black", "28030010", "kg", 20), item(DECEMBER[1], "Steel Wire", "72044900", "kg", 25),
         item(DECEMBER[2], "Pyrolysis Oil", "27101990", "Litre", 40), item(DECEMBER[3], "Carbon Black", "28030010", "kg", 20)]
FIN = {"revenue": 334000, "gstOutput": 60120, "grossBilled": 394120, "collected": 394120, "receivables": 0,
       "totalExpenses": 15000, "netProfit": 319000, "marginPct": 95.51, "invoiceCount": 4}


def sheet_rows(ws) -> list[list]:
    return [[c.value for c in row] for row in ws.iter_rows()]


def find_row(ws, label: str) -> list:
    for row in sheet_rows(ws):
        if row and isinstance(row[0], str) and row[0].startswith(label):
            return row
    raise AssertionError(f"{label!r} not in {ws.title}")


class GstRegisterPdf(unittest.TestCase):
    def test_readable_register(self):
        cancelled = invoice(5, "INV202612-0005", 18, "Malwa Rubber", "23AABCM5678K1Z2", 10000, False, "Cancelled")
        body = gst_sales_pdf(DECEMBER + [cancelled], COMPANY, "2026-12-01", "2026-12-18", ITEMS, now=NOW)
        text = pdf_text(body)
        for bad in ("GMT", "Coordinated Universal Time", "¹", "23AAACH7400M1ZZ", "Antri"):
            self.assertNotIn(bad, text)
        for good in ("HARIT MANGAL BIO FUELS", "GSTIN: 23AASFH6370E1ZA", "GST Sales Register",
                     "Period: 01-12-2026 to 18-12-2026", "17-12-2026", "Unregistered", "Rajasthan (08)",
                     "Madhya Pradesh (23)", "₹ 3,34,000.00", "3,94,120.00", "Total (4 invoices)", "Cancelled",
                     "Rate-wise summary", "18%", "28030010", "72044900", "27101990", "Page 1 of 1"):
            self.assertIn(good, text)
        self.assertIn("B2B 1 · B2C 3", text)
        self.assertIn("Cancelled: 1 (₹ 11,800.00)", text)  # listed, not counted

    def test_many_invoices_span_pages_without_overlap(self):
        rows = [invoice(100 + n, f"INV202612-{n:04d}", 1 + n % 28, "Malwa Rubber Works and Re-treading Industries "
                        "(Indore Unit 2)", "23AABCM5678K1Z2", 1000 * n, False, "Pending") for n in range(1, 81)]
        body = gst_sales_pdf(rows, COMPANY, "2026-12-01", "2026-12-31", [], now=NOW)
        text = pdf_text(body)
        pages = len(re.findall(r"Page \d+ of (\d+)", text))
        self.assertGreater(pages, 2)
        self.assertEqual(set(re.findall(r"Page \d+ of (\d+)", text)), {str(pages)})
        for n in range(1, 81):  # every invoice printed exactly once
            self.assertEqual(text.count(f"INV202612-{n:04d}"), 1, n)
        self.assertIn("Total (80 invoices)", text)

    def test_no_settings_no_invented_company(self):
        text = pdf_text(gst_sales_pdf([], {}, "2026-10-01", "2026-10-31", [], now=NOW))
        self.assertIn("Company name not set", text)
        self.assertIn("No invoices were issued in this period.", text)
        self.assertNotIn("GSTIN", text)


class MonthlyWorkbook(unittest.TestCase):
    def workbook(self, detail):
        return load_workbook(io.BytesIO(monthly_profit_workbook("2026-12", FIN, detail, now=NOW)))

    def test_sheets_and_figures(self):
        cancelled = dict(invoice(5, "INV202612-0005", 18, "Malwa Rubber", "23AABCM5678K1Z2", 10000, False,
                                 "Cancelled"), cancel_reason="Wrong rate")
        pending = invoice(6, "INV202612-0006", 2, "Gwalior Fuels", "23AAACG1234F1Z5", 5000, False, "Pending")
        detail = {"invoices": DECEMBER + [cancelled, pending], "items": ITEMS, "company": COMPANY,
                  "expenses": [{"type": "Electricity", "amount": 9000, "date": "2026-12-05"},
                               {"type": "Fuel", "amount": 6000, "date": "2026-12-11"},
                               {"type": "salary_advance", "amount": 5000, "date": "2026-12-12"}]}
        wb = self.workbook(detail)
        self.assertEqual(wb.sheetnames, ["Summary", "Invoices", "Products", "Customers", "Expenses"])
        summary = wb["Summary"]
        self.assertEqual(summary["A1"].value, "HARIT MANGAL BIO FUELS")
        self.assertEqual(find_row(summary, "Net sales")[1], 334000)
        self.assertEqual(find_row(summary, "Net profit")[1], 319000)
        self.assertEqual(find_row(summary, "Net margin")[1], 0.9551)
        self.assertEqual(find_row(summary, "Salary advances paid")[1], 5000)
        self.assertEqual(find_row(summary, "Electricity")[1], 9000)
        self.assertNotIn("Est. Production Cost (Dispatch)", str(sheet_rows(summary)))
        self.assertIn("₹", summary.cell(row=7, column=2).number_format)

        inv = wb["Invoices"]
        total_row = find_row(inv, "Total (5 invoices)")
        self.assertEqual(total_row[6], 339000)        # taxable of the five issued, the cancelled one left out
        self.assertEqual(total_row[13], 5900)         # unpaid: the pending invoice
        first = find_row(inv, "INV202612-0006")       # sorted by date
        self.assertEqual(first[1], dt.datetime(2026, 12, 2))
        self.assertEqual((first[4], first[12], first[13], first[14]), ("B2B", "Pending", 5900, 16))
        self.assertEqual(find_row(inv, "INV202612-0005")[13], "Reason: Wrong rate")

        products = sheet_rows(wb["Products"])
        carbon = next(r for r in products if r[0] == "Carbon Black")
        self.assertEqual((carbon[1], carbon[2], carbon[3], carbon[4], carbon[7]), ("28030010", "kg", 9200, 184000, 20))

        customers = sheet_rows(wb["Customers"])
        header = next(i for i, r in enumerate(customers) if r[0] == "Customer")
        self.assertEqual(customers[header + 1][0], "Gwalior Fuels")  # who owes money comes first
        self.assertEqual(customers[header + 1][6], 5900)

        expenses = sheet_rows(wb["Expenses"])
        advance = next(r for r in expenses if r[1] == "Salary advance")
        self.assertEqual((advance[2], advance[3]), (5000, "No"))
        self.assertEqual(next(r for r in expenses if r[1] == "Operating expenses (counted)")[2], 15000)

    def test_formula_text_neutralised(self):
        evil = invoice(9, "INV202612-0009", 3, "=HYPERLINK(\"x\")", URP, 1000, True)
        wb = self.workbook({"invoices": [evil], "items": [], "expenses": [], "company": COMPANY})
        self.assertFalse(str(find_row(wb["Invoices"], "INV202612-0009")[2]).startswith("="))

    def test_summary_only_without_detail(self):
        wb = self.workbook(None)
        self.assertEqual(wb.sheetnames, ["Summary"])
        self.assertEqual(find_row(wb["Summary"], "Invoices issued")[1], 4)


class Endpoints(Base):
    def setUp(self):
        super().setUp(SCHEMA + EXTRA_SCHEMA)
        for inv in DECEMBER + [invoice(7, "DRAFT-1", 18, "Draft Co", URP, 500, True, "Draft"),
                               invoice(8, "INV202612-0008", 18, "Malwa Rubber", "23AABCM5678K1Z2", 10000, False,
                                       "Cancelled")]:
            run_sql("INSERT INTO invoices (id, invoice_number, invoice_date, customer_name, gst_number, address, "
                    "place_of_supply, taxable_amount, cgst, sgst, igst, total_amount, payment_status) VALUES "
                    "(:id, :invoice_number, :invoice_date, :customer_name, :gst_number, 'x', :place_of_supply, "
                    ":taxable_amount, :cgst, :sgst, :igst, :total_amount, :payment_status)", inv)
        for it in ITEMS:
            run_sql("INSERT INTO invoice_items (invoice_id, product_description, quantity, rate, taxable_amount, cgst, "
                    "sgst, igst, total_amount, hsn_code, unit) VALUES (:invoice_id, :product_description, :quantity, "
                    ":rate, :taxable_amount, :cgst, :sgst, :igst, :total_amount, :hsn_code, :unit)", it)
        for kind, amount, day in (("Electricity", 9000, "2026-12-05"), ("Fuel", 6000, "2026-12-11"),
                                  ("salary_advance", 5000, "2026-12-12"), ("Electricity", 777, "2026-11-30")):
            run_sql("INSERT INTO expenses (type, amount, date) VALUES (:t, :a, :d)", {"t": kind, "a": amount, "d": day})

    def test_monthly_excel(self):
        r = CLIENT.get("/api/reports/monthly-profit/export/excel?month=2026-12", headers=auth("Accountant"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertIn("monthly_profit_2026-12.xlsx", r.headers["content-disposition"])
        wb = load_workbook(io.BytesIO(r.content))
        screen = CLIENT.get("/api/reports/monthly-profit?month=2026-12", headers=auth("Accountant")).json()
        summary = wb["Summary"]
        self.assertEqual(find_row(summary, "Net sales")[1], screen["revenue"])
        self.assertEqual(find_row(summary, "Total operating expenses")[1], screen["expense"])
        self.assertEqual(find_row(summary, "Net profit")[1], screen["profit"])
        self.assertEqual(find_row(summary, "Invoices issued")[1], 4)
        names = str(sheet_rows(wb["Invoices"]))
        self.assertNotIn("DRAFT-1", names)
        self.assertIn("INV202612-0008", names)  # cancelled, listed apart
        self.assertEqual(CLIENT.get("/api/reports/monthly-profit/export/excel?month=12-2026",
                                    headers=auth("Accountant")).status_code, 400)
        self.assertEqual(CLIENT.get("/api/reports/monthly-profit/export/excel?month=2026-12",
                                    headers=auth("Buyer")).status_code, 403)

    def test_gst_pdf_and_json(self):
        r = CLIENT.get("/api/reports/gst-sales/export/pdf?from=2026-12-01&to=2026-12-18", headers=auth("Accountant"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.headers["content-type"], "application/pdf")
        text = pdf_text(r.content)
        self.assertIn("Total (4 invoices)", text)
        self.assertIn("28030010", text)
        self.assertNotIn("DRAFT-1", text)
        report = CLIENT.get("/api/reports/gst-sales?from=2026-12-01&to=2026-12-18", headers=auth("Accountant")).json()
        first = report["report"][0]
        for key in ("invoice_number", "invoice_date", "customer_name", "gst_number", "taxable_amount", "cgst", "sgst",
                    "igst", "total_amount", "payment_status"):
            self.assertIn(key, first)  # the screen's fields are unchanged (new ones only added)


if __name__ == "__main__":
    unittest.main()
