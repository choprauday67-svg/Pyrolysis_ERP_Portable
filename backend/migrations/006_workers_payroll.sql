-- =============================================================================
-- 006_workers_payroll.sql  (PostgreSQL)
-- Worker directory, salary advances and the monthly payroll review.
--
--   workers          fixed monthly salary per worker (no attendance, no pro-rata)
--   salary_advances  an advance paid to a worker (also an `expenses` row with
--                    type 'salary_advance', which the P&L leaves out: it is an
--                    advance receivable, not a wage expense) and its deduction
--                    schedule: full / fixed ₹ per month / split over N months
--   advance_actions  the Admin's explicit decision for one advance in one
--                    payroll month: deducted (amount) or deferred
--   payroll_records  an approved (locked) month for one worker; approval also
--                    records the gross salary as a 'Labor' expense, linked by
--                    expense_id (UNIQUE, so it is recorded once per approval)
--
-- Additive: four new tables and their indexes. No existing row is changed.
-- Safe to run more than once. Apply BEFORE deploying the code that uses it
-- (staging branch first; production only after a Neon backup branch).
--
-- Rollback (the earlier code ignores these tables; only after a backup):
--   CREATE TEMP TABLE payroll_expense_ids AS
--     SELECT expense_id FROM payroll_records WHERE expense_id IS NOT NULL;
--   DROP TABLE IF EXISTS payroll_records, advance_actions, salary_advances, workers;
--   DELETE FROM expenses WHERE id IN (SELECT expense_id FROM payroll_expense_ids);  -- only if wanted
--   DELETE FROM expenses WHERE type = 'salary_advance';   -- only if wanted
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS workers (
    id             SERIAL        PRIMARY KEY,
    name           TEXT          NOT NULL,
    phone          TEXT,
    designation    TEXT,
    monthly_salary NUMERIC(12,2) NOT NULL CHECK (monthly_salary >= 0),
    status         TEXT          NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    notes          TEXT,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_workers_status ON workers(status);

CREATE TABLE IF NOT EXISTS salary_advances (
    id                 SERIAL        PRIMARY KEY,
    worker_id          INTEGER       NOT NULL REFERENCES workers(id) ON DELETE RESTRICT,
    expense_id         INTEGER       REFERENCES expenses(id) ON DELETE SET NULL,
    amount             NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    advance_date       DATE          NOT NULL,
    note               TEXT,
    schedule_type      TEXT          NOT NULL CHECK (schedule_type IN ('full', 'fixed', 'split')),
    installment_amount NUMERIC(12,2) CHECK (installment_amount IS NULL OR installment_amount > 0),
    installment_count  INTEGER       CHECK (installment_count IS NULL OR installment_count >= 1),
    start_month        TEXT          NOT NULL CHECK (start_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    remaining          NUMERIC(12,2) NOT NULL CHECK (remaining >= 0),
    status             TEXT          NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'void')),
    void_reason        TEXT,
    voided_at          TIMESTAMPTZ,
    voided_by          INTEGER       REFERENCES users(id) ON DELETE SET NULL,
    created_by         INTEGER       REFERENCES users(id) ON DELETE SET NULL,
    created_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_salary_advances_worker ON salary_advances(worker_id, status);
CREATE INDEX IF NOT EXISTS idx_salary_advances_open   ON salary_advances(status, start_month);

CREATE TABLE IF NOT EXISTS advance_actions (
    id               SERIAL        PRIMARY KEY,
    advance_id       INTEGER       NOT NULL REFERENCES salary_advances(id) ON DELETE RESTRICT,
    worker_id        INTEGER       NOT NULL REFERENCES workers(id) ON DELETE RESTRICT,
    period           TEXT          NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    action           TEXT          NOT NULL CHECK (action IN ('deducted', 'deferred')),
    scheduled_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
    amount           NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
    acted_by         INTEGER       REFERENCES users(id) ON DELETE SET NULL,
    acted_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    UNIQUE (advance_id, period)
);
CREATE INDEX IF NOT EXISTS idx_advance_actions_period ON advance_actions(period, worker_id);

CREATE TABLE IF NOT EXISTS payroll_records (
    id                SERIAL        PRIMARY KEY,
    worker_id         INTEGER       NOT NULL REFERENCES workers(id) ON DELETE RESTRICT,
    period            TEXT          NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    gross_salary      NUMERIC(12,2) NOT NULL,
    advance_deduction NUMERIC(12,2) NOT NULL DEFAULT 0,
    net_pay           NUMERIC(12,2) NOT NULL,
    expense_id        INTEGER       UNIQUE REFERENCES expenses(id) ON DELETE RESTRICT,
    status            TEXT          NOT NULL DEFAULT 'approved' CHECK (status IN ('approved')),
    approved_by       INTEGER       REFERENCES users(id) ON DELETE SET NULL,
    approved_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    UNIQUE (worker_id, period)
);
CREATE INDEX IF NOT EXISTS idx_payroll_records_period ON payroll_records(period);

COMMIT;
