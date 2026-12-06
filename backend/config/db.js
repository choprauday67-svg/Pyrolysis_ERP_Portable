'use strict';

/**
 * config/db.js — Dual Database Adapter Layer (PostgreSQL / SQLite)
 * ─────────────────────────────────────────────────────────────────────────────
 * Automatically selects the database driver:
 *  • PostgreSQL: When DATABASE_URL or POSTGRES_URL environment variable is set (Neon / Vercel Production)
 *  • SQLite (better-sqlite3): Default for Local Development when no cloud DB URL is set
 *
 * Public interface (100% unified — zero changes required in any model/controller):
 *  • db.execute(sql, params)  → SELECT returns [rows], others return [{ insertId, affectedRows }]
 *  • db.query(sql, params)    → alias for execute
 *  • db.testConnection()      → verifies the database connection
 *  • db.closePool()           → closes active connections
 *  • db.getRawDb()            → raw database instance (for SQLite migrations)
 *  • db.isPostgresDriver()    → boolean indicating active driver
 *  • db.withTransaction(fn)   → runs fn(tx) in one transaction; commits when fn
 *                               resolves, rolls back when it throws. Any db.execute
 *                               made while fn runs (also inside models/services) joins
 *                               the transaction. tx.lock(name) serialises work on a
 *                               named resource until the transaction ends.
 *
 * Value types (PostgreSQL, Phase 2 / C3): NUMERIC and BIGINT come back as JS
 * numbers and DATE as 'YYYY-MM-DD' text — the same shapes SQLite returns.
 * Without this, pg returned money as strings and `a + b` concatenated them.
 */

const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { AsyncLocalStorage } = require('async_hooks');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
require('dotenv').config();

const isPostgres = Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);

// ── Detect statement type ──────────────────────────────────────────────────────
const SELECT_RE = /^\s*(SELECT|WITH|PRAGMA)\b/i;
const INSERT_RE = /^\s*INSERT\b/i;

let _db = null;      // SQLite Database instance
let _pgPool = null;  // PostgreSQL Pool instance

// Tables without an `id` column: INSERTs into them must not get `RETURNING id`
// (inside a transaction a failed statement aborts the whole transaction, so the
// old retry-on-error fallback cannot be used there).
const TABLES_WITHOUT_ID = new Set(['settings', 'live_rates', 'invoice_sequences']);
const INSERT_TABLE_RE = /^\s*INSERT\s+INTO\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i;

// Holds the active transaction (if any) for the current async call chain.
const txContext = new AsyncLocalStorage();

