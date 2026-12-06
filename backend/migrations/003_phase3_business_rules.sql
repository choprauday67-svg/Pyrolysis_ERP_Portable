-- =============================================================================
-- 003_phase3_business_rules.sql  (PostgreSQL)
-- Phase 3: order rules (C5), GST invoices (H5), keeping orders when a user is
-- deleted (H6).
--
-- Additive: new nullable/defaulted columns and new tables only. No existing row
-- is rewritten, renumbered or recalculated. The one constraint change makes
-- bookings.user_id refuse (RESTRICT) instead of cascade-delete orders.
-- Safe to run more than once. Apply BEFORE deploying the Phase 3 code.
--
-- Rollback (if ever needed; the old code ignores all new columns/tables):
--   ALTER TABLE bookings DROP CONSTRAINT bookings_user_id_fkey;
--   ALTER TABLE bookings ADD CONSTRAINT bookings_user_id_fkey
--     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
--   (new columns/tables can stay; drop them only after a backup.)
-- =============================================================================

BEGIN;

-- H5: buyer billing details captured on the order form
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS billing_name       TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS billing_gstin      TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS billing_address    TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS billing_state      TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS billing_state_code TEXT;

-- C5: a paid order that is rejected/cancelled is flagged for refund
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refund_due INTEGER NOT NULL DEFAULT 0;

-- H5: line-item HSN code and unit; invoice place of supply and cancellation
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS hsn_code TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS unit     TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS place_of_supply TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancelled_at    TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancel_reason   TEXT;

-- H5: invoice numbers come from a counter per prefix (e.g. INV202612) that only
-- goes up, so a number is never reused, even after a draft is deleted.
CREATE TABLE IF NOT EXISTS invoice_sequences (
    prefix     TEXT    PRIMARY KEY,
    last_value INTEGER NOT NULL
);
INSERT INTO invoice_sequences (prefix, last_value)
SELECT split_part(invoice_number, '-', 1), MAX(CAST(split_part(invoice_number, '-', 2) AS INTEGER))
FROM invoices
WHERE invoice_number ~ '^INV[0-9]{6}-[0-9]{1,6}$'
GROUP BY 1
ON CONFLICT (prefix) DO UPDATE
    SET last_value = GREATEST(invoice_sequences.last_value, EXCLUDED.last_value);

-- C5: each stock movement records the order it shipped
ALTER TABLE sales ADD COLUMN IF NOT EXISTS booking_id INTEGER REFERENCES bookings(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sales_booking ON sales(booking_id);

-- C5: history of every order status / payment change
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

-- H6: deleting a user must never delete their orders
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_user_id_fkey;
ALTER TABLE bookings ADD CONSTRAINT bookings_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT;

COMMIT;
