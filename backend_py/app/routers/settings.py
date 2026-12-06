"""/api/settings — ported from backend/routes/settingsRoutes.js and
controllers/settingsController.js (removed). models/settingsModel.js keeps
getAll/get, which bookings, invoices, the dashboard and PDFs read in Node.

  GET  /api/settings         Accountant (+Admin)  {success, data: {KEY: value, …, tyre_limit, …}}
  POST /api/settings/limits  Admin  {tyre, oil, carbon}          all > 0, saved together
  POST /api/settings/prices  Admin  {oil, carbon, steel, energy?} all > 0, saved together
  POST /api/settings/bulk    Admin  {settings: [{setting_key, setting_value}]}  one transaction
Numbers are converted and written back exactly as JavaScript did
(Number(x), then toString()).
"""

from __future__ import annotations

import logging
import math
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..jsonutil import (UNDEFINED, api_response, error_response, js_get, js_number,
                        js_number_to_string, js_to_string_method, js_truthy)
from ..sqlcompat import execute

log = logging.getLogger("pyrolysis.settings")
router = APIRouter(prefix="/api/settings")

UPSERT = ("INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) "
          "ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value")

LEGACY_KEYS = [("tyre_limit", "TYRE_LIMIT"), ("oil_limit", "OIL_LIMIT"), ("carbon_limit", "CARBON_LIMIT"),
               ("oil_price", "OIL_PRICE"), ("carbon_price", "CARBON_PRICE"), ("steel_price", "STEEL_PRICE"),
               ("energy_value", "ENERGY_VALUE")]


def _body(request: Request) -> Any:
    body = request.state.body
    if body is UNDEFINED or body is None:
        raise TypeError("Cannot destructure the request body")  # → the handler's 500
    return body


@router.get("")
def get_settings(_: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT setting_key, setting_value FROM settings")
        data: dict = {}
        for row in rows:
            data[row["setting_key"]] = row["setting_value"]
        for legacy, key in LEGACY_KEYS:  # backwards-compatible aliases
            value = data.get(key, UNDEFINED)
            data[legacy] = js_number(value) if js_truthy(value) else None
        return api_response({"success": True, "data": data})
    except Exception:
        log.exception("Settings fetch error")
        return error_response(500, "Error fetching settings")


@router.post("/limits")
def save_limits(request: Request, _: CurrentUser = Depends(require_admin)):
    try:
        body = _body(request)
        tyre, oil, carbon = (js_number(js_get(body, k)) for k in ("tyre", "oil", "carbon"))
        if any(math.isnan(v) for v in (tyre, oil, carbon)):
            return error_response(400, "Invalid limits values")
        if tyre <= 0 or oil <= 0 or carbon <= 0:
            return error_response(400, "Limits must be strictly greater than zero.")
        with transaction() as conn:  # all saved together or none
            execute(conn, UPSERT, ["TYRE_LIMIT", js_number_to_string(tyre)])
            execute(conn, UPSERT, ["OIL_LIMIT", js_number_to_string(oil)])
            execute(conn, UPSERT, ["CARBON_LIMIT", js_number_to_string(carbon)])
        return api_response({"success": True, "message": "Stock limits saved successfully!"})
    except Exception:
        log.exception("Settings limits error")
        return error_response(500, "Error saving limits to database")


@router.post("/prices")
def save_prices(request: Request, _: CurrentUser = Depends(require_admin)):
    try:
        body = _body(request)
        oil, carbon, steel = (js_number(js_get(body, k)) for k in ("oil", "carbon", "steel"))
        if any(math.isnan(v) for v in (oil, carbon, steel)):
            return error_response(400, "Invalid price values")
        if oil <= 0 or carbon <= 0 or steel <= 0:
            return error_response(400, "Prices and values must be strictly greater than zero.")
        energy_raw = js_get(body, "energy")
        energy = None
        if energy_raw is not UNDEFINED:
            energy = js_number(energy_raw)
            if math.isnan(energy) or energy <= 0:
                return error_response(400, "Invalid energy value")
        with transaction() as conn:
            execute(conn, UPSERT, ["OIL_PRICE", js_number_to_string(oil)])
            execute(conn, UPSERT, ["CARBON_PRICE", js_number_to_string(carbon)])
            execute(conn, UPSERT, ["STEEL_PRICE", js_number_to_string(steel)])
            if energy is not None:
                execute(conn, UPSERT, ["ENERGY_VALUE", js_number_to_string(energy)])
        return api_response({"success": True, "message": "Material prices saved successfully!"})
    except Exception:
        log.exception("Settings prices error")
        return error_response(500, "Error saving prices to database")


@router.post("/bulk")
def bulk_save(request: Request, _: CurrentUser = Depends(require_admin)):
    try:
        settings = js_get(_body(request), "settings")
        if not isinstance(settings, list):
            return error_response(400, "Invalid settings format")
        with transaction() as conn:
            for s in settings:
                if s is None:
                    raise TypeError("Cannot read properties of null (reading 'setting_key')")
                key = js_get(s, "setting_key")
                execute(conn, UPSERT, [key, js_to_string_method(js_get(s, "setting_value"))])
        return api_response({"success": True, "message": "Settings saved successfully!"})
    except Exception:
        log.exception("Settings bulk error")
        return error_response(500, "Error saving settings")