if (isPostgres) {
  // ── PostgreSQL Driver Initialization (Neon / Cloud PostgreSQL) ──────────────
  const { Pool, types } = require('pg');

  // C3: return numbers, not strings. NUMERIC → float (what SQLite REAL gives today;
  // exact decimal arithmetic is planned for the PostgreSQL-only rewrite).
  types.setTypeParser(1700, (v) => parseFloat(v));                 // NUMERIC
  types.setTypeParser(20, (v) => {                                 // BIGINT (e.g. COUNT(*))
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v;
  });
  // DATE → 'YYYY-MM-DD'. The default turned it into a JS Date at local midnight,
  // which shifts the day when the server's time zone is not UTC and broke
  // String(row.date).slice(0, 10) and <input type="date"> values.
  types.setTypeParser(1082, (v) => v);
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const isLocalhost = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');

  _pgPool = new Pool({
    connectionString,
    ssl: isLocalhost ? false : { rejectUnauthorized: false },
    max: parseInt(process.env.PG_MAX_POOL || '10', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  _pgPool.on('error', (err) => {
    console.error('❌ Unexpected PostgreSQL pool error:', err.message);
  });

  console.log('✅ PostgreSQL driver initialized for Pyrolysis ERP');

  // The strftime() compatibility functions are no longer (re)created on every
  // cold start: they live in schema.pg.sql and migrations/002_pg_compat_functions.sql.

} else {
  // ── SQLite Driver Initialization (Local Development) ─────────────────────────
  const Database = require('better-sqlite3');

  let DB_PATH;
  if (process.env.DB_PATH) {
    DB_PATH = path.resolve(__dirname, '..', process.env.DB_PATH);
  } else if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    DB_PATH = path.join(os.tmpdir(), 'pyrolysis_erp.db');
  } else {
    DB_PATH = path.join(__dirname, '..', 'pyrolysis_erp.db');
  }

  if (!fs.existsSync(DB_PATH)) {
    console.warn(`⚠️ SQLite DB not found at ${DB_PATH} — a new database will be created.`);
  }

  try {
    _db = new Database(DB_PATH, { verbose: undefined });
    _db.pragma('journal_mode = WAL');
    _db.pragma('foreign_keys = ON');
    console.log(`✅ SQLite database opened: ${DB_PATH}`);
    initSqliteSchema(_db);
  } catch (err) {
    console.error('❌ Failed to open SQLite database:', err.message);
    throw err;
  }
}

/**
 * Initializes SQLite schema, migrations, and seed data (SQLite mode only).
 */
function initSqliteSchema(rawDb) {
  try {
    const userTable = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
    
    if (!userTable) {
      const schemaPath = path.join(__dirname, '..', 'database.sql');
      if (fs.existsSync(schemaPath)) {
        const schemaSql = fs.readFileSync(schemaPath, 'utf8');
        rawDb.exec(schemaSql);
        console.log('✅ Executed database.sql: initialized complete base schema');
      }
    }

    rawDb.exec(`
      CREATE TABLE IF NOT EXISTS customers (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          name       TEXT NOT NULL,
          gst_number TEXT NOT NULL UNIQUE,
          address    TEXT NOT NULL,
          phone      TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS invoices (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_number TEXT    NOT NULL UNIQUE,
          customer_id    INTEGER REFERENCES customers(id) ON DELETE SET NULL,
          customer_name  TEXT    NOT NULL,
          gst_number     TEXT    NOT NULL,
          address        TEXT    NOT NULL,
          phone          TEXT,
          invoice_date   DATETIME NOT NULL,
          taxable_amount REAL    NOT NULL DEFAULT 0,
          cgst           REAL    NOT NULL DEFAULT 0,
          sgst           REAL    NOT NULL DEFAULT 0,
          igst           REAL    NOT NULL DEFAULT 0,
          total_amount   REAL    NOT NULL DEFAULT 0,
          payment_status TEXT    NOT NULL DEFAULT 'Pending',
          booking_id     INTEGER,
          order_ref      TEXT,
          created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_invoices_date     ON invoices(invoice_date);
      CREATE INDEX IF NOT EXISTS idx_invoices_status   ON invoices(payment_status);
      CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);

      CREATE TABLE IF NOT EXISTS invoice_items (
          id                  INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_id          INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          product_description TEXT    NOT NULL,
          quantity            REAL    NOT NULL DEFAULT 0,
          rate                REAL    NOT NULL DEFAULT 0,
          taxable_amount      REAL    NOT NULL DEFAULT 0,
          cgst                REAL    NOT NULL DEFAULT 0,
          sgst                REAL    NOT NULL DEFAULT 0,
          igst                REAL    NOT NULL DEFAULT 0,
          total_amount        REAL    NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

      CREATE TABLE IF NOT EXISTS commodity_prices (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          commodity         TEXT NOT NULL UNIQUE,
          current_price     REAL NOT NULL DEFAULT 0,
          previous_price    REAL NOT NULL DEFAULT 0,
          trend_direction   TEXT DEFAULT 'stable',
          change_percentage REAL DEFAULT 0,
          last_updated      DATETIME DEFAULT CURRENT_TIMESTAMP,
          created_at        DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS commodity_price_history (
          id        INTEGER PRIMARY KEY AUTOINCREMENT,
          commodity TEXT NOT NULL,
          price     REAL NOT NULL,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_cph_commodity_ts ON commodity_price_history(commodity, timestamp);
      CREATE INDEX IF NOT EXISTS idx_cph_timestamp    ON commodity_price_history(timestamp);
    `);

    // Ensure live_rates table is seeded if empty
    const liveRatesCount = rawDb.prepare('SELECT COUNT(*) AS n FROM live_rates').get();
    if (liveRatesCount && liveRatesCount.n === 0) {
      rawDb.prepare("INSERT OR IGNORE INTO live_rates (product_type, unit_price) VALUES ('Oil', 46.50)").run();
      rawDb.prepare("INSERT OR IGNORE INTO live_rates (product_type, unit_price) VALUES ('Carbon Black', 36.00)").run();
      rawDb.prepare("INSERT OR IGNORE INTO live_rates (product_type, unit_price) VALUES ('Steel', 26.50)").run();
    }

    // Ensure users table columns & roles
    const userColumns = rawDb.prepare("PRAGMA table_info(users)").all();
    const hasIsActive = userColumns.some(c => c.name === 'is_active');
    if (!hasIsActive) {
      rawDb.prepare("ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1").run();
    }

    // Phase 1 security schema (token_version, auth_attempts)
    const runtime = require('./runtime');
    runtime.ensureSqliteSecuritySchema(rawDb);

    // Demo accounts: only with SEED_DEMO_USERS=true, never in production,
    // and existing accounts are never changed or reactivated.
    runtime.seedDemoUsersSqlite(rawDb);

    // Ensure booking and invoice schema enhancements
    const invCols = rawDb.prepare("PRAGMA table_info(invoices)").all();
    if (!invCols.some(c => c.name === 'booking_id')) {
      rawDb.prepare("ALTER TABLE invoices ADD COLUMN booking_id INTEGER").run();
    }
    if (!invCols.some(c => c.name === 'order_ref')) {
      rawDb.prepare("ALTER TABLE invoices ADD COLUMN order_ref TEXT").run();
    }

    const bookingCols = rawDb.prepare("PRAGMA table_info(bookings)").all();
    if (!bookingCols.some(c => c.name === 'stock_deducted')) {
      rawDb.prepare("ALTER TABLE bookings ADD COLUMN stock_deducted INTEGER DEFAULT 0").run();
    }
    if (!bookingCols.some(c => c.name === 'shipped_at')) {
      rawDb.prepare("ALTER TABLE bookings ADD COLUMN shipped_at DATETIME").run();
    }

  } catch (err) {
    console.error('❌ SQLite schema initialization note:', err.message);
  }
}


/**
 * Converts standard ? positional placeholders into PostgreSQL $1, $2, ... format.
 */
function convertSqlPlaceholders(sql) {
  let paramIdx = 1;
  return sql.replace(/\?/g, () => `$${paramIdx++}`);
}

/**
 * Unified Database Execution Wrapper
 * Executes SQL and returns results in the standard shape expected across all models:
 *   SELECT  → [rows]                          (array of row objects)
 *   INSERT  → [{ insertId, affectedRows }]
 *   UPDATE/
 *   DELETE  → [{ insertId: null, affectedRows }]
 */
async function execute(sql, params = []) {
  const tx = txContext.getStore();
  if (tx) return tx.execute(sql, params);

  if (isPostgres) return runPg(_pgPool, sql, params, false);

  // Wait for any open SQLite transaction from another request to finish, so its
  // statements and ours do not mix on the single connection.
  while (_sqliteTxActive) await _sqliteTxActive;
  return runSqlite(sql, params);
}

async function runPg(queryable, sql, params, inTransaction) {
    let pgSql = convertSqlPlaceholders(sql.trim());
    const isInsert = INSERT_RE.test(pgSql);
    const isSelect = SELECT_RE.test(pgSql);

    // If INSERT and doesn't already have RETURNING, automatically append RETURNING id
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
        return [{
          insertId,
          affectedRows: res.rowCount || 0,
        }];
      }

      // UPDATE / DELETE / DDL
      return [{
        insertId: null,
        affectedRows: res.rowCount || 0,
      }];
    } catch (err) {
      // If table lacks an 'id' column on appended RETURNING, fallback without RETURNING id
      // (not possible inside a transaction: the failed statement aborted it).
      if (!inTransaction && appendedReturning && err.message && err.message.includes('column "id" does not exist')) {
        const fallbackSql = convertSqlPlaceholders(sql.trim());
        const fallbackRes = await queryable.query(fallbackSql, params);
        return [{
          insertId: null,
          affectedRows: fallbackRes.rowCount || 0,
        }];
      }
      throw err;
    }
}

