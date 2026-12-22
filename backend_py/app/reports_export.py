"""Monthly profit workbook (.xlsx, openpyxl) for GET /api/reports/monthly-profit/export/excel.

Every figure on the first three sheets is a formula over the backing rows, so an Admin or CA can
click through to where it comes from:

  Summary          KPIs against the previous month (the same days of it while the month is still
                   open), MTD or closed month, and a reconciliation to the ERP's own figures
  P&L Breakdown    revenue by commodity, direct costs, indirect costs. A direct cost with nothing
                   recorded says "Not entered", and the net margin reads "Incomplete" until each one
                   is recorded or confirmed nil: labour alone never makes a 95% margin
  Cash & Advances  paid / pending / overdue, age of unpaid invoices, salary advances issued and
                   recovered, what is left out of the totals, and the advance ledger
  Invoices         backing rows: this month, the previous one, and other invoices still unpaid
  Invoice Items    backing rows: the item lines of both months (commodity, HSN, quantity)
  Expenses         backing rows: every expense of both months and the P&L line it belongs to

The ERP side of the reconciliation (`fin`) is the app/finance.py snapshot the screen shows.
Amounts are real numbers in Indian grouping, dates are real dates, text from the ERP is neutralised
against spreadsheet formulas, and formula results are stored in the file (app/xlsx_values.py).
"""

from __future__ import annotations

import datetime as dt
import io
from typing import Any, Iterable
from zoneinfo import ZoneInfo

from . import gst
from .dates import TIME_ZONE, js_date_parse, month_range
from .hsn import COMMODITIES, HSN, commodity_of, filing_hsn, stored_hsn
from .jsonutil import js_number, js_string, js_truthy
from .money import from_paise, round2, to_paise
from .validation import spreadsheet_text
from .xlsx_values import formula_values, save_with_values

ISSUED = ("Pending", "Paid", "Overdue")
ADVANCE_TYPE = "salary_advance"
EXPENSE_LABELS = {
    "Electricity": "Electricity",
    "Maintenance": "Plant maintenance",
    "Labor": "Labour and wages",
    "Fuel": "Fuel and logistics",
    "Tyre Feedstock": "Tyre feedstock",
    "Freight": "Freight",
    "Consumables": "Consumables and spares",
    "Other": "Other operational cost",
    ADVANCE_TYPE: "Salary advance",
}
# The P&L line each expense type belongs to. Direct lines have to be recorded (or confirmed nil)
# before a net margin is shown; types not listed here are "Other costs".
DIRECT_LINES = {"Tyre feedstock": ("Tyre Feedstock",), "Power and fuel": ("Electricity", "Fuel"),
                "Freight": ("Freight",), "Plant maintenance": ("Maintenance",)}
INDIRECT_LINES = {"Labour and wages": ("Labor",), "Consumables and spares": ("Consumables",), "Other costs": ()}
NOT_A_COST = "Not a cost (advance)"
LINE_OF_TYPE = {t: line for line, types in {**DIRECT_LINES, **INDIRECT_LINES}.items() for t in types}
STANDARD_RATES = (0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40)
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
          "November", "December"]

BRAND = "1F5135"       # header fill (the portal's dark green)
BRAND_SOFT = "E3F1E8"  # section bands
GREY = "7A7F87"
RED = "B42318"
AMBER = "92400E"
AMBER_SOFT = "FEF3C7"
INPUT = "FFFBE6"       # the only cells meant to be typed in
DATE_FORMAT = "DD-MM-YYYY"
PCT_FORMAT = "0.00%"
QTY_FORMAT = "#,##0.00"
PERIOD_FORMAT = '0000"-"00'  # 202612 shows as 2026-12; text would be read as a date by SUMIFS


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
    """Indian digit grouping. Excel has none of its own and allows two conditions per format, so the
    sign is taken from the value at the time of writing."""
    crore, lakh, small = r'##\,##\,##\,##0.00', r'##\,##\,##0.00', "##,##0.00"
    if value < 0:
        return f'[<=-10000000]-"₹ "{crore};[<=-100000]-"₹ "{lakh};"₹ "{small}'
    return f'[>=10000000]"₹ "{crore};[>=100000]"₹ "{lakh};"₹ "{small}'


# ── the period ──────────────────────────────────────────────────────────────

def previous_month(month: str) -> str:
    y, m = (int(p) for p in month.split("-"))
    return f"{y - 1}-12" if m == 1 else f"{y}-{m - 1:02d}"


def is_mtd(month: str, today: dt.date) -> bool:
    """The month is still running (its last day included)."""
    return month == today.isoformat()[:7]


def month_file_label(month: str, today: dt.date) -> str:
    """'MTD_2026-12' while the month is open, '2026-11' once it is closed."""
    return f"MTD_{month}" if is_mtd(month, today) else month


