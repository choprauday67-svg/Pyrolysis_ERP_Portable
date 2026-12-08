"""/api/expenses — ported from backend/routes/expenseRoutes.js,
controllers/expenseController.js and models/expenseModel.js (removed).

  GET    /api/expenses      Accountant (+Admin)  {success, data: rows} newest date first
  GET    /api/expenses/:id  Accountant (+Admin)  {success, data} | 404
  POST   /api/expenses      Accountant (+Admin)  201 {success, data} | 400
  PUT    /api/expenses/:id  Accountant (+Admin)  {success, data} | 404
  DELETE /api/expenses/:id  Admin                {success, message:'Expense record removed'} | 404
Unchanged on purpose: a failure returns 500 with the error text, as the
Express controller did (PostgreSQL's message for database errors); see
docs/KNOWN_ISSUES.md. PUT sets type, amount and date from the body as given.
Audit M4: amount must be a number > 0 and date a real YYYY-MM-DD date (400).
Salary advances (type 'salary_advance', migration 006) are created, voided and
deducted only through /api/payroll (Admin): here POST/PUT refuse that type (400)
and PUT/DELETE refuse an advance's row (409), so its balance can't drift. The
'Labor' expense an approved payroll month records (payroll_records.expense_id)
is locked the same way (409): the approved month is final.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, Request

from ..auth import CurrentUser, require_admin, require_roles
from ..db import connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_truthy
from ..payroll import ADVANCE_EXPENSE_TYPE
from ..sqlcompat import db_error_message, execute
from ..validation import check_date, read_amount

log = logging.getLogger("pyrolysis.expenses")
router = APIRouter(prefix="/api/expenses")


class _JsError(Exception):
    """An error whose message the Express controller would have sent as-is."""


def _fields(body: Any, holder: str):
    if body is UNDEFINED or body is None:
        raise _JsError(f"Cannot destructure property 'type' of '{holder}' as it is "
                       f"{'undefined' if body is UNDEFINED else 'null'}.")
    return js_get(body, "type"), js_get(body, "amount"), js_get(body, "date")


ADVANCE_TYPE_MESSAGE = "Salary advances are recorded with the employee advance form (Admin only)"
ADVANCE_ROW_MESSAGE = "This is a salary advance. Change or void it from Payroll instead."
PAYROLL_ROW_MESSAGE = "This wage expense was recorded by an approved payroll month and is locked."


def _locked_row(conn, expense_id: str) -> str | None:
    """Why this expense can't be changed here (a salary advance or an approved payroll's wages), or None."""
    rows = execute(conn, "SELECT e.type, (SELECT COUNT(*) FROM payroll_records p WHERE p.expense_id = e.id) AS payroll "
                         "FROM expenses e WHERE e.id = ?", [expense_id])
    if not rows:
        return None
    if rows[0].get("type") == ADVANCE_EXPENSE_TYPE:
        return ADVANCE_ROW_MESSAGE
    return PAYROLL_ROW_MESSAGE if int(rows[0].get("payroll") or 0) else None


def _invalid(amount: Any, date: Any) -> str | None:
    """Audit M4: a positive amount and a real date (a negative expense would inflate profit)."""
    _, err = read_amount(amount, field="Amount")
    return err or check_date(date)


def _failure(err: Exception):
    log.error("Expense error: %s", err)
    return error_response(500, str(err) if isinstance(err, _JsError) else db_error_message(err))


@router.get("")
def get_expenses(_: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT * FROM expenses ORDER BY date DESC")
        return api_response({"success": True, "data": rows})
    except Exception as err:
        return _failure(err)


@router.get("/{expense_id}")
def get_expense(expense_id: str, _: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT * FROM expenses WHERE id = ?", [expense_id])
        if not rows:
            return error_response(404, "Expense record not found")
        return api_response({"success": True, "data": rows[0]})
    except Exception as err:
        return _failure(err)


@router.post("")
def create_expense(request: Request, _: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        type_, amount, date = _fields(request.state.body, "req.body")
        if not (js_truthy(type_) and js_truthy(amount) and js_truthy(date)):
            return error_response(400, "Please provide type, amount, and date")
        if type_ == ADVANCE_EXPENSE_TYPE:
            return error_response(400, ADVANCE_TYPE_MESSAGE)
        invalid = _invalid(amount, date)
        if invalid:
            return error_response(400, invalid)
        with transaction() as conn:
            new_id = execute(conn, "INSERT INTO expenses (type, amount, date) VALUES (?, ?, ?)",
                             [type_, amount, date])["insertId"]
            rows = execute(conn, "SELECT * FROM expenses WHERE id = ?", [new_id])
        return api_response({"success": True, "data": rows[0] if rows else None}, status_code=201)
    except Exception as err:
        return _failure(err)


@router.put("/{expense_id}")
def update_expense(expense_id: str, request: Request, _: CurrentUser = Depends(require_roles("Accountant"))):
    try:
        type_, amount, date = _fields(request.state.body, "data")
        if type_ == ADVANCE_EXPENSE_TYPE:
            return error_response(400, ADVANCE_TYPE_MESSAGE)
        invalid = _invalid(amount, date)
        if invalid:
            return error_response(400, invalid)
        with transaction() as conn:
            locked = _locked_row(conn, expense_id)
            if locked:
                return error_response(409, locked)
            affected = execute(conn, "UPDATE expenses SET type = ?, amount = ?, date = ? WHERE id = ?",
                               [type_, amount, date, expense_id])["affectedRows"]
            if affected == 0:
                return error_response(404, "Expense record not found")
            rows = execute(conn, "SELECT * FROM expenses WHERE id = ?", [expense_id])
        return api_response({"success": True, "data": rows[0] if rows else None})
    except Exception as err:
        return _failure(err)


@router.delete("/{expense_id}")
def delete_expense(expense_id: str, _: CurrentUser = Depends(require_admin)):
    try:
        with transaction() as conn:
            locked = _locked_row(conn, expense_id)
            if locked:
                return error_response(409, locked)
            affected = execute(conn, "DELETE FROM expenses WHERE id = ?", [expense_id])["affectedRows"]
        if affected == 0:
            return error_response(404, "Expense record not found")
        return api_response({"success": True, "message": "Expense record removed"})
    except Exception as err:
        return _failure(err)
