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
];

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'upgrade',
]);

function isMigratedPath(path) {
  const p = String(path || '').toLowerCase(); // Express routes are case-insensitive
  return FASTAPI_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

function createFastApiProxy(options = {}) {
  const target = new URL(options.target || process.env.FASTAPI_URL || 'http://127.0.0.1:8000');
  const transport = target.protocol === 'https:' ? https : http;
  const timeoutMs = Number(options.timeoutMs || process.env.FASTAPI_TIMEOUT_MS || 30000);

  return function fastapiProxy(req, res, next) {
    if (!isMigratedPath(req.path)) return next();

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(name)) headers[name] = value;
    }
    const clientIp = req.socket && req.socket.remoteAddress;
    if (clientIp) {
      headers['x-forwarded-for'] = req.headers['x-forwarded-for']
        ? `${req.headers['x-forwarded-for']}, ${clientIp}`
        : clientIp;
    }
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

module.exports = { createFastApiProxy, isMigratedPath, FASTAPI_PREFIXES };
