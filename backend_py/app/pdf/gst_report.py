"""GST sales register PDF for GET /api/reports/gst-sales/export/pdf (rewritten December 2026).

Replaces the port of the old Express/pdfkit report, whose rows overlapped,
printed dates as "Thu Dec 17 2026 00:00:00 GMT+0000 (Coordinated Universal
Time)", showed "₹" as "¹" and invented the company details. This one is laid
out for the accountant's GSTR-1 / GSTR-3B work:

  header    company name, address and GSTIN (COMPANY_* settings; nothing is
            invented when one is missing), period, generated time
  summary   issued invoices (B2B / B2C), taxable value, CGST, SGST, IGST,
            total GST, invoice value; cancelled invoices counted apart
  register  one row per invoice: S.No., invoice no., date, customer, GSTIN
            (or "Unregistered"), place of supply, taxable, CGST, SGST, IGST,
            total, status; long text wraps inside its cell; a totals row.
            Cancelled invoices are listed in grey and left out of every total
  rate-wise summary   taxable value and tax per GST rate
  HSN-wise summary    HSN, description, unit, quantity, taxable value and tax
                      (GSTR-1 table 12), from the invoice items
  footer    "Page x of y" on every page

Landscape A4, Roboto (embedded, has the ₹ glyph), reportlab platypus tables
that repeat their header row on every page. Amounts in Indian grouping.
"""

from __future__ import annotations

import datetime as dt
import io
from typing import Any
from zoneinfo import ZoneInfo

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from xml.sax.saxutils import escape

from ..dates import TIME_ZONE
from ..jsonutil import js_string, js_truthy
from ..reports_export import (ISSUED, add, derive_unit, fmt_date, gst_rate, gstin_of, local_date, money,
                              num, place_of_supply, total)
from .engine import roboto
from .invoice import fmt_amount

PAGE = landscape(A4)            # 841.89 x 595.28 pt
MARGIN = 28
WIDTH = PAGE[0] - 2 * MARGIN    # 785.89 pt

INK = colors.HexColor("#1B2430")
MUTED = colors.HexColor("#5B6470")
GREY = colors.HexColor("#9AA1AB")
BRAND = colors.HexColor("#1F5135")
BAND = colors.HexColor("#E3F1E8")
RULE = colors.HexColor("#C9CED6")
ZEBRA = colors.HexColor("#F6F8F7")

REGULAR = roboto(False, False).name
BOLD = roboto(True, False).name


def _style(name: str, size: float = 8, *, bold=False, color=INK, align=TA_LEFT, leading=None) -> ParagraphStyle:
    return ParagraphStyle(name, fontName=BOLD if bold else REGULAR, fontSize=size, leading=leading or size * 1.25,
                          textColor=color, alignment=align)


CELL = _style("cell")
CELL_R = _style("cell_r", align=TA_RIGHT)
CELL_GREY = _style("cell_grey", color=GREY)
CELL_GREY_R = _style("cell_grey_r", color=GREY, align=TA_RIGHT)
HEAD = _style("head", 7.5, bold=True, color=colors.white)
HEAD_R = _style("head_r", 7.5, bold=True, color=colors.white, align=TA_RIGHT)
TOTAL = _style("total", bold=True)
TOTAL_R = _style("total_r", bold=True, align=TA_RIGHT)
H2 = _style("h2", 10.5, bold=True, color=BRAND, leading=14)
NOTE = _style("note", 7.5, color=MUTED, leading=10)


def _p(value: Any, style: ParagraphStyle = CELL) -> Paragraph:
    return Paragraph(escape(js_string(value)) if value not in (None, "") else "", style)


def _amt(value: Any, style: ParagraphStyle = CELL_R) -> Paragraph:
    return Paragraph(fmt_amount(money(value)), style)


def _company_lines(company: dict) -> tuple[str, list[str]]:
    name = js_string(company.get("COMPANY_NAME") or "").strip()
    address = [ln.strip() for ln in js_string(company.get("COMPANY_ADDRESS") or "").splitlines() if ln.strip()]
    gstin = js_string(company.get("COMPANY_GST") or "").strip()
    lines = address + ([f"GSTIN: {gstin}"] if gstin else [])
    return name, lines


