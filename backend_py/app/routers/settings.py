"""/api/settings — ported from backend/routes/settingsRoutes.js and
controllers/settingsController.js (removed). models/settingsModel.js keeps
getAll/get, which bookings, invoices, the dashboard and PDFs read in Node.

  GET  /api/settings         Accountant (+Admin)  {success, data: {KEY: value, …, tyre_limit, …}}
  POST /api/settings/limits  Admin  {tyre, oil, carbon}          all > 0, saved together
  POST /api/settings/prices  Admin  {oil, carbon, steel, energy?} all > 0, saved together
  POST /api/settings/bulk    Admin  {settings: [{setting_key, setting_value}]}  one transaction;
                             400 if any key is a payment-detail key (Phase 6)
  GET  /api/settings/payment-details  any signed-in user  the plant's payment details only (Phase 6)
  POST /api/settings/bank-details     Admin  {account_holder, bank_name, account_number, ifsc, branch?, upi_id?}
Numbers are converted and written back exactly as JavaScript did
(Number(x), then toString()).
"""

from __future__ import annotations

import logging
import math
from typing import Any

from fastapi import APIRouter, Depends, Request

from .. import payment_details
from ..auth import CurrentUser, get_current_user, require_admin, require_roles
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
        # Phase 6: bank/UPI details only through the validated POST /bank-details.
        if any(isinstance(s, dict) and payment_details.is_payment_key(js_get(s, "setting_key")) for s in settings):
            return error_response(400, "Bank and UPI details can only be changed in Settings → Payment details.")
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


# ── Payment (beneficiary) details, Phase 6 ──────────────────────────────────
# Buyers need them to pay; GET /api/settings stays staff-only, so this answers
# only the fields in app/payment_details.FIELDS, never other settings.

def _settings_dict(conn) -> dict:
    keys = [k for keys in payment_details.FIELDS.values() for k in keys]
    rows = execute(conn, "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ("
                   + ", ".join("?" for _ in keys) + ")", keys)
    return {r["setting_key"]: r["setting_value"] for r in rows}


@router.get("/payment-details")
def get_payment_details(_: CurrentUser = Depends(get_current_user)):
    try:
        with connection() as conn:
            details = payment_details.from_settings(_settings_dict(conn))
        return api_response({"success": True, **payment_details.summary(details)})
    except Exception:
        log.exception("Payment details fetch error")
        return error_response(500, "Error fetching payment details")


BANK_UPSERT = ("INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) "
               "ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()")


@router.post("/bank-details")
def save_bank_details(request: Request, user: CurrentUser = Depends(require_admin)):
    try:
        body = _body(request)
        if not isinstance(body, dict):
            return error_response(400, "Invalid bank details")
        clean, error = payment_details.validate(body)
        if error:
            return error_response(400, error)
        with transaction() as conn:  # all fields together
            for field, keys in payment_details.FIELDS.items():
                execute(conn, BANK_UPSERT, [keys[0], clean[field]])
                for alias in keys[1:]:  # an older alias row must not show through a cleared value
                    execute(conn, "UPDATE settings SET setting_value = ?, updated_at = NOW() WHERE setting_key = ?",
                            [clean[field], alias])
            details = payment_details.from_settings(_settings_dict(conn))
        log.info("Payment details updated by user %s", user.id)
        return api_response({"success": True, "message": "Payment details saved.",
                             **payment_details.summary(details)})
    except Exception:
        log.exception("Bank details save error")
        return error_response(500, "Error saving payment details")
