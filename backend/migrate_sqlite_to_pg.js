const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
require('dotenv').config();

// PostgreSQL Pool Connection (Supports DATABASE_URL / Neon / Direct config)
const poolConfig = process.env.DATABASE_URL
  ? {
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false }
    }
  : {
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '5432', 10),
      database: process.env.DB_NAME || 'pyrolysis_erp',
      user: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || 'postgres',
      ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false
    };

const pgPool = new Pool(poolConfig);

// SQLite Connection (Checks better-sqlite3 or sqlite3 in read-only mode)
const sqlitePath = path.join(__dirname, 'pyrolysis_erp.db');
if (!fs.existsSync(sqlitePath)) {
  console.error('❌ SQLite database pyrolysis_erp.db not found. Nothing to migrate.');
  process.exit(1);
}

let querySqlite;
let closeSqlite;

try {
  const Database = require('better-sqlite3');
  const db = new Database(sqlitePath, { readonly: true });
  querySqlite = (sql, params = []) => Promise.resolve(db.prepare(sql).all(...params));
  closeSqlite = () => db.close();
} catch (e) {
  const sqlite3 = require('sqlite3').verbose();
  const sqliteDb = new sqlite3.Database(sqlitePath, sqlite3.OPEN_READONLY);
  querySqlite = (sql, params = []) => {
    return new Promise((resolve, reject) => {
      sqliteDb.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  };
  closeSqlite = () => sqliteDb.close();
}

// Strict Topological Table Dependency Ordering
const TABLES = [
  'users',
  'customers',
  'suppliers',
  'invoices',
  'invoice_items',
  'bookings',
  'inventory',
  'batches',
  'sales',
  'expenses',
  'settings',
  'live_rates',
  'commodity_prices',
  'commodity_price_history'
];

async function migrate() {
  console.log('🚀 Starting Pyrolysis ERP Data Migration: SQLite -> PostgreSQL');
  console.log(`📂 Source DB: ${sqlitePath}`);
  
  const pgClient = await pgPool.connect();

  try {
    // Check if PG schema exists by testing for users table
    const checkSchema = await pgClient.query("SELECT to_regclass('public.users') as exists");
    if (!checkSchema.rows[0].exists) {
      console.error('❌ PostgreSQL schema not found. Please execute backend/schema.pg.sql first.');
      process.exit(1);
    }

    await pgClient.query('BEGIN'); // Wrap in a single atomic transaction

    for (const table of TABLES) {
      console.log(`\n📦 Migrating table: ${table}...`);
      
      // Check if table exists in SQLite
      const tableCheck = await querySqlite(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [table]);
      if (tableCheck.length === 0) {
        console.log(`   ⚠️ Table ${table} does not exist in SQLite, skipping.`);
        continue;
      }

      const rows = await querySqlite(`SELECT * FROM ${table}`);
      console.log(`   Found ${rows.length} rows in SQLite.`);

      if (rows.length === 0) continue;

      // Build batched bulk insert query to eliminate network latency
      const columns = Object.keys(rows[0]);
      const columnNames = columns.map(c => `"${c}"`).join(', ');

      // Determine table conflict handling
      let conflictClause = '';
      if (table === 'settings') {
        conflictClause = ' ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value';
      } else if (table === 'live_rates') {
        conflictClause = ' ON CONFLICT (product_type) DO UPDATE SET unit_price = EXCLUDED.unit_price';
      } else if (table === 'commodity_prices') {
        conflictClause = ' ON CONFLICT (commodity) DO UPDATE SET current_price = EXCLUDED.current_price';
      } else if (table === 'users') {
        conflictClause = ' ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, password = EXCLUDED.password, role = EXCLUDED.role, is_active = EXCLUDED.is_active';
      } else if (table === 'customers') {
        conflictClause = ' ON CONFLICT (id) DO UPDATE SET gst_number = EXCLUDED.gst_number, name = EXCLUDED.name, address = EXCLUDED.address, phone = EXCLUDED.phone';
      } else if (table === 'invoices') {
        conflictClause = ' ON CONFLICT (id) DO UPDATE SET invoice_number = EXCLUDED.invoice_number, payment_status = EXCLUDED.payment_status';
      } else if (table === 'bookings') {
        conflictClause = ' ON CONFLICT (id) DO UPDATE SET order_ref = EXCLUDED.order_ref, status = EXCLUDED.status, payment_status = EXCLUDED.payment_status, stock_deducted = EXCLUDED.stock_deducted';
      } else if (columns.includes('id')) {
        conflictClause = ' ON CONFLICT (id) DO NOTHING';
      }

      const BATCH_SIZE = 250;
      for (let i = 0; i < rows.length; i += BATCH_SIZE) {
        const batch = rows.slice(i, i + BATCH_SIZE);
        const batchValues = [];
        const valueClauses = [];

        let paramIndex = 1;
        for (const row of batch) {
          const rowPlaceholders = [];
          for (const col of columns) {
            batchValues.push(row[col]);
            rowPlaceholders.push(`$${paramIndex++}`);
          }
          valueClauses.push(`(${rowPlaceholders.join(', ')})`);
        }

        const batchInsertQuery = `INSERT INTO "${table}" (${columnNames}) VALUES ${valueClauses.join(', ')}${conflictClause}`;
        await pgClient.query(batchInsertQuery, batchValues);
      }

      // Update PostgreSQL sequence to match the max ID imported
      if (columns.includes('id')) {
        const seqCheck = await pgClient.query(`
          SELECT pg_get_serial_sequence('${table}', 'id') as seq_name
        `);
        const seqName = seqCheck.rows[0]?.seq_name;
        if (seqName) {
          await pgClient.query(`
            SELECT setval('${seqName}', COALESCE((SELECT MAX(id) FROM "${table}"), 1))
          `);
          console.log(`   🔄 Updated sequence for ${table} (${seqName})`);
        }
      }

      console.log(`   ✅ Migrated ${rows.length} rows to ${table}.`);
    }

    await pgClient.query('COMMIT');
    console.log('\n🎉 Migration completed successfully!');

  } catch (err) {
    await pgClient.query('ROLLBACK');
    console.error('\n❌ Migration failed, transaction rolled back:', err);
  } finally {
    pgClient.release();
    closeSqlite();
    await pgPool.end();
  }
}

if (require.main === module) {
  migrate();
}

module.exports = { migrate };
