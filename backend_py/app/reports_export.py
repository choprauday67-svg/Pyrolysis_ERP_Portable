"""Monthly profit workbook (.xlsx, openpyxl) for GET /api/reports/monthly-profit/export/excel.

Written for the plant's Admin and accountant, December 2026. Five sheets:

  Summary    the month's P&L in plain words: sales (net, GST by head, gross),
             money in (collected, still to collect), operating expenses by
             category, net profit and margin, and what is left out on purpose
             (salary advances, cancelled and draft invoices)
  Invoices   every issued invoice of the month (number, date, customer, GSTIN,
             B2B/B2C, place of supply, taxable, CGST/SGST/IGST, rate, total,
             status, unpaid amount, days since invoice), a total row, then the
             cancelled ones (not counted)
  Products   what was sold: product, HSN, unit, quantity, taxable value, GST,
             average price per unit and share of net sales
  Customers  per customer: invoices, net sales, billed, paid, outstanding and
             the date of the oldest unpaid invoice (who to follow up)
  Expenses   every expense row of the month, with whether it counts in profit

The headline figures (`fin`) are the same app/finance.py snapshot the screen
shows, so the workbook and the Monthly profit card always agree. Amounts are
real numbers in Indian grouping (₹ 3,34,000.00), dates are real dates
(dd-mm-yyyy), text is neutralised against spreadsheet formulas.
"""

from __future__ import annotations

import datetime as dt
import io
from typing import Any, Iterable
from zoneinfo import ZoneInfo

from . import gst
from .dates import TIME_ZONE, js_date_parse
from .jsonutil import js_number, js_string, js_truthy
from .money import from_paise, round2, to_paise
from .validation import spreadsheet_text

ISSUED = ("Pending", "Paid", "Overdue")
ADVANCE_TYPE = "salary_advance"
EXPENSE_LABELS = {
    "Electricity": "Electricity",
    "Maintenance": "Plant maintenance",
    "Labor": "Labour and wages",
    "Fuel": "Fuel and logistics",
    "Consumables": "Consumables and spares",
    "Other": "Other operational cost",
    ADVANCE_TYPE: "Salary advance",
}
STANDARD_RATES = (0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40)
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December"]

BRAND = "1F5135"       # header fill (the portal's dark green)
BRAND_SOFT = "E3F1E8"  # section bands
GREY = "7A7F87"
RED = "B42318"
DATE_FORMAT = "DD-MM-YYYY"
PCT_FORMAT = "0.00%"
QTY_FORMAT = "#,##0.##"


# ── values ──────────────────────────────────────────────────────────────────

def num(value: Any) -> float:
    x = js_number(value) if value is not None else 0.0
    return 0.0 if x != x else float(x)  # NaN → 0


def money(value: Any) -> float:
    return round2(num(value))


def add(*values: Any) -> float:
    return from_paise(sum(to_paise(num(v)) for v in values))


def total(rows: Iterable[dict], key: str) -> float:
    return from_paise(sum(to_paise(num(r.get(key))) for r in rows))


def local_date(value: Any) -> dt.date | None:
    """The business-local (Asia/Kolkata) calendar date of a stored date or timestamp."""
    if value is None or value == "":
        return None
    if isinstance(value, dt.datetime):
        stamp = value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)
        return stamp.astimezone(ZoneInfo(TIME_ZONE)).date()
    if isinstance(value, dt.date):
        return value
    s = js_string(value).strip()
    if len(s) == 10 and s[4] == "-" and s[7] == "-":
        try:
            return dt.date.fromisoformat(s)
        except ValueError:
            return None
    parsed = js_date_parse(s)
    return local_date(parsed) if parsed else None


def fmt_date(value: Any) -> str:
    d = local_date(value)
    return f"{d.day:02d}-{d.month:02d}-{d.year}" if d else ""


def month_title(month: str) -> str:
    y, m = month.split("-")
    return f"{MONTHS[int(m) - 1]} {y}"


def gst_rate(taxable: float, tax: float) -> float | None:
    """The GST rate read back from stored amounts (rows keep no rate)."""
    if taxable <= 0:
        return None
    rate = tax / taxable * 100
    nearest = min(STANDARD_RATES, key=lambda r: abs(r - rate))
    return float(nearest) if abs(nearest - rate) < 0.1 else round(rate, 2)