// ── SQLite Execution (Synchronous wrapped in Promise) ──────────────────────────
function runSqlite(sql, params) {
  try {
    const stmt = _db.prepare(sql);

    if (SELECT_RE.test(sql)) {
      const rows = stmt.all(...params);
      return Promise.resolve([rows]);
    }

    if (INSERT_RE.test(sql)) {
      const info = stmt.run(...params);
      return Promise.resolve([{
        insertId:     info.lastInsertRowid,
        affectedRows: info.changes,
      }]);
    }

    // UPDATE / DELETE / DDL
    const info = stmt.run(...params);
    return Promise.resolve([{
      insertId:     null,
      affectedRows: info.changes,
    }]);

  } catch (err) {
    return Promise.reject(err);
  }
}

// ── Transactions (Phase 2 / H7) ───────────────────────────────────────────────
let _sqliteTxActive = null;            // promise of the SQLite transaction in progress
let _sqliteTxQueue = Promise.resolve(); // serialises SQLite transactions

/**
 * Runs fn(tx) inside a single database transaction.
 *  • Commits when fn resolves, rolls back when it throws (the error is rethrown).
 *  • tx.execute / tx.query behave like db.execute; plain db.execute calls made
 *    while fn runs are routed into the same transaction automatically.
 *  • tx.lock(name) takes a transaction-scoped lock (PostgreSQL advisory lock) so
 *    concurrent requests touching the same resource run one after another.
 *    SQLite transactions are already fully serialised, so it is a no-op there.
 *  • Nested calls join the outer transaction.
 * Keep transactions short: on PostgreSQL each one holds a pooled connection.
 */
