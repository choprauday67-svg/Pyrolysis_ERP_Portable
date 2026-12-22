"""Checks for the report downloads rebuilt on 2026-12-18 and made formula-driven on 2026-12-22: the monthly profit workbook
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
from unittest import mock

from tests.test_invoice_pdf import CLIENT, SCHEMA, Base, auth, pdf_text, run_sql  # noqa: I001  (sets up the guard)

from openpyxl import load_workbook

from openpyxl import Workbook

from app.hsn import commodity_of, filing_hsn, hsn_issue
from app.pdf.gst_report import gst_sales_pdf, period_label
from app.reports_export import inr_format, missing_direct_costs, monthly_profit_workbook, previous_month
from app.review_flags import is_placeholder_name, review_flags
from app.routers import reports as reports_router
from app.xlsx_values import formula_values, save_with_values

NOW = dt.datetime(2026, 12, 18, 9, 0, tzinfo=dt.timezone.utc)
COMPANY = {"COMPANY_NAME": "HARIT MANGAL BIO FUELS", "COMPANY_GST": "23AASFH6370E1ZA",
           "COMPANY_ADDRESS": "Khasra No. 1338/1, Gram Antari, Ward No. 15, Tehsil Chinor, Gwalior\nMadhya Pradesh, 475001"}
EXTRA_SCHEMA = """;
CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, amount NUMERIC NOT NULL,
    date TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE sales (id INTEGER PRIMARY KEY AUTOINCREMENT, product_type TEXT, quantity NUMERIC, price_per_unit NUMERIC,
    date TEXT, booking_id INTEGER);
CREATE TABLE workers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE salary_advances (id INTEGER PRIMARY KEY, worker_id INTEGER, amount NUMERIC, advance_date TEXT,
    remaining NUMERIC, status TEXT);
CREATE TABLE advance_actions (id INTEGER PRIMARY KEY, advance_id INTEGER, period TEXT, action TEXT, amount NUMERIC);
CREATE TABLE batches (id INTEGER PRIMARY KEY, batch_number TEXT, date TEXT, status TEXT)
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
                     "Rate-wise summary", "18%", "28030010", "72044900", "27101990", "Page 1 of 2"):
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

    def test_b2b_and_b2c_apart(self):
        text = pdf_text(gst_sales_pdf(DECEMBER, COMPANY, "2026-12-01", "2026-12-18", ITEMS, now=NOW))
        self.assertIn("MTD (Month-to-Date)", text)
        for good in ("B2B total", "B2C total", "5 (B2C Large)", "7 (B2C Others)",
                     "HSN summary, B2B (registered buyers)", "HSN summary, B2C (unregistered buyers)"):
            self.assertIn(good, text)
        b2b = text.split("HSN summary, B2B")[1].split("HSN summary, B2C")[0]
        b2c = text.split("HSN summary, B2C")[1].split("Review flags")[0]
        self.assertIn("1,20,000.00", b2b)
        self.assertNotIn("28030010", b2b)
        self.assertIn("2,14,000.00", b2c)
        self.assertNotIn("27101990", b2c)

    def test_legacy_hsn_grouped_and_flagged(self):
        inv = invoice(20, "INV202612-0020", 5, "Tiger Rocks", URP, 60000, True, place="Rajasthan (08)")
        line = item(inv, "Oil (Recovered Secondary Commodity)", "3811", "Litre", 40)
        before = dict(line)
        text = pdf_text(gst_sales_pdf([inv], COMPANY, "2026-12-01", "2026-12-31", [line], now=NOW))
        self.assertIn("27101990", text)
        self.assertIn("3811 (review)", text)
        self.assertIn("Oil invoiced under the old HSN 3811", text)
        self.assertEqual(line, before)

    def test_clean_period_has_no_flags(self):
        text = pdf_text(gst_sales_pdf([DECEMBER[2]], COMPANY, "2026-12-01", "2026-12-18", [ITEMS[2]], now=NOW))
        self.assertIn("Nothing to review in this period.", text)
        self.assertNotIn("to review before filing", text)

    def test_period_label(self):
        today = dt.date(2026, 12, 18)
        for frm, to, want in (("2026-12-01", "2026-12-18", "MTD (Month-to-Date)"),
                              ("2026-12-01", "2026-12-31", "MTD (Month-to-Date)"),
                              ("2026-11-01", "2026-11-12", "MTD (Month-to-Date)"),
                              ("2026-11-01", "2026-11-30", "Full month"),
                              ("2026-10-01", "2026-12-18", ""), ("2026-12-05", "2026-12-18", "")):
            self.assertEqual(period_label(frm, to, today), want, (frm, to))

    def test_no_settings_no_invented_company(self):
        text = pdf_text(gst_sales_pdf([], {}, "2026-10-01", "2026-10-31", [], now=NOW))
        self.assertIn("Company name not set", text)
        self.assertIn("No invoices were issued in this period.", text)
        self.assertNotIn("GSTIN", text)


