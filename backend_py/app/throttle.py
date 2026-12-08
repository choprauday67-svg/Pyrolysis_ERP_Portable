"""Login / registration throttling — port of backend/services/authThrottle.js
(Phase 1, H2). State lives in the auth_attempts table (shared by every
instance); emails are stored as SHA-256 hashes; attempted_at is epoch ms.
Audit M6 / L1 (sign-in):
  • failures are counted per email AND network (LOGIN_MAX_FAILURES_PER_EMAIL,
    default 5), per network (LOGIN_MAX_FAILURES_PER_IP, 20) and per email from
    any network (LOGIN_MAX_FAILURES_PER_EMAIL_ANY_IP, 50), so a stranger can no
    longer lock someone else out after 5 tries, while a distributed guess at one
    account still stops at 50;
  • each attempt is recorded BEFORE the password is checked and the limits are
    counted including it (begin_login), so parallel requests can't all slip
    under the limit; a correct password removes the attempt again.
"""

from __future__ import annotations

import hashlib
import math
import os
import random
import time
from typing import Any

from fastapi import Request

from .db import connection, transaction
from .jsonutil import error_response, js_number, js_string, js_truthy
from .sqlcompat import execute

WINDOW_MS = 15 * 60 * 1000
REGISTER_WINDOW_MS = 60 * 60 * 1000
RETENTION_MS = 24 * 60 * 60 * 1000

LIMITS = {
    "loginPerEmail": js_number(os.environ.get("LOGIN_MAX_FAILURES_PER_EMAIL") or 5),
    "loginPerIp": js_number(os.environ.get("LOGIN_MAX_FAILURES_PER_IP") or 20),
    "loginPerEmailAnyIp": js_number(os.environ.get("LOGIN_MAX_FAILURES_PER_EMAIL_ANY_IP") or 50),
    "registerPerIp": js_number(os.environ.get("REGISTER_MAX_PER_IP") or 5),
}


def _now_ms() -> int:
    return int(time.time() * 1000)


def hash_key(value: Any) -> str:
    text = js_string(value if js_truthy(value) else "").lower()
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def client_ip(request: Request) -> str:
    """Express `req.ip` with `trust proxy` = 1: the last X-Forwarded-For entry,
    else the socket address. (The Express proxy forwards its own req.ip as
    X-Forwarded-For, so both services see the same address.)"""
    xff = request.headers.get("x-forwarded-for")
    if xff:
        ip = xff.split(",")[-1].strip()
    else:
        ip = request.client.host if request.client else ""
    return (ip or "unknown")[:64]


def _count_since(kind: str, column: str, key: str, since_ms: int) -> int:
    with connection() as conn:
        rows = execute(conn, f"SELECT COUNT(*) AS n FROM auth_attempts WHERE kind = ? AND {column} = ? AND attempted_at > ?",
                       [kind, key, since_ms])
    n = js_number(rows[0]["n"] if rows else None)
    return int(n) if math.isfinite(n) and n else 0


def _record(kind: str, email_hash: str, ip: str) -> None:
    with transaction() as conn:
        execute(conn, "INSERT INTO auth_attempts (kind, email_hash, ip, attempted_at) VALUES (?, ?, ?, ?)",
                [kind, email_hash, ip, _now_ms()])


def _maybe_prune() -> None:
    if random.random() < 0.02:  # about 1 request in 50
        with transaction() as conn:
            execute(conn, "DELETE FROM auth_attempts WHERE attempted_at < ?", [_now_ms() - RETENTION_MS])


def begin_login(request: Request, email: str) -> tuple[int | None, int]:
    """Records this attempt as a failure up front, then counts including it.
    Returns (attempt_id, 0), or (None, seconds) when a limit is exceeded (the
    attempt is then removed again, so a blocked retry doesn't extend the window)."""
    email_hash, ip = hash_key(email), client_ip(request)
    with transaction() as conn:
        attempt_id = execute(conn, "INSERT INTO auth_attempts (kind, email_hash, ip, attempted_at) VALUES (?, ?, ?, ?)",
                             ["login_failure", email_hash, ip, _now_ms()])["insertId"]
    with connection() as conn:
        row = execute(conn, """SELECT
                COUNT(CASE WHEN email_hash = ? AND ip = ? THEN 1 END) AS email_ip,
                COUNT(CASE WHEN email_hash = ? THEN 1 END)            AS email_any,
                COUNT(CASE WHEN ip = ? THEN 1 END)                    AS by_ip
              FROM auth_attempts WHERE kind = 'login_failure' AND attempted_at > ?""",
                      [email_hash, ip, email_hash, ip, _now_ms() - WINDOW_MS])[0]
    if (js_number(row["email_ip"]) > LIMITS["loginPerEmail"] or js_number(row["by_ip"]) > LIMITS["loginPerIp"]
            or js_number(row["email_any"]) > LIMITS["loginPerEmailAnyIp"]):
        forget_attempt(attempt_id)
        return None, math.ceil(WINDOW_MS / 1000)
    return attempt_id, 0


def forget_attempt(attempt_id: int | None) -> None:
    if attempt_id is None:
        return
    with transaction() as conn:
        execute(conn, "DELETE FROM auth_attempts WHERE id = ?", [attempt_id])


def login_failed(attempt_id: int | None) -> None:
    """The up-front record stays as the failure."""
    _maybe_prune()


def record_login_failure(request: Request, email: str) -> None:
    _record("login_failure", hash_key(email), client_ip(request))
    _maybe_prune()


def clear_login_failures(email: str) -> None:
    with transaction() as conn:
        execute(conn, "DELETE FROM auth_attempts WHERE kind = ? AND email_hash = ?", ["login_failure", hash_key(email)])


def registration_blocked_for(request: Request) -> int:
    n = _count_since("register", "ip", client_ip(request), _now_ms() - REGISTER_WINDOW_MS)
    return math.ceil(REGISTER_WINDOW_MS / 1000) if n >= LIMITS["registerPerIp"] else 0


def record_registration(request: Request, email: str) -> None:
    _record("register", hash_key(email), client_ip(request))
    _maybe_prune()


def too_many(seconds: int, message: str):
    response = error_response(429, message)
    response.headers["Retry-After"] = str(seconds)
    return response
