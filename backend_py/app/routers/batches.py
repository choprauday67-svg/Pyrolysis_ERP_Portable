"""/api/batches and /api/production (same router, two mounts) — production
batches. Ported from backend/routes/batchRoutes.js and
controllers/batchController.js (removed); models/batchModel.js keeps getAll and
getSummary (analytics, dashboard, reports).

  GET    /           Accountant (+Admin)           {success, data}
  GET    /:id        Accountant (+Admin)           {success, data} | 404
  POST   /           Admin                         201 {success, data, warnings} | 400
  PUT    /:id        Admin                         {success, data, warnings} | 400 | 404 | 409
  DELETE /:id        Admin                         {success, message:'Batch deleted'} | 404

Batch rules (Phase 3 / C4), unchanged:
  • input_tyres > 0; every output is a number ≥ 0 (oil and gas in litres,
    carbon and steel in kg).
  • A Completed batch must record oil, carbon and steel output (gas optional),
    and at least one of them must be above zero.
  • Status only moves forward: Planned → In-Progress → Completed (409 back).
  • Implausible figures produce warnings, not errors.
"""

from __future__ import annotations

import logging
import math
import time
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..dates import is_valid_date, now_stamp, today_local
from ..db import connection, transaction
from ..jsonutil import (UNDEFINED, api_response, error_response, js_number, js_number_to_string,
                        js_string, js_to_fixed, js_trim, js_truthy)
from ..sqlcompat import execute

log = logging.getLogger("pyrolysis.batches")

STATUSES = ["Planned", "In-Progress", "Completed"]
OUTPUT_FIELDS = ["oil_output", "carbon_output", "steel_output", "gas_output"]
REQUIRED_ON_COMPLETE = ["oil_output", "carbon_output", "steel_output"]
LABELS = {
    "input_tyres": "Input tyres (kg)",
    "oil_output": "Oil output (L)",
    "carbon_output": "Carbon output (kg)",
    "steel_output": "Steel output (kg)",
    "gas_output": "Gas output (L)",
}
UPDATABLE = ["batch_number", "input_tyres", "oil_output", "gas_output", "carbon_output",
             "steel_output", "status", "start_time", "end_time", "date"]


def _fields_of(body: Any) -> dict:
    """`req.body || {}` seen as an object: arrays have none of the named fields."""
    return body if isinstance(body, dict) else {}


def read_amount(body: dict, field: str) -> dict:
    """{value} for a number ≥ 0, {value: None} when absent/null/'', or {error}."""
    if field not in body or body[field] is None or body[field] == "":
        return {"value": None, "present": field in body}
    raw = body[field]
    n = float(raw) if isinstance(raw, (int, float)) and not isinstance(raw, bool) \
        else js_number(js_trim(js_string(raw)))
    if not math.isfinite(n) or n < 0:
        return {"error": f"{LABELS[field]} must be a number of 0 or more"}
    if n > 9999999999:
        return {"error": f"{LABELS[field]} is too large"}
    return {"value": n, "present": True}


def _num(v: Any) -> float:
    """Number(v || 0)."""
    return js_number(v if js_truthy(v) else 0)


def check_completed(merged: dict) -> str | None:
    missing = [f for f in REQUIRED_ON_COMPLETE if merged.get(f) is None]
    if missing:
        return "A completed batch needs " + ", ".join(LABELS[f] for f in missing)
    if all(not js_truthy(_num(merged.get(f))) for f in OUTPUT_FIELDS):
        return "A completed batch must record at least one output above zero"
    return None


def plausibility_warnings(merged: dict) -> list[str]:
    warnings: list[str] = []
    inp = _num(merged.get("input_tyres"))
    if not js_truthy(inp):
        return warnings
    total = 0.0
    for f in OUTPUT_FIELDS:
        total = total + _num(merged.get(f))
    if total > inp * 1.05:
        warnings.append(f"Total outputs ({js_number_to_string(total)}) exceed the tyre input "
                        f"({js_number_to_string(inp)} kg). Please double-check the figures.")
    oil = _num(merged.get("oil_output"))
    if oil > inp * 0.65:
        warnings.append(f"Oil yield of {js_to_fixed((oil / inp) * 100, 1)}% is unusually high.")
    if merged.get("status") == "Completed" and oil > 0 and oil < inp * 0.2:
        warnings.append(f"Oil yield of {js_to_fixed((oil / inp) * 100, 1)}% is unusually low.")
    return warnings


def _read(conn, batch_id: Any):
    rows = execute(conn, "SELECT * FROM batches WHERE id = ?", [batch_id])
    return rows[0] if rows else None


def _as_db_text(value: Any, what: str) -> Any:
    """batchModel.create: a truthy non-string date/start_time had .toISOString() called (throws)."""
    if js_truthy(value) and not isinstance(value, str):
        raise TypeError(f"{what}.toISOString is not a function")
    return value if js_truthy(value) else None


