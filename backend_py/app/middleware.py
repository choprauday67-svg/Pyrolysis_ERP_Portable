"""Cross-cutting request handling, ported from the Express stack in server.js.

Order (outermost first), as in Express:
  SecurityMiddleware  — securityHeaders.js, path normalisation, 500 handler
  CORS (only when CORS_ORIGINS is set)
  BodyMiddleware      — express.json / express.urlencoded (BODY_LIMIT,
                        413 / 400) and inputGuard.js
Handlers read the parsed body from `request.state.body` (UNDEFINED when the
request had no body Express would parse).
"""

from __future__ import annotations

import json
import logging
from urllib.parse import parse_qsl

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .jsonutil import UNDEFINED, error_response, js_length

log = logging.getLogger("pyrolysis.api")

# Prefixes served by FastAPI. Keep in step with FASTAPI_PREFIXES in
# backend/middleware/fastapiProxy.js and the rewrites in vercel.json.
MIGRATED_PREFIXES = (
    "/api/customers",
    "/api/suppliers",
    "/api/expenses",
    "/api/rates",
    "/api/settings",
    "/api/inventory",
    "/api/sales",
    "/api/batches",
    "/api/production",
    "/api/users",
    "/api/auth",
    "/api/invoices",
    "/api/bookings",
    "/api/dashboard",
    "/api/analytics",
    "/api/reports",
    "/api/market-trends",
    "/api/workers",
    "/api/payroll",
    "/api/health",
)
# Single paths served by FastAPI (any method): the /api mount of the auth
# router, and the bare POST /login and /register aliases.
MIGRATED_PATHS = ("/api/login", "/api/register", "/api/me", "/login", "/register")
LITERAL_SEGMENTS = {"login", "register", "me", "summary", "limits", "prices", "bulk", "status", "preview", "cancel",
                    "pdf", "all", "my", "payment", "verify-payment", "reject-payment", "events", "accept", "reject",
                    "invoice", "stats", "production-kpis", "search", "profit", "daily-production", "export", "csv",
                    "monthly-profit", "excel", "product-revenue", "expenses", "gst-sales", "commodities", "price",
                    "history", "histories", "valuation", "calculate", "health", "zoho-sync",
                    "payment-details", "bank-details", "notifications", "advances", "deduct", "defer",
                    "void", "actions", "approve", "refund", "zoho-void-failures", "retry", "action-needed"}

# Audit M7: enforced (it was report-only). The React build has no inline scripts.
CSP = "; ".join([
    "default-src 'self'",
    # Phase 6 React build: bundled scripts and fonts; inline styles from motion;
    # stock photos from images.unsplash.com (src/lib/media.ts).
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https://images.unsplash.com",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
])

STATIC_HEADERS = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "cross-origin-opener-policy": "same-origin",
    "content-security-policy": CSP,
}


def normalise_path(path: str) -> str:
    """Express routes ignore case and a trailing slash; Starlette's don't."""
    lower = path.lower()
    if lower.rstrip("/") in MIGRATED_PATHS:
        return lower.rstrip("/")
    for prefix in MIGRATED_PREFIXES:
        if lower == prefix or lower.startswith(prefix + "/"):
            path = prefix + path[len(prefix):]
            break
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/") or "/"
    # Literal route segments match in any case, as in Express; ids keep their
    # case (it shows up in database error messages).
    return "/".join(seg.lower() if seg.lower() in LITERAL_SEGMENTS else seg for seg in path.split("/"))


