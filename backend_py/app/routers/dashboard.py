"""/api/dashboard — port of backend/routes/dashboardRoutes.js and
controllers/dashboardController.js (Phase 5, step 7).

  GET /api/dashboard/stats            Accountant                       summary, strategy, alerts, charts, marketTrends
  GET /api/dashboard/production-kpis  Production Employee, Accountant  allTime, today, thisMonth, monthly, daily, stock, …
  GET /api/dashboard/search?q=        Production Employee, Accountant  {results}

Revenue and profit come from app/finance.py (financialService), stock from
app/stock.py (inventoryService) — both single implementations now. Date
boundaries are business-local (app/dates.py, Asia/Kolkata) and passed as
'YYYY-MM-DD' parameters. Error bodies have no `success` field, as before.
"""

from __future__ import annotations

import logging
import math
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_roles
from ..dates import add_days, current_month_local, month_range, to_locale_date_string, today_local
from ..db import connection
from ..finance import financial_snapshot
from ..intl import to_locale_string_en_in
from ..jsonutil import (OBJECT_PROTO_KEYS, api_response, js_number, js_parse_float, js_parse_int, js_string,
                        js_to_fixed, js_trim, js_truthy, node_rows)
from ..sqlcompat import execute
from ..stock import current_stock

log = logging.getLogger("pyrolysis.dashboard")
router = APIRouter(prefix="/api/dashboard")
accountant = require_roles("Accountant")
production_or_accountant = require_roles("Production Employee", "Accountant")


def _max0(x: float) -> float:
    """Math.max(0, x): NaN stays NaN."""
    return x if math.isnan(x) or x > 0 else 0


def _settings_map(rows: list[dict]) -> dict:
    out: dict = {}
    for s in rows:
        key = js_string(s.get("setting_key"))
        if key in OBJECT_PROTO_KEYS:
            continue
        out[key] = s.get("setting_value")
    return out


def _market_trend_summary(conn) -> dict:
    """CommodityTrend.getMarketTrendSummary() (read only; the market-trends module stays in Express)."""
    commodities = node_rows(execute(conn, "SELECT * FROM commodity_prices ORDER BY commodity"))
    if commodities:
        total = 0.0
        for c in commodities:
            total += abs(js_parse_float(c.get("change_percentage")))
        volatility = js_parse_float(js_to_fixed(total / len(commodities), 2))
    else:
        volatility = 0
    return {
        "commodities": [{
            "name": c.get("commodity"),
            "currentPrice": js_to_fixed(js_parse_float(c.get("current_price")), 2),
            "previousPrice": js_to_fixed(js_parse_float(c.get("previous_price")), 2),
            "changePercentage": js_to_fixed(js_parse_float(c.get("change_percentage")), 2),
            "trend": c.get("trend_direction"),
            "lastUpdated": c.get("last_updated"),
        } for c in commodities],
        "averageVolatility": volatility,
    }


def _gt(a: Any, b: float) -> bool:
    """JS `a > b` for a database number or null (null → 0)."""
    if a is None:
        a = 0
    x = js_number(a)
    return not math.isnan(x) and x > b