def gstin_of(inv: dict) -> str:
    g = gst.normalize_gstin(inv.get("gst_number"))
    return g if gst.is_valid_gstin(g) else ""


def place_of_supply(inv: dict) -> str:
    place = js_string(inv.get("place_of_supply") or "").strip()
    if place.isdigit():
        place = gst.place_of_supply(gst.resolve_state_code(place)) or place
    if not place:
        g = gstin_of(inv)
        place = (gst.place_of_supply(g[:2]) or "") if g else ""
    return place


def text(value: Any) -> str:
    return spreadsheet_text(js_string(value).strip()) if js_truthy(value) else ""


def derive_unit(item: dict) -> str:
    unit = js_string(item.get("unit") or "").strip()
    if unit and unit not in ("MT", "Units"):
        return unit
    desc = js_string(item.get("product_description") or "").lower()
    if "oil" in desc:
        return "Litre"
    if any(w in desc for w in ("carbon", "steel", "wire", "tyre", "gas")):
        return "kg"
    return unit


def inr_format(value: float) -> str:
    """Indian digit grouping for this value (Excel has no lakh grouping of its own)."""
    a = abs(value)
    body = (r'#\,##\,##\,##0.00' if a >= 10_000_000 else r'#\,##\,##0.00' if a >= 100_000 else "#,##0.00")
    return f'"₹ "{body};-"₹ "{body}'


# ── the figures ─────────────────────────────────────────────────────────────

def build_model(month: str, fin: dict, detail: dict | None, today: dt.date) -> dict:
    detail = detail or {}
    invoices = [dict(i) for i in detail.get("invoices") or []]
    issued = [i for i in invoices if i.get("payment_status") in ISSUED]
    cancelled = [i for i in invoices if i.get("payment_status") == "Cancelled"]
    for inv in invoices:
        inv["_date"] = local_date(inv.get("invoice_date"))
        inv["_gstin"] = gstin_of(inv)
        inv["_tax"] = add(inv.get("cgst"), inv.get("sgst"), inv.get("igst"))
        unpaid = money(inv.get("total_amount")) if inv.get("payment_status") in ("Pending", "Overdue") else 0.0
        inv["_unpaid"] = unpaid
        inv["_age"] = (today - inv["_date"]).days if unpaid and inv["_date"] else None
    issued.sort(key=lambda i: (i["_date"] or dt.date.min, js_string(i.get("invoice_number"))))
    cancelled.sort(key=lambda i: (i["_date"] or dt.date.min, js_string(i.get("invoice_number"))))

    products: dict[tuple, dict] = {}
    for item in detail.get("items") or []:
        desc = js_string(item.get("product_description") or "").strip() or "-"
        key = (desc.lower(), js_string(item.get("hsn_code") or "").strip(), derive_unit(item))
        p = products.setdefault(key, {"product": desc, "hsn": key[1], "unit": key[2], "quantity": 0.0,
                                      "taxable": 0.0, "tax": 0.0, "total": 0.0})
        p["quantity"] = round(p["quantity"] + num(item.get("quantity")), 4)
        p["taxable"] = add(p["taxable"], item.get("taxable_amount"))
        p["tax"] = add(p["tax"], item.get("cgst"), item.get("sgst"), item.get("igst"))
        p["total"] = add(p["total"], item.get("total_amount"))
    product_rows = sorted(products.values(), key=lambda p: -p["taxable"])

    customers: dict[str, dict] = {}
    for inv in issued:
        name = js_string(inv.get("customer_name") or "").strip() or "-"
        key = inv["_gstin"] or name.lower()
        c = customers.setdefault(key, {"customer": name, "gstin": inv["_gstin"], "count": 0, "taxable": 0.0,
                                       "billed": 0.0, "paid": 0.0, "outstanding": 0.0, "oldest": None})
        c["count"] += 1
        c["taxable"] = add(c["taxable"], inv.get("taxable_amount"))
        c["billed"] = add(c["billed"], inv.get("total_amount"))
        if inv.get("payment_status") == "Paid":
            c["paid"] = add(c["paid"], inv.get("total_amount"))
        if inv["_unpaid"]:
            c["outstanding"] = add(c["outstanding"], inv["_unpaid"])
            if inv["_date"] and (c["oldest"] is None or inv["_date"] < c["oldest"]):
                c["oldest"] = inv["_date"]
    customer_rows = sorted(customers.values(), key=lambda c: (-c["outstanding"], -c["taxable"]))

    expenses = []
    for e in detail.get("expenses") or []:
        kind = js_string(e.get("type") or "").strip() or "Other"
        expenses.append({"date": local_date(e.get("date")), "type": kind,
                         "label": EXPENSE_LABELS.get(kind, kind), "amount": money(e.get("amount")),
                         "counted": kind != ADVANCE_TYPE})
    expenses.sort(key=lambda e: (e["date"] or dt.date.min, e["label"]))
    by_category: dict[str, float] = {}
    for e in expenses:
        if e["counted"]:
            by_category[e["label"]] = add(by_category.get(e["label"], 0), e["amount"])
    advances = total(({"a": e["amount"]} for e in expenses if not e["counted"]), "a")

    return {
        "month": month, "fin": fin, "has_detail": bool(detail), "issued": issued, "cancelled": cancelled,
        "products": product_rows, "customers": customer_rows, "expenses": expenses,
        "by_category": sorted(by_category.items(), key=lambda kv: -kv[1]), "advances": advances,
        "cgst": total(issued, "cgst"), "sgst": total(issued, "sgst"), "igst": total(issued, "igst"),
        "company": detail.get("company") or {},
    }


