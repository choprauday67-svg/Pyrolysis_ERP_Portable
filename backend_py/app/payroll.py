"""Worker salary advances and the monthly payroll review (migration 006).

Rules (no attendance, no pro-rata — each worker has a fixed monthly salary):
  • An advance is cash paid out: an `expenses` row with type 'salary_advance'
    (left out of the P&L by app/finance.py — it is an advance receivable, not
    a wage expense) plus a `salary_advances` row holding the balance still to
    recover and the deduction schedule:
        full   the whole remaining balance at the next payroll (default)
        fixed  a fixed ₹ amount per month
        split  the advance over N months: ceil(amount / N) in paise per month
    Every installment is capped at the remaining balance, so the last one is
    whatever is left.
  • From `start_month` on, an open advance is DUE in every payroll month until
    it is settled or voided. Nothing is deducted silently: for each due month
    the Admin records an explicit action — `deducted` (the scheduled amount or
    an edited one) or `deferred` (balance carried forward).
  • A worker's month can be approved only when every advance due that month
    has an action; the approved `payroll_records` row is locked (no further
    actions, undo or approval for that worker and month).
  • Approval records the worker's GROSS monthly salary as a 'Labor' expense
    (payroll_records.expense_id, UNIQUE): wages count once in profit — the part
    recovered from an advance is not double-counted, since the advance itself
    never counted.
Money is handled in integer paise with app/money.py.
"""

from __future__ import annotations

import math
from typing import Any, Iterable

from sqlalchemy import Connection

from .dates import is_valid_month
from .jsonutil import UNDEFINED, js_number, node_rows
from .money import from_paise, to_paise
from .sqlcompat import execute

ADVANCE_EXPENSE_TYPE = "salary_advance"
# Approving a worker's month records the gross salary as this expense type
# (the existing "Labour and wages" category of the expense form).
PAYROLL_EXPENSE_TYPE = "Labor"
SCHEDULE_TYPES = ("full", "fixed", "split")
WORKER_STATUSES = ("active", "inactive")


def next_month(month: str) -> str:
    y, m = (int(p) for p in month.split("-"))
    y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return f"{y:04d}-{m:02d}"


def installment_due(advance: dict) -> float:
    """The installment scheduled for the next due month, in rupees (0 when nothing is left)."""
    remaining = to_paise(advance.get("remaining"))
    if remaining <= 0 or advance.get("status") not in (None, "open"):
        return 0.0
    kind = advance.get("schedule_type") or "full"
    if kind == "fixed":
        per = to_paise(advance.get("installment_amount"))
    elif kind == "split":
        count = int(js_number(advance.get("installment_count")) or 1)
        per = float(math.ceil(to_paise(advance.get("amount")) / max(count, 1)))
    else:
        per = remaining
    if per <= 0:
        per = remaining
    return from_paise(min(per, remaining))


def schedule_preview(amount: Any, schedule_type: str, installment_amount: Any = None,
                     installment_count: Any = None, start_month: str | None = None,
                     max_months: int = 120) -> list[dict]:
    """The installments an advance would produce if every month were deducted as scheduled."""
    adv = {"amount": amount, "remaining": amount, "schedule_type": schedule_type,
           "installment_amount": installment_amount, "installment_count": installment_count, "status": "open"}
    month = start_month
    out: list[dict] = []
    while to_paise(adv["remaining"]) > 0 and len(out) < max_months:
        due = installment_due(adv)
        if due <= 0:
            break
        adv["remaining"] = from_paise(to_paise(adv["remaining"]) - to_paise(due))
        out.append({"month": month, "amount": due, "remaining_after": adv["remaining"]})
        if month:
            month = next_month(month)
    return out


def validate_schedule(body_amount: float, schedule_type: Any, installment_amount: Any,
                      installment_count: Any) -> tuple[str | None, dict]:
    """→ (error message or None, normalised schedule fields)."""
    kind = schedule_type if schedule_type not in (UNDEFINED, None, "") else "full"
    if kind not in SCHEDULE_TYPES:
        return "Deduction schedule must be full, fixed or split", {}
    fields: dict = {"schedule_type": kind, "installment_amount": None, "installment_count": None}
    if kind == "fixed":
        per = js_number(installment_amount)
        if not (math.isfinite(per) and per > 0):
            return "Enter the fixed monthly deduction (above ₹ 0)", {}
        if to_paise(per) > to_paise(body_amount):
            return "The monthly deduction can't be more than the advance", {}
        fields["installment_amount"] = from_paise(to_paise(per))
    elif kind == "split":
        n = js_number(installment_count)
        if not (math.isfinite(n) and n == int(n) and 1 <= n <= 60):
            return "Number of months must be a whole number from 1 to 60", {}
        fields["installment_count"] = int(n)
    return None, fields