@router.get("/stats")
def dashboard_stats(user: CurrentUser = Depends(accountant)):
    try:
        with connection() as conn:
            # Inventory.getTotalSummary() — computed but not part of the response (kept as in Express).
            execute(conn, "SELECT SUM(weight) as total_in FROM inventory")
            execute(conn, "SELECT SUM(input_tyres) as total_used FROM batches WHERE status IN ('In-Progress', 'Completed')")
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
            financials = financial_snapshot(conn)
            total_revenue = financials["revenue"]
            buyer_strategy = node_rows(execute(conn, """
            SELECT
                buyer,
                SUM(quantity * price_per_unit) as total_profit,
                SUM(quantity) as total_output,
                AVG(price_per_unit) as avg_price
            FROM sales
            GROUP BY buyer
            ORDER BY total_profit DESC
            LIMIT 5
        """))
            settings_map = _settings_map(execute(conn, "SELECT setting_key, setting_value FROM settings"))

            def setting(*keys: str, default: Any) -> Any:
                for k in keys:
                    v = settings_map.get(k)
                    if js_truthy(v):
                        return v
                return default

            tyre_limit = js_parse_float(setting("TYRE_LIMIT", "MIN_STOCK_THRESHOLD", default=1000))
            oil_limit = js_parse_float(setting("OIL_LIMIT", default=500))
            carbon_limit = js_parse_float(setting("CARBON_LIMIT", default=500))

            stock = current_stock(conn)
            oil, carbon, steel, gas = stock["oil"], stock["carbon"], stock["steel"], stock["gas"]
            clamped_tyre, raw_tyre, tyre_gap = stock["tyres"], stock["rawTyre"], stock["tyreDataGap"]

            pending = execute(conn, "SELECT COUNT(*) as count FROM invoices WHERE payment_status = 'Draft'")
            overdue = execute(conn, "SELECT COUNT(*) as count FROM invoices WHERE payment_status = 'Overdue'")
            anomalies = node_rows(execute(conn, """
      SELECT batch_number,
             (oil_output/input_tyres)*100 as oil_pct,
             (carbon_output/input_tyres)*100 as carbon_pct,
             (steel_output/input_tyres)*100 as steel_pct
      FROM batches
      WHERE status = 'Completed' AND input_tyres > 0
      AND (
        (oil_output/input_tyres) < 0.35 OR (oil_output/input_tyres) > 0.50 OR
        (carbon_output/input_tyres) < 0.25 OR (carbon_output/input_tyres) > 0.40 OR
        (steel_output/input_tyres) < 0.05 OR (steel_output/input_tyres) > 0.20
      )
      ORDER BY date DESC LIMIT 5
    """))

            alerts = []
            if tyre_gap:
                alerts.append({"type": "DATA_GAP", "message": "Inventory gap detected: batch consumption exceeds recorded "
                               f"receipts by {to_locale_string_en_in(abs(raw_tyre))} kg. Please reconcile inventory records."})
            if clamped_tyre < tyre_limit:
                alerts.append({"type": "TYRE", "message": f"Low tyre stock: {to_locale_string_en_in(clamped_tyre)} kg "
                               f"(Limit: {to_locale_string_en_in(tyre_limit)} kg)"})
            if oil < oil_limit:
                alerts.append({"type": "OIL", "message": f"Low oil stock: {js_to_fixed(oil, 2)}L "
                               f"(Limit: {js_string(oil_limit)}L)"})
            if carbon < carbon_limit:
                alerts.append({"type": "CARBON", "message": f"Low carbon stock: {js_to_fixed(carbon, 2)}kg "
                               f"(Limit: {js_string(carbon_limit)}kg)"})
            pending_count = pending[0]["count"]
            overdue_count = overdue[0]["count"]
            if _gt(pending_count, 0):
                alerts.append({"type": "INVOICE", "message": f"Pending Invoices: {js_string(node_rows(pending)[0]['count'])} "
                               "invoices are in Draft state and need approval."})
            if _gt(overdue_count, 0):
                alerts.append({"type": "PAYMENT", "message": f"Overdue Payments: {js_string(node_rows(overdue)[0]['count'])} "
                               "invoices are unpaid or overdue."})
            if anomalies:
                alerts.append({"type": "ANOMALY", "message": f"Production Anomaly: {len(anomalies)} recent batch(es) "
                               f"(e.g. {js_string(anomalies[0].get('batch_number'))}) show irregular yields. "
                               "Please verify machine parameters."})

            net_profit = financials["netProfit"]
            batches_data = node_rows(execute(conn, "SELECT * FROM batches ORDER BY date DESC"))

            try:
                market_trends = _market_trend_summary(conn)
            except Exception:  # noqa: BLE001 — Express logged a note and fell back
                log.info("Note: Market trends not available yet")
                market_trends = None

        def summary_number(key: str) -> float:
            v = batch_summary.get(key) if batch_summary else None
            return js_parse_float(v) if js_truthy(v) else 0

        def efficiency(b: dict) -> float:
            if _gt(b.get("input_tyres"), 0):
                eff = js_to_fixed(js_parse_float(b.get("oil_output")) / js_parse_float(b.get("input_tyres")) * 100, 2)
            else:
                eff = 0
            return js_parse_float(eff)

        avg_eff = batch_summary.get("avg_efficiency") if batch_summary else None
        top = buyer_strategy[0] if buyer_strategy else None
        return api_response({
            "summary": {
                "currentStock": raw_tyre,
                "tyreDataGap": tyre_gap,
                "currentOilStock": _max0(oil),
                "currentCarbonStock": _max0(carbon),
                "currentSteelStock": _max0(steel),
                "currentGasStock": _max0(gas),
                "totalProduction": {
                    "oil": summary_number("total_oil"),
                    "carbon": summary_number("total_carbon"),
                    "steel": summary_number("total_steel"),
                    "gas": summary_number("total_gas"),
                },
                "totalRevenue": js_parse_float(total_revenue if js_truthy(total_revenue) else 0),
                "netSales": financials["netSales"],
                "gstOutput": financials["gstOutput"],
                "grossBilled": financials["grossBilled"],
                "collected": financials["collected"],
                "receivables": financials["receivables"],
                "totalExpenses": financials["totalExpenses"],
                "revenueBasis": financials["revenueBasis"],
                "netProfit": js_parse_float(net_profit if js_truthy(net_profit) else 0),
                "avgEfficiency": js_to_fixed(js_parse_float(avg_eff), 2) if js_truthy(avg_eff) else "0.00",
            },
            "strategy": {
                "topBuyers": buyer_strategy,
                "recommendedAction": (
                    f"Prioritize orders from {js_string(top.get('buyer'))} for maximum "
                    f"{'capital' if _gt(top.get('total_profit'), 1000) else 'volume'} gain."
                ) if top is not None else "N/A",
            },
            "alerts": {
                "stockAlert": len(alerts) > 0,
                "list": alerts,
                "message": alerts[0]["message"] if alerts else None,
                "thresholds": {"TYRE": tyre_limit, "OIL": oil_limit, "CARBON": carbon_limit},
            },
            "charts": {
                "oilTrends": [{"date": to_locale_date_string(b.get("date")), "quantity": b.get("oil_output")}
                              for b in batches_data[:10]],
                "efficiencyTrends": [{"date": to_locale_date_string(b.get("date")), "efficiency": efficiency(b)}
                                     for b in batches_data[:10]],
            },
            "marketTrends": market_trends or {"commodities": [], "averageVolatility": 0},
        })
    except Exception:  # noqa: BLE001
        log.exception("Dashboard controller error")
        return api_response({"message": "Internal System Error during telemetry aggregation"}, 500)