# ── the workbook ────────────────────────────────────────────────────────────

class _Sheet:
    """openpyxl worksheet with the styles used here."""

    def __init__(self, ws, widths: list[float]):
        from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

        self.ws = ws
        self.row = 1
        self.F, self.A, self.P, self.B, self.S = Font, Alignment, PatternFill, Border, Side
        for i, w in enumerate(widths):
            ws.column_dimensions[chr(65 + i)].width = w
        ws.sheet_view.showGridLines = False
        ws.page_setup.orientation = "landscape"
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
        ws.sheet_properties.pageSetUpPr.fitToPage = True

    def cell(self, col: int, value: Any, *, bold=False, size=10, color=None, fmt=None, fill=None, italic=False,
             align=None, wrap=False, border_top=False):
        c = self.ws.cell(row=self.row, column=col, value=value)
        c.font = self.F(name="Calibri", bold=bold, size=size, color=color, italic=italic)
        if fmt:
            c.number_format = fmt
        if fill:
            c.fill = self.P("solid", fgColor=fill)
        if align or wrap:
            c.alignment = self.A(horizontal=align, vertical="top", wrap_text=wrap)
        if border_top:
            c.border = self.B(top=self.S(style="thin", color="000000"))
        return c

    def amount(self, col: int, value: float, **kw):
        return self.cell(col, money(value), fmt=inr_format(money(value)), **kw)

    def title(self, model: dict, heading: str):
        company = model["company"]
        name = text(company.get("COMPANY_NAME")) or "Company name not set (Settings)"
        self.cell(1, name, bold=True, size=14)
        self.row += 1
        self.cell(1, heading, bold=True, size=12, color=BRAND)
        self.row += 1
        gstin = text(company.get("COMPANY_GST"))
        self.cell(1, (f"GSTIN {gstin} · " if gstin else "") + f"Generated {model['generated']}", color=GREY)
        self.row += 2

    def header(self, labels: list[str], numeric_from: int):
        for i, label in enumerate(labels, start=1):
            self.cell(i, label, bold=True, color="FFFFFF", fill=BRAND, wrap=True,
                      align="right" if i >= numeric_from else "left")
        self.ws.row_dimensions[self.row].height = 30
        first = self.row
        self.row += 1
        self.ws.freeze_panes = f"A{self.row}"
        return first

    def band(self, label: str, span: int):
        for col in range(1, span + 1):
            self.cell(col, label if col == 1 else None, bold=True, fill=BRAND_SOFT, color=BRAND)
        self.row += 1

    def total_line(self, span: int, label: str, label_col: int = 1):
        for col in range(1, span + 1):
            self.cell(col, label if col == label_col else None, bold=True, border_top=True)


