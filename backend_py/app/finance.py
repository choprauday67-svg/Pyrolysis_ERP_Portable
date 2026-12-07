"""Port of backend/services/financialService.js — the single source of truth
for financial KPIs (Phase 3 / H3), used by the dashboard, analytics and reports.

  revenue (headline) = NET SALES: SUM(taxable_amount) of ISSUED invoices
                       (Pending, Paid, Overdue), excluding GST.
  grossBilled        = SUM(total_amount) of issued invoices, GST included.
  gstOutput          = CGST + SGST + IGST on issued invoices.
  collected          = total_amount of Paid invoices.
  receivables        = total_amount of Pending + Overdue invoices.
  netProfit          = net sales − expenses (integer paise; salary advances,
                       expenses.type = 'salary_advance', are left out: they are
                       an advance receivable, not a wage expense);
  marginPct          = netProfit / net sales × 100 (2 decimals).
Draft and Cancelled invoices are excluded from every figure.

Per-commodity margins come from the `sales` dispatch records (quantity ×
price) and estimated unit costs; they are informational and never the
headline revenue. Arithmetic follows the JavaScript original (doubles,
toFixed, the integer-paise helpers of app/money.py) so every figure is
identical to what Express returned.
"""

from __future__ import annotations

import math
import re
from typing import Any

from sqlalchemy import Connection

from .dates import month_range
from .jsonutil import OBJECT_PROTO_KEYS, js_number, js_to_fixed, js_truthy, node_rows
from .money import from_paise, round2, to_paise
from .sqlcompat import execute

PRODUCTION_COST_PER_UNIT = {
    "Oil": 28,
    "Carbon Black": 18,
    "Steel Wire": 22,
    "Steel": 22,
    "Gas": 8,
    "Energy Recovery": 7,
}
DEFAULT_UNIT_COST = 25
ISSUED_SQL = "payment_status IN ('Pending', 'Paid', 'Overdue')"
# Salary advances (migration 006) are cash paid out against future wages: an
# advance receivable, not an operating expense. They stay in `expenses` as the
# cash-out record but never count against profit (no double counting with the
# wages recorded later).
OPERATING_EXPENSE_SQL = "type <> 'salary_advance'"


def _or0(value: Any) -> float:
    """Number(x || 0)."""
    return js_number(value if js_truthy(value) else 0)


def _fixed_number(x: float, digits: int = 2) -> float:
    """Number(x.toFixed(digits))."""
    return js_number(js_to_fixed(x, digits))


def unit_cost(product_type: Any) -> float:
    """PRODUCTION_COST_PER_UNIT[type] ?? DEFAULT_UNIT_COST (an inherited Object
    property such as 'toString' is a function there, so the cost is NaN)."""
    key = "null" if product_type is None else str(product_type)
    if key in PRODUCTION_COST_PER_UNIT:
        return PRODUCTION_COST_PER_UNIT[key]
    if key in OBJECT_PROTO_KEYS:
        return math.nan
    return DEFAULT_UNIT_COST


def _invoice_totals(conn: Connection, extra_where: str = "", params: list | tuple = ()) -> dict:
    rows = execute(conn, f"""SELECT
       COALESCE(SUM(taxable_amount), 0)                                          AS net_sales,
       COALESCE(SUM(cgst + sgst + igst), 0)                                      AS gst_output,
       COALESCE(SUM(total_amount), 0)                                            AS gross_billed,
       COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_amount ELSE 0 END), 0)  AS collected,
       COALESCE(SUM(CASE WHEN payment_status <> 'Paid' THEN total_amount ELSE 0 END), 0) AS receivables,
       COUNT(*)                                                                  AS invoice_count
     FROM invoices WHERE {ISSUED_SQL}{extra_where}""", list(params))
    return node_rows(rows)[0]


def _build_snapshot(inv: dict, expense_total: Any) -> dict:
    net_sales = round2(_or0(inv.get("net_sales")))
    total_expenses = round2(_or0(expense_total))
    net_profit = from_paise(to_paise(net_sales) - to_paise(total_expenses))
    margin_pct = _fixed_number((net_profit / net_sales) * 100) if net_sales > 0 else 0
    return {
        "revenue": net_sales,
        "netSales": net_sales,
        "gstOutput": round2(_or0(inv.get("gst_output"))),
        "grossBilled": round2(_or0(inv.get("gross_billed"))),
        "collected": round2(_or0(inv.get("collected"))),
        "receivables": round2(_or0(inv.get("receivables"))),
        "invoiceCount": _or0(inv.get("invoice_count")),
        "totalExpenses": total_expenses,
        "netProfit": net_profit,
        "marginPct": margin_pct,
        "revenueBasis": "net_sales_excl_gst",
    }