@router.get("/production-kpis")
def production_kpis(user: CurrentUser = Depends(production_or_accountant)):
    try:
        today = today_local()
        tomorrow = add_days(today, 1)
        thirty_days_ago = add_days(today, -30)
        this_month = month_range(current_month_local())
        with connection() as conn:
            all_time = node_rows(execute(conn, """
      SELECT
        COALESCE(SUM(oil_output),    0) as oil,
        COALESCE(SUM(carbon_output), 0) as carbon,
        COALESCE(SUM(steel_output),  0) as steel,
        COALESCE(SUM(gas_output),    0) as gas,
        COALESCE(SUM(input_tyres),   0) as tyres,
        COUNT(*)                         as batch_count,
        AVG(CASE WHEN input_tyres > 0 THEN (oil_output / input_tyres) * 100 ELSE 0 END) as avg_yield
      FROM batches WHERE status = 'Completed'
    """))
            monthly = node_rows(execute(conn, """
      SELECT
        strftime('%Y-%m', date)          as period,
        COALESCE(SUM(oil_output),    0)  as oil,
        COALESCE(SUM(carbon_output), 0)  as carbon,
        COALESCE(SUM(steel_output),  0)  as steel,
        COALESCE(SUM(gas_output),    0)  as gas,
        COALESCE(SUM(input_tyres),   0)  as tyres,
        COUNT(*)                          as batches,
        AVG(CASE WHEN input_tyres > 0 THEN (oil_output / input_tyres) * 100 ELSE 0 END) as avg_yield
      FROM batches WHERE status = 'Completed'
      GROUP BY period ORDER BY period DESC LIMIT 6
    """))
            daily = node_rows(execute(conn, """
      SELECT
        date                             as period,
        COALESCE(SUM(oil_output),    0)  as oil,
        COALESCE(SUM(carbon_output), 0)  as carbon,
        COALESCE(SUM(steel_output),  0)  as steel,
        COALESCE(SUM(gas_output),    0)  as gas,
        COALESCE(SUM(input_tyres),   0)  as tyres,
        COUNT(*)                          as batches,
        AVG(CASE WHEN input_tyres > 0 THEN (oil_output / input_tyres) * 100 ELSE 0 END) as avg_yield
      FROM batches WHERE status = 'Completed'
        AND date >= ?
      GROUP BY date ORDER BY date DESC LIMIT 30
    """, [thirty_days_ago]))
            today_rows = node_rows(execute(conn, """
      SELECT
        COALESCE(SUM(oil_output),    0) as oil,
        COALESCE(SUM(carbon_output), 0) as carbon,
        COALESCE(SUM(steel_output),  0) as steel,
        COALESCE(SUM(gas_output),    0) as gas,
        COALESCE(SUM(input_tyres),   0) as tyres,
        COUNT(*)                         as batches
      FROM batches WHERE date >= ? AND date < ?
    """, [today, tomorrow]))
            month_rows = node_rows(execute(conn, """
      SELECT
        COALESCE(SUM(oil_output),    0) as oil,
        COALESCE(SUM(carbon_output), 0) as carbon,
        COALESCE(SUM(steel_output),  0) as steel,
        COALESCE(SUM(gas_output),    0) as gas,
        COALESCE(SUM(input_tyres),   0) as tyres,
        COUNT(*)                         as batches
      FROM batches WHERE status = 'Completed'
        AND date >= ? AND date < ?
    """, [this_month["start"], this_month["end"]]))
            util_rows = node_rows(execute(conn, """
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'Completed'   THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN status = 'In-Progress' THEN 1 ELSE 0 END) as in_progress,
        SUM(CASE WHEN status = 'Planned'     THEN 1 ELSE 0 END) as planned
      FROM batches
    """))
            stock = current_stock(conn)
            settings_rows = execute(conn, "SELECT setting_key, setting_value FROM settings")

        at = all_time[0]
        cfg = {k: js_parse_float(v) for k, v in _settings_map(settings_rows).items()}
        util = util_rows[0]
        util_pct = js_parse_float(js_to_fixed((js_parse_float(util.get("completed")) / js_parse_float(util.get("total")))
                                              * 100, 1)) if _gt(util.get("total"), 0) else 0
        avg_yield = at.get("avg_yield")
        efficiency_pct = js_parse_float(js_to_fixed(js_parse_float(avg_yield if js_truthy(avg_yield) else 0), 2))

        def totals(row: dict) -> dict:
            return {"oil": js_parse_float(row.get("oil")), "carbon": js_parse_float(row.get("carbon")),
                    "steel": js_parse_float(row.get("steel")), "gas": js_parse_float(row.get("gas")),
                    "tyres": js_parse_float(row.get("tyres")), "batches": js_parse_int(row.get("batches"))}

        def cfg_or(key: str, default: float) -> float:
            v = cfg.get(key)
            return v if js_truthy(v) else default

        all_time_out = totals({**at, "batches": at.get("batch_count")})
        all_time_out["avgYield"] = efficiency_pct
        return api_response({
            "allTime": all_time_out,
            "today": totals(today_rows[0]),
            "thisMonth": totals(month_rows[0]),
            "monthly": monthly,
            "daily": daily,
            "stock": {"oil": stock["oil"], "carbon": stock["carbon"], "steel": stock["steel"], "gas": stock["gas"],
                      "tyres": stock["rawTyre"], "tyreDataGap": stock["tyreDataGap"]},
            "utilization": {
                "total": js_parse_int(util.get("total")),
                "completed": js_parse_int(util.get("completed")),
                "inProgress": js_parse_int(util.get("in_progress")),
                "planned": js_parse_int(util.get("planned")),
                "percentage": util_pct,
            },
            "efficiency": efficiency_pct,
            "thresholds": {"oil": cfg_or("OIL_LIMIT", 500), "carbon": cfg_or("CARBON_LIMIT", 500),
                           "tyres": cfg_or("TYRE_LIMIT", 1000)},
        })
    except Exception:  # noqa: BLE001
        log.exception("Production KPIs error")
        return api_response({"message": "Failed to fetch production KPIs"}, 500)


