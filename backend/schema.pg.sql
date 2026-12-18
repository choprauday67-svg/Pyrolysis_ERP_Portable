-- =============================================================================
-- schema.pg.sql — Pyrolysis ERP PostgreSQL Schema
-- =============================================================================
-- Full schema for a NEW database (npm run db:schema). Existing databases are
-- changed only through the numbered scripts in migrations/.
-- Idempotent: uses IF NOT EXISTS / ON CONFLICT DO NOTHING.
-- =============================================================================

-- ── strftime() compatibility functions (used by existing monthly queries) ────
CREATE OR REPLACE FUNCTION strftime(fmt text, ts timestamptz)
RETURNS text AS $$
BEGIN
    IF fmt = '%Y-%m' THEN
        RETURN to_char(ts, 'YYYY-MM');
    ELSIF fmt = '%Y-%m-%d' THEN
        RETURN to_char(ts, 'YYYY-MM-DD');
    ELSIF fmt = '%Y' THEN
        RETURN to_char(ts, 'YYYY');
    ELSIF fmt = '%m' THEN
        RETURN to_char(ts, 'MM');
    ELSIF fmt = '%d' THEN
        RETURN to_char(ts, 'DD');
    ELSE
        RETURN to_char(ts, 'YYYY-MM-DD HH24:MI:SS');
    END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE OR REPLACE FUNCTION strftime(fmt text, d date)
RETURNS text AS $$
BEGIN
    IF fmt = '%Y-%m' THEN
        RETURN to_char(d, 'YYYY-MM');
    ELSIF fmt = '%Y-%m-%d' THEN
        RETURN to_char(d, 'YYYY-MM-DD');
    ELSIF fmt = '%Y' THEN
        RETURN to_char(d, 'YYYY');
    ELSIF fmt = '%m' THEN
        RETURN to_char(d, 'MM');
    ELSIF fmt = '%d' THEN
        RETURN to_char(d, 'DD');
    ELSE
        RETURN to_char(d, 'YYYY-MM-DD');
    END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ── 1. Users ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
    id         SERIAL PRIMARY KEY,
    name       TEXT        NOT NULL,
    email      TEXT        UNIQUE NOT NULL,
    password   TEXT        NOT NULL,
    role       TEXT        NOT NULL DEFAULT 'Buyer'
                           CHECK (role IN ('Admin', 'Production Employee', 'Accountant', 'Buyer', 'Employee', 'Worker', 'Customer')),
    is_active  INTEGER     NOT NULL DEFAULT 1,
    token_version INTEGER  NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role  ON users(role);
-- Existing databases: migrations/001_phase1_security.sql adds token_version.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

