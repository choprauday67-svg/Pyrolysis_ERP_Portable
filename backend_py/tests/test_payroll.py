"""Worker salary advances and payroll review (migration 006).

Run from backend_py/:   .venv\\Scripts\\python -m unittest discover -s tests -v

Guarded fake database: DATABASE_URL points at a blocked host, app.db's
create_engine raises, and the app's engine is an in-memory SQLite database
holding just the tables these endpoints use. No real database is reachable.
"""

from __future__ import annotations

import logging
import os
import sys
import unittest
from pathlib import Path

os.environ["DATABASE_URL"] = "postgresql://blocked:blocked@blocked.invalid:1/blocked"
os.environ["JWT_SECRET"] = "t" * 48 + "-payroll-tests-only"
os.environ["DISABLE_STARTUP_TASKS"] = "true"
for _k in [k for k in os.environ if k.startswith("ZOHO_") or k.startswith("PG") or k == "POSTGRES_URL"]:
    del os.environ[_k]
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
logging.getLogger("httpx").setLevel(logging.WARNING)

from sqlalchemy import create_engine, event, text  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

import app.db as db  # noqa: E402
from app import payroll as pr  # noqa: E402

SCHEMA = """
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT, role TEXT, is_active INTEGER DEFAULT 1,
                    token_version INTEGER DEFAULT 0);
CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, amount NUMERIC NOT NULL,
                       date TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                       updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, taxable_amount NUMERIC, cgst NUMERIC, sgst NUMERIC,
                       igst NUMERIC, total_amount NUMERIC, payment_status TEXT, invoice_date TEXT);
CREATE TABLE workers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT, designation TEXT,
                      monthly_salary NUMERIC NOT NULL CHECK (monthly_salary >= 0),
                      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')), notes TEXT,
                      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE salary_advances (id INTEGER PRIMARY KEY AUTOINCREMENT,
    worker_id INTEGER NOT NULL REFERENCES workers(id) ON DELETE RESTRICT,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL, amount NUMERIC NOT NULL CHECK (amount > 0),
    advance_date TEXT NOT NULL, note TEXT, schedule_type TEXT NOT NULL CHECK (schedule_type IN ('full','fixed','split')),
    installment_amount NUMERIC, installment_count INTEGER, start_month TEXT NOT NULL,
    remaining NUMERIC NOT NULL CHECK (remaining >= 0),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled','void')), void_reason TEXT,
    voided_at TEXT, voided_by INTEGER, created_by INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE advance_actions (id INTEGER PRIMARY KEY AUTOINCREMENT,
    advance_id INTEGER NOT NULL REFERENCES salary_advances(id), worker_id INTEGER NOT NULL REFERENCES workers(id),
    period TEXT NOT NULL, action TEXT NOT NULL CHECK (action IN ('deducted','deferred')),
    scheduled_amount NUMERIC NOT NULL DEFAULT 0, amount NUMERIC NOT NULL DEFAULT 0 CHECK (amount >= 0),
    acted_by INTEGER, acted_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE (advance_id, period));
CREATE TABLE payroll_records (id INTEGER PRIMARY KEY AUTOINCREMENT, worker_id INTEGER NOT NULL REFERENCES workers(id),
    period TEXT NOT NULL, gross_salary NUMERIC NOT NULL, advance_deduction NUMERIC NOT NULL DEFAULT 0,
    net_pay NUMERIC NOT NULL, expense_id INTEGER UNIQUE REFERENCES expenses(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'approved', approved_by INTEGER,
    approved_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE (worker_id, period));
"""

USERS = {"Admin": 1, "Accountant": 2, "Buyer": 3, "Production Employee": 4}


def _fake_engine():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def _functions(dbapi_conn, _record):
        dbapi_conn.create_function("hashtext", 1, lambda s: hash(s) & 0x7FFFFFFF)
        dbapi_conn.create_function("pg_advisory_xact_lock", 1, lambda _n: None)
        dbapi_conn.execute("PRAGMA foreign_keys = ON")

    return engine