def missing_direct_costs(expenses: Iterable[dict]) -> list[str]:
    """The direct cost lines with nothing recorded in these expense rows."""
    recorded = {LINE_OF_TYPE.get(js_string(e.get("type") or "").strip()) for e in expenses if num(e.get("amount")) > 0}
    return [line for line in DIRECT_LINES if line not in recorded]


# ── the workbook ────────────────────────────────────────────────────────────

PNL, CASH = "'P&L Breakdown'", "'Cash & Advances'"
THIS, PREV, FULL = "B", "C", "F"      # Summary columns: this month, comparison, full previous month
PERIOD_ROW, UPTO_ROW, FROM_ROW = 7, 8, 9


class _Sheet:
    """openpyxl worksheet with the styles used here."""

    def __init__(self, ws, widths: list[float], money_cells: list):
        from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

        self.ws, self.row, self.money_cells = ws, 1, money_cells
        self.F, self.A, self.P, self.B, self.S = Font, Alignment, PatternFill, Border, Side
        for i, w in enumerate(widths):
            ws.column_dimensions[chr(65 + i)].width = w
        ws.sheet_view.showGridLines = False
        ws.page_setup.orientation = "landscape"
        ws.page_setup.paperSize = ws.PAPERSIZE_A4
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
        ws.sheet_properties.pageSetUpPr.fitToPage = True

    def cell(self, col: int, value: Any, *, bold=False, size=10, color=None, fmt=None, fill=None, italic=False,
             align=None, wrap=False, top=False):
        c = self.ws.cell(row=self.row, column=col, value=value)
        c.font = self.F(name="Calibri", bold=bold, size=size, color=color, italic=italic)
        if fmt:
            c.number_format = fmt
        if fill:
            c.fill = self.P("solid", fgColor=fill)
        if align or wrap:
            c.alignment = self.A(horizontal=align, vertical="top", wrap_text=wrap)
        if top:
            c.border = self.B(top=self.S(style="thin", color="000000"))
        return c

    def amount(self, col: int, value: Any, **kw):
        """A number, or a formula (its format is chosen once its value is known)."""
        c = self.cell(col, value if isinstance(value, str) else money(value), align="right", **kw)
        self.money_cells.append(c)
        return c

    def title(self, m: dict, heading: str, span: int):
        self.cell(1, m["company_name"] or "Company name not set (Settings)", bold=True, size=14)
        self.row += 1
        self.cell(1, f"{heading} · {m['title']}", bold=True, size=12, color=BRAND)
        self.row += 1
        self.cell(1, (f"GSTIN {m['company_gstin']} · " if m["company_gstin"] else "") + f"Generated {m['generated']}",
                  color=GREY)
        self.row += 1
        for col in range(1, span + 1):
            self.cell(col, m["status"] if col == 1 else None, bold=True,
                      fill=AMBER_SOFT if m["open"] else BRAND_SOFT, color=AMBER if m["open"] else BRAND)
        self.row += 2

    def header(self, labels: list[str], numeric_from: int = 2, freeze_col: str | None = "A"):
        for i, label in enumerate(labels, start=1):
            self.cell(i, label, bold=True, color="FFFFFF", fill=BRAND, wrap=True,
                      align="right" if i >= numeric_from else "left")
        self.ws.row_dimensions[self.row].height = 30 if any(len(x) > 24 for x in labels[1:]) else 17
        self.row += 1
        if freeze_col:
            self.ws.freeze_panes = f"{freeze_col}{self.row}"

    def note(self, value: str):
        self.cell(1, value, color=GREY, italic=True, size=9)
        self.row += 1


class _Rows:
    """The block of backing rows of one sheet; `rows["H"]` is that column's range, for formulas."""

    def __init__(self, sheet: str, first: int, last: int):
        self.sheet, self.first, self.last = sheet, first, max(first, last)

    def __getitem__(self, col: str) -> str:
        return f"{self.sheet}!${col}${self.first}:${col}${self.last}"


def _period(month: str) -> int:
    return int(month.replace("-", ""))