def _summary(wb, model: dict) -> None:
    fin, m = model["fin"], model
    ws = wb.active
    ws.title = "Summary"
    s = _Sheet(ws, [44, 20, 70])
    s.title(model, f"Monthly profit and loss · {month_title(m['month'])}")

    def line(label: str, value: Any, note: str = "", *, kind: str = "amount", bold=False, top=False):
        s.cell(1, label, bold=bold, border_top=top)
        if kind == "amount":
            s.amount(2, value, bold=bold, border_top=top)
        elif kind == "pct":
            s.cell(2, value, fmt=PCT_FORMAT, bold=bold, border_top=top)
        else:
            s.cell(2, value, bold=bold, border_top=top, align="right")
        s.cell(3, note, color=GREY, italic=bool(note), border_top=top, wrap=True)
        s.row += 1

    count = len(m["issued"]) if m["has_detail"] else int(num(fin.get("invoiceCount")))
    s.band("1. SALES (issued invoices of the month)", 3)
    line("Invoices issued", count, "Pending, Paid and Overdue invoices. Drafts and cancelled ones are left out.",
         kind="count")
    line("Net sales (excluding GST)", fin["revenue"], "Your income from sales: the taxable value of the invoices.",
         bold=True)
    if m["has_detail"]:
        line("CGST", m["cgst"], "Central tax on sales within Madhya Pradesh.")
        line("SGST", m["sgst"], "State tax on sales within Madhya Pradesh.")
        line("IGST", m["igst"], "Tax on sales to other states.")
    line("Total GST on sales", fin["gstOutput"], "Collected for the government and paid in GSTR-3B. Not income.")
    line("Gross billed (including GST)", fin["grossBilled"], "What the customers were invoiced in total.", top=True)
    s.row += 1

    s.band("2. MONEY IN", 3)
    gross = num(fin["grossBilled"])
    line("Collected (Paid invoices)", fin["collected"], "Invoices of this month marked Paid.")
    line("Still to collect (Pending + Overdue)", fin["receivables"],
         "See the Customers sheet for who owes what, and the Invoices sheet for each bill.")
    line("Share collected", round(num(fin["collected"]) / gross, 4) if gross > 0 else 0, kind="pct")
    s.row += 1

    s.band("3. OPERATING EXPENSES OF THE MONTH", 3)
    if m["has_detail"] and m["by_category"]:
        for label, amount in m["by_category"]:
            line(label, amount)
    elif m["has_detail"]:
        line("No expenses recorded", 0)
    line("Total operating expenses", fin["totalExpenses"], "Every expense except salary advances (section 5).",
         bold=True, top=True)
    s.row += 1

    s.band("4. RESULT", 3)
    profit = num(fin["netProfit"])
    line("Net profit (net sales − operating expenses)", profit,
         "A loss shows as a minus amount." if profit < 0 else "", bold=True)
    line("Net margin", round(num(fin["marginPct"]) / 100, 4), "Net profit as a share of net sales.", kind="pct",
         bold=True)
    s.row += 1

    s.band("5. NOT COUNTED IN THE PROFIT", 3)
    if m["has_detail"]:
        line("Salary advances paid", m["advances"],
             "Cash given to workers ahead of salary: it is recovered from their wages, so it is not a cost. "
             "The wages count when the payroll month is approved (as Labour and wages).")
        cancelled = m["cancelled"]
        line("Cancelled invoices", total(cancelled, "total_amount"),
             f"{len(cancelled)} invoice(s), listed at the end of the Invoices sheet.")
    s.cell(1, "Draft invoices are not included anywhere until they are issued.", color=GREY, italic=True)
    s.row += 1
    ws.freeze_panes = "A5"


