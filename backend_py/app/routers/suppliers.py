"""/api/suppliers — ported from backend/routes/supplierRoutes.js,
controllers/supplierController.js and models/supplierModel.js (removed).

  GET    /api/suppliers      Accountant (+Admin)  {success, data: rows}  newest first
  POST   /api/suppliers      Accountant (+Admin)  201 {success, message:'Supplier added', data} | 400 | 409
  PUT    /api/suppliers/:id  Accountant (+Admin)  {success, message:'Supplier updated', data} | 400 | 404 | 409
  DELETE /api/suppliers/:id  Admin                {success, message:'Supplier removed'} | 404
SQL is the Express SQL, unchanged (app/sqlcompat.py).
"""

from __future__ import annotations

import logging
import re
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_trim, js_truthy
from ..sqlcompat import execute

log = logging.getLogger("pyrolysis.suppliers")
router = APIRouter(prefix="/api/suppliers")

PHONE_RE = re.compile(r"[0-9]{10}")


def _trim(value: Any) -> str:
    """`value.trim()`: a truthy non-string has no trim() and throws (→ the handler's 500)."""
    if not isinstance(value, str):
        raise TypeError("value.trim is not a function")
    return js_trim(value)


def _fields(body: Any):
    """`const { name, contact, location } = req.body` (throws on a missing body)."""
    if body is UNDEFINED or body is None:
        raise TypeError("Cannot destructure property 'name' of 'req.body' as it is undefined.")
    return js_get(body, "name"), js_get(body, "contact"), js_get(body, "location")


def _validate(name: Any, contact: Any) -> list[str]:
    errors = []
    if not js_truthy(name) or not _trim(name):
        errors.append("Supplier name is required.")
    if not js_truthy(contact) or not _trim(contact):
        errors.append("Phone number is required.")
    elif not PHONE_RE.fullmatch(_trim(contact)):
        errors.append("Enter a valid 10-digit phone number.")
    return errors


@router.get("")
def get_suppliers(_: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT * FROM suppliers ORDER BY id DESC")
        return api_response({"success": True, "data": rows})
    except Exception:
        log.exception("Supplier fetch error")
        return error_response(500, "Error fetching suppliers")


@router.post("")
def create_supplier(request: Request, _: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        name, contact, location = _fields(request.state.body)
        errors = _validate(name, contact)
        if errors:
            return error_response(400, " ".join(errors))
        with transaction() as conn:
            existing = execute(conn, "SELECT id FROM suppliers WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != COALESCE(?, -1)",
                               [_trim(name), None])
            if existing:
                return error_response(409, "Supplier already exists.")
            new_id = execute(conn, "INSERT INTO suppliers (name, contact, location) VALUES (?, ?, ?)",
                             [_trim(name), _trim(contact), location])["insertId"]
            rows = execute(conn, "SELECT * FROM suppliers WHERE id = ?", [new_id])
        return api_response({"success": True, "message": "Supplier added", "data": rows[0] if rows else None},
                            status_code=201)
    except Exception:
        log.exception("Supplier create error")
        return error_response(500, "Error adding supplier")


@router.put("/{supplier_id}")
def update_supplier(supplier_id: str, request: Request, _: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        name, contact, location = _fields(request.state.body)
        errors = _validate(name, contact)
        if errors:
            return error_response(400, " ".join(errors))
        with transaction() as conn:
            existing = execute(conn, "SELECT id FROM suppliers WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != COALESCE(?, -1)",
                               [_trim(name), supplier_id])
            if existing:
                return error_response(409, "Supplier already exists.")
            affected = execute(conn, "UPDATE suppliers SET name = ?, contact = ?, location = ? WHERE id = ?",
                               [_trim(name), _trim(contact), location, supplier_id])["affectedRows"]
            if affected == 0:
                return error_response(404, "Supplier not found")
            rows = execute(conn, "SELECT * FROM suppliers WHERE id = ?", [supplier_id])
        return api_response({"success": True, "message": "Supplier updated", "data": rows[0] if rows else None})
    except Exception:
        log.exception("Supplier update error")
        return error_response(500, "Error updating supplier")


@router.delete("/{supplier_id}")
def delete_supplier(supplier_id: str, _: CurrentUser = Depends(require_admin)):
    try:
        with transaction() as conn:
            affected = execute(conn, "DELETE FROM suppliers WHERE id = ?", [supplier_id])["affectedRows"]
        if affected == 0:
            return error_response(404, "Supplier not found")
        return api_response({"success": True, "message": "Supplier removed"})
    except Exception:
        log.exception("Supplier delete error")
        return error_response(500, "Error removing supplier")