def _invoice_rows(s: _Sheet, m: dict) -> _Rows:
    s.title(m, "Invoices (backing rows)", 17)
    s.header(["Month", "Invoice no.", "Date", "Customer", "GSTIN", "Type", "Place of supply", "Taxable value", "CGST",
              "SGST", "IGST", "Invoice total", "Status", "Counted", "Unpaid", "Age (days)", "Remark"], 8, "C")
    first = s.row
    for inv in m["invoices"]:
        counted = inv.get("payment_status") in ISSUED
        color, r = None if counted else GREY, s.row
        gstin = gstin_of(inv)
        s.cell(1, _period(inv["_month"]), fmt=PERIOD_FORMAT, color=color, align="left")
        s.cell(2, text(inv.get("invoice_number")), color=color)
        s.cell(3, local_date(inv.get("invoice_date")), fmt=DATE_FORMAT, color=color, align="left")
        s.cell(4, text(inv.get("customer_name")), color=color, wrap=True)
        s.cell(5, gstin or "Unregistered", color=color if gstin else GREY)
        s.cell(6, "B2B" if gstin else "B2C", color=color)
        s.cell(7, text(place_of_supply(inv)), color=color, wrap=True)
        for col, key in ((8, "taxable_amount"), (9, "cgst"), (10, "sgst"), (11, "igst"), (12, "total_amount")):
            s.amount(col, inv.get(key), color=color)
        s.cell(13, text(inv.get("payment_status")), color=color, align="right")
        s.cell(14, "Yes" if counted else "No", color=color, align="right")
        s.amount(15, f'=IF(N{r}="Yes",IF(M{r}="Paid",0,L{r}),0)', color=color)
        s.cell(16, f'=IF(O{r}>0,{CASH}!$B$7-C{r},"")', fmt="0", color=color, align="right")
        s.cell(17, text(inv.get("cancel_reason")), color=GREY, align="right", wrap=True)
        s.row += 1
    rows = _Rows("Invoices", first, s.row - 1)
    if m["invoices"]:
        s.ws.auto_filter.ref = f"A{first - 1}:Q{s.row - 1}"
    else:
        s.row += 1  # an empty row for the formulas to read
    for col in range(1, 18):
        s.cell(col, f"Total counted, {m['title']}" if col == 1 else None, bold=True, top=True)
    for col in "HIJKLO":
        s.amount(ord(col) - 64, f"={_sumifs(rows, col, THIS)}", bold=True, top=True)
    return rows


def _item_rows(s: _Sheet, m: dict) -> _Rows:
    s.title(m, "Invoice items (backing rows)", 13)
    s.header(["Month", "Invoice no.", "Product on invoice", "Commodity", "HSN on invoice", "HSN for filing", "Unit",
              "Quantity", "Rate", "Taxable value", "GST", "Total", "Invoice date"], 8, "C")
    first = s.row
    for it in m["items"]:
        stored, filing = stored_hsn(it), filing_hsn(it)
        s.cell(1, _period(it["_month"]), fmt=PERIOD_FORMAT, align="left")
        s.cell(2, text(it["_number"]))
        s.cell(3, text(it.get("product_description")), wrap=True)
        s.cell(4, commodity_of(it.get("product_description")))
        s.cell(5, text(stored) or "Not set", color=AMBER if stored != filing or not stored else None)
        s.cell(6, text(filing) or "Not set")
        s.cell(7, text(derive_unit(it)))
        s.cell(8, num(it.get("quantity")), fmt=QTY_FORMAT)
        s.amount(9, it.get("rate"))
        s.amount(10, it.get("taxable_amount"))
        s.amount(11, add(it.get("cgst"), it.get("sgst"), it.get("igst")))
        s.amount(12, it.get("total_amount"))
        s.cell(13, it["_date"], fmt=DATE_FORMAT, align="right")
        s.row += 1
    if m["items"]:
        s.ws.auto_filter.ref = f"A{first - 1}:M{s.row - 1}"
    return _Rows("'Invoice Items'", first, s.row - 1)


def _expense_rows(s: _Sheet, m: dict) -> _Rows:
    s.title(m, "Expenses (backing rows)", 6)
    s.header(["Month", "Date", "Category", "P&L line", "Counted", "Amount"], 6)
    first = s.row
    for e in m["expenses"]:
        kind = js_string(e.get("type") or "").strip() or "Other"
        advance = kind == ADVANCE_TYPE
        color = GREY if advance else None
        s.cell(1, _period(e["_month"]), fmt=PERIOD_FORMAT, color=color, align="left")
        s.cell(2, local_date(e.get("date")), fmt=DATE_FORMAT, color=color, align="left")
        s.cell(3, text(EXPENSE_LABELS.get(kind, kind)), color=color)
        s.cell(4, NOT_A_COST if advance else LINE_OF_TYPE.get(kind, "Other costs"), color=color)
        s.cell(5, "No" if advance else "Yes", color=color)
        s.amount(6, e.get("amount"), color=color)
        s.row += 1
    rows = _Rows("Expenses", first, s.row - 1)
    if m["expenses"]:
        s.ws.auto_filter.ref = f"A{first - 1}:F{s.row - 1}"
    else:
        s.row += 1
    for col in range(1, 7):
        s.cell(col, f"Total counted, {m['title']}" if col == 1 else None, bold=True, top=True)
    s.amount(6, f"={_sumifs(rows, 'F', THIS)}", bold=True, top=True)
    return rows


# (month column, counted column, date column) of each backing sheet
_KEYS = {"Invoices": ("A", "N", "C"), "Expenses": ("A", "E", "B")}


def _tests(rows: _Rows, who: str, extra: tuple = (), counted: str = "Yes", same_days: bool = False) -> str:
    month, count, date = _KEYS[rows.sheet]
    parts = [rows[month], f"Summary!${who}${PERIOD_ROW}", rows[count], f'"{counted}"']
    if same_days and who == PREV:
        parts += [rows[date], f'"<="&Summary!${PREV}${UPTO_ROW}']
    for col, want in extra:
        parts += [rows[col], want if want.startswith("$") else f'"{want}"']
    return ",".join(parts)


