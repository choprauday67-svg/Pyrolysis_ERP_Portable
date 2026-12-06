-- =============================================================================
-- 002_pg_compat_functions.sql  (PostgreSQL)
-- Phase 2: the SQLite-style strftime() helpers used by monthly reports.
--
-- Until now config/db.js ran these CREATE OR REPLACE statements on every cold
-- start. That needed DDL rights for the app's database role and could race
-- between instances. The Phase 2 code no longer does it, so the functions must
-- exist in the database:
--   * fresh databases get them from schema.pg.sql;
--   * existing databases (production already has identical copies, created by
--     the old startup code) can run this file to be certain.
--
-- The bodies are identical to schema.pg.sql and to the old startup code, so
-- applying it changes no behaviour. Safe to run more than once, at any time
-- before or after deploying.
--
-- Rollback: not needed (identical definitions). To remove entirely:
--   DROP FUNCTION IF EXISTS strftime(text, timestamptz);
--   DROP FUNCTION IF EXISTS strftime(text, date);
-- =============================================================================

BEGIN;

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

COMMIT;
