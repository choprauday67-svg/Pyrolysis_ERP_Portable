-- =============================================================================
-- 005_phase6_zoho.sql  (PostgreSQL)
-- Phase 6: Zoho Invoice link (backend_py/app/zoho.py). Issued invoices are
-- created in Zoho Invoice; the ERP keeps Zoho's invoice id and the buyer's
-- Zoho contact id.
--
-- Additive: four nullable columns and one partial unique index. No existing
-- row is changed. Safe to run more than once. Apply BEFORE setting the ZOHO_*
-- keys on a deployment (without the keys the API never reads these columns).
--
-- Rollback (the code ignores the columns while the ZOHO_* keys are unset):
--   DROP INDEX IF EXISTS idx_invoices_zoho_id;
--   ALTER TABLE invoices  DROP COLUMN IF EXISTS zoho_invoice_id,
--                         DROP COLUMN IF EXISTS zoho_contact_id,
--                         DROP COLUMN IF EXISTS zoho_status;
--   ALTER TABLE customers DROP COLUMN IF EXISTS zoho_contact_id;   -- only after a backup
-- =============================================================================

BEGIN;

ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS zoho_invoice_id TEXT;
ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS zoho_contact_id TEXT;
ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS zoho_status     TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS zoho_contact_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_zoho_id ON invoices(zoho_invoice_id)
    WHERE zoho_invoice_id IS NOT NULL;

COMMIT;
