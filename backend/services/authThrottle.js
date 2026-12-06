'use strict';

// Login / registration throttling (Phase 1, H2).
// State lives in the auth_attempts table, not in memory, because each Vercel
// serverless instance has its own memory.
// attempted_at is epoch milliseconds so comparisons are identical on
// PostgreSQL and SQLite.

const crypto = require('crypto');
const db = require('../config/db');

const WINDOW_MS = 15 * 60 * 1000;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const RETENTION_MS = 24 * 60 * 60 * 1000;

const LIMITS = {
  loginPerEmail: Number(process.env.LOGIN_MAX_FAILURES_PER_EMAIL || 5),
  loginPerIp: Number(process.env.LOGIN_MAX_FAILURES_PER_IP || 20),
  registerPerIp: Number(process.env.REGISTER_MAX_PER_IP || 5),
};

// Emails are stored hashed so this table holds no plain personal data.
function hashKey(value) {
  return crypto.createHash('sha256').update(String(value || '').toLowerCase()).digest('hex');
}

function clientIp(req) {
  return (req.ip || (req.socket && req.socket.remoteAddress) || 'unknown').toString().slice(0, 64);
}

async function countSince(kind, column, key, sinceMs) {
  const [rows] = await db.execute(
    `SELECT COUNT(*) AS n FROM auth_attempts WHERE kind = ? AND ${column} = ? AND attempted_at > ?`,
    [kind, key, sinceMs]
  );
  return Number(rows[0] && rows[0].n) || 0;
}

async function record(kind, emailHash, ip) {
  await db.execute(
    'INSERT INTO auth_attempts (kind, email_hash, ip, attempted_at) VALUES (?, ?, ?, ?)',
    [kind, emailHash, ip, Date.now()]
  );
}

// Occasional cleanup so the table stays small (about 1 request in 50).
async function maybePrune() {
  if (Math.random() < 0.02) {
    await db.execute('DELETE FROM auth_attempts WHERE attempted_at < ?', [Date.now() - RETENTION_MS]);
  }
}

/**
 * Returns the number of seconds to wait when login is currently blocked,
 * or 0 when the attempt may proceed.
 */
async function loginBlockedFor(req, email) {
  const since = Date.now() - WINDOW_MS;
  const [byEmail, byIp] = await Promise.all([
    countSince('login_failure', 'email_hash', hashKey(email), since),
    countSince('login_failure', 'ip', clientIp(req), since),
  ]);
  if (byEmail >= LIMITS.loginPerEmail || byIp >= LIMITS.loginPerIp) return Math.ceil(WINDOW_MS / 1000);
  return 0;
}

async function recordLoginFailure(req, email) {
  await record('login_failure', hashKey(email), clientIp(req));
  await maybePrune();
}

async function clearLoginFailures(email) {
  await db.execute('DELETE FROM auth_attempts WHERE kind = ? AND email_hash = ?', ['login_failure', hashKey(email)]);
}

async function registrationBlockedFor(req) {
  const n = await countSince('register', 'ip', clientIp(req), Date.now() - REGISTER_WINDOW_MS);
  return n >= LIMITS.registerPerIp ? Math.ceil(REGISTER_WINDOW_MS / 1000) : 0;
}

async function recordRegistration(req, email) {
  await record('register', hashKey(email), clientIp(req));
  await maybePrune();
}

function sendTooMany(res, seconds, message) {
  res.set('Retry-After', String(seconds));
  return res.status(429).json({ success: false, message });
}

module.exports = {
  loginBlockedFor,
  recordLoginFailure,
  clearLoginFailures,
  registrationBlockedFor,
  recordRegistration,
  sendTooMany,
};