@router.get("/search")
def search_telemetry(request: Request, user: CurrentUser = Depends(production_or_accountant)):
    try:
        values = request.query_params.getlist("q")
        term: Any = (values[0] if len(values) == 1 else values) if values else ""
        if not js_truthy(term):
            return api_response({"results": []})
        if not isinstance(term, str):  # an array: term.trim is not a function
            raise TypeError("term.trim is not a function")
        if js_trim(term) == "":
            return api_response({"results": []})
        escaped = "".join("!" + ch if ch in "!%_" else ch for ch in js_trim(term).lower())
        safe = f"%{escaped}%"
        results = []
        with connection() as conn:
            for c in node_rows(execute(conn, "SELECT name, phone FROM customers WHERE LOWER(name) LIKE ? ESCAPE '!'", [safe])):
                results.append({"type": "Customer", "name": c.get("name"),
                                "details": c.get("phone") if js_truthy(c.get("phone")) else "N/A", "url": "/customers.html"})
            for i in node_rows(execute(conn, "SELECT invoice_number, customer_name, total_amount, payment_status FROM invoices "
                                             "WHERE LOWER(invoice_number) LIKE ? ESCAPE '!' OR LOWER(customer_name) LIKE ? "
                                             "ESCAPE '!'", [safe, safe])):
                results.append({"type": "Invoice", "name": i.get("invoice_number"),
                                "details": f"{js_string(i.get('customer_name'))} - ₹{js_string(i.get('total_amount'))} "
                                           f"({js_string(i.get('payment_status'))})", "url": "/invoice.html"})
            for b in node_rows(execute(conn, "SELECT batch_number, status FROM batches WHERE LOWER(batch_number) LIKE ? "
                                             "ESCAPE '!'", [safe])):
                results.append({"type": "Batch", "name": b.get("batch_number"), "details": b.get("status"),
                                "url": "/reports.html"})
            for inv in node_rows(execute(conn, """
      SELECT i.type as material_type, s.name as supplier_name, i.weight
      FROM inventory i
      LEFT JOIN suppliers s ON i.supplier_id = s.id
      WHERE LOWER(i.type) LIKE ? ESCAPE '!' OR LOWER(s.name) LIKE ? ESCAPE '!'
    """, [safe, safe])):
                supplier = inv.get("supplier_name") if js_truthy(inv.get("supplier_name")) else "Unknown Supplier"
                results.append({"type": "Inventory", "name": inv.get("material_type"),
                                "details": f"{js_string(supplier)} - {js_string(inv.get('weight'))}kg", "url": "/reports.html"})
            for e in node_rows(execute(conn, "SELECT type, amount, date FROM expenses WHERE LOWER(type) LIKE ? ESCAPE '!' "
                                             "OR CAST(amount AS TEXT) LIKE ? ESCAPE '!'", [safe, safe])):
                results.append({"type": "Expense", "name": e.get("type"),
                                "details": f"₹{js_string(e.get('amount'))} on {js_string(e.get('date'))}",
                                "url": "/reports.html"})
            for s in node_rows(execute(conn, "SELECT name, contact FROM suppliers WHERE LOWER(name) LIKE ? ESCAPE '!' OR "
                                             "LOWER(contact) LIKE ? ESCAPE '!'", [safe, safe])):
                results.append({"type": "Supplier", "name": s.get("name"),
                                "details": s.get("contact") if js_truthy(s.get("contact")) else "N/A",
                                "url": "/reports.html"})
        return api_response({"results": results})
    except Exception:  # noqa: BLE001
        log.exception("Search telemetry error")
        return api_response({"message": "Failed to search telemetry"}, 500)