def make_router(prefix: str) -> APIRouter:
    router = APIRouter(prefix=prefix)
    # Phase 6: plant floor. Accountant may read batches (reconciliation); only Admin writes.
    reader = require_roles("Accountant")

    @router.get("")
    def get_batches(_: CurrentUser = Depends(reader)):
        try:
            with connection() as conn:
                rows = execute(conn, "SELECT * FROM batches ORDER BY date DESC")
            return api_response({"success": True, "data": rows})
        except Exception:
            log.exception("Get batches error")
            return error_response(500, "Unable to load batches")

    @router.get("/{batch_id}")
    def get_batch(batch_id: str, _: CurrentUser = Depends(reader)):
        try:
            with connection() as conn:
                batch = _read(conn, batch_id)
            if batch is None:
                return error_response(404, "Batch not found")
            return api_response({"success": True, "data": batch})
        except Exception:
            log.exception("Get batch error")
            return error_response(500, "Unable to load batch")

    @router.post("")
    def create_batch(request: Request, _: CurrentUser = Depends(require_admin)):
        try:
            raw_body = request.state.body
            body = _fields_of(raw_body if js_truthy(raw_body) else {})
            status = body.get("status") if js_truthy(body.get("status")) else "Planned"
            if status not in STATUSES or not isinstance(status, str):
                return error_response(400, "Invalid batch status")

            inp = read_amount(body, "input_tyres")
            if "error" in inp or not js_truthy(inp["value"]) or inp["value"] <= 0:
                return error_response(400, "Invalid or missing Input Weight (Tyres)")

            data: dict = {"input_tyres": inp["value"], "status": status}
            for f in OUTPUT_FIELDS:
                r = read_amount(body, f)
                if "error" in r:
                    return error_response(400, r["error"])
                data[f] = r["value"]

            date = body.get("date", UNDEFINED)
            if date is not UNDEFINED and date != "" and not is_valid_date(js_string(date)):
                return error_response(400, "Date must be YYYY-MM-DD")

            if status == "Completed":
                err = check_completed(data)
                if err:
                    return error_response(400, err)

            batch_number = body.get("batch_number")
            start_time = body.get("start_time")
            stamp = now_stamp()
            values = [
                batch_number if js_truthy(batch_number) else f"BATCH-{int(time.time() * 1000)}",
                data["input_tyres"],
                *(data[f] for f in OUTPUT_FIELDS),
                status,
                _as_db_text(start_time if js_truthy(start_time) else (stamp if status != "Planned" else None),
                            "start_time"),
                stamp if status == "Completed" else None,
                _as_db_text(date if js_truthy(date) else today_local(), "date"),
            ]
            with transaction() as conn:
                new_id = execute(conn, """INSERT INTO batches (batch_number, input_tyres, oil_output, carbon_output, steel_output, gas_output, status, start_time, end_time, date)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""", values)["insertId"]
                batch = _read(conn, new_id)
            return api_response({"success": True, "data": batch,
                                 "warnings": plausibility_warnings(batch or {})}, status_code=201)
        except Exception:
            log.exception("Create batch error")
            return error_response(500, "Unable to save batch")

    @router.put("/{batch_id}")
    def update_batch(batch_id: str, request: Request, _: CurrentUser = Depends(require_admin)):
        try:
            with transaction() as conn:
                existing = _read(conn, batch_id)
                if existing is None:
                    return error_response(404, "Batch not found")

                raw_body = request.state.body
                body = _fields_of(raw_body if js_truthy(raw_body) else {})
                data: dict = {}

                if "status" in body:
                    new_status = body["status"]
                    if not isinstance(new_status, str) or new_status not in STATUSES:
                        return error_response(400, "Invalid batch status")
                    frm = STATUSES.index(existing["status"]) if existing["status"] in STATUSES else -1
                    to = STATUSES.index(new_status)
                    if frm >= 0 and to < frm:
                        return error_response(409, f"A batch cannot go back from {existing['status']} to {new_status}")
                    data["status"] = new_status

                if "input_tyres" in body:
                    r = read_amount(body, "input_tyres")
                    if "error" in r or not js_truthy(r["value"]) or r["value"] <= 0:
                        return error_response(400, "Input tyres (kg) must be more than 0")
                    data["input_tyres"] = r["value"]
                for f in OUTPUT_FIELDS:
                    if f not in body:
                        continue
                    r = read_amount(body, f)
                    if "error" in r:
                        return error_response(400, r["error"])
                    data[f] = r["value"]
                if "batch_number" in body:
                    data["batch_number"] = js_trim(js_string(body["batch_number"])) or existing["batch_number"]
                if "date" in body:
                    if not is_valid_date(js_string(body["date"])):
                        return error_response(400, "Date must be YYYY-MM-DD")
                    data["date"] = body["date"]
                if "start_time" in body:
                    data["start_time"] = body["start_time"]
                if "end_time" in body:
                    data["end_time"] = body["end_time"]

                merged = {**existing, **data}
                if merged.get("status") == "Completed":
                    err = check_completed(merged)
                    if err:
                        return error_response(400, err)

                # Timestamps follow the status when the client does not send them.
                if data.get("status") == "In-Progress" and not js_truthy(existing.get("start_time")) \
                        and "start_time" not in data:
                    data["start_time"] = now_stamp()
                if data.get("status") == "Completed" and existing["status"] != "Completed" and "end_time" not in data:
                    data["end_time"] = now_stamp()
                    if not js_truthy(existing.get("start_time")) and "start_time" not in data:
                        data["start_time"] = data["end_time"]

                if not data:
                    return error_response(400, "Nothing to update")

                fields = [f for f in UPDATABLE if f in data]
                execute(conn, f"UPDATE batches SET {', '.join(f + ' = ?' for f in fields)} WHERE id = ?",
                        [data[f] for f in fields] + [batch_id])
                batch = _read(conn, batch_id)
            return api_response({"success": True, "data": batch, "warnings": plausibility_warnings(batch or {})})
        except Exception:
            log.exception("Update batch error")
            return error_response(500, "Unable to update batch")

    @router.delete("/{batch_id}")
    def delete_batch(batch_id: str, _: CurrentUser = Depends(require_admin)):
        try:
            with transaction() as conn:
                affected = execute(conn, "DELETE FROM batches WHERE id = ?", [batch_id])["affectedRows"]
            if affected == 0:
                return error_response(404, "Batch not found")
            return api_response({"success": True, "message": "Batch deleted"})
        except Exception:
            log.exception("Delete batch error")
            return error_response(500, "Unable to delete batch")

    return router


batches_router = make_router("/api/batches")
production_router = make_router("/api/production")
