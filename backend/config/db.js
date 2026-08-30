'use strict';

/**
 * config/db.js — SQLite connection layer (better-sqlite3)
 * ─────────────────────────────────────────────────────────────────────────────
 * Drop-in replacement for the former PostgreSQL (pg) wrapper.
 *
 * Public interface (unchanged — zero changes required in any model/controller):
 *  • db.execute(sql, params)  → SELECT returns [rows], others return [{ insertId, affectedRows }]
 *  • db.query(sql, params)    → alias for execute
 *  • db.testConnection()      → verifies the db file opens correctly
 *  • db.closePool()           → closes the SQLite connection
 *
 * DB file: backend/pyrolysis_erp.db  (existing production database — never recreated)
 */

const Database = require('better-sqlite3');
const path     = require('path');
const fs       = require('fs');
const os       = require('os');
require('dotenv').config();

// ── Resolve DB path ────────────────────────────────────────────────────────────
// Prefer DB_PATH env var; for Vercel / serverless default to /tmp, fallback to pyrolysis_erp.db in backend
let DB_PATH;
if (process.env.DB_PATH) {
  DB_PATH = path.resolve(__dirname, '..', process.env.DB_PATH);
} else if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
  DB_PATH = path.join(os.tmpdir(), 'pyrolysis_erp.db');
} else {
  DB_PATH = path.join(__dirname, '..', 'pyrolysis_erp.db');
}

if (!fs.existsSync(DB_PATH)) {
  console.warn(`⚠️  SQLite DB not found at ${DB_PATH} — a new database will be created.`);
}

// ── Open the database ──────────────────────────────────────────────────────────
let _db;
try {
  _db = new Database(DB_PATH, { verbose: undefined });
  // Performance pragmas
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');
  console.log(`✅ SQLite database opened: ${DB_PATH}`);
  
  // Synchronous schema initialization from database.sql
  initSchema(_db);
} catch (err) {
  console.error('❌ Failed to open SQLite database:', err.message);
  throw err;
}

/**
 * Ensures all tables from database.sql exist, migrations are applied,
 * and seed data (default users, settings, rates) is present.
 */
function initSchema(rawDb) {
  try {
    // 1. Check if base schema exists (users table)
    const userTable = rawDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
    
    if (!userTable) {
      const schemaPath = path.join(__dirname, '..', 'database.sql');
      if (fs.existsSync(schemaPath)) {
        const schemaSql = fs.readFileSync(schemaPath, 'utf8');
        rawDb.exec(schemaSql);
        console.log('✅ Executed database.sql: initialized complete base schema');
      }
    }

    // 2. Ensure incremental enterprise tables exist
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

    // 3. Ensure commodity prices are seeded if empty
    const priceCount = rawDb.prepare('SELECT COUNT(*) AS n FROM commodity_prices').get();
    if (priceCount.n === 0) {
      rawDb.prepare(`
        INSERT OR IGNORE INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
        VALUES (?, ?, ?, 'stable', 0)
      `).run('Pyrolysis Oil', 500, 500);
      rawDb.prepare(`
        INSERT OR IGNORE INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
        VALUES (?, ?, ?, 'stable', 0)
      `).run('Carbon Black', 350, 350);
      rawDb.prepare(`
        INSERT OR IGNORE INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
        VALUES (?, ?, ?, 'stable', 0)
      `).run('Gas', 200, 200);
      rawDb.prepare(`
        INSERT OR IGNORE INTO commodity_prices (commodity, current_price, previous_price, trend_direction, change_percentage)
        VALUES (?, ?, ?, 'stable', 0)
      `).run('Steel', 180, 180);
    }

    // 4. Ensure live_rates table is seeded if empty
    const liveRatesCount = rawDb.prepare('SELECT COUNT(*) AS n FROM live_rates').get();
    if (liveRatesCount.n === 0) {
      rawDb.prepare("INSERT OR IGNORE INTO live_rates (product_type, unit_price) VALUES ('Oil', 46.50)").run();
      rawDb.prepare("INSERT OR IGNORE INTO live_rates (product_type, unit_price) VALUES ('Carbon Black', 36.00)").run();
      rawDb.prepare("INSERT OR IGNORE INTO live_rates (product_type, unit_price) VALUES ('Steel', 26.50)").run();
    }

    // 5. Ensure users table columns & roles
    const userColumns = rawDb.prepare("PRAGMA table_info(users)").all();
    const hasIsActive = userColumns.some(c => c.name === 'is_active');
    if (!hasIsActive) {
      rawDb.prepare("ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1").run();
    }

    // 6. Ensure default seed users exist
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
        console.log(`✅ Seeded default user ${email} (${role})`);
      } else if (existingU.role !== role && (existingU.role === 'Worker' || existingU.role === 'Employee' || existingU.role === 'Customer')) {
        rawDb.prepare("UPDATE users SET role = ?, is_active = 1 WHERE id = ?").run(role, existingU.id);
      }
    }

    // 7. Ensure authoritative company settings
    const companySetting = rawDb.prepare("SELECT setting_value FROM settings WHERE setting_key = 'COMPANY_NAME'").get();
    if (!companySetting || companySetting.setting_value.includes('PyroTech')) {
      rawDb.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('COMPANY_NAME', 'Harit Mangal Industries')").run();
      rawDb.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('COMPANY_ADDRESS', 'Antri, Gwalior, Madhya Pradesh - 474006, India')").run();
      rawDb.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('COMPANY_PHONE', '9926308444')").run();
      rawDb.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('COMPANY_GST', '23AAACH7400M1ZZ')").run();
    }

    console.log('✅ SQLite schema verification complete');
  } catch (err) {
    console.error('❌ Schema initialization note:', err.message);
  }
}

// ── Detect statement type ──────────────────────────────────────────────────────
const SELECT_RE = /^\s*(SELECT|WITH|PRAGMA)\b/i;
const INSERT_RE = /^\s*INSERT\b/i;

// ── Core execute wrapper ───────────────────────────────────────────────────────
/**
 * Executes a SQL statement and returns results in the format that all
 * existing models and controllers expect:
 *   SELECT  → [rows]                          (array of row objects)
 *   INSERT  → [{ insertId, affectedRows }]
 *   UPDATE/
 *   DELETE  → [{ insertId: null, affectedRows }]
 *
 * Accepts ? placeholders (same as the old pg wrapper which auto-converted them).
 * params can be an array or left undefined.
 */
function execute(sql, params = []) {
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
  const [rows] = await execute("SELECT sqlite_version() AS version");
  console.log(`✅ SQLite version: ${rows[0].version} | DB: ${DB_PATH}`);
}

// ── Graceful shutdown ──────────────────────────────────────────────────────────
async function closePool() {
  if (_db && _db.open) {
    _db.close();
    console.log('✅ SQLite connection closed.');
  }
}

// ── Raw DB access (for migrations in server.js) ────────────────────────────────
function getRawDb() {
  return _db;
}

// ── Public interface ───────────────────────────────────────────────────────────
module.exports = {
  execute,
  query: execute,    // alias — some modules use db.query(...)
  testConnection,
  closePool,
  getRawDb,
};