def _sumifs(rows: _Rows, col: str, who: str, *extra, **kw) -> str:
    return f"SUMIFS({rows[col]},{_tests(rows, who, extra, **kw)})"


def _pnl(s: _Sheet, m: dict, inv: _Rows, items: _Rows, exp: _Rows) -> dict:
    """Returns the addresses the Summary needs."""
    from openpyxl.formatting.rule import CellIsRule
    from openpyxl.worksheet.datavalidation import DataValidation

    s.title(m, "P&L breakdown", 6)
    same = m["open"]
    s.header(["Revenue (excl. GST)", m["this_label"], m["prev_label"], "% of net sales", "Quantity sold",
              "Average price"], 2, None)
    first = s.row
    net_row = first + len(COMMODITIES) + 1

    def item_sum(col: str, commodity: str) -> str:
        return (f"SUMIFS({items[col]},{items['A']},Summary!${THIS}${PERIOD_ROW},{items['D']},\"{commodity}\")")

    def share(row: int):
        s.cell(4, f'=IFERROR(B{row}/B${net_row},"n/a")', fmt=PCT_FORMAT, align="right")

    prev_items = ",".join([items["A"], f"Summary!${PREV}${PERIOD_ROW}"])
    for commodity in COMMODITIES:
        r = s.row
        s.cell(1, f"{commodity} (HSN {HSN[commodity]})")
        s.amount(2, f"={item_sum('J', commodity)}")
        if same:
            s.amount(3, f'=SUMIFS({items["J"]},{prev_items},{items["D"]},"{commodity}",{items["M"]},"<="&Summary!$C${UPTO_ROW})')
        else:
            s.amount(3, f'=SUMIFS({items["J"]},{prev_items},{items["D"]},"{commodity}")')
        share(r)
        units = {derive_unit(i) for i in m["items"] if i["_month"] == m["month"]
                 and commodity_of(i.get("product_description")) == commodity}
        if len(units) == 1:
            unit = next(iter(units)).replace('"', "")
            s.cell(5, f"={item_sum('H', commodity)}", fmt=f'{QTY_FORMAT}" {unit}"', align="right")
            s.amount(6, f'=IFERROR(B{r}/E{r},"n/a")')
        else:
            s.cell(5, "Mixed units" if units else "None sold", color=GREY, align="right")
        s.row += 1
    r = s.row
    s.cell(1, "Other products, or invoices without item lines")
    for col, who in ((2, THIS), (3, PREV)):
        c = chr(64 + col)
        s.amount(col, f"={c}{net_row}-SUM({c}{first}:{c}{r - 1})")
    share(r)
    s.row += 1
    for col in range(1, 7):
        s.cell(col, "Net sales" if col == 1 else None, bold=True, top=True)
    s.amount(2, f"={_sumifs(inv, 'H', THIS)}", bold=True, top=True)
    s.amount(3, f"={_sumifs(inv, 'H', PREV, same_days=same)}", bold=True, top=True)
    s.row += 2

    def costs(heading: str, lines: dict, with_status: bool) -> tuple[int, int, int]:
        s.header([heading, m["this_label"], m["prev_label"], "% of net sales",
                  "Status" if with_status else "", "Type Nil if none" if with_status else ""], 2, None)
        top_row = s.row
        for line in lines:
            r = s.row
            s.cell(1, line)
            for col, who in ((2, THIS), (3, PREV)):
                s.amount(col, f"={_sumifs(exp, 'F', who, ('D', line), same_days=same)}")
            share(r)
            if with_status:
                s.cell(5, f'=IF(B{r}>0,"Entered",IF(F{r}="Nil","Confirmed nil","Not entered"))', align="right")
                s.cell(6, None, fill=INPUT, align="right")
            s.row += 1
        end = s.row - 1
        for col in range(1, 7):
            s.cell(col, f"Total {heading.lower()}" if col == 1 else None, bold=True, top=True)
        for col in "BC":
            s.amount(ord(col) - 64, f"=SUM({col}{top_row}:{col}{end})", bold=True, top=True)
        share(s.row)
        s.row += 2
        return top_row, end, s.row - 2

    d1, d2, direct = costs("Direct costs", DIRECT_LINES, True)
    _i1, _i2, indirect = costs("Indirect costs", INDIRECT_LINES, False)
    amber = {"font": s.F(name="Calibri", size=10, bold=True, color=AMBER), "fill": s.P(bgColor=AMBER_SOFT)}
    s.ws.conditional_formatting.add(f"E{d1}:E{d2}", CellIsRule(operator="equal", formula=['"Not entered"'], **amber))
    nil = DataValidation(type="list", formula1='"Nil"', allow_blank=True, showErrorMessage=True,
                         error="Type Nil, or leave the cell empty.")
    nil.add(f"F{d1}:F{d2}")
    s.ws.add_data_validation(nil)

    s.header(["Result", m["this_label"], m["prev_label"], "", "", ""], 2, None)
    spend = s.row
    s.cell(1, "Total operating expenses")
    for col in "BC":
        s.amount(ord(col) - 64, f"={col}{direct}+{col}{indirect}")
    s.row += 1
    s.cell(1, "Direct cost lines not entered")
    s.cell(2, f'=COUNTIFS(E{d1}:E{d2},"Not entered")', fmt="0", align="right")
    s.cell(3, f'=COUNTIFS(C{d1}:C{d2},0)', fmt="0", align="right")
    missing = s.row
    s.row += 1
    s.cell(1, "Net profit on recorded costs", bold=True)
    for col in "BC":
        s.amount(ord(col) - 64, f"={col}{net_row}-{col}{spend}", bold=True)
    profit = s.row
    s.row += 1
    s.cell(1, "Net margin", bold=True)
    for col in "BC":
        s.cell(ord(col) - 64, f'=IF({col}{missing}>0,"Incomplete",IFERROR({col}{profit}/{col}{net_row},"n/a"))',
               fmt=PCT_FORMAT, bold=True, align="right")
    s.ws.conditional_formatting.add(f"B{s.row}:C{s.row}",
                                    CellIsRule(operator="equal", formula=['"Incomplete"'], **amber))
    margin = s.row
    s.row += 2
    s.note("Record a missing cost in the ERP (Reports > Record an expense) and export again, or type Nil in the "
           "yellow cell if there was none.")
    s.note("Fuel and logistics expenses are in Power and fuel. Salary advances are not a cost.")
    return {"net": net_row, "direct": direct, "indirect": indirect, "spend": spend, "missing": missing,
            "profit": profit, "margin": margin}


