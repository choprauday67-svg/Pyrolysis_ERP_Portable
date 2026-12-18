-- =============================================================================
-- 008_invoice_transport.sql  (PostgreSQL)
-- Dispatch details printed on the tax invoice (the plant's invoice format,
-- December 2026): Transport, Vehicle No., Station, E-Way Bill No., GR/RR No.
--
--   invoices.transport_name / vehicle_number / station / eway_bill_number / gr_rr_number
--       optional text (at most 100 characters, checked by the API), entered on
--       the invoice form and printed by app/pdf/invoice.py. NULL prints blank.
--
-- Additive only: five new nullable columns. No existing row is changed.
-- Safe to run more than once. Apply BEFORE deploying the code that writes them
-- (staging branch first; production only after a Neon backup branch). Until it is
-- applied, the code still runs, but saving an invoice with any of these filled in fails.
--
-- Rollback (the earlier code ignores these; only after a backup):
--   ALTER TABLE invoices DROP COLUMN IF EXISTS transport_name, DROP COLUMN IF EXISTS vehicle_number,
--     DROP COLUMN IF EXISTS station, DROP COLUMN IF EXISTS eway_bill_number, DROP COLUMN IF EXISTS gr_rr_number;
-- =============================================================================

BEGIN;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS transport_name   TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS vehicle_number   TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS station          TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS eway_bill_number TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS gr_rr_number     TEXT;

COMMIT;
