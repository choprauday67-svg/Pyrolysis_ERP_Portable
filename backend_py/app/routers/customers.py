"""/api/customers — ported from backend/routes/customerRoutes.js,
controllers/customerController.js and models/customerModel.js (removed).

Contract (unchanged):
  GET    /api/customers      Accountant (+Admin)  200 {success, customers}  ordered by name
  GET    /api/customers/:id  Accountant (+Admin)  200 {success, customer} | 404
  POST   /api/customers      Accountant (+Admin)  201 {success, customerId} | 400
  PUT    /api/customers/:id  Accountant (+Admin)  200 {success, message:'Customer updated'} | 400 | 404
  DELETE /api/customers/:id  Admin only           200 {success, message:'Customer deleted'} | 404
Database errors give the same 500 messages as Express. A duplicate GST number
is still a 500 "Unable to create customer" / "Unable to update customer", as
before (see docs/KNOWN_ISSUES.md).
Path ids are passed to PostgreSQL as text, as node-pg does, so a non-numeric
id fails in the database and gets the same 500 as before.
"""

from __future__ import annotations

import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy import Integer, bindparam, delete, insert, literal_column, select, update

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_truthy, pg_param
from ..tables import customers

log = logging.getLogger("pyrolysis.customers")

router = APIRouter(prefix="/api/customers")

REQUIRED_MESSAGE = "Name, GST number, and address are required"


class CustomerWrite(BaseModel):
    """The four columns a write sets, as node-pg would bind them (text or NULL)."""

    name: str
    gst_number: str
    address: str
    phone: Optional[str] = None


def _read_payload(body: Any) -> CustomerWrite | None:
    """`const { name, gst_number, address, phone } = req.body` + the truthiness check.

    Raises TypeError for a missing body (destructuring `undefined` throws in
    Express, which ended in the handler's 500). Returns None when a required
    field is missing or falsy (→ 400).
    """
    if body is UNDEFINED or body is None:
        raise TypeError("Cannot destructure the request body")
    name, gst, address, phone = (js_get(body, k) for k in ("name", "gst_number", "address", "phone"))
    if not (js_truthy(name) and js_truthy(gst) and js_truthy(address)):
        return None
    return CustomerWrite(name=pg_param(name), gst_number=pg_param(gst),
                         address=pg_param(address), phone=pg_param(phone))


def _id_param(customer_id: str):
    # The path text goes to PostgreSQL as text cast to integer ('5' → 5;
    # 'abc' fails in the database → the handler's 500, as with node-pg).
    return bindparam("id", customer_id, type_=Integer)


def _all_columns():
    return select(literal_column("*")).select_from(customers)


@router.get("")
def get_all_customers(_: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        with connection() as conn:
            rows = conn.execute(_all_columns().order_by(customers.c.name.asc())).mappings().all()
        return api_response({"success": True, "customers": [dict(r) for r in rows]})
    except Exception:
        log.exception("Customer fetch error")
        return error_response(500, "Unable to read customer records")


@router.get("/{customer_id}")
def get_customer_by_id(customer_id: str, _: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        with connection() as conn:
            row = conn.execute(_all_columns().where(customers.c.id == _id_param(customer_id))).mappings().first()
        if row is None:
            return error_response(404, "Customer not found")
        return api_response({"success": True, "customer": dict(row)})
    except Exception:
        log.exception("Customer fetch error")
        return error_response(500, "Unable to read customer record")


@router.post("")
def create_customer(request: Request, _: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        data = _read_payload(request.state.body)
        if data is None:
            return error_response(400, REQUIRED_MESSAGE)
        with transaction() as conn:
            new_id = conn.execute(
                insert(customers).values(**data.model_dump()).returning(customers.c.id)
            ).scalar_one()
        return api_response({"success": True, "customerId": new_id}, status_code=201)
    except Exception:
        log.exception("Customer create error")
        return error_response(500, "Unable to create customer")


@router.put("/{customer_id}")
def update_customer(customer_id: str, request: Request,
                    _: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        data = _read_payload(request.state.body)
        if data is None:
            return error_response(400, REQUIRED_MESSAGE)
        with transaction() as conn:
            # Same columns as before: updated_at is not touched (unchanged behaviour).
            result = conn.execute(
                update(customers).where(customers.c.id == _id_param(customer_id))
                .values(**data.model_dump()),
            )
        if not result.rowcount:
            return error_response(404, "Customer not found")
        return api_response({"success": True, "message": "Customer updated"})
    except Exception:
        log.exception("Customer update error")
        return error_response(500, "Unable to update customer")


@router.delete("/{customer_id}")
def delete_customer(customer_id: str, _: CurrentUser = Depends(require_admin)):
    try:
        with transaction() as conn:
            result = conn.execute(delete(customers).where(customers.c.id == _id_param(customer_id)))
        if not result.rowcount:
            return error_response(404, "Customer not found")
        return api_response({"success": True, "message": "Customer deleted"})
    except Exception:
        log.exception("Customer delete error")
        return error_response(500, "Unable to delete customer")