AGES = (("0 to 30 days", 0, 30), ("31 to 60 days", 31, 60), ("61 to 90 days", 61, 90), ("Over 90 days", 91, None))


def _cash(s: _Sheet, m: dict, inv: _Rows, exp: _Rows) -> dict:
    s.title(m, "Cash and advances", 6)
    s.row = 7  # B7: the ageing date, used by the Invoices sheet
    s.cell(1, "Payment status and ageing as at", bold=True)
    s.cell(2, m["today"], fmt=DATE_FORMAT, align="right", bold=True)
    s.row += 2

    s.header(["Invoices of the month", "Invoices", "Amount", "% of billed"], 2, None)
    first, end = s.row, s.row + len(ISSUED)
    for status in ("Paid", "Pending", "Overdue"):
        s.cell(1, status)
        s.cell(2, f"=COUNTIFS({_tests(inv, THIS, (('M', status),))})", fmt="0", align="right")
        s.amount(3, f"={_sumifs(inv, 'L', THIS, ('M', status))}")
        s.cell(4, f'=IFERROR(C{s.row}/C${end},"n/a")', fmt=PCT_FORMAT, align="right")
        s.row += 1
    s.cell(1, "Gross billed", bold=True, top=True)
    s.cell(2, f"=SUM(B{first}:B{end - 1})", fmt="0", bold=True, top=True, align="right")
    s.amount(3, f"=SUM(C{first}:C{end - 1})", bold=True, top=True)
    s.cell(4, None, top=True)
    s.row += 2

    s.header(["Age of unpaid invoices", "This month", "Amount", "All months", "Amount"], 2, None)
    first = s.row
    for label, low, high in AGES:
        ages = f'{inv["O"]},">0",{inv["P"]},">={low}"' + (f',{inv["P"]},"<={high}"' if high is not None else "")
        month = f'{inv["A"]},Summary!${THIS}${PERIOD_ROW},'
        s.cell(1, label)
        s.cell(2, f"=COUNTIFS({month}{ages})", fmt="0", align="right")
        s.amount(3, f"=SUMIFS({inv['O']},{month}{ages})")
        s.cell(4, f"=COUNTIFS({ages})", fmt="0", align="right")
        s.amount(5, f"=SUMIFS({inv['O']},{ages})")
        s.row += 1
    s.cell(1, "Total unpaid", bold=True, top=True)
    for col, is_amount in (("B", False), ("C", True), ("D", False), ("E", True)):
        formula = f"=SUM({col}{first}:{col}{s.row - 1})"
        if is_amount:
            s.amount(ord(col) - 64, formula, bold=True, top=True)
        else:
            s.cell(ord(col) - 64, formula, fmt="0", bold=True, top=True, align="right")
    ageing = s.row
    s.row += 2

    # the ledger's place is known in advance: 6 rows of balances, 5 of exclusions and its header
    ledger_first = s.row + 12
    n = max(1, len(m["advances"]))
    adv = _Rows(CASH, ledger_first, ledger_first + n - 1)
    s.header(["Salary advances", "Amount"], 2, None)
    base = s.row
    start = f"Summary!$B${FROM_ROW}"
    for label, formula in (
            ("Unrecovered at the start of the month", f'=SUMIFS({adv["C"]},{adv["B"]},"<"&{start})-SUM({adv["D"]})'),
            ("Issued this month", f'=SUMIFS({adv["C"]},{adv["B"]},">="&{start})'),
            ("Recovered from salaries this month", f"=SUM({adv['E']})")):
        s.cell(1, label)
        s.amount(2, formula)
        s.row += 1
    s.cell(1, "Unrecovered at the end", bold=True, top=True)
    s.amount(2, f"=B{base}+B{base + 1}-B{base + 2}", bold=True, top=True)
    s.row += 2

    s.header(["Left out of sales and profit", "Records", "Amount"], 2, None)
    s.cell(1, "Cancelled invoices of the month")
    s.cell(2, f"=COUNTIFS({_tests(inv, THIS, (('M', 'Cancelled'),), 'No')})", fmt="0", align="right")
    s.amount(3, f"={_sumifs(inv, 'L', THIS, ('M', 'Cancelled'), counted='No')}")
    s.row += 1
    s.cell(1, "Draft invoices of the month (count from the ERP)")
    s.cell(2, m["drafts"]["count"], fmt="0", align="right")
    s.amount(3, m["drafts"]["total"])
    s.row += 1
    s.cell(1, "Salary advances paid out (Expenses sheet)")
    s.cell(2, f"=COUNTIFS({_tests(exp, THIS, (), 'No')})", fmt="0", align="right")
    paid_out = s.row
    s.amount(3, f"={_sumifs(exp, 'F', THIS, counted='No')}")
    s.row += 2

    s.header(["Advance ledger: worker", "Given on", "Advance", "Recovered earlier", "Recovered this month",
              "Unrecovered"], 2, None)
    assert s.row == ledger_first, (s.row, ledger_first)
    for a in m["advances"]:
        r = s.row
        s.cell(1, text(a.get("worker_name")))
        s.cell(2, local_date(a.get("advance_date")), fmt=DATE_FORMAT, align="right")
        s.amount(3, a.get("amount"))
        s.amount(4, a.get("recovered_before"))
        s.amount(5, a.get("recovered_month"))
        s.amount(6, f"=C{r}-D{r}-E{r}")
        s.row += 1
    if not m["advances"]:
        s.row += 1
        s.note("No salary advances were open in this month.")
    return {"opening": base, "issued": base + 1, "balance": base + 3, "ageing": ageing, "paid_out": paid_out}


