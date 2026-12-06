'use strict';

/**
 * config/db.js — PostgreSQL (Neon) database layer
 * ─────────────────────────────────────────────────────────────────────────────
 * PostgreSQL is the only supported database (Phase 4). The connection string
 * comes from DATABASE_URL (or POSTGRES_URL, as set by the Vercel/Neon
 * integration); the app refuses to start without one.
 *
 * Public interface (used by every model/controller):
 *  • db.execute(sql, params)  → SELECT/WITH returns [rows], others return [{ insertId, affectedRows }]
 *  • db.query(sql, params)    → alias for execute
 *  • db.testConnection()      → verifies the database connection
 *  • db.closePool()           → closes the pool
 *  • db.isPostgresDriver()    → always true (kept so existing callers keep working)
 *  • db.withTransaction(fn)   → runs fn(tx) in one transaction; commits when fn
 *                               resolves, rolls back when it throws. Any db.execute
 *                               made while fn runs (also inside models/services) joins
 *                               the transaction. tx.lock(name) serialises work on a
 *                               named resource until the transaction ends.
 *  • db.isUniqueViolation(err)
 *
 * SQL is written with `?` placeholders; they are rewritten to $1, $2, … here,
 * and INSERTs get `RETURNING id` appended (except TABLES_WITHOUT_ID).
 *
 * Value types (Phase 2 / C3): NUMERIC and BIGINT come back as JS numbers and
 * DATE as 'YYYY-MM-DD' text. Without this, pg returned money as strings and
 * `a + b` concatenated them.
 */

const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
require('dotenv').config();

const { Pool, types } = require('pg');

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!connectionString) {
  throw new Error(
    'DATABASE_URL is not set. Pyrolysis ERP needs a PostgreSQL database (Neon in production; ' +
    'a Neon branch or local PostgreSQL for development). See backend/.env.example.'
  );
}

// ── Statement type detection ───────────────────────────────────────────────────
const SELECT_RE = /^\s*(SELECT|WITH)\b/i;
const INSERT_RE = /^\s*INSERT\b/i;

// Tables without an `id` column: INSERTs into them must not get `RETURNING id`
// (inside a transaction a failed statement aborts the whole transaction, so the
// retry-on-error fallback cannot be used there).
const TABLES_WITHOUT_ID = new Set(['settings', 'live_rates', 'invoice_sequences']);
const INSERT_TABLE_RE = /^\s*INSERT\s+INTO\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i;

// Holds the active transaction (if any) for the current async call chain.
const txContext = new AsyncLocalStorage();

// ── Type parsers ───────────────────────────────────────────────────────────────
types.setTypeParser(1700, (v) => parseFloat(v));                 // NUMERIC → number
types.setTypeParser(20, (v) => {                                 // BIGINT (e.g. COUNT(*))
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : v;
});
// DATE → 'YYYY-MM-DD'. The default turned it into a JS Date at local midnight,
// which shifts the day when the server's time zone is not UTC.
types.setTypeParser(1082, (v) => v);

// ── Pool ───────────────────────────────────────────────────────────────────────
const isLocalhost = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');