async function withTransaction(fn) {
  const current = txContext.getStore();
  if (current) return fn(current);

  if (isPostgres) {
    const client = await _pgPool.connect();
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

  // SQLite: one connection, so transactions run strictly one at a time.
  let release;
  const mine = new Promise((resolve) => { release = resolve; });
  const previous = _sqliteTxQueue;
  _sqliteTxQueue = previous.then(() => mine);
  await previous;
  while (_sqliteTxActive) await _sqliteTxActive;
  _sqliteTxActive = mine;

  const tx = {
    execute: (sql, params = []) => runSqlite(sql, params),
    lock: async () => {},
    isPostgres: false,
  };
  tx.query = tx.execute;
  try {
    _db.exec('BEGIN IMMEDIATE');
    const result = await txContext.run(tx, () => fn(tx));
    _db.exec('COMMIT');
    return result;
  } catch (err) {
    if (_db.inTransaction) _db.exec('ROLLBACK');
    throw err;
  } finally {
    _sqliteTxActive = null;
    release();
  }
}

/** True for a unique-constraint violation on either engine. */
function isUniqueViolation(err) {
  return Boolean(err && (err.code === '23505' || err.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    /UNIQUE constraint failed/i.test(err.message || '')));
}

// ── Health check ───────────────────────────────────────────────────────────────
async function testConnection() {
  if (isPostgres) {
    const [rows] = await execute("SELECT version() AS version");
    console.log(`✅ PostgreSQL version: ${rows[0]?.version}`);
  } else {
    const [rows] = await execute("SELECT sqlite_version() AS version");
    console.log(`✅ SQLite version: ${rows[0]?.version}`);
  }
}

// ── Graceful shutdown ──────────────────────────────────────────────────────────
async function closePool() {
  if (isPostgres && _pgPool) {
    await _pgPool.end();
    console.log('✅ PostgreSQL connection pool closed.');
  } else if (_db && _db.open) {
    _db.close();
    console.log('✅ SQLite connection closed.');
  }
}

// ── Raw DB access (for SQLite migrations in server.js) ─────────────────────────
function getRawDb() {
  return _db;
}

function isPostgresDriver() {
  return isPostgres;
}

// ── Public interface ───────────────────────────────────────────────────────────
module.exports = {
  execute,
  query: execute,
  testConnection,
  closePool,
  getRawDb,
  isPostgresDriver,
  withTransaction,
  isUniqueViolation,
};