def _summary(s: _Sheet, m: dict, inv: _Rows, items: _Rows, exp: _Rows, pnl: dict, cash: dict) -> None:
    from openpyxl.formatting.rule import CellIsRule

    same = m["open"]
    s.title(m, "Monthly profit and loss", 6 if same else 5)
    s.header(["", m["this_label"], m["prev_label"], "Change", "Change %"] + ([m["full_label"]] if same else []))
    assert s.row == PERIOD_ROW
    whos = [THIS, PREV] + ([FULL] if same else [])
    start, prev_start = (dt.date.fromisoformat(f"{x}-01") for x in (m["month"], m["prev"]))
    for label, values, fmt in (
            ("Month", (_period(m["month"]), _period(m["prev"]), _period(m["prev"])), PERIOD_FORMAT),
            ("Up to", (m["upto"], m["prev_upto"], start - dt.timedelta(days=1)), DATE_FORMAT),
            ("From", (start, prev_start, prev_start), DATE_FORMAT)):
        s.cell(1, label, color=GREY)
        for who, value in zip(whos, values):
            s.cell(ord(who) - 64, value, fmt=fmt, align="right", color=GREY)
        s.row += 1

    at: dict[str, int] = {}

    def line(key: str, label: str, formula, *, kind: str = "amount", bold=False, top=False, full=True):
        r = at[key] = s.row
        for col in range(1, 7 if same else 6):
            s.cell(col, label if col == 1 else None, bold=bold, top=top)
        kw = {"bold": bold, "top": top}
        for who in whos:
            if who == FULL and not full:
                continue
            col, value = ord(who) - 64, f"={formula(who)}"
            if kind == "amount":
                s.amount(col, value, **kw)
            else:
                s.cell(col, value, fmt=PCT_FORMAT if kind == "pct" else "0", align="right", **kw)
        if kind == "pct":
            s.cell(4, f'=IFERROR((B{r}-C{r})*100,"n/a")', fmt='+0.00" pts";-0.00" pts"', align="right", **kw)
        else:
            if kind == "amount":
                s.amount(4, f"=B{r}-C{r}", **kw)
            else:
                s.cell(4, f"=B{r}-C{r}", fmt="0", align="right", **kw)
            s.cell(5, f'=IFERROR((B{r}-C{r})/ABS(C{r}),"n/a")', fmt='+0.0%;-0.0%;0.0%', align="right", **kw)
        s.row += 1

    def sales(col: str, *extra):
        return lambda who: _sumifs(inv, col, who, *extra, same_days=same)

    def costs(lines: dict, row: str):
        """This month and the comparison are on the P&L sheet; the full previous month is added up here."""
        return lambda who: (f"{PNL}!{who}{pnl[row]}" if who != FULL
                            else "+".join(_sumifs(exp, "F", FULL, ("D", x)) for x in lines))

    line("count", "Invoices issued", lambda who: f"COUNTIFS({_tests(inv, who, same_days=same)})", kind="count")
    line("net", "Net sales (excl. GST)", sales("H"), bold=True)
    line("cgst", "CGST", sales("I"))
    line("sgst", "SGST", sales("J"))
    line("igst", "IGST", sales("K"))
    line("gross", "Gross billed (incl. GST)", sales("L"), top=True)
    line("collected", "Collected (Paid invoices)", sales("L", ("M", "Paid")))
    line("receivables", "Receivables (Pending and Overdue)", sales("O"))
    line("direct", "Direct costs", costs(DIRECT_LINES, "direct"), top=True)
    line("indirect", "Indirect costs", costs(INDIRECT_LINES, "indirect"))
    line("spend", "Operating expenses", lambda who: f"{who}{at['direct']}+{who}{at['indirect']}", bold=True)
    line("profit", "Net profit on recorded costs", lambda who: f"{who}{at['net']}-{who}{at['spend']}", bold=True,
         top=True)
    line("margin", "Net margin", lambda who: f"{PNL}!{who}{pnl['margin']}", kind="pct", bold=True, full=False)
    s.cell(1, "Direct cost lines not entered")
    for col in "BC":
        s.cell(ord(col) - 64, f"={PNL}!{col}{pnl['missing']}", fmt="0", align="right")
    s.row += 1
    line("advances", "Unrecovered salary advances (balance)",
         lambda who: f"{CASH}!$B${cash['balance'] if who == THIS else cash['opening']}", top=True)
    s.ws.conditional_formatting.add(f"B{at['margin']}:C{at['margin']}", CellIsRule(
        operator="equal", formula=['"Incomplete"'], font=s.F(color=AMBER, bold=True), fill=s.P(bgColor=AMBER_SOFT)))
    s.row += 1

    s.header(["Reconciliation", "This workbook", "ERP / source", "Difference", "Result"], 2, None)
    fin, first = m["fin"], s.row
    for label, mine, erp in (
            ("Net sales", f"=B{at['net']}", fin["revenue"]),
            ("GST", f"=B{at['cgst']}+B{at['sgst']}+B{at['igst']}", fin["gstOutput"]),
            ("Gross billed", f"=B{at['gross']}", fin["grossBilled"]),
            ("Collected", f"=B{at['collected']}", fin["collected"]),
            ("Receivables", f"=B{at['receivables']}", fin["receivables"]),
            ("Operating expenses", f"=B{at['spend']}", fin["totalExpenses"]),
            ("Net profit", f"=B{at['profit']}", fin["netProfit"]),
            ("Net sales + GST = gross billed", f"=B{first}+B{first + 1}", f"=B{first + 2}"),
            ("Item lines = net sales", f"=SUMIFS({items['J']},{items['A']},Summary!$B${PERIOD_ROW})", f"=B{first}"),
            ("Advances issued = paid out in Expenses", f"={CASH}!B{cash['issued']}", f"={CASH}!C{cash['paid_out']}")):
        r = s.row
        s.cell(1, label)
        s.amount(2, mine)
        s.amount(3, erp)
        s.amount(4, f"=ROUND(B{r}-C{r},2)")
        s.cell(5, f'=IF(ABS(D{r})<0.01,"OK","CHECK")', align="right", bold=True, color=BRAND)
        s.row += 1
    s.ws.conditional_formatting.add(f"E{first}:E{s.row - 1}", CellIsRule(
        operator="equal", formula=['"CHECK"'], font=s.F(color="FFFFFF", bold=True), fill=s.P(bgColor=RED)))
    s.row += 1
    s.note("Drafts, cancelled invoices and salary advances are not counted. Payment status is as at the generated time.")
    s.note("Net margin stays Incomplete until every direct cost is recorded or confirmed nil (P&L Breakdown).")


