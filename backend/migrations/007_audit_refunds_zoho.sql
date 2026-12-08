-- =============================================================================
-- 007_audit_refunds_zoho.sql  (PostgreSQL)
-- Final audit fixes M3 and M8.
--
--   bookings.refund_reference / refund_date / refund_note / refunded_at / refunded_by
--       M3: the Admin records the refund of an order closed after payment
--       (POST /api/bookings/:id/refund); refund_due goes 1 -> 0 and these
--       columns keep what was paid back, when and by whom.
--   zoho_void_failures
--       M8: a Zoho invoice issued for an ERP write that then failed, and which
--       could not be voided in Zoho either; the Admin lists and retries them
--       (/api/invoices/zoho-void-failures).
--
-- Additive only: new nullable columns and one new table. No existing row is
-- changed (orders already marked refund_due = 1 stay due until recorded).
-- Safe to run more than once. Apply AFTER 006 and BEFORE deploying the code
-- that uses it (staging branch first; production only after a Neon backup branch).
-- The app role needs the usual privileges on the new table (the staging role's
-- default privileges cover tables created by the owner role).
--
-- Rollback (the earlier code ignores these; only after a backup):
--   DROP TABLE IF EXISTS zoho_void_failures;
--   ALTER TABLE bookings DROP COLUMN IF EXISTS refund_reference, DROP COLUMN IF EXISTS refund_date,
--     DROP COLUMN IF EXISTS refund_note, DROP COLUMN IF EXISTS refunded_at, DROP COLUMN IF EXISTS refunded_by;
-- =============================================================================

BEGIN;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refund_reference TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refund_date      DATE;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refund_note      TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refunded_at      TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refunded_by      INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS zoho_void_failures (
    zoho_invoice_id TEXT        PRIMARY KEY,
    last_error      TEXT,
    attempts        INTEGER     NOT NULL DEFAULT 1,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at     TIMESTAMPTZ
);

COMMIT;