class SecurityMiddleware:
    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        original_path = scope["path"]
        query = scope.get("query_string", b"").decode("latin-1")
        state = scope.setdefault("state", {})
        state["original_url"] = original_path + (f"?{query}" if query else "")
        scope["path"] = normalise_path(original_path)

        headers = Headers(scope=scope)
        forwarded_proto = (headers.get("x-forwarded-proto") or "").split(",")[0].strip()
        secure = (forwarded_proto or scope.get("scheme", "http")) == "https"
        is_api = original_path.startswith("/api/")
        started = False

        async def send_with_headers(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                out = MutableHeaders(scope=message)
                # Express sets these before the handler runs, so a handler's own
                # value (e.g. Cache-Control on a download) wins.
                for name, value in STATIC_HEADERS.items():
                    out.setdefault(name, value)
                if secure:
                    out.setdefault("strict-transport-security", "max-age=31536000; includeSubDomains")
                if is_api:
                    out.setdefault("cache-control", "no-store")
            await send(message)

        try:
            await self.app(scope, receive, send_with_headers)
        except Exception:
            # Same as the Express global error handler: log, never leak details.
            log.exception("ERROR")
            if not started:
                await error_response(500, "Internal Server Error")(scope, receive, send_with_headers)


# ── Body parsing + input guard ─────────────────────────────────────────────────
MAX_STRING = 5000


def find_problem(value, key, depth):
    """inputGuard.js findProblem(), message for message."""
    if depth > 6:
        return "Request is nested too deeply"
    if isinstance(value, str):
        if "password" in (key or "").lower():
            return None
        if js_length(value) > MAX_STRING:
            return f'Field "{key}" is too long'
        if "<" in value or ">" in value:
            return f'Field "{key}" must not contain < or > characters'
        return None
    if isinstance(value, list):
        for item in value:
            p = find_problem(item, key, depth + 1)
            if p:
                return p
        return None
    if isinstance(value, dict):
        for k, v in value.items():
            p = find_problem(v, k, depth + 1)
            if p:
                return p
    return None


class _BadBody(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        self.message = message


def _reject_constant(name: str):
    raise ValueError(f"invalid JSON constant {name}")


def parse_json_body(raw: bytes):
    if len(raw) == 0:
        return {}
    text = raw.decode("utf-8", errors="replace").lstrip("﻿")
    first = text.lstrip(" \t\n\r")[:1]
    if first not in ("{", "["):  # express.json strict mode
        raise _BadBody(400, "Malformed JSON payload")
    try:
        return json.loads(text, parse_constant=_reject_constant)
    except ValueError:
        raise _BadBody(400, "Malformed JSON payload")


def parse_urlencoded_body(raw: bytes):
    result: dict = {}
    for k, v in parse_qsl(raw.decode("utf-8", errors="replace"), keep_blank_values=True):
        if k in result:
            existing = result[k]
            result[k] = existing + [v] if isinstance(existing, list) else [existing, v]
        else:
            result[k] = v
    return result


class BodyMiddleware:
    def __init__(self, app: ASGIApp, limit: int):
        self.app = app
        self.limit = limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        media_type = (headers.get("content-type") or "").split(";")[0].strip().lower()
        kind = {"application/json": "json",
                "application/x-www-form-urlencoded": "urlencoded"}.get(media_type)
        content_length = headers.get("content-length")
        has_body = "transfer-encoding" in headers or (content_length or "").strip().isdigit()

        body = UNDEFINED
        replay = None
        try:
            if kind and has_body:
                if content_length and content_length.strip().isdigit() and int(content_length) > self.limit:
                    raise _BadBody(413, "Request is too large")
                chunks, size = [], 0
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    chunk = message.get("body", b"")
                    size += len(chunk)
                    if size > self.limit:
                        raise _BadBody(413, "Request is too large")
                    chunks.append(chunk)
                    if not message.get("more_body", False):
                        break
                raw = b"".join(chunks)
                replay = raw
                body = parse_json_body(raw) if kind == "json" else parse_urlencoded_body(raw)
        except _BadBody as bad:
            await error_response(bad.status, bad.message)(scope, receive, send)
            return

        # Audit L5: the input guard covers query strings too (any method).
        query = scope.get("query_string", b"").decode("latin-1")
        if query:
            params = parse_urlencoded_body(query.encode("latin-1"))
            problem = find_problem(params, "query", 0)
            if problem:
                await error_response(400, problem)(scope, receive, send)
                return

        if scope["method"] not in ("GET", "HEAD", "OPTIONS"):
            problem = find_problem(body, "body", 0)
            if problem:
                await error_response(400, problem)(scope, receive, send)
                return

        scope.setdefault("state", {})["body"] = body

        if replay is None:
            await self.app(scope, receive, send)
            return

        sent = False

        async def replay_receive() -> Message:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": replay, "more_body": False}
            return await receive()

        await self.app(scope, replay_receive, send)