def _invoices(wb, m: dict) -> None:
    ws = wb.create_sheet("Invoices")
    s = _Sheet(ws, [17, 12, 30, 18, 7, 20, 15, 13, 13, 13, 8, 16, 10, 15, 11])
    s.title(m, f"Issued invoices · {month_title(m['month'])}")
    head = ["Invoice no.", "Date", "Customer", "GSTIN", "Type", "Place of supply", "Taxable value", "CGST", "SGST",
            "IGST", "GST rate", "Invoice total", "Status", "Unpaid amount", "Days since invoice"]
    first = s.header(head, numeric_from=7)
    s.ws.freeze_panes = s.ws.cell(row=s.row, column=2)

    def put(inv: dict, grey: bool = False):
        color = GREY if grey else None
        s.cell(1, text(inv.get("invoice_number")), color=color)
        s.cell(2, inv["_date"], fmt=DATE_FORMAT, color=color, align="left")
        s.cell(3, text(inv.get("customer_name")), color=color, wrap=True)
        s.cell(4, inv["_gstin"] or "Unregistered", color=GREY if not inv["_gstin"] else color)
        s.cell(5, "B2B" if inv["_gstin"] else "B2C", color=color)
        s.cell(6, text(place_of_supply(inv)), color=color, wrap=True)
        for col, key in ((7, "taxable_amount"), (8, "cgst"), (9, "sgst"), (10, "igst"), (12, "total_amount")):
            s.amount(col, inv.get(key), color=color)
        rate = gst_rate(money(inv.get("taxable_amount")), inv["_tax"])
        s.cell(11, round(rate / 100, 4) if rate is not None else None, fmt="0.##%", color=color)
        s.cell(13, text(inv.get("payment_status")), color=color)
        if inv["_unpaid"]:
            s.amount(14, inv["_unpaid"], color=RED, bold=True)
            s.cell(15, inv["_age"], align="right", color=RED if (inv["_age"] or 0) > 30 else None)
        s.row += 1

    for inv in m["issued"]:
        put(inv)
    if m["issued"]:
        s.ws.auto_filter.ref = f"A{first}:O{s.row - 1}"
    else:
        s.cell(1, "No invoices were issued this month.", color=GREY, italic=True)
        s.row += 1
    s.total_line(15, f"Total ({len(m['issued'])} invoices)")
    for col, key in ((7, "taxable_amount"), (8, "cgst"), (9, "sgst"), (10, "igst"), (12, "total_amount")):
        s.amount(col, total(m["issued"], key), bold=True, border_top=True)
    s.amount(14, total(({"u": i["_unpaid"]} for i in m["issued"]), "u"), bold=True, border_top=True)
    s.row += 2
    if m["cancelled"]:
        s.band("Cancelled invoices (not counted in any total)", 15)
        for inv in m["cancelled"]:
            put(inv, grey=True)
            reason = text(inv.get("cancel_reason"))
            if reason:
                s.row -= 1
                s.cell(14, f"Reason: {reason}", color=GREY, italic=True)
                s.row += 1


def _products(wb, m: dict) -> None:
    ws = wb.create_sheet("Products")
    s = _Sheet(ws, [30, 12, 9, 14, 17, 15, 17, 18, 13])
    s.title(m, f"Sales by product · {month_title(m['month'])}")
    s.header(["Product", "HSN", "Unit", "Quantity sold", "Taxable value", "GST", "Total billed",
              "Average price per unit (excl. GST)", "Share of net sales"], numeric_from=4)
    net = sum(p["taxable"] for p in m["products"])
    for p in m["products"]:
        s.cell(1, text(p["product"]), wrap=True)
        s.cell(2, p["hsn"] or "Not set", color=None if p["hsn"] else GREY)
        s.cell(3, p["unit"])
        s.cell(4, p["quantity"], fmt=QTY_FORMAT)
        s.amount(5, p["taxable"])
        s.amount(6, p["tax"])
        s.amount(7, p["total"])
        s.amount(8, round2(p["taxable"] / p["quantity"]) if p["quantity"] else 0)
        s.cell(9, round(p["taxable"] / net, 4) if net else 0, fmt=PCT_FORMAT)
        s.row += 1
    if not m["products"]:
        s.cell(1, "No items on issued invoices this month.", color=GREY, italic=True)
        s.row += 1
    s.total_line(9, "Total")
    s.amount(5, total(m["products"], "taxable"), bold=True, border_top=True)
    s.amount(6, total(m["products"], "tax"), bold=True, border_top=True)
    s.amount(7, total(m["products"], "total"), bold=True, border_top=True)
    s.row += 2
    s.cell(1, "Quantities of different units (kg, litre) are not added together.", color=GREY, italic=True)