class ReviewRules(unittest.TestCase):
    def test_hsn_rules(self):
        self.assertEqual([commodity_of(d) for d in ("Oil (Recovered Secondary Commodity)", "Steel (Recovered)",
                                                    "CARBON BLACK POWDER", "Scrap Steel Wire", "Soil", None)],
                         ["Pyrolysis Oil", "Steel Wire", "Carbon Black", "Steel Wire", "Other", "Other"])
        for desc, stored, filing, issue in (("Oil", "3811", "27101990", "legacy"), ("Oil", None, "27101990", "missing"),
                                            ("Oil", "27101990", "27101990", None), ("Oil", "2707", "2707", "differs"),
                                            ("Scrap iron", "7204", "7204", None), ("Scrap iron", "", "", "missing")):
            line = {"product_description": desc, "hsn_code": stored}
            self.assertEqual((filing_hsn(line), hsn_issue(line)), (filing, issue), (desc, stored))

    def test_placeholder_names(self):
        for name in ("dhcb", "Test", "test customer", "XYZ", "12345", "", "Dummy Traders", "aaaa"):
            self.assertTrue(is_placeholder_name(name), name)
        for name in ("Tiger Rocks", "HPCL", "Chopra Tyres", "Testament Fuels", "M K Bricks", "Contest Rubber"):
            self.assertFalse(is_placeholder_name(name), name)

    def test_flags(self):
        bad = invoice(30, "INV202612-0030", 4, "Gwalior Fuels", "23AAACG1234F1Z", 1000, False)
        flags = {f["key"]: f for f in review_flags(DECEMBER + [bad], ITEMS, COMPANY)}
        self.assertEqual(flags["high_value_unregistered"]["invoices"], ["INV202612-0004"])
        self.assertEqual(flags["interstate_unregistered"]["count"], 3)
        self.assertEqual(flags["placeholder_name"]["invoices"], ["INV202612-0002"])
        self.assertEqual(flags["invalid_gstin"]["invoices"], ["INV202612-0030"])
        self.assertNotIn("legacy_hsn", flags)

    def test_missing_costs(self):
        self.assertEqual(missing_direct_costs([{"type": "Labor", "amount": 5}]),
                         ["Tyre feedstock", "Power and fuel", "Freight", "Plant maintenance"])
        self.assertEqual(missing_direct_costs([{"type": t, "amount": 5} for t in
                                               ("Tyre Feedstock", "Fuel", "Freight", "Maintenance")]), [])


class FormulaValues(unittest.TestCase):
    def test_results_are_stored(self):
        wb = Workbook()
        ws = wb.active
        for r, (k, v) in enumerate((("a", 1.1), ("b", 2.2), ("a", 3.3)), start=1):
            ws.cell(r, 1, k)
            ws.cell(r, 2, v)
        cases = {"D1": ('=SUMIFS(B1:B3,A1:A3,"a",B1:B3,">="&B2)', 3.3), "D2": ('=IFERROR(B1/C1,"n/a")', "n/a"),
                 "D3": ('=IF(A1="A",B1-B2*2,0)', -3.3), "D4": ('=IFERROR(A1-1,"text")', "text"),
                 "D5": ("=-(B1+B2)/ABS(-2)", -1.65), "D6": ('=COUNTIFS(A1:A3,"a")', 2), "D7": ("=SUM(B1:B3,D6)", 8.6)}
        for ref, (formula, _) in cases.items():
            ws[ref] = formula
        out = load_workbook(io.BytesIO(save_with_values(wb, formula_values(wb))), data_only=True).active
        for ref, (_, want) in cases.items():
            self.assertAlmostEqual(out[ref].value, want) if isinstance(want, float) else self.assertEqual(
                out[ref].value, want, ref)
        ws["E1"] = "=VLOOKUP(A1,A1:B3,2)"
        self.assertRaises(KeyError, formula_values, wb)