def build_model(month: str, fin: dict, detail: dict, now: dt.datetime) -> dict:
    today, prev = now.date(), previous_month(month)
    is_open = is_mtd(month, today)
    last = {x: dt.date.fromisoformat(month_range(x)["end"]) - dt.timedelta(days=1) for x in (month, prev)}
    upto = today if is_open else last[month]
    prev_upto = min(last[prev], last[prev].replace(day=min(today.day, last[prev].day))) if is_open else last[prev]
    before = detail.get("previous") or {}

    def tagged(rows: Iterable[dict] | None, tag: str) -> list[dict]:
        return [{**r, "_month": tag} for r in rows or []]

    def by_date(key: str):
        return lambda r: (local_date(r.get(key)) or dt.date.min, js_string(r.get("invoice_number") or r.get("id") or ""))

    both = [sorted(tagged(rows, tag), key=by_date("invoice_date")) for tag, rows in
            ((month, detail.get("invoices")), (prev, before.get("invoices")))]
    others = [{**i, "_month": (local_date(i.get("invoice_date")) or dt.date(1900, 1, 1)).isoformat()[:7]}
              for i in detail.get("open_invoices") or []]
    by_id = {i.get("id"): i for rows in both for i in rows if i.get("payment_status") in ISSUED}
    items = [{**it, "_month": by_id[it["invoice_id"]]["_month"],
              "_number": by_id[it["invoice_id"]].get("invoice_number"),
              "_date": local_date(by_id[it["invoice_id"]].get("invoice_date"))}
             for it in [*(detail.get("items") or []), *(before.get("items") or [])] if it.get("invoice_id") in by_id]
    expenses = [e for tag, rows in ((month, detail.get("expenses")), (prev, before.get("expenses")))
                for e in sorted(tagged(rows, tag), key=by_date("date"))]
    company = detail.get("company") or {}
    this_name, prev_name = month_title(month), month_title(prev)
    if is_open:
        status = f"MONTH-TO-DATE (MTD): 01 to {fmt_date(upto)}. The month is not closed; figures will change."
    elif month > today.isoformat()[:7]:
        status = "FUTURE MONTH: not started yet."
    else:
        status = f"CLOSED MONTH: 01 to {fmt_date(upto)}."
    return {
        "month": month, "prev": prev, "today": today, "open": is_open, "upto": upto, "prev_upto": prev_upto,
        "fin": fin, "status": status, "title": f"{this_name}{' (MTD)' if is_open else ''}",
        "this_label": f"{this_name}{' MTD' if is_open else ''}",
        "prev_label": f"{prev_name}{f' (1 to {prev_upto.day})' if is_open else ''}",
        "full_label": f"{prev_name} (full month)", "generated": now.strftime("%d-%m-%Y %H:%M"),
        "invoices": both[0] + both[1] + sorted(others, key=by_date("invoice_date")), "items": items,
        "expenses": expenses, "advances": detail.get("advances") or [],
        "drafts": detail.get("drafts") or {"count": 0, "total": 0},
        "company_name": text(company.get("COMPANY_NAME")), "company_gstin": text(company.get("COMPANY_GST")),
    }


