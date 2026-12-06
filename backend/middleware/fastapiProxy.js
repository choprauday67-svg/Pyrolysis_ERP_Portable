'use strict';

// Phase 5 (strangler migration): API prefixes that have moved to the FastAPI
// service (backend_py/) are forwarded there unchanged. Express no longer has a
// handler for them, so each route has exactly one implementation.
// Keep this list in step with MIGRATED_PREFIXES in backend_py/app/middleware.py
// and the rewrites in vercel.json (on Vercel the rewrite sends these paths to
// the Python function directly and this proxy is not involved).
//
// Mounted before the body parsers: the request body is streamed as-is, and
// FastAPI applies the same body limit, input guard and auth checks.

const http = require('http');
const https = require('https');

const FASTAPI_PREFIXES = [
  '/api/customers',
  '/api/suppliers',
  '/api/expenses',
  '/api/rates',
  '/api/settings',
  '/api/inventory',
  '/api/sales',
  '/api/batches',
  '/api/production',
  '/api/users',
  '/api/auth',
  '/api/invoices',
  '/api/bookings',
  '/api/dashboard',
  '/api/analytics',
  '/api/reports',
];

// Single paths (the auth router's /api mount) and the bare sign-in aliases.
// Bare /login and /register are forwarded for POST only: GET /login is the
// frontend page (SPA fallback).
const FASTAPI_PATHS = ['/api/login', '/api/register', '/api/me'];
const FASTAPI_POST_PATHS = ['/login', '/register'];

// Paths under a migrated prefix that Express still serves: the invoice PDFs
// (pdfmake) move with the reports step. Matched like the Express route
// (case-insensitive, optional trailing slash).
const EXPRESS_ONLY = [
  /^\/api\/invoices\/[^/]+\/pdf\/?$/i,
  /^\/api\/bookings\/[^/]+\/invoice\/?$/i,
  /^\/api\/reports\/gst-sales\/export\/pdf\/?$/i,
];

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'upgrade',
]);

function isMigratedPath(path, method = 'GET') {
  const p = String(path || '').toLowerCase(); // Express routes are case-insensitive
  const bare = p.length > 1 ? p.replace(/\/+$/, '') : p; // and ignore a trailing slash
  if (EXPRESS_ONLY.some((re) => re.test(String(path || '')))) return false;
  if (FASTAPI_PATHS.includes(bare)) return true;
  if (method === 'POST' && FASTAPI_POST_PATHS.includes(bare)) return true;
  return FASTAPI_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

function createFastApiProxy(options = {}) {
  const target = new URL(options.target || process.env.FASTAPI_URL || 'http://127.0.0.1:8000');
  const transport = target.protocol === 'https:' ? https : http;
  const timeoutMs = Number(options.timeoutMs || process.env.FASTAPI_TIMEOUT_MS || 30000);

  return function fastapiProxy(req, res, next) {
    if (!isMigratedPath(req.path, req.method)) return next();

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(name)) headers[name] = value;
    }
    // The client address as Express sees it (req.ip, `trust proxy` = 1), so
    // FastAPI's per-IP sign-in throttling uses the same address as before.
    const clientIp = req.ip || (req.socket && req.socket.remoteAddress);
    if (clientIp) headers['x-forwarded-for'] = clientIp;
    else delete headers['x-forwarded-for'];
    headers['x-forwarded-proto'] = req.protocol;
    if (req.headers.host) headers['x-forwarded-host'] = req.headers.host;
    headers.host = target.host;

    const upstream = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path: req.originalUrl,
      headers,
      timeout: timeoutMs,
    }, (upRes) => {
      res.status(upRes.statusCode);
      for (const [name, value] of Object.entries(upRes.headers)) {
        if (!HOP_BY_HOP.has(name)) res.setHeader(name, value); // overrides the same Express header
      }
      upRes.pipe(res);
    });

    const fail = (err) => {
      console.error('FastAPI proxy error:', err.message);
      if (!res.headersSent) {
        res.status(502).json({ success: false, message: 'API service unavailable' });
      } else {
        res.destroy(err);
      }
    };
    upstream.on('timeout', () => upstream.destroy(new Error(`no response within ${timeoutMs} ms`)));
    upstream.on('error', fail);
    res.on('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });

    req.pipe(upstream);
  };
}

module.exports = { createFastApiProxy, isMigratedPath, FASTAPI_PREFIXES, FASTAPI_PATHS, FASTAPI_POST_PATHS, EXPRESS_ONLY };
