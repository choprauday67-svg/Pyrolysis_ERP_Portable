'use strict';

// Defence in depth for stored XSS (Phase 1, C1): API writes may not carry
// HTML markup characters in any text field. Output escaping in the frontend
// is the primary fix; this stops new payloads being stored at all.
// Password fields are exempt (any character is allowed in a password).
// Checked against production data: no stored text contains < or >.

const MAX_STRING = 5000;
const EXEMPT_KEY_RE = /password/i;

function findProblem(value, key, depth) {
  if (depth > 6) return 'Request is nested too deeply';
  if (typeof value === 'string') {
    if (EXEMPT_KEY_RE.test(key || '')) return null;
    if (value.length > MAX_STRING) return `Field "${key}" is too long`;
    if (/[<>]/.test(value)) return `Field "${key}" must not contain < or > characters`;
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const p = findProblem(item, key, depth + 1);
      if (p) return p;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const p = findProblem(v, k, depth + 1);
      if (p) return p;
    }
  }
  return null;
}

function inputGuard(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const problem = findProblem(req.body, 'body', 0);
  if (problem) return res.status(400).json({ success: false, message: problem });
  next();
}

module.exports = { inputGuard };