def _customers(wb, m: dict) -> None:
    ws = wb.create_sheet("Customers")
    s = _Sheet(ws, [32, 18, 10, 17, 17, 17, 17, 18])
    s.title(m, f"Customers · {month_title(m['month'])}")
    s.header(["Customer", "GSTIN", "Invoices", "Net sales (excl. GST)", "Total billed", "Paid", "Outstanding",
              "Oldest unpaid invoice"], numeric_from=3)
    for c in m["customers"]:
        s.cell(1, text(c["customer"]), wrap=True)
        s.cell(2, c["gstin"] or "Unregistered", color=None if c["gstin"] else GREY)
        s.cell(3, c["count"], align="right")
        s.amount(4, c["taxable"])
        s.amount(5, c["billed"])
        s.amount(6, c["paid"])
        s.amount(7, c["outstanding"], bold=c["outstanding"] > 0, color=RED if c["outstanding"] > 0 else None)
        s.cell(8, c["oldest"], fmt=DATE_FORMAT, align="right")
        s.row += 1
    if not m["customers"]:
        s.cell(1, "No invoices were issued this month.", color=GREY, italic=True)
        s.row += 1
    s.total_line(8, "Total")
    s.cell(3, sum(c["count"] for c in m["customers"]), bold=True, border_top=True, align="right")
    for col, key in ((4, "taxable"), (5, "billed"), (6, "paid"), (7, "outstanding")):
        s.amount(col, total(m["customers"], key), bold=True, border_top=True)
    s.row += 2
    s.cell(1, "Sorted by outstanding amount: follow up from the top.", color=GREY, italic=True)


def _expenses(wb, m: dict) -> None:
    ws = wb.create_sheet("Expenses")
    s = _Sheet(ws, [12, 30, 17, 18, 60])
    s.title(m, f"Expenses · {month_title(m['month'])}")
    first = s.header(["Date", "Category", "Amount", "Counted in profit", "Note"], numeric_from=3)
    for e in m["expenses"]:
        s.cell(1, e["date"], fmt=DATE_FORMAT, align="left")
        s.cell(2, e["label"])
        s.amount(3, e["amount"])
        s.cell(4, "Yes" if e["counted"] else "No", align="right", color=None if e["counted"] else GREY)
        if not e["counted"]:
            s.cell(5, "Advance to a worker, recovered from salary: not a cost.", color=GREY, italic=True)
        s.row += 1
    if m["expenses"]:
        s.ws.auto_filter.ref = f"A{first}:E{s.row - 1}"
    else:
        s.cell(1, "No expenses recorded this month.", color=GREY, italic=True)
        s.row += 1
    counted = [e for e in m["expenses"] if e["counted"]]
    s.total_line(5, "Operating expenses (counted)", label_col=2)
    s.amount(3, total(counted, "amount"), bold=True, border_top=True)
    s.row += 1
    s.cell(2, "Salary advances (not counted)", color=GREY)
    s.amount(3, m["advances"], color=GREY)


def monthly_profit_workbook(month: str, fin: dict, detail: dict | None = None, *,
                            now: dt.datetime | None = None) -> bytes:
    """The .xlsx file. `detail`: {invoices, items, expenses, company} of the month (see routers/reports.py)."""
    from openpyxl import Workbook

    now = (now or dt.datetime.now(dt.timezone.utc)).astimezone(ZoneInfo(TIME_ZONE))
    model = build_model(month, fin, detail, now.date())
    model["generated"] = now.strftime("%d-%m-%Y %H:%M")
    wb = Workbook()
    _summary(wb, model)
    if model["has_detail"]:
        _invoices(wb, model)
        _products(wb, model)
        _customers(wb, model)
        _expenses(wb, model)
    company = text(model["company"].get("COMPANY_NAME"))
    wb.properties.title = f"Monthly profit {month}"
    wb.properties.creator = company or "Pyrolysis ERP"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
