"""Current stock — the only implementation (ported from getCurrentStock() in
the removed backend/services/inventoryService.js).

Commodity stock = Σ outputs of Completed batches − Σ sales of that commodity;
tyre stock = Σ inventory receipts − Σ batch consumption − tyres sold.
Used by order shipping (app/routers/bookings.py, under the 'stock' advisory
lock) and by the dashboard (app/routers/dashboard.py: /stats and
/production-kpis). Phase 5 step 7 removed the Node copy, so shipping checks
and the dashboard always agree. Arithmetic follows the JavaScript original
(doubles, Math.max(0, x) keeping NaN).
"""

from __future__ import annotations

import math

from sqlalchemy import Connection

from .jsonutil import js_number, js_truthy
from .sqlcompat import execute


def _max0(x: float) -> float:
    """Math.max(0, x): NaN stays NaN."""
    if math.isnan(x):
        return x
    return x if x > 0 else 0.0


def current_stock(conn: Connection) -> dict:
    prod = execute(conn, """
    SELECT
      COALESCE(SUM(oil_output),    0) AS oil,
      COALESCE(SUM(carbon_output), 0) AS carbon,
      COALESCE(SUM(steel_output),  0) AS steel,
      COALESCE(SUM(gas_output),    0) AS gas
    FROM batches WHERE status = 'Completed'
  """)[0]
    sales_rows = execute(conn, "SELECT product_type, COALESCE(SUM(quantity), 0) AS sold FROM sales GROUP BY product_type")
    sold: dict = {}
    for s in sales_rows:
        sold[s["product_type"]] = js_number(s["sold"] if js_truthy(s["sold"]) else 0)

    def got(key: str) -> float:
        v = sold.get(key, 0)
        return v if js_truthy(v) else 0

    oil = _max0(js_number(prod["oil"]) - (got("Oil") + got("Pyrolysis Oil")))
    carbon = _max0(js_number(prod["carbon"]) - got("Carbon Black"))
    steel = _max0(js_number(prod["steel"]) - (got("Steel Wire") + got("Steel") + got("Recovered Steel Wire")
                                               + got("Scrap Steel Wire")))
    gas = _max0(js_number(prod["gas"]) - got("Gas"))

    inv_row = execute(conn, "SELECT COALESCE(SUM(weight),      0) AS total_in   FROM inventory")
    used_row = execute(conn, "SELECT COALESCE(SUM(input_tyres), 0) AS total_used FROM batches WHERE status IN "
                             "('In-Progress','Completed')")
    raw_tyre = js_number(inv_row[0]["total_in"]) - js_number(used_row[0]["total_used"]) - got("Tyres")
    return {"oil": oil, "carbon": carbon, "steel": steel, "gas": gas, "tyres": _max0(raw_tyre),
            "tyreDataGap": raw_tyre < 0, "rawTyre": raw_tyre}
