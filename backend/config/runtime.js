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

// Creates missing demo accounts only (SEED_DEMO_USERS=true, never in
// production). Existing accounts are never modified, reactivated or given a
// different role.
async function seedDemoUsers(db) {
  if (!shouldSeedDemoUsers()) return;
  const bcrypt = require('bcryptjs');
  for (const [name, email, pass, role] of DEMO_USERS) {
    const [rows] = await db.execute('SELECT id FROM users WHERE LOWER(TRIM(email)) = ?', [email]);
    if (!rows.length) {
      await db.execute(
        'INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, 1)',
        [name, email, bcrypt.hashSync(pass, 10), role]
      );
      console.log(`✅ Created demo ${role} account (${email}) because SEED_DEMO_USERS=true`);
    }
  }
}

module.exports = { isProductionRuntime, shouldSeedDemoUsers, DEMO_USERS, seedDemoUsers };
