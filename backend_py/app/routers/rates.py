"""/api/rates — ported from backend/routes/ratesRoutes.js and
controllers/ratesController.js (removed). models/ratesModel.js keeps getRate
for order pricing in Node.

  GET  /api/rates  Accountant, Buyer (+Admin)  {success, data: rows}
  POST /api/rates  Admin  {success, message:'Price for <type> updated to ₹<price>'}
Unchanged on purpose: the 500 bodies here have no `success` field
({message:'Error fetching rates'} / {message:'Error updating rate'}), and a
POST without a body is a 500 "Internal Server Error" (Express threw before its
try block).
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..errors import ApiError
from ..jsonutil import UNDEFINED, api_response, js_get, js_string
from ..sqlcompat import execute

log = logging.getLogger("pyrolysis.rates")
router = APIRouter(prefix="/api/rates")


@router.get("")
def get_rates(_: CurrentUser = Depends(require_roles("Accountant", "Buyer"))):
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT * FROM live_rates")
        return api_response({"success": True, "data": rows})
    except Exception:
        log.exception("Rates fetch error")
        return api_response({"message": "Error fetching rates"}, status_code=500)


@router.post("")
def update_rate(request: Request, _: CurrentUser = Depends(require_admin)):
    body = request.state.body
    if body is UNDEFINED or body is None:
        raise ApiError(500, "Internal Server Error")
    product_type, unit_price = js_get(body, "product_type"), js_get(body, "unit_price")
    try:
        with transaction() as conn:
            execute(conn,
                    "INSERT INTO live_rates (product_type, unit_price) VALUES (?, ?) ON CONFLICT(product_type) "
                    "DO UPDATE SET unit_price = EXCLUDED.unit_price, updated_at = CURRENT_TIMESTAMP",
                    [product_type, unit_price])
        return api_response({"success": True,
                             "message": f"Price for {js_string(product_type)} updated to ₹{js_string(unit_price)}"})
    except Exception:
        log.exception("Rate update error")
        return api_response({"message": "Error updating rate"}, status_code=500)