def _blocked(*_a, **_k):
    raise RuntimeError("tests: real database access is blocked")


# Target guard: the app can't build an engine of its own.
db.create_engine = _blocked
db._engine = _fake_engine()

from fastapi.testclient import TestClient  # noqa: E402

import app.routers.payroll as payroll_router  # noqa: E402
from app.finance import monthly_financial_snapshot  # noqa: E402
from app.main import create_app  # noqa: E402
from app.security import generate_token  # noqa: E402

CLIENT = TestClient(create_app())
TOKENS = {role: generate_token(uid, role, 0) for role, uid in USERS.items()}


def auth(role: str) -> dict:
    return {"Authorization": f"Bearer {TOKENS[role]}"}


def set_today(day: str) -> None:
    """Pin the business date the payroll router sees (today / current month)."""
    payroll_router.today_local = lambda *_a: day
    payroll_router.current_month_local = lambda *_a: day[:7]


class Base(unittest.TestCase):
    def setUp(self):
        with db._engine.begin() as conn:
            for stmt in [s for s in SCHEMA.split(";") if s.strip()]:
                name = stmt.split("TABLE")[1].split("(")[0].strip()
                conn.execute(text(f"DROP TABLE IF EXISTS {name}"))
            conn.exec_driver_sql("PRAGMA foreign_keys = OFF")
            for stmt in [s for s in SCHEMA.split(";") if s.strip()]:
                conn.exec_driver_sql(stmt)
            for role, uid in USERS.items():
                conn.execute(text("INSERT INTO users (id, name, email, role) VALUES (:i, :n, :e, :r)"),
                             {"i": uid, "n": role, "e": f"{uid}@test.invalid", "r": role})
        set_today("2026-12-07")

    # helpers
    def worker(self, name="Ramesh", salary=12000, status="active") -> int:
        r = CLIENT.post("/api/workers", json={"name": name, "monthly_salary": salary, "status": status,
                                               "designation": "Operator"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 201, r.text)
        return r.json()["data"]["id"]

    def advance(self, worker_id, amount=3000, date="2026-11-20", **extra) -> dict:
        r = CLIENT.post("/api/payroll/advances", json={"worker_id": worker_id, "amount": amount, "date": date,
                                                        "note": "Medical", **extra}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 201, r.text)
        return r.json()

    def query(self, sql, params=None):
        with db._engine.connect() as conn:
            return [dict(r) for r in conn.execute(text(sql), params or {}).mappings()]


# ── Installment schedules (pure) ────────────────────────────────────────────────

class ScheduleTests(unittest.TestCase):
    def test_full_deducts_whole_balance(self):
        adv = {"amount": 5000, "remaining": 3200.5, "schedule_type": "full", "status": "open"}
        self.assertEqual(pr.installment_due(adv), 3200.5)

    def test_fixed_is_capped_at_remaining(self):
        adv = {"amount": 5000, "remaining": 5000, "schedule_type": "fixed", "installment_amount": 2000}
        self.assertEqual([p["amount"] for p in pr.schedule_preview(5000, "fixed", 2000)], [2000, 2000, 1000])
        adv["remaining"] = 700
        self.assertEqual(pr.installment_due(adv), 700)

    def test_split_rounds_up_in_paise_and_last_takes_the_rest(self):
        plan = pr.schedule_preview(1000, "split", installment_count=3, start_month="2026-11")
        self.assertEqual([p["amount"] for p in plan], [333.34, 333.34, 333.32])
        self.assertEqual([p["month"] for p in plan], ["2026-11", "2026-12", "2027-01"])
        self.assertEqual(plan[-1]["remaining_after"], 0)

    def test_split_single_month_and_settled_or_void(self):
        self.assertEqual(pr.installment_due({"amount": 900, "remaining": 900, "schedule_type": "split",
                                             "installment_count": 1}), 900)
        self.assertEqual(pr.installment_due({"amount": 900, "remaining": 0, "schedule_type": "full"}), 0)
        self.assertEqual(pr.installment_due({"amount": 900, "remaining": 900, "schedule_type": "full",
                                             "status": "void"}), 0)

    def test_validate_schedule(self):
        self.assertIsNone(pr.validate_schedule(1000, None, None, None)[0])
        self.assertEqual(pr.validate_schedule(1000, None, None, None)[1]["schedule_type"], "full")
        self.assertIn("fixed monthly", pr.validate_schedule(1000, "fixed", 0, None)[0])
        self.assertIn("more than the advance", pr.validate_schedule(1000, "fixed", 1500, None)[0])
        self.assertIn("1 to 60", pr.validate_schedule(1000, "split", None, 0)[0])
        self.assertIn("1 to 60", pr.validate_schedule(1000, "split", None, 2.5)[0])
        self.assertIn("full, fixed or split", pr.validate_schedule(1000, "weekly", None, None)[0])

    def test_next_month_rolls_over_the_year(self):
        self.assertEqual(pr.next_month("2026-12"), "2027-01")


# ── Workers directory ───────────────────────────────────────────────────────────

class WorkerTests(Base):
    def test_admin_crud_and_accountant_read_only(self):
        wid = self.worker()
        r = CLIENT.get("/api/workers", headers=auth("Accountant"))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["data"][0]["pending_advance"], 0)
        for method, path in (("post", "/api/workers"), ("put", f"/api/workers/{wid}"), ("delete", f"/api/workers/{wid}")):
            r = getattr(CLIENT, method)(path, headers=auth("Accountant"),
                                        **({"json": {"name": "X", "monthly_salary": 1}} if method != "delete" else {}))
            self.assertEqual(r.status_code, 403, (method, path))
        r = CLIENT.put(f"/api/workers/{wid}", json={"name": "Ramesh K", "monthly_salary": 13000.555},
                       headers=auth("Admin"))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["data"]["monthly_salary"], 13000.56)

    def test_validation(self):
        r = CLIENT.post("/api/workers", json={"monthly_salary": 100}, headers=auth("Admin"))
        self.assertEqual((r.status_code, r.json()["message"]), (400, "Please provide the worker's name"))
        r = CLIENT.post("/api/workers", json={"name": "A", "monthly_salary": -1}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)
        r = CLIENT.post("/api/workers", json={"name": "A", "monthly_salary": 1, "status": "gone"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)

    def test_delete_blocked_with_history_and_allowed_without(self):
        keep = self.worker("Has advance")
        self.advance(keep)
        r = CLIENT.delete(f"/api/workers/{keep}", headers=auth("Admin"))
        self.assertEqual(r.status_code, 409)
        self.assertIn("inactive", r.json()["message"])
        r = CLIENT.put(f"/api/workers/{keep}", json={"name": "Has advance", "monthly_salary": 12000,
                                                    "status": "inactive"}, headers=auth("Admin"))
        self.assertEqual(r.json()["data"]["status"], "inactive")
        gone = self.worker("No history")
        self.assertEqual(CLIENT.delete(f"/api/workers/{gone}", headers=auth("Admin")).status_code, 200)
        self.assertEqual(CLIENT.get(f"/api/workers/{gone}", headers=auth("Admin")).status_code, 404)


# ── Advances, notifications, review actions, approval ───────────────────────────

class AdvanceTests(Base):
    def test_create_advance_records_cash_out_expense(self):
        wid = self.worker()
        body = self.advance(wid, amount=1000, schedule_type="split", installment_count=3)
        adv = body["data"]
        self.assertEqual((adv["start_month"], adv["remaining"], adv["installment_due"]), ("2026-12", 1000, 333.34))
        self.assertEqual([p["amount"] for p in body["schedule"]], [333.34, 333.34, 333.32])
        exp = self.query("SELECT type, amount FROM expenses")
        self.assertEqual(exp, [{"type": "salary_advance", "amount": 1000}])
        self.assertEqual(CLIENT.get(f"/api/workers/{wid}", headers=auth("Accountant")).json()["data"]["pending_advance"], 1000)

    def test_create_advance_validation(self):
        wid = self.worker()
        cases = [({"worker_id": wid, "amount": 0, "date": "2026-11-01"}, 400),
                 ({"worker_id": wid, "amount": 10, "date": "2026-12-31"}, 400),          # future date
                 ({"worker_id": wid, "amount": 10, "date": "2026-11-01", "start_month": "2026-10"}, 400),
                 ({"worker_id": wid, "amount": 10, "date": "2026-11-01", "schedule_type": "fixed"}, 400),
                 ({"worker_id": 999, "amount": 10, "date": "2026-11-01"}, 404)]
        for body, status in cases:
            r = CLIENT.post("/api/payroll/advances", json=body, headers=auth("Admin"))
            self.assertEqual(r.status_code, status, (body, r.text))
        inactive = self.worker("Gone", status="inactive")
        r = CLIENT.post("/api/payroll/advances", json={"worker_id": inactive, "amount": 10, "date": "2026-11-01"},
                        headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)

    def test_generic_expense_endpoints_refuse_advances(self):
        r = CLIENT.post("/api/expenses", json={"type": "salary_advance", "amount": 10, "date": "2026-12-01"},
                        headers=auth("Accountant"))
        self.assertEqual(r.status_code, 400)
        wid = self.worker()
        exp_id = self.advance(wid)["data"]["expense_id"]
        r = CLIENT.put(f"/api/expenses/{exp_id}", json={"type": "Labor", "amount": 1, "date": "2026-12-01"},
                       headers=auth("Accountant"))
        self.assertEqual(r.status_code, 409)
        self.assertEqual(CLIENT.delete(f"/api/expenses/{exp_id}", headers=auth("Admin")).status_code, 409)

    def test_notifications_start_in_the_due_month_and_clear_when_reviewed(self):
        wid = self.worker()
        adv = self.advance(wid, amount=3000, date="2026-11-20", schedule_type="fixed", installment_amount=1000)["data"]
        set_today("2026-11-30")      # advance given in November, first deduction in December
        self.assertEqual(CLIENT.get("/api/payroll/notifications", headers=auth("Admin")).json()["count"], 0)
        set_today("2026-12-01")
        n = CLIENT.get("/api/payroll/notifications", headers=auth("Admin")).json()
        self.assertEqual((n["period"], n["count"]), ("2026-12", 1))
        item = n["items"][0]
        self.assertEqual((item["worker_name"], item["note"], item["advance_date"], item["remaining"],
                          item["installment_due"]), ("Ramesh", "Medical", "2026-11-20", 3000, 1000))
        r = CLIENT.post(f"/api/payroll/advances/{adv['id']}/defer", json={"month": "2026-12"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(CLIENT.get("/api/payroll/notifications", headers=auth("Admin")).json()["count"], 0)
        set_today("2027-01-01")      # deferred balance is due again next month
        n = CLIENT.get("/api/payroll/notifications", headers=auth("Admin")).json()
        self.assertEqual((n["period"], n["count"], n["items"][0]["remaining"]), ("2027-01", 1, 3000))

    def test_mark_as_deducted_scheduled_and_edited_amounts(self):
        wid = self.worker(salary=12000)
        adv = self.advance(wid, amount=3000, schedule_type="fixed", installment_amount=1000)["data"]
        url = f"/api/payroll/advances/{adv['id']}/deduct"
        r = CLIENT.post(url, json={"month": "2026-12"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["data"]["remaining"], 2000)
        r = CLIENT.post(url, json={"month": "2026-12"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 409)          # one decision per month
        set_today("2027-01-05")
        r = CLIENT.post(url, json={"month": "2027-01", "amount": 2500}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)          # more than the balance
        r = CLIENT.post(url, json={"month": "2027-01", "amount": 2000}, headers=auth("Admin"))
        self.assertEqual((r.json()["data"]["remaining"], r.json()["data"]["status"]), (0, "settled"))
        self.assertEqual(self.query("SELECT period, action, scheduled_amount, amount FROM advance_actions ORDER BY id"),
                         [{"period": "2026-12", "action": "deducted", "scheduled_amount": 1000, "amount": 1000},
                          {"period": "2027-01", "action": "deducted", "scheduled_amount": 1000, "amount": 2000}])
        set_today("2027-02-01")
        self.assertEqual(CLIENT.get("/api/payroll/notifications", headers=auth("Admin")).json()["count"], 0)

    def test_deduction_not_due_yet_and_capped_by_salary(self):
        wid = self.worker(salary=1000)
        adv = self.advance(wid, amount=3000)["data"]
        r = CLIENT.post(f"/api/payroll/advances/{adv['id']}/deduct", json={"month": "2026-11"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)          # due from December
        r = CLIENT.post(f"/api/payroll/advances/{adv['id']}/deduct", json={"month": "2026-12"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)          # full 3000 > salary 1000
        r = CLIENT.post(f"/api/payroll/advances/{adv['id']}/deduct", json={"month": "2026-12", "amount": 1000},
                        headers=auth("Admin"))
        self.assertEqual(r.status_code, 200)

    def test_void_removes_cash_out_and_due_item(self):
        wid = self.worker()
        adv = self.advance(wid)["data"]
        r = CLIENT.post(f"/api/payroll/advances/{adv['id']}/void", json={"reason": "Entered twice"},
                        headers=auth("Admin"))
        self.assertEqual((r.status_code, r.json()["data"]["status"]), (200, "void"))
        self.assertEqual(self.query("SELECT COUNT(*) AS n FROM expenses")[0]["n"], 0)
        self.assertEqual(CLIENT.get("/api/payroll/notifications", headers=auth("Admin")).json()["count"], 0)
        self.assertEqual(CLIENT.post(f"/api/payroll/advances/{adv['id']}/void", json={},
                                     headers=auth("Admin")).status_code, 409)

    def test_void_refused_after_a_deduction_until_undone(self):
        wid = self.worker()
        adv = self.advance(wid, amount=3000, schedule_type="fixed", installment_amount=1000)["data"]
        CLIENT.post(f"/api/payroll/advances/{adv['id']}/deduct", json={"month": "2026-12"}, headers=auth("Admin"))
        r = CLIENT.post(f"/api/payroll/advances/{adv['id']}/void", json={}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 409)
        r = CLIENT.delete(f"/api/payroll/advances/{adv['id']}/actions/2026-12", headers=auth("Admin"))
        self.assertEqual((r.status_code, r.json()["data"]["remaining"]), (200, 3000))
        self.assertEqual(CLIENT.post(f"/api/payroll/advances/{adv['id']}/void", json={},
                                     headers=auth("Admin")).status_code, 200)

    def test_salary_approval_gate_and_lock(self):
        wid = self.worker(salary=12000)
        other = self.worker("Suresh", salary=9000)
        adv = self.advance(wid, amount=3000, schedule_type="split", installment_count=2)["data"]
        sheet = CLIENT.get("/api/payroll?month=2026-12", headers=auth("Accountant")).json()
        rows = {r["worker"]["name"]: r for r in sheet["workers"]}
        self.assertEqual((rows["Ramesh"]["pending_count"], rows["Ramesh"]["can_approve"]), (1, False))
        self.assertTrue(rows["Suresh"]["can_approve"])

        approve = lambda w: CLIENT.post("/api/payroll/approve", json={"worker_id": w, "month": "2026-12"},  # noqa: E731
                                        headers=auth("Admin"))
        r = approve(wid)
        self.assertEqual(r.status_code, 409)
        self.assertIn("Resolve every advance", r.json()["message"])
        self.assertEqual(approve(other).status_code, 200)    # nothing due: approvable at once

        CLIENT.post(f"/api/payroll/advances/{adv['id']}/deduct", json={"month": "2026-12"}, headers=auth("Admin"))
        r = approve(wid)
        self.assertEqual(r.status_code, 200, r.text)
        rec = r.json()["data"]
        self.assertEqual((rec["gross_salary"], rec["advance_deduction"], rec["net_pay"]), (12000, 1500, 10500))

        # Approval records the GROSS salary once as a 'Labor' expense, dated in the month (today here).
        labor = self.query("SELECT id, amount, date FROM expenses WHERE type = 'Labor' ORDER BY amount")
        self.assertEqual([(e["amount"], e["date"]) for e in labor], [(9000, "2026-12-07"), (12000, "2026-12-07")])
        self.assertEqual(rec["expense_id"], labor[1]["id"])

        # Locked: no second approval (and no second expense), no undo, no new action for that month.
        self.assertEqual(approve(wid).status_code, 409)
        self.assertEqual(self.query("SELECT COUNT(*) AS n FROM expenses WHERE type = 'Labor'")[0]["n"], 2)
        self.assertEqual(CLIENT.delete(f"/api/payroll/advances/{adv['id']}/actions/2026-12",
                                       headers=auth("Admin")).status_code, 409)
        r = CLIENT.post("/api/payroll/advances", json={"worker_id": wid, "amount": 100, "date": "2026-12-02",
                                                        "start_month": "2026-12"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 409)
        sheet = CLIENT.get("/api/payroll?month=2026-12", headers=auth("Accountant")).json()
        self.assertEqual(sheet["totals"]["approved"], 2)
        self.assertEqual(sheet["totals"]["net_pay"], 19500)
        r = CLIENT.post("/api/payroll/approve", json={"worker_id": wid, "month": "2027-01"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 400)                 # future month

    def test_salary_lowered_below_the_deductions(self):
        """Net pay can't go below zero when the salary is lowered after a deduction was recorded."""
        wid = self.worker(salary=12000)
        adv = self.advance(wid, amount=10000)["data"]
        CLIENT.post(f"/api/payroll/advances/{adv['id']}/deduct", json={"month": "2026-12"}, headers=auth("Admin"))
        r = CLIENT.put(f"/api/workers/{wid}", json={"name": "Ramesh", "monthly_salary": 8000}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 200, r.text)
        approve = lambda: CLIENT.post("/api/payroll/approve", json={"worker_id": wid, "month": "2026-12"},  # noqa: E731
                                      headers=auth("Admin"))
        r = approve()
        self.assertEqual(r.status_code, 409, r.text)
        self.assertIn("more than the salary", r.json()["message"])
        self.assertEqual(self.query("SELECT COUNT(*) AS n FROM payroll_records")[0]["n"], 0)
        self.assertEqual(self.query("SELECT COUNT(*) AS n FROM expenses WHERE type = 'Labor'")[0]["n"], 0)
        CLIENT.delete(f"/api/payroll/advances/{adv['id']}/actions/2026-12", headers=auth("Admin"))
        CLIENT.post(f"/api/payroll/advances/{adv['id']}/deduct", json={"month": "2026-12", "amount": 8000},
                    headers=auth("Admin"))
        self.assertEqual(approve().json()["data"]["net_pay"], 0)

    def test_past_month_wage_expense_is_dated_in_that_month(self):
        wid = self.worker(salary=15000.5)
        r = CLIENT.post("/api/payroll/approve", json={"worker_id": wid, "month": "2026-11"}, headers=auth("Admin"))
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.query("SELECT type, amount, date FROM expenses"),
                         [{"type": "Labor", "amount": 15000.5, "date": "2026-11-30"}])

    def test_zero_salary_records_no_expense(self):
        wid = self.worker(salary=0)
        r = CLIENT.post("/api/payroll/approve", json={"worker_id": wid, "month": "2026-12"}, headers=auth("Admin"))
        self.assertEqual((r.status_code, r.json()["data"]["expense_id"]), (200, None))
        self.assertEqual(self.query("SELECT COUNT(*) AS n FROM expenses")[0]["n"], 0)

    def test_payroll_wage_expense_is_locked_and_unique(self):
        wid = self.worker()
        exp_id = CLIENT.post("/api/payroll/approve", json={"worker_id": wid, "month": "2026-12"},
                             headers=auth("Admin")).json()["data"]["expense_id"]
        r = CLIENT.put(f"/api/expenses/{exp_id}", json={"type": "Labor", "amount": 1, "date": "2026-12-01"},
                       headers=auth("Accountant"))
        self.assertEqual(r.status_code, 409)
        self.assertIn("approved payroll", r.json()["message"])
        self.assertEqual(CLIENT.delete(f"/api/expenses/{exp_id}", headers=auth("Admin")).status_code, 409)
        # The link itself can't be reused by a second payroll record.
        other = self.worker("Suresh")
        with self.assertRaises(Exception):
            with db._engine.begin() as conn:
                conn.execute(text("INSERT INTO payroll_records (worker_id, period, gross_salary, net_pay, expense_id) "
                                  "VALUES (:w, '2026-12', 1, 1, :e)"), {"w": other, "e": exp_id})
        # An ordinary expense is still editable.
        r = CLIENT.post("/api/expenses", json={"type": "Fuel", "amount": 10, "date": "2026-12-01"},
                        headers=auth("Accountant"))
        self.assertEqual(CLIENT.delete(f"/api/expenses/{r.json()['data']['id']}", headers=auth("Admin")).status_code, 200)

    def test_exports(self):
        wid = self.worker()
        self.advance(wid)
        pdf = CLIENT.get("/api/payroll/export/pdf?month=2026-12", headers=auth("Accountant"))
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF"))
        self.assertIn('filename="payroll_2026-12.pdf"', pdf.headers["content-disposition"])
        xlsx = CLIENT.get("/api/payroll/export/excel?month=2026-12", headers=auth("Accountant"))
        self.assertEqual(xlsx.status_code, 200)
        self.assertTrue(xlsx.content.startswith(b"PK"))
        import io

        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(xlsx.content))
        self.assertEqual(wb.sheetnames, ["Payroll", "Advances"])
        self.assertEqual(wb["Payroll"]["A4"].value, "Ramesh")
        self.assertEqual(wb["Advances"]["G2"].value, "Pending review")
        self.assertEqual(CLIENT.get("/api/payroll/export/pdf?month=bad", headers=auth("Admin")).status_code, 400)


# ── Accounting: advances are not wage expense ───────────────────────────────────

class FinanceTests(Base):
    def test_wages_counted_once_at_gross_with_advance_recovered(self):
        # Advance 3000 in December (cash out, not an expense), deducted 3000 from December's
        # 12000 salary: profit carries 12000 of wages — not 12000 + 3000, not 9000.
        wid = self.worker(salary=12000)
        adv = self.advance(wid, amount=3000, date="2026-12-02", start_month="2026-12")["data"]
        CLIENT.post(f"/api/payroll/advances/{adv['id']}/deduct", json={"month": "2026-12"}, headers=auth("Admin"))
        rec = CLIENT.post("/api/payroll/approve", json={"worker_id": wid, "month": "2026-12"},
                          headers=auth("Admin")).json()["data"]
        self.assertEqual((rec["net_pay"], rec["advance_deduction"]), (9000, 3000))
        with db._engine.begin() as conn:
            conn.execute(text("INSERT INTO invoices (taxable_amount, cgst, sgst, igst, total_amount, payment_status, "
                              "invoice_date) VALUES (20000, 0, 0, 0, 20000, 'Paid', '2026-12-04')"))
        with db._engine.connect() as conn:
            fin = monthly_financial_snapshot(conn, "2026-12")
        self.assertEqual((fin["totalExpenses"], fin["netProfit"]), (12000, 8000))

    def test_advance_left_out_of_profit(self):
        wid = self.worker()
        self.advance(wid, amount=3000, date="2026-12-02")
        with db._engine.begin() as conn:
            conn.execute(text("INSERT INTO expenses (type, amount, date) VALUES ('Labor', 500, '2026-12-03')"))
            conn.execute(text("INSERT INTO invoices (taxable_amount, cgst, sgst, igst, total_amount, payment_status, "
                              "invoice_date) VALUES (10000, 900, 900, 0, 11800, 'Paid', '2026-12-04')"))
        with db._engine.connect() as conn:
            fin = monthly_financial_snapshot(conn, "2026-12")
        self.assertEqual((fin["totalExpenses"], fin["netProfit"]), (500, 9500))


# ── RBAC ────────────────────────────────────────────────────────────────────────

class RbacTests(Base):
    def test_buyer_gets_403_everywhere(self):
        for method, path in [("get", "/api/workers"), ("get", "/api/workers/1"), ("post", "/api/workers"),
                             ("get", "/api/payroll"), ("get", "/api/payroll/notifications"),
                             ("get", "/api/payroll/advances"), ("post", "/api/payroll/advances"),
                             ("post", "/api/payroll/advances/1/deduct"), ("post", "/api/payroll/advances/1/defer"),
                             ("post", "/api/payroll/advances/1/void"), ("delete", "/api/payroll/advances/1/actions/2026-12"),
                             ("post", "/api/payroll/approve"), ("get", "/api/payroll/export/pdf"),
                             ("get", "/api/payroll/export/excel")]:
            r = getattr(CLIENT, method)(path, headers=auth("Buyer"))
            self.assertEqual(r.status_code, 403, (method, path))

    def test_accountant_reads_and_exports_but_cannot_act(self):
        wid = self.worker()
        adv = self.advance(wid)["data"]
        for path in ("/api/payroll", "/api/payroll/notifications", "/api/payroll/advances",
                     "/api/payroll/export/pdf", "/api/payroll/export/excel", "/api/workers"):
            self.assertEqual(CLIENT.get(path, headers=auth("Accountant")).status_code, 200, path)
        for method, path, body in [("post", "/api/payroll/advances", {"worker_id": wid, "amount": 5, "date": "2026-12-01"}),
                                   ("post", f"/api/payroll/advances/{adv['id']}/deduct", {"month": "2026-12"}),
                                   ("post", f"/api/payroll/advances/{adv['id']}/defer", {"month": "2026-12"}),
                                   ("post", f"/api/payroll/advances/{adv['id']}/void", {}),
                                   ("delete", f"/api/payroll/advances/{adv['id']}/actions/2026-12", None),
                                   ("post", "/api/payroll/approve", {"worker_id": wid, "month": "2026-12"})]:
            kwargs = {"json": body} if body is not None else {}
            r = getattr(CLIENT, method)(path, headers=auth("Accountant"), **kwargs)
            self.assertEqual(r.status_code, 403, (method, path))
        self.assertEqual(self.query("SELECT remaining, status FROM salary_advances"), [{"remaining": 3000, "status": "open"}])

    def test_retired_production_employee_is_refused(self):
        # Production Employee is retired (Phase 6): the token is refused before any role check (401).
        for path in ("/api/workers", "/api/payroll", "/api/payroll/notifications"):
            r = CLIENT.get(path, headers=auth("Production Employee"))
            self.assertIn(r.status_code, (401, 403), path)
            self.assertEqual(r.status_code, 401)

    def test_no_token(self):
        self.assertEqual(CLIENT.get("/api/payroll").status_code, 401)


if __name__ == "__main__":
    unittest.main()
