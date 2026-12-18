"""/api/reports — port of backend/routes/reportRoutes.js and
controllers/reportController.js (Phase 5, step 7).

  GET /api/reports/daily-production?date=             Accountant (+Admin)              {success, report, date}
  GET /api/reports/daily-production/export/csv?date=  Accountant (+Admin)              text/csv attachment
  GET /api/reports/monthly-profit?month=              Accountant  {success, month, revenue, …} | 400
  GET /api/reports/monthly-profit/export/excel?month= Accountant  .xlsx attachment | 400 (app/reports_export.py)
  GET /api/reports/product-revenue?product_type=&month= Accountant {success, report, filter}
  GET /api/reports/expenses?from=&to=                 Accountant  {success, report, range}
  GET /api/reports/gst-sales?from=&to=                Accountant  {success, report, range}
  GET /api/reports/gst-sales/export/pdf?from=&to=     Accountant  PDF attachment (app/pdf/gst_report.py)

Dates: "today" and "this month" are business-local (Asia/Kolkata,
app/dates.py); date filters are 'YYYY-MM-DD' parameters (other forms are
read as `new Date(value)` on a UTC server would read them). Query strings
are read like Express 5's simple parser: a repeated key is an array.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, Request
from starlette.responses import Response

from ..auth import CurrentUser, require_roles
from ..dates import add_days, current_month_local, is_valid_month, month_range, parse_date_input, today_local
from ..db import connection
from ..finance import monthly_estimated_production_cost, monthly_financial_snapshot
from ..jsonutil import api_response, error_response, js_number, js_string, js_truthy, node_rows
from ..pdf.gst_report import gst_sales_pdf
from ..reports_export import monthly_profit_workbook
from ..sqlcompat import execute
from ..validation import spreadsheet_text

log = logging.getLogger("pyrolysis.reports")
router = APIRouter(prefix="/api/reports")
accountant = require_roles("Accountant")
production_or_accountant = require_roles("Accountant")  # Phase 6: Production Employee retired

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def query_value(request: Request, key: str) -> Any:
    """req.query[key] with Express 5's simple (node:querystring) parser:
    absent → None (undefined), once → str, repeated → list of str."""
    values = request.query_params.getlist(key)
    if not values:
        return None
    return values[0] if len(values) == 1 else values


def _or(value: Any, default: Any) -> Any:
    return value if js_truthy(value) else default


def _daily_rows(conn, date_filter: str) -> list[dict]:
    return node_rows(execute(conn, "SELECT * FROM batches WHERE date >= ? AND date < ? ORDER BY date DESC",
                             [date_filter, add_days(date_filter, 1)]))


@router.get("/daily-production")
def daily_production(request: Request, user: CurrentUser = Depends(production_or_accountant)):
    try:
        date_filter = parse_date_input(query_value(request, "date")) or today_local()
        with connection() as conn:
            rows = _daily_rows(conn, date_filter)
        return api_response({"success": True, "report": rows, "date": date_filter})
    except Exception:  # noqa: BLE001
        log.exception("Daily production report error")
        return error_response(500, "Unable to fetch daily production report")


def _month_snapshot(request: Request):
    month = _or(query_value(request, "month"), current_month_local())
    if not is_valid_month(month):
        return month, None, None
    with connection() as conn:
        financials = monthly_financial_snapshot(conn, month)
        estimated = monthly_estimated_production_cost(conn, month)
    return month, financials, estimated


@router.get("/monthly-profit")
def monthly_profit(request: Request, user: CurrentUser = Depends(accountant)):
    try:
        month, fin, estimated = _month_snapshot(request)
        if fin is None:
            return error_response(400, "Month must be YYYY-MM")
        return api_response({
            "success": True,
            "month": month,
            "revenue": fin["revenue"],
            "gst_output": fin["gstOutput"],
            "gross_billed": fin["grossBilled"],
            "collected": fin["collected"],
            "receivables": fin["receivables"],
            "expense": fin["totalExpenses"],
            "estimated_cost": estimated,
            "profit": fin["netProfit"],
            "profit_percentage": fin["marginPct"],
            "revenue_basis": fin["revenueBasis"],
        })
    except Exception:  # noqa: BLE001
        log.exception("Monthly profit report error")
        return error_response(500, "Unable to fetch monthly profit report")


@router.get("/product-revenue")
def product_revenue(request: Request, user: CurrentUser = Depends(accountant)):
    try:
        product_type = _or(query_value(request, "product_type"), None)
        month_label = _or(query_value(request, "month"), None)
        filters, params = [], []
        if product_type is not None:
            filters.append("product_type = ?")
            params.append(product_type)
        if month_label is not None:
            filters.append("strftime('%Y-%m', date) = ?")
            params.append(month_label)
        where = f"WHERE {' AND '.join(filters)}" if filters else ""
        with connection() as conn:
            rows = node_rows(execute(conn, f"""SELECT product_type, SUM(quantity) as quantity, SUM(quantity * price_per_unit) as revenue
       FROM sales {where}
       GROUP BY product_type
       ORDER BY revenue DESC""", params))
        return api_response({"success": True, "report": rows,
                             "filter": {"product_type": product_type, "month": month_label}})
    except Exception:  # noqa: BLE001
        log.exception("Product revenue report error")
        return error_response(500, "Unable to fetch product revenue report")


def _range(request: Request) -> tuple[str, str]:
    return (parse_date_input(query_value(request, "from")) or "1970-01-01",
            parse_date_input(query_value(request, "to")) or today_local())


@router.get("/expenses")
def expense_report(request: Request, user: CurrentUser = Depends(accountant)):
    try:
        frm, to = _range(request)
        with connection() as conn:
            rows = node_rows(execute(conn, "SELECT * FROM expenses WHERE date(date) BETWEEN ? AND ? ORDER BY date DESC",
                                     [frm, to]))
        return api_response({"success": True, "report": rows, "range": {"from": frm, "to": to}})
    except Exception:  # noqa: BLE001
        log.exception("Expense report error")
        return error_response(500, "Unable to fetch expense report")


def sales_gst_summary(conn, from_date: Any, to_date: Any) -> list[dict]:
    """Invoice.getSalesGstSummary() — Drafts excluded, cancelled invoices listed with their status.
    (id, place_of_supply and cancel_reason were added for the register PDF; the earlier fields are unchanged.)"""
    conditions = ["payment_status <> 'Draft'"]
    params = []
    if js_truthy(from_date):
        conditions.append("date(invoice_date) >= date(?)")
        params.append(from_date)
    if js_truthy(to_date):
        conditions.append("date(invoice_date) <= date(?)")
        params.append(to_date)
    where = f"WHERE {' AND '.join(conditions)}"
    return node_rows(execute(conn, f"""
      SELECT id, invoice_number, invoice_date, customer_name, gst_number, place_of_supply, taxable_amount, cgst, sgst, igst,
             total_amount, payment_status, cancel_reason
      FROM invoices
      {where}
      ORDER BY invoice_date DESC, invoice_number DESC
    """, params))


def invoice_items_of(conn, invoice_ids: list) -> list[dict]:
    """The item lines of these invoices (for the HSN and rate summaries)."""
    ids = [i for i in invoice_ids if i is not None]
    if not ids:
        return []
    marks = ", ".join("?" for _ in ids)
    return node_rows(execute(conn, f"""SELECT invoice_id, product_description, hsn_code, unit, quantity, rate,
        taxable_amount, cgst, sgst, igst, total_amount FROM invoice_items WHERE invoice_id IN ({marks}) ORDER BY id""",
                             ids))


def company_settings(conn) -> dict:
    rows = node_rows(execute(conn, "SELECT setting_key, setting_value FROM settings"))
    return {row.get("setting_key"): row.get("setting_value") for row in rows}


@router.get("/gst-sales/export/pdf")
def gst_sales_pdf_export(request: Request, user: CurrentUser = Depends(accountant)):
    """exportGstSalesPdf(): every failure, settings included, answers 500."""
    try:
        frm, to = _range(request)
        with connection() as conn:
            report = sales_gst_summary(conn, frm, to)
            items = invoice_items_of(conn, [r.get("id") for r in report if r.get("payment_status") != "Cancelled"])
            company = company_settings(conn)
        body = gst_sales_pdf(report, company, frm, to, items)
        return Response(body, media_type="application/pdf",
                        headers={"Content-Disposition": f'attachment; filename="gst_sales_{frm}_to_{to}.pdf"'})
    except Exception:  # noqa: BLE001
        log.exception("Export GST sales PDF error")
        return error_response(500, "Unable to export GST sales report PDF")


@router.get("/gst-sales")
def gst_sales(request: Request, user: CurrentUser = Depends(accountant)):
    try:
        frm, to = _range(request)
        with connection() as conn:
            report = sales_gst_summary(conn, frm, to)
        return api_response({"success": True, "report": report, "range": {"from": frm, "to": to}})
    except Exception:  # noqa: BLE001
        log.exception("GST sales report error")
        return error_response(500, "Unable to fetch GST sales report")


def _escape_csv(value: Any) -> str:
    if value is None:
        return ""
    s = spreadsheet_text(js_string(value))  # audit L4: no formula injection
    if any(ch in s for ch in (",", '"', "\n", "\r")):
        return '"' + s.replace('"', '""') + '"'
    return s


def _csv_number(value: Any) -> str:
    return js_string(js_number(value)) if value is not None else "0"


@router.get("/daily-production/export/csv")
def daily_production_csv(request: Request, user: CurrentUser = Depends(production_or_accountant)):
    try:
        date_filter = parse_date_input(query_value(request, "date")) or today_local()
        with connection() as conn:
            rows = _daily_rows(conn, date_filter)
        header = ["Batch Number", "Input Tyres (kg)", "Oil Output (L)", "Carbon Output (kg)", "Steel Output (kg)",
                  "Gas Output (L)", "Status", "Date"]
        lines = [",".join(_escape_csv(h) for h in header)]
        for row in rows:
            date_value = row.get("date")
            lines.append(",".join([
                _escape_csv(row.get("batch_number")),
                _csv_number(row.get("input_tyres")),
                _csv_number(row.get("oil_output")),
                _csv_number(row.get("carbon_output")),
                _csv_number(row.get("steel_output")),
                _csv_number(row.get("gas_output")),
                _escape_csv(_or(row.get("status"), "Planned")),
                _escape_csv(js_string(date_value)[:10] if js_truthy(date_value) else date_filter),
            ]))
        return Response("\r\n".join(lines), media_type="text/csv; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="daily_production_{date_filter}.csv"'})
    except Exception:  # noqa: BLE001
        log.exception("Export daily production CSV error")
        return error_response(500, "Unable to export daily production CSV")


def monthly_detail(conn, month: str) -> dict:
    """The rows behind the monthly workbook: the month's invoices (drafts left out), the item lines of
    the issued ones, every expense row and the company settings. Same month bounds as
    finance.monthly_financial_snapshot, so the sheets add up to the summary."""
    rng = month_range(month)
    invoices = node_rows(execute(conn, """SELECT id, invoice_number, invoice_date, customer_name, gst_number,
        place_of_supply, taxable_amount, cgst, sgst, igst, total_amount, payment_status, cancel_reason
        FROM invoices WHERE payment_status <> 'Draft' AND invoice_date >= ? AND invoice_date < ?
        ORDER BY invoice_date, invoice_number""", [rng["start"], rng["end"]]))
    issued_ids = [i["id"] for i in invoices if i.get("payment_status") in ("Pending", "Paid", "Overdue")]
    expenses = node_rows(execute(conn, "SELECT id, type, amount, date FROM expenses WHERE date >= ? AND date < ? "
                                       "ORDER BY date, id", [rng["start"], rng["end"]]))
    return {"invoices": invoices, "items": invoice_items_of(conn, issued_ids), "expenses": expenses,
            "company": company_settings(conn)}


@router.get("/monthly-profit/export/excel")
def monthly_profit_excel(request: Request, user: CurrentUser = Depends(accountant)):
    try:
        month, fin, _estimated = _month_snapshot(request)
        if fin is None:
            return error_response(400, "Month must be YYYY-MM")
        with connection() as conn:
            detail = monthly_detail(conn, month)
        body = monthly_profit_workbook(month, fin, detail)
        return Response(body, media_type=XLSX_TYPE,
                        headers={"Content-Disposition": f'attachment; filename="monthly_profit_{month}.xlsx"'})
    except Exception:  # noqa: BLE001
        log.exception("Export monthly profit Excel error")
        return error_response(500, "Unable to export monthly profit Excel")