-- ── 1b. Login / registration throttling (no plain emails stored) ─────────────
CREATE TABLE IF NOT EXISTS auth_attempts (
    id           BIGSERIAL PRIMARY KEY,
    kind         TEXT    NOT NULL CHECK (kind IN ('login_failure', 'register')),
    email_hash   TEXT,
    ip           TEXT,
    attempted_at BIGINT  NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_email ON auth_attempts (kind, email_hash, attempted_at);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_ip    ON auth_attempts (kind, ip, attempted_at);

-- ── 2. Customers Directory ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS customers (
    id         SERIAL PRIMARY KEY,
    name       TEXT        NOT NULL,
    gst_number TEXT        NOT NULL UNIQUE,
    address    TEXT        NOT NULL,
    phone      TEXT,
    zoho_contact_id TEXT,                       -- Zoho Invoice contact (migration 005)
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
CREATE INDEX IF NOT EXISTS idx_customers_gst  ON customers(gst_number);

-- ── 3. Suppliers ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS suppliers (
    id         SERIAL PRIMARY KEY,
    name       TEXT        NOT NULL,
    contact    TEXT,
    location   TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_supplier_name ON suppliers(name);

-- ── 4. Invoices ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS invoices (
    id             SERIAL PRIMARY KEY,
    invoice_number TEXT          NOT NULL UNIQUE,
    customer_id    INTEGER       REFERENCES customers(id) ON DELETE SET NULL,
    customer_name  TEXT          NOT NULL,
    gst_number     TEXT          NOT NULL,
    address        TEXT          NOT NULL,
    phone          TEXT,
    invoice_date   TIMESTAMPTZ   NOT NULL,
    taxable_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
    cgst           NUMERIC(14,2) NOT NULL DEFAULT 0,
    sgst           NUMERIC(14,2) NOT NULL DEFAULT 0,
    igst           NUMERIC(14,2) NOT NULL DEFAULT 0,
    total_amount   NUMERIC(14,2) NOT NULL DEFAULT 0,
    payment_status TEXT          NOT NULL DEFAULT 'Pending',
    booking_id     INTEGER,
    order_ref      TEXT,
    place_of_supply TEXT,
    cancelled_at   TIMESTAMPTZ,
    cancel_reason  TEXT,
    zoho_invoice_id TEXT,                        -- Zoho Invoice link (migration 005)
    zoho_contact_id TEXT,
    zoho_status     TEXT,                        -- sent | paid | void | payment_pending | void_pending
    transport_name   TEXT,                       -- dispatch details printed on the invoice (migration 008)
    vehicle_number   TEXT,
    station          TEXT,
    eway_bill_number TEXT,
    gr_rr_number     TEXT,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_invoices_date     ON invoices(invoice_date);
CREATE INDEX IF NOT EXISTS idx_invoices_status   ON invoices(payment_status);
CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_invoices_booking  ON invoices(booking_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_zoho_id ON invoices(zoho_invoice_id) WHERE zoho_invoice_id IS NOT NULL;

-- ── 5. Invoice Items ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS invoice_items (
    id                  SERIAL PRIMARY KEY,
    invoice_id          INTEGER       NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    product_description TEXT          NOT NULL,
    quantity            NUMERIC(12,2) NOT NULL DEFAULT 0,
    rate                NUMERIC(12,2) NOT NULL DEFAULT 0,
    taxable_amount      NUMERIC(14,2) NOT NULL DEFAULT 0,
    cgst                NUMERIC(14,2) NOT NULL DEFAULT 0,
    sgst                NUMERIC(14,2) NOT NULL DEFAULT 0,
    igst                NUMERIC(14,2) NOT NULL DEFAULT 0,
    total_amount        NUMERIC(14,2) NOT NULL DEFAULT 0,
    hsn_code            TEXT,
    unit                TEXT
);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

-- Invoice number counters, one per prefix (e.g. INV202612); never reused.
CREATE TABLE IF NOT EXISTS invoice_sequences (
    prefix     TEXT    PRIMARY KEY,
    last_value INTEGER NOT NULL
);

-- ── 6. Customer Bookings (Procurement Orders Lifecycle) ──────────────────────
CREATE TABLE IF NOT EXISTS bookings (
    id                  SERIAL PRIMARY KEY,
    order_ref           TEXT          UNIQUE,
    user_id             INTEGER       NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    product_type        TEXT          NOT NULL,
    quantity            NUMERIC(12,2) NOT NULL,
    unit_price          NUMERIC(12,2) NOT NULL DEFAULT 0,
    taxable_amount      NUMERIC(14,2) NOT NULL DEFAULT 0,
    tax_amount          NUMERIC(14,2) NOT NULL DEFAULT 0,
    grand_total         NUMERIC(14,2) NOT NULL DEFAULT 0,
    payment_status      TEXT          NOT NULL DEFAULT 'Pending'
                                      CHECK (payment_status IN ('Pending', 'Pending Verification', 'Paid', 'Failed', 'Refunded')),
    payment_method      TEXT,
    payment_reference   TEXT,
    payment_amount      NUMERIC(14,2) DEFAULT 0,
    payment_date        TIMESTAMPTZ,
    payment_verified_at TIMESTAMPTZ,
    payment_verified_by INTEGER       REFERENCES users(id) ON DELETE SET NULL,
    status              TEXT          NOT NULL DEFAULT 'Pending Payment'
                                      CHECK (status IN ('Pending Payment', 'Pending Approval', 'Accepted', 'Processing', 'Shipped', 'Completed', 'Rejected', 'Cancelled', 'Pending', 'Confirmed', 'Dispatched')),
    invoice_id          INTEGER       REFERENCES invoices(id) ON DELETE SET NULL,
    invoice_number      TEXT,
    rejection_reason    TEXT,
    delivery_address    TEXT,
    notes               TEXT,
    stock_deducted      INTEGER       NOT NULL DEFAULT 0,
    shipped_at          TIMESTAMPTZ,
    billing_name        TEXT,
    billing_gstin       TEXT,
    billing_address     TEXT,
    billing_state       TEXT,
    billing_state_code  TEXT,
    refund_due          INTEGER       NOT NULL DEFAULT 0,
    refund_reference    TEXT,                          -- migration 007 (audit M3)
    refund_date         DATE,
    refund_note         TEXT,
    refunded_at         TIMESTAMPTZ,
    refunded_by         INTEGER       REFERENCES users(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bookings_user           ON bookings(user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status         ON bookings(status);
CREATE INDEX IF NOT EXISTS idx_bookings_payment_status ON bookings(payment_status);
CREATE INDEX IF NOT EXISTS idx_bookings_order_ref      ON bookings(order_ref);
CREATE INDEX IF NOT EXISTS idx_bookings_invoice_id     ON bookings(invoice_id);

-- Order status / payment history
CREATE TABLE IF NOT EXISTS booking_events (
    id                  BIGSERIAL   PRIMARY KEY,
    booking_id          INTEGER     NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    action              TEXT        NOT NULL,
    from_status         TEXT,
    to_status           TEXT,
    from_payment_status TEXT,
    to_payment_status   TEXT,
    actor_id            INTEGER     REFERENCES users(id) ON DELETE SET NULL,
    note                TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_booking_events_booking ON booking_events(booking_id, created_at);

-- ── 7. Inventory (Tyre Intake / Raw Materials) ──────────────────────────────
CREATE TABLE IF NOT EXISTS inventory (
    id          SERIAL PRIMARY KEY,
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    weight      NUMERIC(12,2) NOT NULL,
    type        TEXT          NOT NULL,
    date        DATE          NOT NULL,
    created_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inventory_date     ON inventory(date);
CREATE INDEX IF NOT EXISTS idx_inventory_supplier ON inventory(supplier_id);

-- ── 8. Production Batches ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS batches (
    id             SERIAL PRIMARY KEY,
    batch_number   TEXT,
    input_tyres    NUMERIC(12,2) NOT NULL,
    oil_output     NUMERIC(12,2),
    gas_output     NUMERIC(12,2),
    carbon_output  NUMERIC(12,2),
    steel_output   NUMERIC(12,2),
    status         TEXT          NOT NULL DEFAULT 'Planned'
                                 CHECK (status IN ('Planned', 'In-Progress', 'Completed')),
    start_time     TIMESTAMPTZ,
    end_time       TIMESTAMPTZ,
    date           DATE          NOT NULL,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_batches_date   ON batches(date);
CREATE INDEX IF NOT EXISTS idx_batches_status ON batches(status);

-- ── 9. Sales (Dispatch Records) ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sales (
    id             SERIAL PRIMARY KEY,
    product_type   TEXT          NOT NULL,
    quantity       NUMERIC(12,2) NOT NULL,
    price_per_unit NUMERIC(12,2) NOT NULL,
    buyer          TEXT          NOT NULL,
    date           DATE          NOT NULL,
    booking_id     INTEGER       REFERENCES bookings(id) ON DELETE SET NULL,
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sales_booking ON sales(booking_id);
CREATE INDEX IF NOT EXISTS idx_sales_date  ON sales(date);
CREATE INDEX IF NOT EXISTS idx_sales_buyer ON sales(buyer);

-- ── 10. Expenses ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS expenses (
    id         SERIAL PRIMARY KEY,
    type       TEXT          NOT NULL,
    amount     NUMERIC(14,2) NOT NULL,
    date       DATE          NOT NULL,
    created_at TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);

-- ── 11. System Settings & Plant Limits ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS settings (
    setting_key   TEXT PRIMARY KEY,
    setting_value TEXT        NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 12. Live Market Rates ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS live_rates (
    product_type TEXT          PRIMARY KEY,
    unit_price   NUMERIC(12,2) NOT NULL,
    updated_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

-- Every change to live_rates (Phase 6, migrations/004)
CREATE TABLE IF NOT EXISTS rate_history (
    id             SERIAL        PRIMARY KEY,
    product_type   TEXT          NOT NULL,
    unit_price     NUMERIC(12,2) NOT NULL,
    previous_price NUMERIC(12,2),
    changed_by     INTEGER       REFERENCES users(id) ON DELETE SET NULL,
    changed_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rate_history_product_time ON rate_history(product_type, changed_at DESC);

-- ── 13. Commodity Market Prices ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS commodity_prices (
    id                SERIAL PRIMARY KEY,
    commodity         TEXT          NOT NULL UNIQUE,
    current_price     NUMERIC(12,2) NOT NULL DEFAULT 0,
    previous_price    NUMERIC(12,2) NOT NULL DEFAULT 0,
    trend_direction   TEXT          NOT NULL DEFAULT 'stable'
                                    CHECK (trend_direction IN ('up', 'down', 'stable')),
    change_percentage NUMERIC(8,4)  NOT NULL DEFAULT 0,
    last_updated      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

-- ── 14. Commodity Price History (Telemetry) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS commodity_price_history (
    id        SERIAL PRIMARY KEY,
    commodity TEXT          NOT NULL,
    price     NUMERIC(12,2) NOT NULL,
    timestamp TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    FOREIGN KEY (commodity) REFERENCES commodity_prices(commodity) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_cph_commodity_ts ON commodity_price_history(commodity, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_cph_timestamp    ON commodity_price_history(timestamp DESC);

-- ── Workers, salary advances and payroll (migration 006) ───────────────────
-- Advances are also `expenses` rows with type 'salary_advance' (left out of the P&L).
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

-- =============================================================================
-- Base Seed Data (idempotent, only applies if empty)
-- =============================================================================

-- No default users are created. Create the first administrator with
--   ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/create_admin.js

INSERT INTO settings (setting_key, setting_value) VALUES
    ('TYRE_LIMIT',    '1000'),
    ('OIL_LIMIT',     '500'),
    ('CARBON_LIMIT',  '500'),
    ('OIL_PRICE',     '45.00'),
    ('CARBON_PRICE',  '35.00'),
    ('STEEL_PRICE',   '30.00')
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO live_rates (product_type, unit_price) VALUES
    ('Oil',          46.50),
    ('Carbon Black', 36.00),
    ('Steel',        26.50)
ON CONFLICT (product_type) DO NOTHING;

INSERT INTO rate_history (product_type, unit_price, previous_price, changed_at)
SELECT r.product_type, r.unit_price, NULL, r.updated_at
FROM live_rates r
WHERE NOT EXISTS (SELECT 1 FROM rate_history h WHERE h.product_type = r.product_type);

INSERT INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage) VALUES
    ('Pyrolysis Oil', 500.00, 500.00, 'stable', 0),
    ('Carbon Black',  350.00, 350.00, 'stable', 0),
    ('Gas',           200.00, 200.00, 'stable', 0),
    ('Steel',         180.00, 180.00, 'stable', 0)
ON CONFLICT (commodity) DO NOTHING;

-- ── Zoho invoices issued but neither stored nor voided (migration 007, audit M8)
CREATE TABLE IF NOT EXISTS zoho_void_failures (
    zoho_invoice_id TEXT        PRIMARY KEY,
    last_error      TEXT,
    attempts        INTEGER     NOT NULL DEFAULT 1,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at     TIMESTAMPTZ
);
