'use strict';

/**
 * Creates (or promotes) an administrator without any default password.
 *
 *   ADMIN_EMAIL=owner@example.com ADMIN_NAME="Owner" ADMIN_PASSWORD='...' node scripts/create_admin.js
 *
 * Works on SQLite and PostgreSQL (uses DATABASE_URL when set). The password is
 * read from the environment only, never from the command line or a file.
 * If the email already exists the account is made an active Admin, the
 * password is replaced and all its existing sessions are ended.
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { checkNewPassword, isValidEmail } = require('../utils/validation');

async function main() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const name = (process.env.ADMIN_NAME || 'Administrator').trim();
  const password = process.env.ADMIN_PASSWORD || '';

  if (!isValidEmail(email)) throw new Error('Set ADMIN_EMAIL to a valid email address');
  const pwError = checkNewPassword(password);
  if (pwError) throw new Error(`ADMIN_PASSWORD: ${pwError}`);

  const hash = await bcrypt.hash(password, 10);
  const [rows] = await db.execute('SELECT id FROM users WHERE LOWER(TRIM(email)) = ?', [email]);
  if (rows.length) {
    await db.execute(
      "UPDATE users SET role = 'Admin', is_active = 1, password = ?, token_version = COALESCE(token_version, 0) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [hash, rows[0].id]
    );
    console.log(`✅ Existing account promoted to active Admin (id ${rows[0].id}); its old sessions are ended.`);
  } else {
    const [res] = await db.execute(
      "INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, 'Admin', 1)",
      [name, email, hash]
    );
    console.log(`✅ Admin account created (id ${res.insertId}).`);
  }
}

main()
  .catch((err) => { console.error('❌', err.message); process.exitCode = 1; })
  .finally(() => db.closePool());
