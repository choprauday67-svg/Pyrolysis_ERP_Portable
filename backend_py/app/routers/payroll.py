"""/api/payroll — salary advances and the monthly payroll review (migration 006).

  GET    /api/payroll?month=YYYY-MM                 Accountant (+Admin)  {success, period, workers, totals}
  GET    /api/payroll/notifications                 Accountant (+Admin)  {success, period, count, items}
  GET    /api/payroll/export/pdf?month=             Accountant (+Admin)  PDF attachment
  GET    /api/payroll/export/excel?month=           Accountant (+Admin)  .xlsx attachment
  GET    /api/payroll/advances?worker_id=&status=   Accountant (+Admin)  {success, data}
  POST   /api/payroll/advances                      Admin  201 {success, data, schedule}
  POST   /api/payroll/advances/:id/deduct           Admin  {month, amount?}  → Mark as Deducted
  POST   /api/payroll/advances/:id/defer            Admin  {month}           → Defer / skip this month
  DELETE /api/payroll/advances/:id/actions/:month   Admin  undo a month's action (month not approved)
  POST   /api/payroll/advances/:id/void             Admin  {reason?}         → Void (no deductions yet)
  POST   /api/payroll/approve                       Admin  {worker_id, month} → lock the worker's month
                                                    and record the gross salary as a 'Labor' expense

Rules are in app/payroll.py. Every write runs in one transaction under the
'payroll' advisory lock, so two Admins can't act on the same balance at once.
"""

from __future__ import annotations

import logging
import math
from typing import Any

from fastapi import APIRouter, Depends, Request
from starlette.responses import Response

from ..auth import CurrentUser, require_admin, require_roles
from ..dates import add_days, current_month_local, is_valid_date, month_range, today_local
from ..db import advisory_lock, connection, transaction
from ..jsonutil import UNDEFINED, api_response, error_response, js_get, js_number, js_string, js_trim, node_rows
from ..money import from_paise, round2, to_paise
from .. import payroll as pr
from ..payroll_export import payroll_pdf, payroll_workbook
from ..sqlcompat import execute

log = logging.getLogger("pyrolysis.payroll")
router = APIRouter(prefix="/api/payroll")
accountant = require_roles("Accountant")

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_ADVANCE = 10_000_000
LOCK = "payroll"


