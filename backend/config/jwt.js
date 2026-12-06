'use strict';

const crypto = require('crypto');

// Single source of the JWT signing/verification secret.
// Production (NODE_ENV=production or any Vercel deployment) refuses to start
// without a strong JWT_SECRET. Local development without one gets a random
// per-process secret, so nobody can forge tokens with a value from the repo;
// logins then last only until the server restarts.

const MIN_LENGTH = 32;
const KNOWN_PUBLIC_VALUES = new Set([
  'supersecretjwtkey_pyrolysis_erp_2026',
  'your_long_secure_random_jwt_secret_key_here',
]);

function isProductionRuntime() {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

function resolveSecret() {
  const secret = (process.env.JWT_SECRET || '').trim();

  let problem = null;
  if (!secret) problem = 'JWT_SECRET is not set';
  else if (KNOWN_PUBLIC_VALUES.has(secret)) problem = 'JWT_SECRET is a publicly known placeholder value';
  else if (secret.length < MIN_LENGTH) problem = `JWT_SECRET must be at least ${MIN_LENGTH} characters`;

  if (!problem) return secret;

  if (isProductionRuntime()) {
    throw new Error(`${problem}. Refusing to start: set a strong JWT_SECRET in the environment.`);
  }

  console.warn(`⚠️  ${problem}. Using a random development-only secret; tokens will stop working when the server restarts.`);
  return crypto.randomBytes(32).toString('hex');
}

let cached = null;

function getJwtSecret() {
  if (cached === null) cached = resolveSecret();
  return cached;
}

module.exports = { getJwtSecret };
