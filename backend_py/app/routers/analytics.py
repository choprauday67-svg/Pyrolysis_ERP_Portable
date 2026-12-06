"""/api/analytics — port of backend/routes/analyticsRoutes.js and
controllers/analyticsController.js (Phase 5, step 7).

  GET /api/analytics/profit  Accountant  {success, metrics, products, highestProfitProduct,
                                          lowestProfitProduct, revenueContribution, reconciliation}

Top-level KPIs come from the financial snapshot (app/finance.py) and match
the dashboard exactly; the per-commodity figures come from the sales
dispatch records and are labelled separately.
"""

from __future__ import annotations

import functools
import logging

from fastapi import APIRouter, Depends

from ..auth import CurrentUser, require_roles
from ..db import connection
from ..finance import commodity_margins, financial_snapshot, revenue_reconciliation
from ..jsonutil import api_response, error_response, js_number, js_to_fixed, js_truthy, node_rows
from ..sqlcompat import execute

log = logging.getLogger("pyrolysis.analytics")
router = APIRouter(prefix="/api/analytics")
accountant = require_roles("Accountant")


def _fixed(x: float, digits: int = 2) -> float:
    return js_number(js_to_fixed(x, digits))


def _js_sort_by_profit_desc(products: list[dict]) -> list[dict]:
    """[...products].sort((a, b) => b.profit - a.profit) — stable, as V8's TimSort."""
    def cmp(a: dict, b: dict) -> int:
        d = b["profit"] - a["profit"]
        return 0 if d != d or d == 0 else (1 if d > 0 else -1)  # NaN compares as 0
    return sorted(products, key=functools.cmp_to_key(cmp))


@router.get("/profit")
def profit_analytics(user: CurrentUser = Depends(accountant)):
    try:
        with connection() as conn:
            snapshot = financial_snapshot(conn)
            batch_summary = node_rows(execute(conn, """
            SELECT
                SUM(oil_output) as total_oil,
                SUM(carbon_output) as total_carbon,
                SUM(steel_output) as total_steel,
                SUM(gas_output) as total_gas,
                SUM(input_tyres) as total_input,
                AVG(CASE WHEN input_tyres > 0 THEN (oil_output / input_tyres) * 100 ELSE 0 END) as avg_efficiency
            FROM batches
            WHERE status = 'Completed'
        """))[0]
            products = commodity_margins(conn)
            reconciliation = revenue_reconciliation(conn)

        sales_rev = sales_cost = sales_profit = 0
        for p in products:
            sales_rev += p["revenue"]
        for p in products:
            sales_cost += p["estimated_cost"]
        for p in products:
            sales_profit += p["profit"]
        sales_margin = _fixed((sales_profit / sales_rev) * 100) if sales_rev > 0 else 0

        ranked = _js_sort_by_profit_desc(products)
        highest = ranked[0] if ranked else None
        lowest = ranked[-1] if ranked else None
        contribution = [{
            "product": item["product"],
            "revenue": item["revenue"],
            "contribution": _fixed((item["revenue"] / sales_rev) * 100) if sales_rev > 0 else 0,
        } for item in products]

        def num(key: str) -> float:
            v = batch_summary.get(key)
            return js_number(v if js_truthy(v) else 0)

        return api_response({
            "success": True,
            "metrics": {
                "total_revenue": snapshot["revenue"],
                "total_expenses": snapshot["totalExpenses"],
                "total_profit": snapshot["netProfit"],
                "total_margin": snapshot["marginPct"],
                "gst_output": snapshot["gstOutput"],
                "gross_billed": snapshot["grossBilled"],
                "collected": snapshot["collected"],
                "receivables": snapshot["receivables"],
                "revenue_basis": snapshot["revenueBasis"],
                "sales_dispatch_revenue": _fixed(sales_rev),
                "sales_dispatch_cost": _fixed(sales_cost),
                "sales_dispatch_profit": _fixed(sales_profit),
                "sales_dispatch_margin": sales_margin,
                "products_count": len(products),
                "batch_production": {"oil": num("total_oil"), "carbon": num("total_carbon"),
                                     "steel": num("total_steel"), "gas": num("total_gas")},
            },
            "products": products,
            "highestProfitProduct": highest,
            "lowestProfitProduct": lowest,
            "revenueContribution": contribution,
            "reconciliation": reconciliation,
        })
    except Exception:  # noqa: BLE001
        log.exception("Profit analytics error")
        return error_response(500, "Unable to calculate profit analytics")