class _NumberedCanvas(rl_canvas.Canvas):
    """Draws 'Page x of y' once the page count is known."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._pages: list[dict] = []

    def showPage(self):  # noqa: N802 (reportlab API)
        self._pages.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        count = len(self._pages)
        for state in self._pages:
            self.__dict__.update(state)
            self.setFont(REGULAR, 7.5)
            self.setFillColor(MUTED)
            self.drawRightString(PAGE[0] - MARGIN, 16, f"Page {self._pageNumber} of {count}")
            super().showPage()
        super().save()


def _decorate(company_name: str, period: str, generated: str):
    def draw(c: rl_canvas.Canvas, doc) -> None:
        c.saveState()
        if doc.page > 1:  # running header after the first page
            c.setFont(BOLD, 8.5)
            c.setFillColor(INK)
            c.drawString(MARGIN, PAGE[1] - 20, company_name or "GST sales register")
            c.setFont(REGULAR, 8)
            c.setFillColor(MUTED)
            c.drawRightString(PAGE[0] - MARGIN, PAGE[1] - 20, f"GST sales register · {period}")
        c.setStrokeColor(RULE)
        c.setLineWidth(0.5)
        c.line(MARGIN, 26, PAGE[0] - MARGIN, 26)
        c.setFont(REGULAR, 7.5)
        c.setFillColor(MUTED)
        c.drawString(MARGIN, 16, f"Generated {generated} · Draft invoices are not included; cancelled invoices are "
                                 "listed but not counted in any total.")
        c.restoreState()
    return draw


def _header(company: dict, period: str, generated: str) -> Table:
    name, lines = _company_lines(company)
    left = [Paragraph(escape(name) if name else "Company name not set (Settings → company details)",
                      _style("co", 15, bold=True, color=INK if name else GREY, leading=18))]
    left += [Paragraph(escape(ln), _style("addr", 8.5, color=MUTED, leading=11)) for ln in lines]
    right = [Paragraph("GST Sales Register", _style("t", 16, bold=True, color=BRAND, align=TA_RIGHT, leading=19)),
             Paragraph(f"Period: {escape(period)}", _style("pr", 9, align=TA_RIGHT, leading=12)),
             Paragraph(f"Generated: {escape(generated)}", _style("gen", 8, color=MUTED, align=TA_RIGHT, leading=11))]
    t = Table([[left, right]], colWidths=[WIDTH * 0.6, WIDTH * 0.4])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                           ("RIGHTPADDING", (0, 0), (-1, -1), 0), ("LINEBELOW", (0, 0), (-1, 0), 1, BRAND),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))
    return t


def _summary(issued: list[dict], cancelled: list[dict]) -> Table:
    b2b = [i for i in issued if gstin_of(i)]
    b2c = [i for i in issued if not gstin_of(i)]
    gst_total = add(total(issued, "cgst"), total(issued, "sgst"), total(issued, "igst"))
    tiles = [
        ("Invoices issued", f"{len(issued)}", f"B2B {len(b2b)} · B2C {len(b2c)}"),
        ("Taxable value", f"₹ {fmt_amount(total(issued, 'taxable_amount'))}",
         f"B2B ₹ {fmt_amount(total(b2b, 'taxable_amount'))}"),
        ("CGST", f"₹ {fmt_amount(total(issued, 'cgst'))}", "Within Madhya Pradesh"),
        ("SGST", f"₹ {fmt_amount(total(issued, 'sgst'))}", "Within Madhya Pradesh"),
        ("IGST", f"₹ {fmt_amount(total(issued, 'igst'))}", "Other states"),
        ("Total GST", f"₹ {fmt_amount(gst_total)}", "Payable in GSTR-3B"),
        ("Invoice value", f"₹ {fmt_amount(total(issued, 'total_amount'))}",
         f"Cancelled: {len(cancelled)} (₹ {fmt_amount(total(cancelled, 'total_amount'))})"),
    ]
    label = _style("tl", 7.5, color=MUTED, leading=9)
    value = _style("tv", 11, bold=True, leading=14)
    sub = _style("ts", 7, color=MUTED, leading=9)
    cells = [[Paragraph(escape(a), label), Paragraph(escape(b), value), Paragraph(escape(c), sub)]
             for a, b, c in tiles]
    t = Table([cells], colWidths=[WIDTH / len(tiles)] * len(tiles))
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), BAND), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("LINEAFTER", (0, 0), (-2, -1), 0.5, colors.white),
                           ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    return t


# S.No. | Invoice | Date | Customer | GSTIN | Place of supply | Taxable | CGST | SGST | IGST | Total | Status
REGISTER_WIDTHS = [30, 78, 52, 110, 86, 90, 64, 54, 54, 56, 66, 0]
REGISTER_WIDTHS[-1] = WIDTH - sum(REGISTER_WIDTHS)


def _table_style(rows: int, header_rows: int = 1, total_row: bool = True) -> TableStyle:
    cmds: list = [
        ("BACKGROUND", (0, 0), (-1, header_rows - 1), BRAND),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("LEFTPADDING", (0, 0), (-1, -1), 3), ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("LINEBELOW", (0, header_rows), (-1, -1), 0.25, RULE),
    ]
    for r in range(header_rows, rows - (1 if total_row else 0)):
        if (r - header_rows) % 2 == 1:
            cmds.append(("BACKGROUND", (0, r), (-1, r), ZEBRA))
    if total_row:
        cmds += [("LINEABOVE", (0, -1), (-1, -1), 1, INK), ("BACKGROUND", (0, -1), (-1, -1), BAND)]
    return TableStyle(cmds)


def _register(issued: list[dict], cancelled: list[dict]) -> Table:
    head = ["S.No.", "Invoice No.", "Date", "Customer", "GSTIN / UIN", "Place of supply", "Taxable (₹)", "CGST (₹)",
            "SGST (₹)", "IGST (₹)", "Total (₹)", "Status"]
    rows: list[list] = [[_p(h, HEAD_R if 6 <= i <= 10 else HEAD) for i, h in enumerate(head)]]

    def line(n: int, inv: dict, grey: bool) -> list:
        st, st_r = (CELL_GREY, CELL_GREY_R) if grey else (CELL, CELL_R)
        gstin = gstin_of(inv)
        return [_p(n, st), _p(inv.get("invoice_number"), st), _p(fmt_date(inv.get("invoice_date")), st),
                _p(inv.get("customer_name"), st), _p(gstin or "Unregistered", st if gstin else CELL_GREY),
                _p(place_of_supply(inv), st), _amt(inv.get("taxable_amount"), st_r), _amt(inv.get("cgst"), st_r),
                _amt(inv.get("sgst"), st_r), _amt(inv.get("igst"), st_r), _amt(inv.get("total_amount"), st_r),
                _p(inv.get("payment_status"), st)]

    for n, inv in enumerate(issued, start=1):
        rows.append(line(n, inv, False))
    grey_from = len(rows)
    for n, inv in enumerate(cancelled, start=len(issued) + 1):
        rows.append(line(n, inv, True))
    rows.append([_p("", TOTAL), _p(f"Total ({len(issued)} invoices)", TOTAL), "", "", "", "",
                 _amt(total(issued, "taxable_amount"), TOTAL_R), _amt(total(issued, "cgst"), TOTAL_R),
                 _amt(total(issued, "sgst"), TOTAL_R), _amt(total(issued, "igst"), TOTAL_R),
                 _amt(total(issued, "total_amount"), TOTAL_R), ""])
    t = Table(rows, colWidths=REGISTER_WIDTHS, repeatRows=1)
    style = _table_style(len(rows))
    style.add("SPAN", (1, -1), (5, -1))
    if cancelled:
        style.add("LINEABOVE", (0, grey_from), (-1, grey_from), 0.75, GREY)
    t.setStyle(style)
    return t


def _rate_summary(issued: list[dict], items_by_invoice: dict[Any, list[dict]]) -> Table:
    groups: dict[float, dict] = {}

    def put(rate: float | None, taxable: Any, cgst: Any, sgst: Any, igst: Any) -> None:
        g = groups.setdefault(rate if rate is not None else -1.0,
                              {"taxable": 0.0, "cgst": 0.0, "sgst": 0.0, "igst": 0.0})
        g["taxable"], g["cgst"] = add(g["taxable"], taxable), add(g["cgst"], cgst)
        g["sgst"], g["igst"] = add(g["sgst"], sgst), add(g["igst"], igst)

    for inv in issued:
        lines = items_by_invoice.get(inv.get("id")) or []
        if lines:
            for it in lines:
                tax = add(it.get("cgst"), it.get("sgst"), it.get("igst"))
                put(gst_rate(money(it.get("taxable_amount")), tax), it.get("taxable_amount"), it.get("cgst"),
                    it.get("sgst"), it.get("igst"))
        else:
            tax = add(inv.get("cgst"), inv.get("sgst"), inv.get("igst"))
            put(gst_rate(money(inv.get("taxable_amount")), tax), inv.get("taxable_amount"), inv.get("cgst"),
                inv.get("sgst"), inv.get("igst"))
    head = ["GST rate", "Taxable value (₹)", "CGST (₹)", "SGST (₹)", "IGST (₹)", "Total GST (₹)"]
    rows: list[list] = [[_p(h, HEAD if i == 0 else HEAD_R) for i, h in enumerate(head)]]
    for rate in sorted(groups):
        g = groups[rate]
        label = "Not known" if rate < 0 else f"{rate:g}%"
        rows.append([_p(label), _amt(g["taxable"]), _amt(g["cgst"]), _amt(g["sgst"]), _amt(g["igst"]),
                     _amt(add(g["cgst"], g["sgst"], g["igst"]))])
    rows.append([_p("Total", TOTAL), _amt(sum_key(groups, "taxable"), TOTAL_R), _amt(sum_key(groups, "cgst"), TOTAL_R),
                 _amt(sum_key(groups, "sgst"), TOTAL_R), _amt(sum_key(groups, "igst"), TOTAL_R),
                 _amt(add(sum_key(groups, "cgst"), sum_key(groups, "sgst"), sum_key(groups, "igst")), TOTAL_R)])
    t = Table(rows, colWidths=[80, 110, 95, 95, 95, 105], repeatRows=1, hAlign="LEFT")
    t.setStyle(_table_style(len(rows)))
    return t


def sum_key(groups: dict, key: str) -> float:
    return total(groups.values(), key)


def _hsn_summary(items: list[dict]) -> Table | None:
    groups: dict[tuple, dict] = {}
    for it in items:
        hsn = js_string(it.get("hsn_code") or "").strip()
        unit = derive_unit(it)
        g = groups.setdefault((hsn, unit), {"desc": js_string(it.get("product_description") or "").strip(),
                                            "qty": 0.0, "taxable": 0.0, "cgst": 0.0, "sgst": 0.0, "igst": 0.0})
        g["qty"] = round(g["qty"] + num(it.get("quantity")), 4)
        for k, src in (("taxable", "taxable_amount"), ("cgst", "cgst"), ("sgst", "sgst"), ("igst", "igst")):
            g[k] = add(g[k], it.get(src))
    if not groups:
        return None
    head = ["HSN", "Description", "Unit", "Quantity", "Taxable value (₹)", "CGST (₹)", "SGST (₹)", "IGST (₹)",
            "Total GST (₹)"]
    rows: list[list] = [[_p(h, HEAD_R if i >= 3 else HEAD) for i, h in enumerate(head)]]
    for (hsn, unit), g in sorted(groups.items(), key=lambda kv: (kv[0][0] == "", kv[0])):
        rows.append([_p(hsn or "Not set", CELL if hsn else CELL_GREY), _p(g["desc"]), _p(unit),
                     _p(f"{g['qty']:,.2f}".rstrip("0").rstrip("."), CELL_R), _amt(g["taxable"]), _amt(g["cgst"]),
                     _amt(g["sgst"]), _amt(g["igst"]), _amt(add(g["cgst"], g["sgst"], g["igst"]))])
    vals = list(groups.values())
    rows.append([_p("Total", TOTAL), "", "", "", _amt(total(vals, "taxable"), TOTAL_R),
                 _amt(total(vals, "cgst"), TOTAL_R), _amt(total(vals, "sgst"), TOTAL_R),
                 _amt(total(vals, "igst"), TOTAL_R),
                 _amt(add(total(vals, "cgst"), total(vals, "sgst"), total(vals, "igst")), TOTAL_R)])
    t = Table(rows, colWidths=[64, 170, 46, 70, 100, 80, 80, 80, 90], repeatRows=1, hAlign="LEFT")
    style = _table_style(len(rows))
    style.add("SPAN", (0, -1), (3, -1))
    t.setStyle(style)
    return t


def gst_sales_pdf(report: list[dict], company: dict, date_from: str, date_to: str,
                  items: list[dict] | None = None, *, now: dt.datetime | None = None) -> bytes:
    """The register for `report` (rows of routers/reports.sales_gst_summary; drafts already left out).
    `items`: the invoice_items of those invoices (each with invoice_id) for the rate and HSN summaries."""
    now = (now or dt.datetime.now(dt.timezone.utc)).astimezone(ZoneInfo(TIME_ZONE))
    generated = now.strftime("%d-%m-%Y %H:%M")
    period = f"{fmt_date(date_from) or date_from} to {fmt_date(date_to) or date_to}"
    rows = [r for r in report or [] if r.get("payment_status") != "Draft"]
    key = lambda r: (local_date(r.get("invoice_date")) or dt.date.min, js_string(r.get("invoice_number")))  # noqa: E731
    issued = sorted((r for r in rows if r.get("payment_status") in ISSUED), key=key)
    cancelled = sorted((r for r in rows if r.get("payment_status") not in ISSUED), key=key)
    issued_ids = {r.get("id") for r in issued}
    items_by_invoice: dict[Any, list[dict]] = {}
    for it in items or []:
        if it.get("invoice_id") in issued_ids:
            items_by_invoice.setdefault(it.get("invoice_id"), []).append(it)
    issued_items = [it for lines in items_by_invoice.values() for it in lines]

    name, _ = _company_lines(company)
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=PAGE, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=MARGIN + 6,
                            bottomMargin=MARGIN + 8, title=f"GST sales register {period}", author=name or "")
    story: list = [_header(company, period, generated), Spacer(1, 8), _summary(issued, cancelled), Spacer(1, 12)]
    if rows:
        story += [Paragraph("Invoice register", H2), Spacer(1, 4), _register(issued, cancelled)]
    else:
        story.append(Paragraph("No invoices were issued in this period.", _style("empty", 10, color=MUTED)))
    if issued:
        story += [Spacer(1, 14), KeepTogether([Paragraph("Rate-wise summary", H2), Spacer(1, 4),
                                               _rate_summary(issued, items_by_invoice)])]
        hsn = _hsn_summary(issued_items)
        if hsn is not None:
            story += [Spacer(1, 14), Paragraph("HSN-wise summary of outward supplies (GSTR-1, table 12)", H2),
                      Spacer(1, 4), hsn]
            missing = sum(1 for inv in issued if not items_by_invoice.get(inv.get("id")))
            if missing:
                story.append(Paragraph(f"{missing} invoice(s) have no item lines and are not in the HSN summary.",
                                       NOTE))
    story += [Spacer(1, 10), Paragraph("Figures are taken from the ERP's issued invoices. Check them against the "
                                       "GST portal before filing. This is a computer-generated report and needs "
                                       "no signature.", NOTE)]
    decorate = _decorate(name, period, generated)
    doc.build(story, onFirstPage=decorate, onLaterPages=decorate, canvasmaker=_NumberedCanvas)
    return buf.getvalue()