def financial_snapshot(conn: Connection) -> dict:
    inv = _invoice_totals(conn)
    exp = node_rows(execute(conn, f"SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE {OPERATING_EXPENSE_SQL}"))
    return _build_snapshot(inv, exp[0]["total"])


def monthly_financial_snapshot(conn: Connection, month: str) -> dict:
    rng = month_range(month)
    inv = _invoice_totals(conn, " AND invoice_date >= ? AND invoice_date < ?", [rng["start"], rng["end"]])
    exp = node_rows(execute(conn, f"SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE {OPERATING_EXPENSE_SQL} "
                                  "AND date >= ? AND date < ?",
                            [rng["start"], rng["end"]]))
    return _build_snapshot(inv, exp[0]["total"])


def monthly_estimated_production_cost(conn: Connection, month: Any) -> float:
    rows = node_rows(execute(conn, "SELECT product_type, SUM(quantity) as qty FROM sales WHERE strftime('%Y-%m', date) = ? "
                                   "GROUP BY product_type", [month]))
    estimated = 0
    for row in rows:
        estimated += _or0(row.get("qty")) * unit_cost(row.get("product_type"))
    return estimated


_ARRAY_INDEX = re.compile(r"0|[1-9][0-9]*")


def _object_values_order(keys: list[str]) -> list[str]:
    """Object.values() order: array-index keys ascending, then insertion order."""
    index_keys = sorted((k for k in keys if _ARRAY_INDEX.fullmatch(k) and int(k) < 2 ** 32 - 1), key=int)
    return index_keys + [k for k in keys if k not in index_keys]


def commodity_margins(conn: Connection) -> list[dict]:
    rows = node_rows(execute(conn, "SELECT * FROM sales ORDER BY date DESC"))
    grouped: dict[str, dict] = {}
    for sale in rows:
        ptype = sale.get("product_type")
        key = str(ptype) if js_truthy(ptype) else "Unknown"
        qty = _or0(sale.get("quantity"))
        revenue = qty * _or0(sale.get("price_per_unit"))
        if key in OBJECT_PROTO_KEYS:  # grouped[key] is an inherited value: never an own entry
            continue
        if key not in grouped:
            grouped[key] = {"product": key, "quantity": 0, "revenue": 0}
        grouped[key]["quantity"] += qty
        grouped[key]["revenue"] += revenue

    products = []
    for key in _object_values_order(list(grouped)):
        item = grouped[key]
        cost = unit_cost(item["product"])
        estimated_cost = item["quantity"] * cost
        profit = item["revenue"] - estimated_cost
        profit_pct = _fixed_number((profit / item["revenue"]) * 100) if item["revenue"] > 0 else 0
        products.append({
            "product": item["product"],
            "quantity": _fixed_number(item["quantity"]),
            "revenue": _fixed_number(item["revenue"]),
            "estimated_cost": _fixed_number(estimated_cost),
            "profit": _fixed_number(profit),
            "profit_percentage": profit_pct,
        })
    return products


def revenue_reconciliation(conn: Connection) -> dict:
    rev = node_rows(execute(conn, "SELECT COALESCE(SUM(total_amount), 0) AS invoice_total, COALESCE(SUM(taxable_amount), 0) "
                                  "AS invoice_taxable, COALESCE(SUM(cgst + sgst + igst), 0) AS gst_collected FROM invoices "
                                  "WHERE " + ISSUED_SQL))[0]
    sales = node_rows(execute(conn, "SELECT COALESCE(SUM(quantity * price_per_unit), 0) AS dispatch_revenue FROM sales"))[0]
    dispatch = _or0(sales.get("dispatch_revenue"))
    taxable = _or0(rev.get("invoice_taxable"))
    total = _or0(rev.get("invoice_total"))
    gst_collected = _or0(rev.get("gst_collected"))
    diff = dispatch - taxable
    uninvoiced = diff if math.isnan(diff) or diff > 0 else 0  # Math.max(0, x)
    return {
        "dispatchRevenue": dispatch,
        "uninvoicedDispatchValue": uninvoiced,
        "uninvoicedDispatch": uninvoiced,
        "variance": from_paise(to_paise(taxable) - to_paise(dispatch)),
        "invoiceTaxable": taxable,
        "gstCollected": gst_collected,
        "invoiceTotal": total,
    }
