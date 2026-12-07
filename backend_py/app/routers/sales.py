"""/api/sales — product dispatches. Ported from backend/routes/salesRoutes.js
and controllers/salesController.js (removed); models/salesModel.js keeps
create (order shipping) and getBuyerInsights (reports).

  GET    /api/sales      Accountant (+Admin)                       {success, data}
  GET    /api/sales/:id  Accountant (+Admin)                       {success, data} | 404
  POST   /api/sales      Admin                                     201 {success, data} | 400
  PUT    /api/sales/:id  Admin                                     {success, data} | 404
  DELETE /api/sales/:id  Admin  {success, message:'Sale record removed'} | 404
Production Employees never see prices: their responses carry only id,
product_type, quantity, buyer, date, created_at, and they cannot change
price_per_unit. Unchanged on purpose: 500s carry the error text.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_number, js_truthy
from ..sqlcompat import JsError, error_text, execute

log = logging.getLogger("pyrolysis.sales")
router = APIRouter(prefix="/api/sales")

# Phase 6: sales rows are stock-outs (plant floor). Accountant reads them; only Admin records them.
ROLES = ("Accountant",)
PE_FIELDS = ("id", "product_type", "quantity", "buyer", "date", "created_at")


def _is_prod_emp(user: CurrentUser) -> bool:
    return user.role == "Production Employee"


def _for_role(row: dict | None, user: CurrentUser):
    if row is None:
        # newSale.id on undefined in Express
        raise JsError("Cannot read properties of undefined (reading 'id')")
    return {k: row.get(k) for k in PE_FIELDS} if _is_prod_emp(user) else row


def _failure(err: Exception):
    log.error("Sales error: %s", err)
    return error_response(500, error_text(err))


def _read(conn, sale_id: Any):
    rows = execute(conn, "SELECT * FROM sales WHERE id = ?", [sale_id])
    return rows[0] if rows else None


@router.get("")
def get_sales(user: CurrentUser = Depends(require_roles(*ROLES))):
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT * FROM sales ORDER BY date DESC")
        if _is_prod_emp(user):
            rows = [{k: r.get(k) for k in PE_FIELDS} for r in rows]
        return api_response({"success": True, "data": rows})
    except Exception as err:
        return _failure(err)


@router.get("/{sale_id}")
def get_sale(sale_id: str, user: CurrentUser = Depends(require_roles(*ROLES))):
    try:
        with connection() as conn:
            sale = _read(conn, sale_id)
        if sale is None:
            return error_response(404, "Sale record not found")
        return api_response({"success": True, "data": _for_role(sale, user)})
    except Exception as err:
        return _failure(err)


@router.post("")
def create_sale(request: Request, user: CurrentUser = Depends(require_admin)):
    try:
        body = request.state.body
        if body is UNDEFINED or body is None:
            raise JsError("Cannot destructure property 'product_type' of 'req.body' as it is "
                          f"{'undefined' if body is UNDEFINED else 'null'}.")
        product_type, quantity, price, buyer, date = (
            js_get(body, k) for k in ("product_type", "quantity", "price_per_unit", "buyer", "date"))
        if not (js_truthy(product_type) and js_truthy(quantity) and js_truthy(buyer) and js_truthy(date)):
            return error_response(400, "Please provide required fields: product_type, quantity, buyer, date")
        has_price = price is not UNDEFINED and price is not None
        if not _is_prod_emp(user) and not has_price:
            return error_response(400, "Please provide price_per_unit")
        final_price = js_number(price) if has_price else 0
        with transaction() as conn:
            new_id = execute(conn,
                             "INSERT INTO sales (product_type, quantity, price_per_unit, buyer, date, booking_id) "
                             "VALUES (?, ?, ?, ?, ?, ?)",
                             [product_type, quantity, final_price, buyer, date, None])["insertId"]
            sale = _read(conn, new_id)
        return api_response({"success": True, "data": _for_role(sale, user)}, status_code=201)
    except Exception as err:
        return _failure(err)


@router.put("/{sale_id}")
def update_sale(sale_id: str, request: Request, user: CurrentUser = Depends(require_admin)):
    try:
        with transaction() as conn:
            existing = _read(conn, sale_id)
            if existing is None:
                return error_response(404, "Sale record not found")
            body = request.state.body
            if body is UNDEFINED or body is None:
                raise JsError("Cannot read properties of "
                              f"{'undefined' if body is UNDEFINED else 'null'} (reading 'product_type')")
            get = lambda k: js_get(body, k)  # noqa: E731
            payload = [
                get("product_type") if js_truthy(get("product_type")) else existing["product_type"],
                get("quantity") if get("quantity") is not UNDEFINED else existing["quantity"],
                existing["price_per_unit"] if _is_prod_emp(user) else (
                    get("price_per_unit") if get("price_per_unit") is not UNDEFINED else existing["price_per_unit"]),
                get("buyer") if js_truthy(get("buyer")) else existing["buyer"],
                get("date") if js_truthy(get("date")) else existing["date"],
            ]
            affected = execute(conn, "UPDATE sales SET product_type = ?, quantity = ?, price_per_unit = ?, "
                                     "buyer = ?, date = ? WHERE id = ?", payload + [sale_id])["affectedRows"]
            if affected == 0:
                return error_response(404, "Sale record not found")
            sale = _read(conn, sale_id)
        return api_response({"success": True, "data": _for_role(sale, user)})
    except Exception as err:
        return _failure(err)


@router.delete("/{sale_id}")
def delete_sale(sale_id: str, _: CurrentUser = Depends(require_admin)):
    try:
        with transaction() as conn:
            affected = execute(conn, "DELETE FROM sales WHERE id = ?", [sale_id])["affectedRows"]
        if affected == 0:
            return error_response(404, "Sale record not found")
        return api_response({"success": True, "message": "Sale record removed"})
    except Exception as err:
        return _failure(err)
