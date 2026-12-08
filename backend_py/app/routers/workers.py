"""/api/workers — the worker directory (migration 006).

  GET    /api/workers          Accountant (+Admin)  {success, data: rows}  ?status=active|inactive
  GET    /api/workers/:id      Accountant (+Admin)  {success, data} | 404   (adds pending_advance)
  POST   /api/workers          Admin                201 {success, data} | 400
  PUT    /api/workers/:id      Admin                {success, data} | 400 | 404
  DELETE /api/workers/:id      Admin                {success, message} | 404 | 409 with advance or payroll history

Each worker has a fixed monthly salary set by the Admin (no attendance, no
pro-rata). Every row carries `pending_advance`: the balance of open advances.
A worker with advance or payroll history can't be deleted — set them inactive.
"""

from __future__ import annotations

import logging
import math
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_number, js_string, js_trim, node_rows
from ..money import round2
from ..payroll import WORKER_STATUSES
from ..sqlcompat import execute

log = logging.getLogger("pyrolysis.workers")
router = APIRouter(prefix="/api/workers")
accountant = require_roles("Accountant")

MAX_SALARY = 10_000_000

LIST_SQL = ("SELECT w.*, COALESCE((SELECT SUM(a.remaining) FROM salary_advances a "
            "WHERE a.worker_id = w.id AND a.status = 'open'), 0) AS pending_advance FROM workers w")


def _text(body: Any, key: str, limit: int) -> tuple[str | None, str | None]:
    value = js_get(body, key)
    if value is UNDEFINED or value is None:
        return None, None
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        return None, f"{key.replace('_', ' ').capitalize()} must be text"
    s = js_trim(js_string(value))
    if len(s) > limit:
        return None, f"{key.replace('_', ' ').capitalize()} must be at most {limit} characters"
    return (s or None), None


def validate_worker(body: Any) -> tuple[str | None, dict]:
    if not isinstance(body, dict):
        return "Please provide the worker's details", {}
    name, err = _text(body, "name", 120)
    if err:
        return err, {}
    if not name:
        return "Please provide the worker's name", {}
    out: dict = {"name": name}
    for key, limit in (("phone", 20), ("designation", 80), ("notes", 500)):
        out[key], err = _text(body, key, limit)
        if err:
            return err, {}
    salary = js_get(body, "monthly_salary")
    n = js_number(salary) if salary not in (UNDEFINED, None, "") else math.nan
    if not (math.isfinite(n) and 0 <= n <= MAX_SALARY):
        return "Monthly salary must be a number from 0 to 1,00,00,000", {}
    out["monthly_salary"] = round2(n)
    status = js_get(body, "status")
    status = "active" if status in (UNDEFINED, None, "") else status
    if status not in WORKER_STATUSES:
        return "Status must be active or inactive", {}
    out["status"] = status
    return None, out


def _one(conn, worker_id: Any) -> dict | None:
    rows = node_rows(execute(conn, LIST_SQL + " WHERE w.id = ?", [worker_id]))
    return rows[0] if rows else None


def _valid_id(worker_id: str) -> bool:
    return worker_id.isdigit() and len(worker_id) < 10


@router.get("")
def list_workers(request: Request, _: CurrentUser = Depends(accountant)):
    status = request.query_params.get("status")
    try:
        with connection() as conn:
            if status in WORKER_STATUSES:
                rows = execute(conn, LIST_SQL + " WHERE w.status = ? ORDER BY w.name, w.id", [status])
            else:
                rows = execute(conn, LIST_SQL + " ORDER BY w.status, w.name, w.id")
        return api_response({"success": True, "data": node_rows(rows)})
    except Exception:  # noqa: BLE001
        log.exception("List workers error")
        return error_response(500, "Unable to load workers")


@router.get("/{worker_id}")
def get_worker(worker_id: str, _: CurrentUser = Depends(accountant)):
    if not _valid_id(worker_id):
        return error_response(404, "Worker not found")
    try:
        with connection() as conn:
            row = _one(conn, worker_id)
        if not row:
            return error_response(404, "Worker not found")
        return api_response({"success": True, "data": row})
    except Exception:  # noqa: BLE001
        log.exception("Get worker error")
        return error_response(500, "Unable to load the worker")


@router.post("")
def create_worker(request: Request, _: CurrentUser = Depends(require_admin)):
    error, w = validate_worker(request.state.body)
    if error:
        return error_response(400, error)
    try:
        with transaction() as conn:
            new_id = execute(conn, "INSERT INTO workers (name, phone, designation, monthly_salary, status, notes) "
                                   "VALUES (?, ?, ?, ?, ?, ?)",
                             [w["name"], w["phone"], w["designation"], w["monthly_salary"], w["status"],
                              w["notes"]])["insertId"]
            row = _one(conn, new_id)
        return api_response({"success": True, "data": row}, status_code=201)
    except Exception:  # noqa: BLE001
        log.exception("Create worker error")
        return error_response(500, "Unable to save the worker")


@router.put("/{worker_id}")
def update_worker(worker_id: str, request: Request, _: CurrentUser = Depends(require_admin)):
    if not _valid_id(worker_id):
        return error_response(404, "Worker not found")
    error, w = validate_worker(request.state.body)
    if error:
        return error_response(400, error)
    try:
        with transaction() as conn:
            affected = execute(conn, "UPDATE workers SET name = ?, phone = ?, designation = ?, monthly_salary = ?, "
                                     "status = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                               [w["name"], w["phone"], w["designation"], w["monthly_salary"], w["status"],
                                w["notes"], worker_id])["affectedRows"]
            if affected == 0:
                return error_response(404, "Worker not found")
            row = _one(conn, worker_id)
        return api_response({"success": True, "data": row})
    except Exception:  # noqa: BLE001
        log.exception("Update worker error")
        return error_response(500, "Unable to save the worker")


@router.delete("/{worker_id}")
def delete_worker(worker_id: str, _: CurrentUser = Depends(require_admin)):
    if not _valid_id(worker_id):
        return error_response(404, "Worker not found")
    try:
        with transaction() as conn:
            if not execute(conn, "SELECT id FROM workers WHERE id = ?", [worker_id]):
                return error_response(404, "Worker not found")
            history = execute(conn, "SELECT (SELECT COUNT(*) FROM salary_advances WHERE worker_id = ?) AS advances, "
                                    "(SELECT COUNT(*) FROM payroll_records WHERE worker_id = ?) AS payroll",
                              [worker_id, worker_id])[0]
            if int(history["advances"]) or int(history["payroll"]):
                return error_response(409, "This worker has advance or payroll history and can't be deleted. "
                                           "Set them inactive instead.")
            execute(conn, "DELETE FROM workers WHERE id = ?", [worker_id])
        return api_response({"success": True, "message": "Worker removed"})
    except Exception:  # noqa: BLE001
        log.exception("Delete worker error")
        return error_response(500, "Unable to delete the worker")
