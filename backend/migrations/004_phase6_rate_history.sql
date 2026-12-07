-- =============================================================================
-- 004_phase6_rate_history.sql  (PostgreSQL)
-- Phase 6: the rates the Admin sets (live_rates, the prices buyers are charged)
-- become the prices shown everywhere, with a history of every change.
--
-- Additive: one new table and its index. No existing row is changed.
-- Safe to run more than once. Apply BEFORE deploying the Phase 6 API code:
-- POST /api/rates writes a history row in the same transaction as the rate.
--
-- Rollback (the Phase 5 code ignores this table):
--   DROP TABLE IF EXISTS rate_history;   -- only after a backup
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS rate_history (
    id             SERIAL        PRIMARY KEY,
    product_type   TEXT          NOT NULL,
    unit_price     NUMERIC(12,2) NOT NULL,
    previous_price NUMERIC(12,2),
    changed_by     INTEGER       REFERENCES users(id) ON DELETE SET NULL,
    changed_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rate_history_product_time ON rate_history(product_type, changed_at DESC);

-- Start each product's history at its current rate, so charts have a first point.
INSERT INTO rate_history (product_type, unit_price, previous_price, changed_at)
SELECT r.product_type, r.unit_price, NULL, r.updated_at
FROM live_rates r
WHERE NOT EXISTS (SELECT 1 FROM rate_history h WHERE h.product_type = r.product_type);

COMMIT;