const pool = new Pool({
  connectionString,
  ssl: isLocalhost ? false : { rejectUnauthorized: false },
  max: parseInt(process.env.PG_MAX_POOL || '10', 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => {
  console.error('❌ Unexpected PostgreSQL pool error:', err.message);
});

console.log('✅ PostgreSQL driver initialized for Pyrolysis ERP');

// The strftime() compatibility functions live in schema.pg.sql and
// migrations/002_pg_compat_functions.sql; nothing is created at startup.

/**
 * Converts ? positional placeholders into PostgreSQL $1, $2, ... format.
 */
function convertSqlPlaceholders(sql) {
  let paramIdx = 1;
  return sql.replace(/\?/g, () => `$${paramIdx++}`);
}

/**
 * Executes SQL and returns results in the shape every model expects:
 *   SELECT  → [rows]
 *   INSERT  → [{ insertId, affectedRows }]
 *   UPDATE/DELETE/DDL → [{ insertId: null, affectedRows }]
 */
async function execute(sql, params = []) {
  const tx = txContext.getStore();
  if (tx) return tx.execute(sql, params);
  return runPg(pool, sql, params, false);
}

async function runPg(queryable, sql, params, inTransaction) {
  let pgSql = convertSqlPlaceholders(sql.trim());
  const isInsert = INSERT_RE.test(pgSql);
  const isSelect = SELECT_RE.test(pgSql);

  let appendedReturning = false;
  const insertTable = isInsert ? (pgSql.match(INSERT_TABLE_RE) || [])[1] : null;
  if (isInsert && !/\bRETURNING\b/i.test(pgSql) &&
      !(insertTable && TABLES_WITHOUT_ID.has(insertTable.toLowerCase()))) {
    pgSql += ' RETURNING id';
    appendedReturning = true;
  }

  try {
    const res = await queryable.query(pgSql, params);

    if (isSelect) {
      return [res.rows];
    }

    if (isInsert) {
      const insertId = res.rows.length > 0 && res.rows[0].id !== undefined
        ? Number(res.rows[0].id)
        : null;
      return [{ insertId, affectedRows: res.rowCount || 0 }];
    }

    return [{ insertId: null, affectedRows: res.rowCount || 0 }];
  } catch (err) {
    // A table without an 'id' column that is not in TABLES_WITHOUT_ID: retry
    // without RETURNING id (not possible inside a transaction: the failed
    // statement aborted it).
    if (!inTransaction && appendedReturning && err.message && err.message.includes('column "id" does not exist')) {
      const fallbackRes = await queryable.query(convertSqlPlaceholders(sql.trim()), params);
      return [{ insertId: null, affectedRows: fallbackRes.rowCount || 0 }];
    }
    throw err;
  }
}

// ── Transactions (Phase 2 / H7) ───────────────────────────────────────────────
/**
 * Runs fn(tx) inside a single database transaction.
 *  • Commits when fn resolves, rolls back when it throws (the error is rethrown).
 *  • tx.execute / tx.query behave like db.execute; plain db.execute calls made
 *    while fn runs are routed into the same transaction automatically.
 *  • tx.lock(name) takes a transaction-scoped advisory lock so concurrent
 *    requests touching the same resource run one after another.
 *  • Nested calls join the outer transaction.
 * Keep transactions short: each one holds a pooled connection.
 */
async function withTransaction(fn) {
  const current = txContext.getStore();
  if (current) return fn(current);

  const client = await pool.connect();
  const tx = {
    execute: (sql, params = []) => runPg(client, sql, params, true),
    lock: async (name) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [String(name)]);
    },
    isPostgres: true,
  };
  tx.query = tx.execute;
  let discardConnection = false;
  try {
    await client.query('BEGIN');
    const result = await txContext.run(tx, () => fn(tx));
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      // The connection is broken or still mid-transaction: never reuse it.
      discardConnection = true;
    }
    throw err;
  } finally {
    client.release(discardConnection);
  }
}

/** True for a unique-constraint violation. */
function isUniqueViolation(err) {
  return Boolean(err && err.code === '23505');
}

// ── Health check ───────────────────────────────────────────────────────────────
async function testConnection() {
  const [rows] = await execute('SELECT version() AS version');
  console.log(`✅ PostgreSQL version: ${rows[0]?.version}`);
}

// ── Graceful shutdown ──────────────────────────────────────────────────────────
async function closePool() {
  await pool.end();
  console.log('✅ PostgreSQL connection pool closed.');
}

// Kept for callers written for the old dual-engine adapter.
function isPostgresDriver() {
  return true;
}

module.exports = {
  execute,
  query: execute,
  testConnection,
  closePool,
  isPostgresDriver,
  withTransaction,
  isUniqueViolation,
};
