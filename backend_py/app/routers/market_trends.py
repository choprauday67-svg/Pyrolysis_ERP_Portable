"""/api/market-trends — port of backend/routes/commodityTrendRoutes.js and
controllers/commodityTrendController.js (Phase 5, step 8).

  GET  /api/market-trends/commodities            public      {success, data}
  GET  /api/market-trends/summary                public      {success, summary}
  GET  /api/market-trends/{commodity}/price      public      {success, data} | 404
  GET  /api/market-trends/{commodity}/history    public      {success, commodity, history, count}  (?limit=50)
  GET  /api/market-trends/histories/all          public      {success, histories}                  (?limit=30)
  POST /api/market-trends/valuation/calculate    Accountant  {success, valuation} | 400

Failures answer 500 {success: false, message, error} with the database's
message, as the Express controller did. The 60-second simulated price feed
lives in app/market.py and is started from the lifespan in app/main.py.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_roles
from ..db import connection
from ..jsonutil import UNDEFINED, api_response, js_get, js_parse_int, js_truthy
from ..market import all_commodities, all_price_histories, commodity_price, inventory_valuation, \
    market_trend_summary, price_history
from ..sqlcompat import JsError, error_text
from .reports import query_value

log = logging.getLogger("pyrolysis.market")
router = APIRouter(prefix="/api/market-trends")
accountant = require_roles("Accountant")


def _failed(message: str, err: BaseException):
    log.error("%s: %s", message, err)
    return api_response({"success": False, "message": message, "error": error_text(err)}, status_code=500)


def _limit(request: Request, default: int) -> float:
    value = query_value(request, "limit")
    return js_parse_int(default if value is None else value)


@router.get("/commodities")
def get_all_commodities():
    try:
        with connection() as conn:
            return api_response({"success": True, "data": all_commodities(conn)})
    except Exception as err:  # noqa: BLE001
        return _failed("Failed to fetch commodities", err)


@router.get("/summary")
def get_market_trend_summary():
    try:
        with connection() as conn:
            return api_response({"success": True, "summary": market_trend_summary(conn)})
    except Exception as err:  # noqa: BLE001
        return _failed("Failed to fetch market trend summary", err)


@router.get("/histories/all")
def get_all_price_histories(request: Request):
    try:
        limit = _limit(request, 30)
        with connection() as conn:
            return api_response({"success": True, "histories": all_price_histories(conn, limit)})
    except Exception as err:  # noqa: BLE001
        return _failed("Failed to fetch price histories", err)


@router.get("/{commodity}/price")
def get_commodity_price(commodity: str):
    try:
        with connection() as conn:
            price = commodity_price(conn, commodity)
        if not price:
            return api_response({"success": False, "message": "Commodity not found"}, status_code=404)
        return api_response({"success": True, "data": price})
    except Exception as err:  # noqa: BLE001
        return _failed("Failed to fetch commodity price", err)


@router.get("/{commodity}/history")
def get_price_history(commodity: str, request: Request):
    try:
        limit = _limit(request, 50)
        with connection() as conn:
            history = price_history(conn, commodity, limit)
        return api_response({"success": True, "commodity": commodity, "history": history, "count": len(history)})
    except Exception as err:  # noqa: BLE001
        return _failed("Failed to fetch price history", err)


@router.post("/valuation/calculate")
def calculate_valuation(request: Request, user: CurrentUser = Depends(accountant)):
    try:
        body = request.state.body
        if body is UNDEFINED or body is None:
            raise JsError("Cannot destructure property 'inventory' of 'req.body' as it is undefined.")
        inventory = js_get(body, "inventory")
        if not js_truthy(inventory):
            return api_response({"success": False, "message": "Inventory data required"}, status_code=400)
        with connection() as conn:
            valuation = inventory_valuation(conn, inventory)
        return api_response({"success": True, "valuation": valuation})
    except Exception as err:  # noqa: BLE001
        return _failed("Failed to calculate valuation", err)