def monthly_profit_workbook(month: str, fin: dict, detail: dict, *, now: dt.datetime | None = None) -> bytes:
    """The .xlsx file. `detail`: the month's {invoices, items, expenses, company} and, for the comparison,
    ageing and advances, {previous, open_invoices, advances, drafts} (routers/reports.py monthly_detail)."""
    from openpyxl import Workbook

    now = (now or dt.datetime.now(dt.timezone.utc)).astimezone(ZoneInfo(TIME_ZONE))
    m = build_model(month, fin, detail, now)
    wb = Workbook()
    amounts: list = []
    wb.active.title = "Summary"
    summary = _Sheet(wb.active, [42, 20, 20, 19, 12, 20], amounts)
    pnl_sheet = _Sheet(wb.create_sheet("P&L Breakdown"), [46, 20, 20, 15, 18, 18], amounts)
    cash_sheet = _Sheet(wb.create_sheet("Cash & Advances"), [46, 16, 18, 18, 20, 18], amounts)
    inv = _invoice_rows(_Sheet(wb.create_sheet("Invoices"),
                               [9, 17, 12, 30, 18, 7, 20, 16, 14, 14, 14, 16, 10, 9, 16, 9, 26], amounts), m)
    items = _item_rows(_Sheet(wb.create_sheet("Invoice Items"), [9, 17, 34, 15, 14, 13, 8, 13, 12, 16, 14, 16, 12],
                              amounts), m)
    exp = _expense_rows(_Sheet(wb.create_sheet("Expenses"), [9, 12, 28, 24, 10, 18], amounts), m)
    pnl = _pnl(pnl_sheet, m, inv, items, exp)
    cash = _cash(cash_sheet, m, inv, exp)
    _summary(summary, m, inv, items, exp, pnl, cash)

    for s in (summary, pnl_sheet, cash_sheet):
        s.ws.page_setup.fitToHeight = 1
    values = formula_values(wb)
    for c in amounts:
        shown = values.get((c.parent.title, c.coordinate), c.value)
        c.number_format = inr_format(shown if isinstance(shown, (int, float)) else 0)
    wb.properties.title = f"Monthly profit {m['title']}"
    wb.properties.creator = m["company_name"] or "Pyrolysis ERP"
    return save_with_values(wb, values)
