'use strict';

// Stops development-only scripts (demo seeding, data resets) from running
// against a PostgreSQL/production database. Call before requiring config/db.
module.exports = function localOnlyGuard(scriptName) {
  require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
  const usesPostgres = Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);
  const production = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  if (usesPostgres || production) {
    console.error(`✋ ${scriptName} is for local SQLite development only. It refuses to run when DATABASE_URL/POSTGRES_URL is set or NODE_ENV=production.`);
    process.exit(1);
  }
};
