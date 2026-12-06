'use strict';

// Shared environment checks.
function isProductionRuntime() {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

// Demo accounts (admin@/employee@/accountant@/buyer@pyrolysis.com) are only
// created when explicitly requested, and never in production.
function shouldSeedDemoUsers() {
  return process.env.SEED_DEMO_USERS === 'true' && !isProductionRuntime();
}

const DEMO_USERS = [
  ['Admin User', 'admin@pyrolysis.com', 'admin123', 'Admin'],
  ['Plant Operator', 'employee@pyrolysis.com', 'employee123', 'Production Employee'],
  ['Senior Accountant', 'accountant@pyrolysis.com', 'accountant123', 'Accountant'],
  ['Key Buyer', 'buyer@pyrolysis.com', 'buyer123', 'Buyer'],
];

// SQLite only: adds the Phase 1 security column/table to older databases.
function ensureSqliteSecuritySchema(rawDb) {
  const cols = rawDb.prepare('PRAGMA table_info(users)').all();
  if (!cols.some(c => c.name === 'token_version')) {
    rawDb.prepare('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0').run();
  }
  rawDb.exec(`
    CREATE TABLE IF NOT EXISTS auth_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('login_failure', 'register')),
        email_hash TEXT,
        ip TEXT,
        attempted_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_attempts_email ON auth_attempts (kind, email_hash, attempted_at);
    CREATE INDEX IF NOT EXISTS idx_auth_attempts_ip ON auth_attempts (kind, ip, attempted_at);
  `);
}

// Creates missing demo accounts only. Existing accounts are never modified,
// reactivated or given a different role.
function seedDemoUsersSqlite(rawDb) {
  if (!shouldSeedDemoUsers()) return;
  const bcrypt = require('bcryptjs');
  for (const [name, email, pass, role] of DEMO_USERS) {
    const existing = rawDb.prepare('SELECT id FROM users WHERE LOWER(TRIM(email)) = ?').get(email);
    if (!existing) {
      rawDb.prepare('INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, 1)')
        .run(name, email, bcrypt.hashSync(pass, 10), role);
      console.log(`✅ Created demo ${role} account (${email}) because SEED_DEMO_USERS=true`);
    }
  }
}

module.exports = { isProductionRuntime, shouldSeedDemoUsers, DEMO_USERS, ensureSqliteSecuritySchema, seedDemoUsersSqlite };
