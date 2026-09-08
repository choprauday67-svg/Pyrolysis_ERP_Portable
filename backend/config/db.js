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
 */

const path = require('path');
const fs   = require('fs');
const os   = require('os');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
require('dotenv').config();

const isPostgres = Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);

// ── Detect statement type ──────────────────────────────────────────────────────
const SELECT_RE = /^\s*(SELECT|WITH|PRAGMA)\b/i;
const INSERT_RE = /^\s*INSERT\b/i;

let _db = null;      // SQLite Database instance
let _pgPool = null;  // PostgreSQL Pool instance
let _pgInitPromise = null;

if (isPostgres) {
  // ── PostgreSQL Driver Initialization (Neon / Cloud PostgreSQL) ──────────────
  const { Pool } = require('pg');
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

  // Initialize compatibility functions in PostgreSQL
  _pgInitPromise = initPgCompatibility(_pgPool);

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

    // Ensure default seed users exist
    const bcrypt = require('bcryptjs');
    const defaultUsers = [
      ['Admin User', 'admin@pyrolysis.com', 'admin123', 'Admin'],
      ['Plant Operator', 'employee@pyrolysis.com', 'employee123', 'Production Employee'],
      ['Senior Accountant', 'accountant@pyrolysis.com', 'accountant123', 'Accountant'],
      ['Key Buyer', 'buyer@pyrolysis.com', 'buyer123', 'Buyer']
    ];

    for (const [name, email, pass, role] of defaultUsers) {
      const existingU = rawDb.prepare("SELECT id, role FROM users WHERE LOWER(TRIM(email)) = ?").get(email.toLowerCase());
      if (!existingU) {
        const hashed = bcrypt.hashSync(pass, 10);
        rawDb.prepare("INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, 1)").run(name, email, hashed, role);
      } else if (existingU.role !== role && (existingU.role === 'Worker' || existingU.role === 'Employee' || existingU.role === 'Customer')) {
        rawDb.prepare("UPDATE users SET role = ?, is_active = 1 WHERE id = ?").run(role, existingU.id);
      }
    }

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
 * Ensures PostgreSQL compatibility functions (e.g. strftime) exist.
 */
async function initPgCompatibility(pool) {
  try {
    await pool.query(`
      CREATE OR REPLACE FUNCTION strftime(fmt text, ts timestamptz)
      RETURNS text AS $$
      BEGIN
          IF fmt = '%Y-%m' THEN RETURN to_char(ts, 'YYYY-MM');
          ELSIF fmt = '%Y-%m-%d' THEN RETURN to_char(ts, 'YYYY-MM-DD');
          ELSIF fmt = '%Y' THEN RETURN to_char(ts, 'YYYY');
          ELSIF fmt = '%m' THEN RETURN to_char(ts, 'MM');
          ELSIF fmt = '%d' THEN RETURN to_char(ts, 'DD');
          ELSE RETURN to_char(ts, 'YYYY-MM-DD HH24:MI:SS');
          END IF;
      END;
      $$ LANGUAGE plpgsql IMMUTABLE;

      CREATE OR REPLACE FUNCTION strftime(fmt text, d date)
      RETURNS text AS $$
      BEGIN
          IF fmt = '%Y-%m' THEN RETURN to_char(d, 'YYYY-MM');
          ELSIF fmt = '%Y-%m-%d' THEN RETURN to_char(d, 'YYYY-MM-DD');
          ELSIF fmt = '%Y' THEN RETURN to_char(d, 'YYYY');
          ELSIF fmt = '%m' THEN RETURN to_char(d, 'MM');
          ELSIF fmt = '%d' THEN RETURN to_char(d, 'DD');
          ELSE RETURN to_char(d, 'YYYY-MM-DD');
          END IF;
      END;
      $$ LANGUAGE plpgsql IMMUTABLE;
    `);
  } catch (err) {
    console.warn('⚠️ PG compatibility initialization note:', err.message);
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
  if (isPostgres) {
    if (_pgInitPromise) {
      await _pgInitPromise;
      _pgInitPromise = null;
    }

    let pgSql = convertSqlPlaceholders(sql.trim());
    const isInsert = INSERT_RE.test(pgSql);
    const isSelect = SELECT_RE.test(pgSql);

    // If INSERT and doesn't already have RETURNING, automatically append RETURNING id
    let appendedReturning = false;
    if (isInsert && !/\bRETURNING\b/i.test(pgSql)) {
      pgSql += ' RETURNING id';
      appendedReturning = true;
    }

    try {
      const res = await _pgPool.query(pgSql, params);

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
      if (appendedReturning && err.message && err.message.includes('column "id" does not exist')) {
        const fallbackSql = convertSqlPlaceholders(sql.trim());
        const fallbackRes = await _pgPool.query(fallbackSql, params);
        return [{
          insertId: null,
          affectedRows: fallbackRes.rowCount || 0,
        }];
      }
      throw err;
    }
  }

  // ── SQLite Execution (Synchronous wrapped in Promise) ────────────────────────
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
};