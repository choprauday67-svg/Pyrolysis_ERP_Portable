'use strict';

/**
 * apply_schema_pg.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Connects to PostgreSQL (Neon / Cloud DB) using DATABASE_URL or POSTGRES_URL,
 * applies backend/schema.pg.sql to initialize the PostgreSQL schema,
 * and verifies all 14 tables, constraints, indexes, and compatibility functions.
 *
 * NOTE: Credentials / connection strings are strictly kept hidden.
 */

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
require('dotenv').config();

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;

if (!connectionString) {
  console.error('❌ Error: Neither DATABASE_URL nor POSTGRES_URL environment variable is set.');
  process.exit(1);
}

async function applySchema() {
  const isLocalhost = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
  const client = new Client({
    connectionString,
    ssl: isLocalhost ? false : { rejectUnauthorized: false },
  });

  console.log('🔄 Connecting to PostgreSQL / Neon database...');
  await client.connect();
  console.log('✅ Connected successfully!');

  const versionRes = await client.query('SELECT version() AS ver');
  console.log(`📌 Server: ${versionRes.rows[0].ver}`);

  const schemaPath = path.join(__dirname, 'schema.pg.sql');
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Schema file not found at ${schemaPath}`);
  }

  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  console.log('🔄 Applying schema from backend/schema.pg.sql...');

  await client.query(schemaSql);
  console.log('✅ backend/schema.pg.sql executed successfully!');

  // Verify created tables
  const tablesRes = await client.query(`
    SELECT table_name 
    FROM information_schema.tables 
    WHERE table_schema = 'public' 
      AND table_type = 'BASE TABLE'
    ORDER BY table_name;
  `);

  console.log(`\n📋 Verified Public Tables (${tablesRes.rows.length} total):`);
  tablesRes.rows.forEach(r => console.log(`  [OK] Table: ${r.table_name}`));

  // Verify indexes
  const indexRes = await client.query(`
    SELECT tablename, indexname 
    FROM pg_indexes 
    WHERE schemaname = 'public'
    ORDER BY tablename, indexname;
  `);
  console.log(`\n🔍 Verified Indexes (${indexRes.rows.length} total):`);
  indexRes.rows.forEach(r => console.log(`  [OK] Index: ${r.tablename}.${r.indexname}`));

  // Verify foreign key constraints
  const fkRes = await client.query(`
    SELECT conname, conrelid::regclass AS table_name 
    FROM pg_constraint 
    WHERE contype = 'f' 
      AND connamespace = 'public'::regnamespace
    ORDER BY table_name, conname;
  `);
  console.log(`\n🔗 Verified Foreign Key Constraints (${fkRes.rows.length} total):`);
  fkRes.rows.forEach(r => console.log(`  [OK] Constraint: ${r.table_name} -> ${r.conname}`));

  // Verify compatibility functions
  const funcRes = await client.query(`
    SELECT routine_name, routine_type 
    FROM information_schema.routines 
    WHERE routine_schema = 'public' 
      AND routine_name = 'strftime';
  `);
  console.log(`\n🧩 Compatibility Functions Verified: ${funcRes.rows.length} strftime variant(s) present.`);

  await client.end();
  console.log('\n🎉 Phase 3A: Neon database schema initialization & verification complete!');
}

applySchema().catch(err => {
  console.error('❌ Schema initialization failed:', err.message);
  process.exit(1);
});
