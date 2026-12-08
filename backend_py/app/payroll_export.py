"""Payroll exports for one month: PDF (reportlab, Roboto from app/fonts) and Excel (.xlsx, openpyxl).

Both take the sheet built by app/payroll.payroll_sheet and its totals, so
they show exactly what the Payroll review shows: each worker's fixed salary,
the advance deductions decided for the month, net pay and approval state,
followed by the advance items (deducted, deferred or still pending).
"""

from __future__ import annotations

import io
from typing import Any
from xml.sax.saxutils import escape

from .jsonutil import js_number
from .pdf.engine import roboto
from .validation import spreadsheet_text as _x


def _p(v: Any) -> str:
    """Text for a reportlab Paragraph, which parses markup: & < > are escaped."""
    return escape(str(v))

ACTION_LABEL = {"deducted": "Deducted", "deferred": "Deferred", None: "Pending review"}


def _money(v: Any) -> str:
    n = js_number(v)
    return f"₹ {n:,.2f}" if n == n else "—"  # noqa: PLR0124 (NaN check)


def _status(row: dict) -> str:
    if row["approved"]:
        return "Approved"
    return f"{row['pending_count']} pending" if row["pending_count"] else "Ready to approve"


def _num(v: Any) -> float | int:
    n = float(js_number(v))
    return int(n) if n.is_integer() else n


def payroll_workbook(month: str, sheet: list[dict], totals: dict) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    ws = wb.active
    ws.title = "Payroll"
    bold = Font(bold=True)
    ws.append([f"Payroll {month}"])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append([])
    head = ["Worker", "Designation", "Monthly salary", "Advance deduction", "Net pay", "Status"]
    ws.append(head)
    for c in ws[3]:
        c.font = bold
    for r in sheet:
        ws.append([_x(r["worker"]["name"]), _x(r["worker"].get("designation") or ""), _num(r["gross_salary"]),
                   _num(r["advance_deduction"]), _num(r["net_pay"]), _status(r)])
    ws.append(["Total", "", _num(totals["gross_salary"]), _num(totals["advance_deduction"]),
               _num(totals["net_pay"]), f"{totals['approved']} of {totals['workers']} approved"])
    for c in ws[ws.max_row]:
        c.font = bold
    for row in ws.iter_rows(min_row=4, min_col=3, max_col=5):
        for c in row:
            c.number_format = "#,##0.00"
    for col, width in zip("ABCDEF", (28, 20, 16, 18, 16, 22)):
        ws.column_dimensions[col].width = width

    items = wb.create_sheet("Advances")
    items.append(["Worker", "Advance date", "Note", "Advance", "Balance before", "Installment due", "Action",
                  "Deducted", "Balance after"])
    for c in items[1]:
        c.font = bold
    for r in sheet:
        for i in r["items"]:
            items.append([_x(r["worker"]["name"]), i.get("advance_date"), _x(i.get("note") or ""), _num(i["amount"]),
                          _num(i["remaining_before"]), _num(i.get("installment_due") or 0),
                          ACTION_LABEL.get(i.get("action"), i.get("action")),
                          _num(i.get("action_amount") or 0), _num(i["remaining"])])
    for row in items.iter_rows(min_row=2, min_col=4, max_col=9):
        for c in row:
            if c.column != 7:
                c.number_format = "#,##0.00"
    for col, width in zip("ABCDEFGHI", (28, 14, 30, 14, 16, 16, 16, 14, 14)):
        items.column_dimensions[col].width = width
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def payroll_pdf(month: str, sheet: list[dict], totals: dict) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    regular, medium = roboto(False, False).name, roboto(True, False).name
    title = ParagraphStyle("t", fontName=medium, fontSize=16, leading=20)
    sub = ParagraphStyle("s", fontName=regular, fontSize=9, leading=12, textColor=colors.HexColor("#555555"))
    h2 = ParagraphStyle("h", fontName=medium, fontSize=12, leading=16, spaceBefore=8)
    cell = ParagraphStyle("c", fontName=regular, fontSize=8.5, leading=10.5)

    def table(rows: list[list], widths: list[float], numeric_from: int, total_row: bool) -> Table:
        t = Table(rows, colWidths=widths, repeatRows=1, hAlign="LEFT")
        style = [
            ("FONTNAME", (0, 0), (-1, -1), regular),
            ("FONTNAME", (0, 0), (-1, 0), medium),
            ("FONTSIZE", (0, 0), (-1, -1), 8.5),
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1f2a44")),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("ALIGN", (numeric_from, 0), (numeric_from + 2, -1), "RIGHT"),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LINEBELOW", (0, 1), (-1, -1), 0.25, colors.HexColor("#d0d4dc")),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]
        if total_row:
            style += [("FONTNAME", (0, -1), (-1, -1), medium), ("LINEABOVE", (0, -1), (-1, -1), 1, colors.black)]
        t.setStyle(TableStyle(style))
        return t

    story: list = [Paragraph(f"Payroll — {month}", title),
                   Paragraph("Harit Mangal Industries · fixed monthly salaries less the salary-advance deductions "
                             "approved for the month", sub), Spacer(1, 6 * mm)]
    rows = [["Worker", "Designation", "Monthly salary", "Advance deduction", "Net pay", "Status"]]
    for r in sheet:
        rows.append([Paragraph(_p(r["worker"]["name"]), cell), Paragraph(_p(r["worker"].get("designation") or ""), cell),
                     _money(r["gross_salary"]), _money(r["advance_deduction"]), _money(r["net_pay"]), _status(r)])
    rows.append(["Total", "", _money(totals["gross_salary"]), _money(totals["advance_deduction"]),
                 _money(totals["net_pay"]), f"{totals['approved']} of {totals['workers']} approved"])
    story.append(table(rows, [60 * mm, 45 * mm, 35 * mm, 38 * mm, 35 * mm, 40 * mm], 2, True))

    item_rows = [["Worker", "Advance date", "Note", "Balance before", "Installment due", "Deducted", "Action"]]
    for r in sheet:
        for i in r["items"]:
            item_rows.append([Paragraph(_p(r["worker"]["name"]), cell), str(i.get("advance_date") or ""),
                              Paragraph(_p(i.get("note") or ""), cell), _money(i["remaining_before"]),
                              _money(i.get("installment_due") or 0), _money(i.get("action_amount") or 0),
                              ACTION_LABEL.get(i.get("action"), str(i.get("action")))])
    story += [Spacer(1, 4 * mm), Paragraph("Salary advances due this month", h2)]
    if len(item_rows) > 1:
        story.append(table(item_rows, [50 * mm, 25 * mm, 62 * mm, 32 * mm, 32 * mm, 28 * mm, 30 * mm], 3, False))
    else:
        story.append(Paragraph("No salary advances were due this month.", sub))

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=12 * mm, rightMargin=12 * mm,
                            topMargin=12 * mm, bottomMargin=12 * mm, title=f"Payroll {month}",
                            author="Harit Mangal Industries")
    doc.build(story)
    return buf.getvalue()