def snapshot(invoices: list[dict], expenses: list[dict]) -> dict:
    """What finance.monthly_financial_snapshot returns for these rows, worked out apart from the workbook."""
    issued = [i for i in invoices if i["payment_status"] in ("Paid", "Pending", "Overdue")]
    net = sum(i["taxable_amount"] for i in issued)
    gross = round(sum(i["total_amount"] for i in issued), 2)
    paid = round(sum(i["total_amount"] for i in issued if i["payment_status"] == "Paid"), 2)
    spent = sum(e["amount"] for e in expenses if e["type"] != "salary_advance")
    return {"revenue": net, "gstOutput": round(gross - net, 2), "grossBilled": gross, "collected": paid,
            "receivables": round(gross - paid, 2), "totalExpenses": spent, "netProfit": net - spent,
            "marginPct": round((net - spent) / net * 100, 2) if net else 0, "invoiceCount": len(issued)}


CANCELLED = dict(invoice(5, "INV202612-0005", 18, "Malwa Rubber", "23AABCM5678K1Z2", 10000, False, "Cancelled"),
                 cancel_reason="Wrong rate")
PENDING = invoice(6, "INV202612-0006", 2, "Gwalior Fuels", "23AAACG1234F1Z5", 5000, False, "Pending")
EXPENSES = [{"type": "Electricity", "amount": 9000, "date": "2026-12-05"},
            {"type": "Fuel", "amount": 6000, "date": "2026-12-11"}, {"type": "Labor", "amount": 2000, "date": "2026-12-12"},
            {"type": "salary_advance", "amount": 5000, "date": "2026-12-12"}]


def november(i: int, day: int, taxable: float, status: str = "Paid") -> dict:
    return dict(invoice(i, f"INV202611-{i:04d}", 1, "Malwa Rubber", "23AABCM5678K1Z2", taxable, False, status),
                invoice_date=f"2026-11-{day:02d}")


def full_detail(**extra) -> dict:
    nov = [november(50, 10, 100000), november(51, 25, 40000, "Overdue")]
    old = dict(november(40, 1, 7000, "Overdue"), invoice_number="INV202609-0040", invoice_date="2026-09-01")
    return {"invoices": DECEMBER + [CANCELLED, PENDING], "items": ITEMS + [item(PENDING, "Pyrolysis Oil", "3811", "Litre", 40)],
            "expenses": EXPENSES, "company": COMPANY, "open_invoices": [old], "drafts": {"count": 2, "total": 590},
            "previous": {"invoices": nov, "items": [item(nov[0], "Carbon Black", "28030010", "kg", 20)],
                         "expenses": [{"type": "Electricity", "amount": 777, "date": "2026-11-30"}]},
            "advances": [{"worker_name": "Ramesh", "advance_date": "2026-11-05", "amount": 9000,
                          "recovered_before": 3000, "recovered_month": 3000},
                         {"worker_name": "Suresh", "advance_date": "2026-12-12", "amount": 5000,
                          "recovered_before": 0, "recovered_month": 0}], **extra}


