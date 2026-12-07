"""/api/rates — the rates the Admin sets. They are what buyers are charged
(POST /api/bookings prices an order from live_rates) and, from Phase 6, the
prices every dashboard shows (the simulated market feed is switched off, see
app/main.py).

  GET  /api/rates           Accountant, Buyer (+Admin)  {success, data: rows}
  GET  /api/rates/history   Accountant, Buyer (+Admin)  {success, data: changes, newest first}  (?product=, ?limit=100, max 500)
  POST /api/rates           Admin  {success, message:'Price for <type> updated to ₹<price>'} | 400

Phase 6 changes to POST (formerly a straight port of Express):
  • product_type must be a product that already has a rate or one of
    RATE_PRODUCTS (a typo would otherwise create a product buyers can order);
  • unit_price must be a number above 0 and at most 1,00,000; it is stored
    rounded to paise;
  • a missing body is a 400 instead of the old 500;
  • every change is recorded in rate_history (migrations/004) in the same
    transaction, with the previous price and the Admin who made it.
Unchanged: GET /api/rates and the success message; a database failure still
answers 500 {message:'Error fetching rates'} / {message:'Error updating rate'}.
"""

from __future__ import annotations

import logging
import math

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_number, js_number_to_string, js_parse_int, \
    js_string, js_trim, node_rows
from ..money import round2
from ..sqlcompat import execute
from .reports import query_value

log = logging.getLogger("pyrolysis.rates")
router = APIRouter(prefix="/api/rates")
readers = require_roles("Accountant", "Buyer")

RATE_PRODUCTS = ("Oil", "Carbon Black", "Steel")
MAX_RATE = 100000


@router.get("")
def get_rates(_: CurrentUser = Depends(readers)):
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT * FROM live_rates")
        return api_response({"success": True, "data": rows})
    except Exception:
        log.exception("Rates fetch error")
        return api_response({"message": "Error fetching rates"}, status_code=500)


@router.get("/history")
def get_rate_history(request: Request, _: CurrentUser = Depends(readers)):
    limit_raw = query_value(request, "limit")
    limit = js_parse_int(limit_raw) if limit_raw is not None else 100
    if math.isnan(limit) or limit < 1:
        limit = 100
    limit = int(min(limit, 500))
    product = query_value(request, "product")
    try:
        sql = ("SELECT h.id, h.product_type, h.unit_price, h.previous_price, h.changed_at, u.name AS changed_by_name "
               "FROM rate_history h LEFT JOIN users u ON u.id = h.changed_by")
        params: list = []
        if product:
            sql += " WHERE h.product_type = ?"
            params.append(product)
        sql += " ORDER BY h.changed_at DESC, h.id DESC LIMIT ?"
        params.append(limit)
        with connection() as conn:
            rows = node_rows(execute(conn, sql, params))
        return api_response({"success": True, "data": rows})
    except Exception:
        log.exception("Rate history fetch error")
        return error_response(500, "Error fetching rate history")


@router.post("")
def update_rate(request: Request, user: CurrentUser = Depends(require_admin)):
    body = request.state.body
    if body is UNDEFINED or body is None or not isinstance(body, dict):
        return error_response(400, "Please provide product_type and unit_price")
    product_raw, price_raw = js_get(body, "product_type"), js_get(body, "unit_price")
    product_type = js_trim(product_raw) if isinstance(product_raw, str) else ""
    price = js_number(price_raw) if isinstance(price_raw, (int, float, str)) and not isinstance(price_raw, bool) else math.nan
    if not product_type:
        return error_response(400, "Please choose a product")
    if math.isnan(price) or math.isinf(price) or price <= 0 or price > MAX_RATE:
        return error_response(400, "Rate must be a number above 0 and at most ₹1,00,000")
    price = round2(price)
    try:
        with transaction() as conn:
            existing = execute(conn, "SELECT unit_price FROM live_rates WHERE product_type = ?", [product_type])
            if not existing and product_type not in RATE_PRODUCTS:
                return error_response(400, "Unknown product. Allowed: " + ", ".join(RATE_PRODUCTS))
            previous = js_number(existing[0]["unit_price"]) if existing else None
            execute(conn,
                    "INSERT INTO live_rates (product_type, unit_price) VALUES (?, ?) ON CONFLICT(product_type) "
                    "DO UPDATE SET unit_price = EXCLUDED.unit_price, updated_at = CURRENT_TIMESTAMP",
                    [product_type, price])
            execute(conn, "INSERT INTO rate_history (product_type, unit_price, previous_price, changed_by) "
                          "VALUES (?, ?, ?, ?)", [product_type, price, previous, user.id])
        return api_response({"success": True,
                             "message": f"Price for {js_string(product_type)} updated to ₹{js_number_to_string(price)}"})
    except Exception:
        log.exception("Rate update error")
        return api_response({"message": "Error updating rate"}, status_code=500)
