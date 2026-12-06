-- =============================================================================
-- 001_phase1_security.sql  (PostgreSQL)
-- Phase 1 security: session revocation (H1) and login/registration throttling (H2).
-- Additive only: no existing column, row or constraint is changed.
-- Safe to run more than once. Must be applied BEFORE deploying the Phase 1 code,
-- because protect() and login read users.token_version.
-- =============================================================================

BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS auth_attempts (
    id           BIGSERIAL PRIMARY KEY,
    kind         TEXT    NOT NULL CHECK (kind IN ('login_failure', 'register')),
    email_hash   TEXT,
    ip           TEXT,
    attempted_at BIGINT  NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_email ON auth_attempts (kind, email_hash, attempted_at);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_ip    ON auth_attempts (kind, ip, attempted_at);

COMMIT;

-- Rollback (only if the Phase 1 code has been rolled back first):
--   DROP TABLE IF EXISTS auth_attempts;
--   ALTER TABLE users DROP COLUMN IF EXISTS token_version;