class MonthlyWorkbook(unittest.TestCase):
    def build(self, detail, month="2026-12", now=NOW):
        """(formulas, stored results) of the same file."""
        body = monthly_profit_workbook(month, snapshot(detail["invoices"], detail["expenses"]), detail, now=now)
        return load_workbook(io.BytesIO(body)), load_workbook(io.BytesIO(body), data_only=True)

    def test_every_figure_is_a_live_formula(self):
        wb, _ = self.build(full_detail())
        self.assertEqual(wb.sheetnames, ["Summary", "P&L Breakdown", "Cash & Advances", "Invoices", "Invoice Items",
                                         "Expenses"])
        formulas = [c.value for ws in wb for row in ws.iter_rows() for c in row if c.data_type == "f"]
        named = {n for f in formulas for n in re.findall(r"'([^']+)'!|\b([A-Za-z]+)!", f) for n in n if n}
        self.assertLessEqual(named, set(wb.sheetnames))
        self.assertLessEqual({"Invoices", "Invoice Items", "Expenses", "Summary"}, named)
        for label in ("Net sales", "CGST", "SGST", "IGST", "Gross billed", "Collected", "Receivables",
                      "Operating expenses", "Net profit", "Net margin", "Unrecovered salary advances"):
            self.assertTrue(str(find_row(wb["Summary"], label)[1]).startswith("="), label)
        long_text = [c.value for row in wb["Summary"].iter_rows() for c in row
                     if isinstance(c.value, str) and c.data_type != "f" and c.column > 1 and len(c.value) > 40]
        self.assertEqual(long_text, [])  # no prose beside the figures

    def test_figures_reconcile(self):
        detail = full_detail()
        fin = snapshot(detail["invoices"], detail["expenses"])
        _, wb = self.build(detail)
        s = wb["Summary"]
        for label, want in (("Invoices issued", 5), ("Net sales", fin["revenue"]), ("Gross billed", fin["grossBilled"]),
                            ("Collected", fin["collected"]), ("Receivables", fin["receivables"]),
                            ("Operating expenses", 17000), ("Net profit", fin["netProfit"]),
                            ("Direct costs", 15000), ("Indirect costs", 2000)):
            self.assertAlmostEqual(find_row(s, label)[1], want, msg=label)
        results = [r[4] for r in sheet_rows(s) if r[4] in ("OK", "CHECK")]
        self.assertEqual(results, ["OK"] * 10)
        # a figure that disagrees with the ERP shows
        wrong = dict(fin, revenue=1)
        broken = load_workbook(io.BytesIO(monthly_profit_workbook("2026-12", wrong, detail, now=NOW)), data_only=True)
        self.assertIn("CHECK", [r[4] for r in sheet_rows(broken["Summary"])])

    def test_open_month_compares_the_same_days(self):
        _, wb = self.build(full_detail())
        s = wb["Summary"]
        self.assertTrue(s["A4"].value.startswith("MONTH-TO-DATE (MTD): 01 to 18-12-2026"))
        net = find_row(s, "Net sales")
        self.assertEqual((net[2], net[5]), (100000, 140000))  # to 18 November; the full month
        self.assertAlmostEqual(net[3], 239000)
        self.assertAlmostEqual(net[4], 2.39)
        self.assertEqual(find_row(s, "Operating expenses")[2], 0)
        self.assertEqual(find_row(s, "Operating expenses")[5], 777)
        self.assertEqual(find_row(wb["P&L Breakdown"], "Carbon Black")[1:3], [184000, 100000])

    def test_closed_month(self):
        nov = full_detail()["previous"]
        _, wb = self.build({**nov, "company": COMPANY}, "2026-11")
        s = wb["Summary"]
        self.assertTrue(s["A4"].value.startswith("CLOSED MONTH: 01 to 30-11-2026"))
        self.assertNotIn("MTD", str(sheet_rows(s)))
        self.assertEqual(find_row(s, "Net sales")[1:5], [140000, 0, 140000, "n/a"])

    def test_margin_needs_every_direct_cost(self):
        formulas, wb = self.build(full_detail())
        pnl = wb["P&L Breakdown"]
        self.assertEqual([find_row(pnl, x)[4] for x in ("Tyre feedstock", "Power and fuel", "Freight", "Plant maint")],
                         ["Not entered", "Entered", "Not entered", "Not entered"])
        self.assertEqual(find_row(wb["Summary"], "Net margin")[1], "Incomplete")
        # confirming nil in the yellow cells completes it, through the formulas alone
        for row in formulas["P&L Breakdown"].iter_rows():
            if row[0].value in ("Tyre feedstock", "Freight", "Plant maintenance"):
                row[5].value = "Nil"
        margin = next(r[0].row for r in formulas["Summary"].iter_rows() if r[0].value == "Net margin")
        self.assertAlmostEqual(formula_values(formulas)[("Summary", f"B{margin}")], (339000 - 17000) / 339000)

    def test_cash_and_advances(self):
        _, wb = self.build(full_detail())
        cash = wb["Cash & Advances"]
        self.assertEqual(find_row(cash, "Paid")[1:3], [4, 394120])
        self.assertEqual(find_row(cash, "Pending")[1:3], [1, 5900])
        self.assertEqual(find_row(cash, "0 to 30 days")[1:5], [1, 5900, 2, 53100])   # with 25 November's
        self.assertEqual(find_row(cash, "Over 90 days")[1:5], [0, 0, 1, 8260])
        self.assertEqual([find_row(cash, x)[1] for x in ("Unrecovered at the start", "Issued this", "Recovered from",
                                                         "Unrecovered at the end")], [6000, 5000, 3000, 8000])
        self.assertEqual(find_row(cash, "Cancelled invoices")[1:3], [1, 11800])
        self.assertEqual(find_row(cash, "Draft invoices")[1:3], [2, 590])
        self.assertEqual(find_row(cash, "Ramesh")[5], 3000)
        self.assertEqual(find_row(wb["Summary"], "Unrecovered salary advances")[1:4], [8000, 6000, 2000])

    def test_backing_rows(self):
        _, wb = self.build(full_detail())
        rows = {r[1]: r for r in sheet_rows(wb["Invoices"])}
        first = rows["INV202612-0006"]
        self.assertEqual((first[2], first[5], first[12], first[14], first[15]),
                         (dt.datetime(2026, 12, 2), "B2B", "Pending", 5900, 16))
        self.assertEqual((rows["INV202612-0005"][13], rows["INV202612-0005"][16]), ("No", "Wrong rate"))
        self.assertEqual(rows["INV202609-0040"][0], 202609)
        oil = next(r for r in sheet_rows(wb["Invoice Items"]) if r[4] == "3811")
        self.assertEqual((oil[3], oil[5]), ("Pyrolysis Oil", "27101990"))
        advance = next(r for r in sheet_rows(wb["Expenses"]) if r[2] == "Salary advance")
        self.assertEqual((advance[4], advance[5]), ("No", 5000))

    def test_empty_month(self):
        _, wb = self.build({"invoices": [], "items": [], "expenses": [], "company": {}})
        self.assertEqual(find_row(wb["Summary"], "Net sales")[1], 0)
        self.assertEqual(find_row(wb["Summary"], "Net margin")[1], "Incomplete")

    def test_formula_text_neutralised(self):
        evil = invoice(9, "INV202612-0009", 3, "=HYPERLINK(\"x\")", URP, 1000, True)
        line = item(evil, "=1+1", "=2", "kg", 10)
        wb, _ = self.build({"invoices": [evil], "items": [line], "company": COMPANY,
                            "expenses": [{"type": "=cmd", "amount": 1, "date": "2026-12-01"}]})
        row = next(r for r in wb["Invoices"].iter_rows() if r[1].value == "INV202612-0009")
        self.assertNotEqual(row[3].data_type, "f")
        self.assertEqual({c.data_type for r in wb["Invoice Items"].iter_rows() for c in r} - {"s", "n", "d"}, set())

    def test_helpers(self):
        self.assertEqual((previous_month("2026-01"), previous_month("2026-12")), ("2025-12", "2026-11"))
        self.assertIn("₹", inr_format(-5))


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
        run_sql("INSERT INTO workers VALUES (1, 'Ramesh')")
        run_sql("INSERT INTO salary_advances VALUES (1, 1, 5000, '2026-12-12', 4000, 'open'), "
                "(2, 1, 900, '2026-12-13', 900, 'void'), (3, 1, 700, '2026-10-01', 0, 'settled')")
        run_sql("INSERT INTO advance_actions VALUES (1, 1, '2026-12', 'deducted', 1000), "
                "(2, 3, '2026-11', 'deducted', 700)")
        run_sql("INSERT INTO batches VALUES (1, 'B-1', '2026-12-18', 'Completed'), (2, 'B-2', '2026-12-18', 'Planned'), "
                "(3, 'B-3', '2026-12-17', 'Completed')")
        clock = mock.patch("app.routers.reports.today_local", return_value="2026-12-18")
        clock.start()
        self.addCleanup(clock.stop)

    def test_every_report_is_role_gated(self):
        paths = [r.path for r in reports_router.router.routes]
        self.assertGreaterEqual(len(paths), 9)
        for path in paths:
            self.assertEqual(CLIENT.get(path).status_code, 401, path)
            self.assertEqual(CLIENT.get(path, headers=auth("Buyer")).status_code, 403, path)
            self.assertNotIn(CLIENT.get(path, headers=auth("Accountant")).status_code, (401, 403), path)

    def test_monthly_excel(self):
        before = run_sql("SELECT * FROM invoices") + run_sql("SELECT * FROM invoice_items")
        r = CLIENT.get("/api/reports/monthly-profit/export/excel?month=2026-12", headers=auth("Accountant"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertIn("monthly_profit_MTD_2026-12.xlsx", r.headers["content-disposition"])
        wb = load_workbook(io.BytesIO(r.content), data_only=True)
        screen = CLIENT.get("/api/reports/monthly-profit?month=2026-12", headers=auth("Accountant")).json()
        summary = wb["Summary"]
        self.assertEqual(find_row(summary, "Net sales")[1], screen["revenue"])
        self.assertEqual(find_row(summary, "Operating expenses")[1], screen["expense"])
        self.assertEqual(find_row(summary, "Net profit")[1], screen["profit"])
        self.assertEqual(find_row(summary, "Invoices issued")[1], 4)
        self.assertEqual(find_row(summary, "Unrecovered salary advances")[1], 4000)
        self.assertNotIn("CHECK", str(sheet_rows(summary)))
        self.assertEqual(screen["missing_costs"], ["Tyre feedstock", "Freight", "Plant maintenance"])
        self.assertTrue(screen["is_mtd"])
        self.assertEqual(find_row(wb["Cash & Advances"], "Draft invoices")[1], 1)
        names = str(sheet_rows(wb["Invoices"]))
        self.assertNotIn("DRAFT-1", names)
        self.assertIn("INV202612-0008", names)  # cancelled: listed, not counted
        self.assertEqual(run_sql("SELECT * FROM invoices") + run_sql("SELECT * FROM invoice_items"), before)
        closed = CLIENT.get("/api/reports/monthly-profit/export/excel?month=2026-11", headers=auth("Accountant"))
        self.assertIn('"monthly_profit_2026-11.xlsx"', closed.headers["content-disposition"])
        self.assertEqual(CLIENT.get("/api/reports/monthly-profit/export/excel?month=12-2026",
                                    headers=auth("Accountant")).status_code, 400)
        self.assertEqual(CLIENT.get("/api/reports/monthly-profit/export/excel?month=2026-12",
                                    headers=auth("Buyer")).status_code, 403)

    def test_action_needed(self):
        r = CLIENT.get("/api/reports/action-needed", headers=auth("Admin"))
        self.assertEqual(r.status_code, 200, r.text)
        data = r.json()
        self.assertEqual(data["batches_today"], {"count": 2, "completed": 1})
        self.assertEqual(data["unrecovered_advances"], {"count": 1, "amount": 4000})
        self.assertEqual(data["review_flags"][0]["key"], "high_value_unregistered")
        self.assertEqual(data["review_flags"][0]["invoices"], ["INV202612-0004"])
        self.assertEqual(CLIENT.get("/API/Reports/Action-Needed/", headers=auth("Accountant")).status_code, 200)
        self.assertEqual(CLIENT.get("/api/reports/action-needed", headers=auth("Buyer")).status_code, 403)

    def test_gst_pdf_and_json(self):
        r = CLIENT.get("/api/reports/gst-sales/export/pdf?from=2026-12-01&to=2026-12-18", headers=auth("Accountant"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.headers["content-type"], "application/pdf")
        self.assertIn("gst_sales_MTD_2026-12-01_to_2026-12-18.pdf", r.headers["content-disposition"])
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