class _Refusal(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def payroll_expense_date(month: str) -> str:
    """The wage expense's date: the payroll month's last day, or today for the current month."""
    return min(add_days(month_range(month)["end"], -1), today_local())


def _month_param(request: Request) -> str | None:
    month = request.query_params.get("month") or current_month_local()
    return month if pr.valid_period(month) else None


def _body(request: Request) -> dict:
    body = request.state.body
    return body if isinstance(body, dict) else {}


def _valid_id(value: str) -> bool:
    return value.isdigit() and len(value) < 10


def _totals(sheet: list[dict]) -> dict:
    return {
        "gross_salary": from_paise(pr.sum_paise(r["gross_salary"] for r in sheet)),
        "advance_deduction": from_paise(pr.sum_paise(r["advance_deduction"] for r in sheet)),
        "net_pay": from_paise(pr.sum_paise(r["net_pay"] for r in sheet)),
        "workers": len(sheet),
        "approved": sum(1 for r in sheet if r["approved"]),
        "pending_items": sum(r["pending_count"] for r in sheet),
    }


# ── Reads ──────────────────────────────────────────────────────────────────────

@router.get("")
def payroll_month(request: Request, _: CurrentUser = Depends(accountant)):
    month = _month_param(request)
    if month is None:
        return error_response(400, "Month must be YYYY-MM")
    try:
        with connection() as conn:
            sheet = pr.payroll_sheet(conn, month)
        return api_response({"success": True, "period": month, "workers": sheet, "totals": _totals(sheet)})
    except Exception:  # noqa: BLE001
        log.exception("Payroll month error")
        return error_response(500, "Unable to load payroll")


@router.get("/notifications")
def payroll_notifications(_: CurrentUser = Depends(accountant)):
    """From the 1st of each month: the advances due this month that nobody has reviewed yet."""
    period = current_month_local()
    try:
        with connection() as conn:
            items = pr.notifications(conn, period)
        return api_response({"success": True, "period": period, "count": len(items), "items": items})
    except Exception:  # noqa: BLE001
        log.exception("Payroll notifications error")
        return error_response(500, "Unable to load payroll notifications")


@router.get("/export/pdf")
def payroll_export_pdf(request: Request, _: CurrentUser = Depends(accountant)):
    month = _month_param(request)
    if month is None:
        return error_response(400, "Month must be YYYY-MM")
    try:
        with connection() as conn:
            sheet = pr.payroll_sheet(conn, month)
        body = payroll_pdf(month, sheet, _totals(sheet))
        return Response(body, media_type="application/pdf",
                        headers={"Content-Disposition": f'attachment; filename="payroll_{month}.pdf"'})
    except Exception:  # noqa: BLE001
        log.exception("Payroll PDF error")
        return error_response(500, "Unable to export payroll PDF")


@router.get("/export/excel")
def payroll_export_excel(request: Request, _: CurrentUser = Depends(accountant)):
    month = _month_param(request)
    if month is None:
        return error_response(400, "Month must be YYYY-MM")
    try:
        with connection() as conn:
            sheet = pr.payroll_sheet(conn, month)
        body = payroll_workbook(month, sheet, _totals(sheet))
        return Response(body, media_type=XLSX_TYPE,
                        headers={"Content-Disposition": f'attachment; filename="payroll_{month}.xlsx"'})
    except Exception:  # noqa: BLE001
        log.exception("Payroll Excel error")
        return error_response(500, "Unable to export payroll Excel")


@router.get("/advances")
def list_advances(request: Request, _: CurrentUser = Depends(accountant)):
    where, params = [], []
    worker_id = request.query_params.get("worker_id")
    if worker_id:
        if not _valid_id(worker_id):
            return error_response(400, "worker_id must be a number")
        where.append("a.worker_id = ?")
        params.append(worker_id)
    status = request.query_params.get("status")
    if status in ("open", "settled", "void"):
        where.append("a.status = ?")
        params.append(status)
    sql = (f"SELECT {pr.ADVANCE_COLUMNS}, w.name AS worker_name FROM salary_advances a "
           "JOIN workers w ON w.id = a.worker_id")
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY a.advance_date DESC, a.id DESC"
    try:
        with connection() as conn:
            rows = node_rows(execute(conn, sql, params))
        for r in rows:
            r["installment_due"] = pr.installment_due(r)
        return api_response({"success": True, "data": rows})
    except Exception:  # noqa: BLE001
        log.exception("List advances error")
        return error_response(500, "Unable to load advances")


# ── Writes (Admin) ─────────────────────────────────────────────────────────────

def _load_advance(conn, advance_id: str) -> dict:
    rows = node_rows(execute(conn, f"SELECT {pr.ADVANCE_COLUMNS}, w.monthly_salary, w.name AS worker_name "
                                   "FROM salary_advances a JOIN workers w ON w.id = a.worker_id WHERE a.id = ?",
                             [advance_id]))
    if not rows:
        raise _Refusal(404, "Advance not found")
    return rows[0]


def _ensure_month_open(conn, worker_id: Any, month: str) -> None:
    if execute(conn, "SELECT id FROM payroll_records WHERE worker_id = ? AND period = ?", [worker_id, month]):
        raise _Refusal(409, f"Payroll for {month} is already approved for this worker and is locked")


def _run(action):
    try:
        return action()
    except _Refusal as r:
        return error_response(r.status, r.message)
    except Exception:  # noqa: BLE001
        log.exception("Payroll write error")
        return error_response(500, "Unable to save the payroll change")


@router.post("/advances")
def create_advance(request: Request, user: CurrentUser = Depends(require_admin)):
    body = _body(request)
    worker_id = js_string(js_get(body, "worker_id")) if js_get(body, "worker_id") not in (UNDEFINED, None) else ""
    if not _valid_id(worker_id):
        return error_response(400, "Please choose a worker")
    amount = js_number(js_get(body, "amount")) if js_get(body, "amount") not in (UNDEFINED, None, "") else math.nan
    if not (math.isfinite(amount) and 0 < amount <= MAX_ADVANCE):
        return error_response(400, "Advance amount must be above ₹ 0")
    amount = round2(amount)
    if amount <= 0:
        return error_response(400, "Advance amount must be above ₹ 0")
    date = js_get(body, "date")
    if not is_valid_date(date):
        return error_response(400, "Please provide the advance date (YYYY-MM-DD)")
    if date > today_local():
        return error_response(400, "The advance date can't be in the future")
    note = js_get(body, "note")
    note = (js_trim(js_string(note))[:500] or None) if note not in (UNDEFINED, None) else None
    error, schedule = pr.validate_schedule(amount, js_get(body, "schedule_type"),
                                           js_get(body, "installment_amount"), js_get(body, "installment_count"))
    if error:
        return error_response(400, error)
    start_month = js_get(body, "start_month")
    if start_month in (UNDEFINED, None, ""):
        start_month = pr.next_month(date[:7])
    if not pr.valid_period(start_month):
        return error_response(400, "First deduction month must be YYYY-MM")
    if start_month < date[:7]:
        return error_response(400, "The first deduction month can't be before the advance date")

    def act():
        with transaction() as conn:
            advisory_lock(conn, LOCK)
            workers = node_rows(execute(conn, "SELECT id, name, status, monthly_salary FROM workers WHERE id = ?",
                                        [worker_id]))
            if not workers:
                raise _Refusal(404, "Worker not found")
            if workers[0]["status"] != "active":
                raise _Refusal(400, "This worker is inactive. Reactivate them before giving an advance.")
            _ensure_month_open(conn, worker_id, start_month)
            expense_id = execute(conn, "INSERT INTO expenses (type, amount, date) VALUES (?, ?, ?)",
                                 [pr.ADVANCE_EXPENSE_TYPE, amount, date])["insertId"]
            new_id = execute(conn, "INSERT INTO salary_advances (worker_id, expense_id, amount, advance_date, note, "
                                   "schedule_type, installment_amount, installment_count, start_month, remaining, "
                                   "status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)",
                             [worker_id, expense_id, amount, date, note, schedule["schedule_type"],
                              schedule["installment_amount"], schedule["installment_count"], start_month, amount,
                              user.id])["insertId"]
            row = _load_advance(conn, new_id)
        row["installment_due"] = pr.installment_due(row)
        preview = pr.schedule_preview(amount, schedule["schedule_type"], schedule["installment_amount"],
                                      schedule["installment_count"], start_month)
        return api_response({"success": True, "data": row, "schedule": preview,
                             "message": f"Advance of ₹{amount:,.2f} recorded for {row['worker_name']}"},
                            status_code=201)

    return _run(act)


def _month_from_body(request: Request) -> str:
    month = js_get(_body(request), "month")
    if not pr.valid_period(month):
        raise _Refusal(400, "Month must be YYYY-MM")
    return month


def _check_due(conn, adv: dict, month: str) -> None:
    if adv["status"] != "open":
        raise _Refusal(409, f"This advance is {adv['status']}")
    if adv["start_month"] > month:
        raise _Refusal(400, f"This advance is not due until {adv['start_month']}")
    _ensure_month_open(conn, adv["worker_id"], month)
    if execute(conn, "SELECT id FROM advance_actions WHERE advance_id = ? AND period = ?", [adv["id"], month]):
        raise _Refusal(409, f"This advance has already been reviewed for {month}")


@router.post("/advances/{advance_id}/deduct")
def mark_deducted(advance_id: str, request: Request, user: CurrentUser = Depends(require_admin)):
    def act():
        if not _valid_id(advance_id):
            raise _Refusal(404, "Advance not found")
        month = _month_from_body(request)
        raw = js_get(_body(request), "amount")
        with transaction() as conn:
            advisory_lock(conn, LOCK)
            adv = _load_advance(conn, advance_id)
            _check_due(conn, adv, month)
            scheduled = pr.installment_due(adv)
            amount = scheduled if raw in (UNDEFINED, None, "") else js_number(raw)
            if not (math.isfinite(amount) and to_paise(amount) > 0):
                raise _Refusal(400, "Deduction must be above ₹ 0")
            amount = round2(amount)
            if to_paise(amount) > to_paise(adv["remaining"]):
                raise _Refusal(400, f"Deduction can't be more than the remaining balance (₹{adv['remaining']:,.2f})")
            already = node_rows(execute(conn, "SELECT COALESCE(SUM(amount), 0) AS total FROM advance_actions "
                                              "WHERE worker_id = ? AND period = ? AND action = 'deducted'",
                                        [adv["worker_id"], month]))[0]["total"]
            if to_paise(already) + to_paise(amount) > to_paise(adv["monthly_salary"]):
                raise _Refusal(400, "Deductions this month can't be more than the worker's monthly salary")
            remaining = from_paise(to_paise(adv["remaining"]) - to_paise(amount))
            status = "settled" if to_paise(remaining) <= 0 else "open"
            updated = execute(conn, "UPDATE salary_advances SET remaining = ?, status = ?, "
                                    "updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'open' AND remaining = ?",
                              [remaining, status, adv["id"], adv["remaining"]])["affectedRows"]
            if updated == 0:
                raise _Refusal(409, "This advance was changed by someone else. Reload and try again.")
            execute(conn, "INSERT INTO advance_actions (advance_id, worker_id, period, action, scheduled_amount, "
                          "amount, acted_by) VALUES (?, ?, ?, 'deducted', ?, ?, ?)",
                    [adv["id"], adv["worker_id"], month, scheduled, amount, user.id])
            row = _load_advance(conn, advance_id)
        return api_response({"success": True, "data": row,
                             "message": f"₹{amount:,.2f} deducted from {row['worker_name']}'s {month} salary"})

    return _run(act)


@router.post("/advances/{advance_id}/defer")
def defer_month(advance_id: str, request: Request, user: CurrentUser = Depends(require_admin)):
    def act():
        if not _valid_id(advance_id):
            raise _Refusal(404, "Advance not found")
        month = _month_from_body(request)
        with transaction() as conn:
            advisory_lock(conn, LOCK)
            adv = _load_advance(conn, advance_id)
            _check_due(conn, adv, month)
            execute(conn, "INSERT INTO advance_actions (advance_id, worker_id, period, action, scheduled_amount, "
                          "amount, acted_by) VALUES (?, ?, ?, 'deferred', ?, 0, ?)",
                    [adv["id"], adv["worker_id"], month, pr.installment_due(adv), user.id])
            row = _load_advance(conn, advance_id)
        return api_response({"success": True, "data": row,
                             "message": f"Deduction deferred for {month}; the balance carries forward"})

    return _run(act)


@router.delete("/advances/{advance_id}/actions/{month}")
def undo_action(advance_id: str, month: str, _: CurrentUser = Depends(require_admin)):
    def act():
        if not _valid_id(advance_id):
            raise _Refusal(404, "Advance not found")
        if not pr.valid_period(month):
            raise _Refusal(400, "Month must be YYYY-MM")
        with transaction() as conn:
            advisory_lock(conn, LOCK)
            adv = _load_advance(conn, advance_id)
            if adv["status"] == "void":
                raise _Refusal(409, "This advance is void")
            _ensure_month_open(conn, adv["worker_id"], month)
            actions = node_rows(execute(conn, "SELECT id, action, amount FROM advance_actions "
                                              "WHERE advance_id = ? AND period = ?", [advance_id, month]))
            if not actions:
                raise _Refusal(404, f"Nothing was recorded for this advance in {month}")
            action = actions[0]
            if action["action"] == "deducted":
                remaining = from_paise(to_paise(adv["remaining"]) + to_paise(action["amount"]))
                execute(conn, "UPDATE salary_advances SET remaining = ?, status = 'open', "
                              "updated_at = CURRENT_TIMESTAMP WHERE id = ?", [remaining, advance_id])
            execute(conn, "DELETE FROM advance_actions WHERE id = ?", [action["id"]])
            row = _load_advance(conn, advance_id)
        return api_response({"success": True, "data": row, "message": f"{month} review undone"})

    return _run(act)


@router.post("/advances/{advance_id}/void")
def void_advance(advance_id: str, request: Request, user: CurrentUser = Depends(require_admin)):
    def act():
        if not _valid_id(advance_id):
            raise _Refusal(404, "Advance not found")
        reason = js_get(_body(request), "reason")
        reason = (js_trim(js_string(reason))[:300] or None) if reason not in (UNDEFINED, None) else None
        with transaction() as conn:
            advisory_lock(conn, LOCK)
            adv = _load_advance(conn, advance_id)
            if adv["status"] != "open":
                raise _Refusal(409, f"This advance is already {adv['status']}")
            deducted = execute(conn, "SELECT COUNT(*) AS n FROM advance_actions WHERE advance_id = ? "
                                     "AND action = 'deducted'", [advance_id])[0]["n"]
            if int(deducted):
                raise _Refusal(409, "Part of this advance has already been deducted, so it can't be voided. "
                                    "Undo those deductions first (only in months not yet approved).")
            execute(conn, "UPDATE salary_advances SET status = 'void', void_reason = ?, voided_at = CURRENT_TIMESTAMP, "
                          "voided_by = ?, expense_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    [reason, user.id, advance_id])
            # The cash-out record goes with it: a void advance was never paid.
            if adv.get("expense_id") is not None:
                execute(conn, "DELETE FROM expenses WHERE id = ? AND type = ?",
                        [adv["expense_id"], pr.ADVANCE_EXPENSE_TYPE])
            row = _load_advance(conn, advance_id)
        return api_response({"success": True, "data": row, "message": "Advance voided"})

    return _run(act)


@router.post("/approve")
def approve_salary(request: Request, user: CurrentUser = Depends(require_admin)):
    def act():
        body = _body(request)
        worker_id = js_string(js_get(body, "worker_id")) if js_get(body, "worker_id") not in (UNDEFINED, None) else ""
        if not _valid_id(worker_id):
            raise _Refusal(400, "Please choose a worker")
        month = _month_from_body(request)
        if month > current_month_local():
            raise _Refusal(400, "A future month can't be approved yet")
        with transaction() as conn:
            advisory_lock(conn, LOCK)
            workers = node_rows(execute(conn, "SELECT id, name, monthly_salary FROM workers WHERE id = ?",
                                        [worker_id]))
            if not workers:
                raise _Refusal(404, "Worker not found")
            w = workers[0]
            _ensure_month_open(conn, worker_id, month)
            items = pr.due_advances(conn, month, worker_id)
            pending = [i for i in items if i.get("action_id") is None]
            if pending:
                raise _Refusal(409, f"Resolve every advance due in {month} first "
                                    f"({len(pending)} still to mark as deducted, defer or void)")
            deduction = from_paise(pr.sum_paise(i.get("action_amount") for i in items if i.get("action") == "deducted"))
            gross = round2(w["monthly_salary"])
            if to_paise(deduction) > to_paise(gross):  # the salary was lowered after the deduction
                raise _Refusal(409, f"The deductions for {month} (₹{deduction:,.2f}) are more than the salary "
                                    f"(₹{gross:,.2f}). Undo a deduction and enter a smaller amount.")
            net = from_paise(to_paise(gross) - to_paise(deduction))
            # The wage cost of the month is the GROSS salary: the part recovered from an
            # advance was paid out earlier as cash (an advance receivable, never in
            # profit), so booking gross here counts every rupee of wages exactly once.
            # payroll_records.expense_id is UNIQUE and (worker_id, period) is UNIQUE,
            # so one approval records one expense; it is dated in the payroll month.
            expense_id = None
            if to_paise(gross) > 0:
                expense_id = execute(conn, "INSERT INTO expenses (type, amount, date) VALUES (?, ?, ?)",
                                     [pr.PAYROLL_EXPENSE_TYPE, gross, payroll_expense_date(month)])["insertId"]
            execute(conn, "INSERT INTO payroll_records (worker_id, period, gross_salary, advance_deduction, net_pay, "
                          "expense_id, status, approved_by) VALUES (?, ?, ?, ?, ?, ?, 'approved', ?)",
                    [worker_id, month, gross, deduction, net, expense_id, user.id])
            record = node_rows(execute(conn, "SELECT * FROM payroll_records WHERE worker_id = ? AND period = ?",
                                       [worker_id, month]))[0]
        return api_response({"success": True, "data": record,
                             "message": f"Salary for {w['name']} approved for {month}: net ₹{net:,.2f}"})

    return _run(act)
