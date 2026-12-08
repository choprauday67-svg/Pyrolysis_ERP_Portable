"""Password hashing and token issuing — ports of bcryptjs usage and
generateToken() in the removed backend/controllers/authController.js.

• bcrypt cost 10, `$2b$` hashes; existing bcryptjs hashes verify unchanged.
  bcryptjs uses only the first 72 UTF-8 bytes of a password (Python bcrypt 5
  refuses longer input), so both hashing and checking use exactly those bytes.
• Tokens: HS256 with the shared JWT_SECRET, claims {id, role, tv, iat, exp},
  lifetime JWT_EXPIRES_IN (default 12h) parsed like jsonwebtoken / `ms`.
  Verification stays in app/auth.py (and middleware/auth.js for Node routes).
"""

from __future__ import annotations

import math
import os
import re
import time
from typing import Any

import bcrypt
import jwt

from .config import get_settings
from .jsonutil import js_number

BCRYPT_ROUNDS = 10
BCRYPT_MAX_BYTES = 72


def _password_bytes(password: str) -> bytes:
    return password.encode("utf-8")[:BCRYPT_MAX_BYTES]


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_password_bytes(password), bcrypt.gensalt(BCRYPT_ROUNDS)).decode("ascii")


def verify_password(password: str, stored: Any) -> bool:
    """False for a missing, non-string or malformed hash (audit L2: it used to
    raise, which turned a damaged account row into a 500)."""
    if not isinstance(stored, str) or len(stored) != 60:
        verify_dummy_password(password)  # keep the timing of a real check
        return False
    try:
        return bcrypt.checkpw(_password_bytes(password), stored.encode("utf-8"))
    except ValueError:  # not a bcrypt hash
        return False


_DUMMY_HASH: bytes | None = None


def verify_dummy_password(password: str) -> None:
    """A bcrypt check of the same cost against a throwaway hash (audit M5)."""
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = bcrypt.hashpw(b"timing-equaliser", bcrypt.gensalt(BCRYPT_ROUNDS))
    bcrypt.checkpw(_password_bytes(password), _DUMMY_HASH)


# ── Token lifetime: the `ms` package rules jsonwebtoken uses ───────────────────
_MS_RE = re.compile(
    r"(-?(?:\d+)?\.?\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|"
    r"days?|d|weeks?|w|years?|yrs?|y)?", re.IGNORECASE)
_UNIT_MS = {"y": 31557600000, "w": 604800000, "d": 86400000, "h": 3600000, "m": 60000, "s": 1000, "ms": 1}


def _unit(u: str | None) -> int:
    u = (u or "ms").lower()
    if u in ("milliseconds", "millisecond", "msecs", "msec", "ms"):
        return 1
    return _UNIT_MS[u[0]]


def timespan_seconds(value: str) -> int:
    """Seconds jsonwebtoken adds to iat for expiresIn=value (raises like jwt.sign for a bad value)."""
    m = _MS_RE.fullmatch(value) if 0 < len(value) <= 100 else None
    if not m:
        raise ValueError('"expiresIn" should be a number of seconds or string representing a timespan')
    return math.floor(float(m.group(1)) * _unit(m.group(2)) / 1000)


def token_ttl() -> str:
    return os.environ.get("JWT_EXPIRES_IN") or "12h"


def generate_token(user_id: int, role: Any, token_version: Any = 0) -> str:
    from .auth import normalize_role  # local import: auth imports this package's config

    iat = int(time.time())
    tv = js_number(token_version)  # Number(tokenVersion) || 0
    if math.isnan(tv) or tv == 0:
        tv = 0
    elif math.isfinite(tv) and tv == int(tv):
        tv = int(tv)  # JSON "2", as JavaScript writes it
    payload = {
        "id": user_id,
        "role": normalize_role(role),
        "tv": tv,
        "iat": iat,
        # floor(iat + ms/1000) == iat + floor(ms/1000) for whole-second iat
        "exp": iat + timespan_seconds(token_ttl()),
    }
    return jwt.encode(payload, get_settings().jwt_secret, algorithm="HS256")
