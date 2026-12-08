"""/api/inventory — tyre receipts. Ported from backend/routes/inventoryRoutes.js
and controllers/inventoryController.js (removed); models/inventoryModel.js keeps
only getTotalSummary (dashboard).

  GET    /api/inventory          Accountant (+Admin)                       {success, data: rows (+supplier_name)}
  GET    /api/inventory/summary  Accountant (+Admin)                       {success, data: {total_received, total_used, current_stock}}
  GET    /api/inventory/:id      Accountant (+Admin)                       {success, data} | 404
  POST   /api/inventory          Admin                         201 {success, data} | 400
  PUT    /api/inventory/:id      Admin                         {success, data} | 404
  DELETE /api/inventory/:id      Admin                {success, message:'Inventory entry removed'} | 404
Unchanged on purpose: 500s carry the error text, as the Express controller did.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_number, js_truthy
from ..sqlcompat import JsError, error_text, execute
from ..validation import check_date, read_amount

log = logging.getLogger("pyrolysis.inventory")
router = APIRouter(prefix="/api/inventory")

# Phase 6: Accountant reads stock purchases (reconciliation); only Admin records them.
READERS = ("Accountant",)
SELECT_ONE = """
    SELECT i.*, s.name as supplier_name
    FROM inventory i
    LEFT JOIN suppliers s ON i.supplier_id = s.id
    WHERE i.id = ?
"""


def _fields(body: Any, holder: str):
    if body is UNDEFINED or body is None:
        raise JsError(f"Cannot destructure property 'supplier_id' of '{holder}' as it is "
                      f"{'undefined' if body is UNDEFINED else 'null'}.")
    return tuple(js_get(body, k) for k in ("supplier_id", "weight", "type", "date"))


def _invalid(weight: Any, date: Any) -> str | None:
    """Audit M4: a positive weight and a real date (a negative receipt would hide tyre stock)."""
    _, err = read_amount(weight, field="Weight")
    return err or check_date(date)


def _failure(err: Exception):
    log.error("Inventory error: %s", err)
    return error_response(500, error_text(err))


@router.get("")
def get_inventories(_: CurrentUser = Depends(require_roles(*READERS))):
    try:
        with connection() as conn:
            rows = execute(conn, """
                SELECT i.*, s.name as supplier_name
                FROM inventory i
                LEFT JOIN suppliers s ON i.supplier_id = s.id
                ORDER BY i.date DESC
            """)
        return api_response({"success": True, "data": rows})
    except Exception as err:
        return _failure(err)


@router.get("/summary")
def get_inventory_summary(_: CurrentUser = Depends(require_roles(*READERS))):
    try:
        with connection() as conn:
            inv = execute(conn, "SELECT SUM(weight) as total_in FROM inventory")
            used = execute(conn, "SELECT SUM(input_tyres) as total_used FROM batches "
                                 "WHERE status IN ('In-Progress', 'Completed')")
        total_in = js_number(inv[0]["total_in"] or 0)
        total_used = js_number(used[0]["total_used"] or 0)
        return api_response({"success": True, "data": {
            "total_received": total_in, "total_used": total_used, "current_stock": total_in - total_used}})
    except Exception as err:
        return _failure(err)


@router.get("/{entry_id}")
def get_inventory(entry_id: str, _: CurrentUser = Depends(require_roles(*READERS))):
    try:
        with connection() as conn:
            rows = execute(conn, SELECT_ONE, [entry_id])
        if not rows:
            return error_response(404, "Inventory entry not found")
        return api_response({"success": True, "data": rows[0]})
    except Exception as err:
        return _failure(err)


@router.post("")
def create_inventory(request: Request, _: CurrentUser = Depends(require_admin)):
    try:
        supplier_id, weight, type_, date = _fields(request.state.body, "req.body")
        if not (js_truthy(weight) and js_truthy(type_) and js_truthy(date)):
            return error_response(400, "Please provide weight, type, and date")
        invalid = _invalid(weight, date)
        if invalid:
            return error_response(400, invalid)
        with transaction() as conn:
            new_id = execute(conn, "INSERT INTO inventory (supplier_id, weight, type, date) VALUES (?, ?, ?, ?)",
                             [supplier_id, weight, type_, date])["insertId"]
            rows = execute(conn, SELECT_ONE, [new_id])
        return api_response({"success": True, "data": rows[0] if rows else None}, status_code=201)
    except Exception as err:
        return _failure(err)


@router.put("/{entry_id}")
def update_inventory(entry_id: str, request: Request,
                     _: CurrentUser = Depends(require_admin)):
    try:
        supplier_id, weight, type_, date = _fields(request.state.body, "data")
        invalid = _invalid(weight, date)
        if invalid:
            return error_response(400, invalid)
        with transaction() as conn:
            affected = execute(conn, "UPDATE inventory SET supplier_id = ?, weight = ?, type = ?, date = ? WHERE id = ?",
                               [supplier_id, weight, type_, date, entry_id])["affectedRows"]
            if affected == 0:
                return error_response(404, "Inventory entry not found")
            rows = execute(conn, SELECT_ONE, [entry_id])
        return api_response({"success": True, "data": rows[0] if rows else None})
    except Exception as err:
        return _failure(err)


@router.delete("/{entry_id}")
def delete_inventory(entry_id: str, _: CurrentUser = Depends(require_admin)):
    try:
        with transaction() as conn:
            affected = execute(conn, "DELETE FROM inventory WHERE id = ?", [entry_id])["affectedRows"]
        if affected == 0:
            return error_response(404, "Inventory entry not found")
        return api_response({"success": True, "message": "Inventory entry removed"})
    except Exception as err:
        return _failure(err)