def valid_period(value: Any) -> bool:
    return is_valid_month(value)


# ── Database reads ─────────────────────────────────────────────────────────────

ADVANCE_COLUMNS = ("a.id, a.worker_id, a.expense_id, a.amount, a.advance_date, a.note, a.schedule_type, "
                   "a.installment_amount, a.installment_count, a.start_month, a.remaining, a.status, "
                   "a.void_reason, a.created_at")


def due_advances(conn: Connection, period: str, worker_id: Any = None) -> list[dict]:
    """Open advances due in `period` (start_month on or before it), with the action taken for it, if any.

    An advance settled or voided by an action in this very period still shows
    (with its action) so the month's review keeps its history."""
    sql = (f"SELECT {ADVANCE_COLUMNS}, w.name AS worker_name, "
           "x.id AS action_id, x.action AS action, x.amount AS action_amount, x.scheduled_amount AS action_scheduled "
           "FROM salary_advances a JOIN workers w ON w.id = a.worker_id "
           "LEFT JOIN advance_actions x ON x.advance_id = a.id AND x.period = ? "
           "WHERE a.start_month <= ? AND (a.status = 'open' OR x.id IS NOT NULL)")
    params: list = [period, period]
    if worker_id is not None:
        sql += " AND a.worker_id = ?"
        params.append(worker_id)
    sql += " ORDER BY a.advance_date, a.id"
    rows = node_rows(execute(conn, sql, params))
    for r in rows:
        if r.get("action_id") is None:
            r["installment_due"] = installment_due(r)
            r["remaining_before"] = r["remaining"]
        else:
            r["installment_due"] = r.get("action_scheduled")
            # the balance before this month's action
            r["remaining_before"] = from_paise(to_paise(r["remaining"]) + to_paise(r.get("action_amount")))
    return rows


def approved_workers(conn: Connection, period: str) -> dict[int, dict]:
    rows = node_rows(execute(conn, "SELECT * FROM payroll_records WHERE period = ?", [period]))
    return {int(r["worker_id"]): r for r in rows}


def notifications(conn: Connection, period: str) -> list[dict]:
    """Advances due in `period` that are still unreviewed, for workers whose month is not approved."""
    approved = approved_workers(conn, period)
    items = []
    for r in due_advances(conn, period):
        if r.get("action_id") is not None or int(r["worker_id"]) in approved:
            continue
        items.append({
            "advance_id": r["id"],
            "worker_id": r["worker_id"],
            "worker_name": r["worker_name"],
            "advance_date": r["advance_date"],
            "note": r.get("note"),
            "amount": r["amount"],
            "remaining": r["remaining"],
            "installment_due": r["installment_due"],
            "schedule_type": r["schedule_type"],
        })
    return items


def payroll_sheet(conn: Connection, period: str) -> list[dict]:
    """One row per worker for the month: active workers, plus anyone with advances due or an approved record."""
    approved = approved_workers(conn, period)
    due = due_advances(conn, period)
    by_worker: dict[int, list[dict]] = {}
    for r in due:
        by_worker.setdefault(int(r["worker_id"]), []).append(r)
    workers = node_rows(execute(conn, "SELECT id, name, phone, designation, monthly_salary, status FROM workers "
                                      "ORDER BY name, id"))
    sheet = []
    for w in workers:
        wid = int(w["id"])
        if w["status"] != "active" and wid not in by_worker and wid not in approved:
            continue
        items = by_worker.get(wid, [])
        record = approved.get(wid)
        deducted = sum_paise(i.get("action_amount") for i in items if i.get("action") == "deducted")
        pending = [i for i in items if i.get("action_id") is None]
        gross = record["gross_salary"] if record else w["monthly_salary"]
        deduction = record["advance_deduction"] if record else from_paise(deducted)
        sheet.append({
            "worker": w,
            "gross_salary": gross,
            "advance_deduction": deduction,
            "net_pay": record["net_pay"] if record else from_paise(to_paise(gross) - to_paise(deduction)),
            "items": items,
            "pending_count": len(pending),
            "approved": record is not None,
            "record": record,
            "can_approve": record is None and not pending,
        })
    return sheet


def sum_paise(values: Iterable[Any]) -> float:
    total = 0.0
    for v in values:
        total += to_paise(v)
    return total
