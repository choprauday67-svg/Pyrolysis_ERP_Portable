"""Port of backend/utils/validation.js (Phase 1 input rules), message for message."""

from __future__ import annotations

import re
from typing import Any

from .jsonutil import UNDEFINED, _JS_WS, js_length, js_string, js_trim

MIN_PASSWORD_LENGTH = 10
MAX_PASSWORD_LENGTH = 128
LIMITS = {"name": 120, "email": 254, "address": 500, "notes": 1000, "phone": 20, "gst": 15,
          "description": 300, "paymentMethod": 60, "reason": 500}

_WS = re.escape(_JS_WS)
EMAIL_RE = re.compile(rf"[^{_WS}@]+@[^{_WS}@]+\.[^{_WS}@]+")  # JS: /^[^\s@]+@[^\s@]+\.[^\s@]+$/
PAYMENT_REFERENCE_RE = re.compile(r"[A-Za-z0-9_/-]{6,40}")


def check_new_password(password: Any) -> str | None:
    """Policy for NEW or CHANGED passwords only (login never applies it)."""
    if not isinstance(password, str):
        return "Password is required"
    if js_length(password) < MIN_PASSWORD_LENGTH:
        return f"Password must be at least {MIN_PASSWORD_LENGTH} characters long"
    if js_length(password) > MAX_PASSWORD_LENGTH:
        return f"Password must be at most {MAX_PASSWORD_LENGTH} characters long"
    return None


def clean_text(raw: Any, *, field: str, max: int, required: bool = False,
               allow_markup_chars: bool = False) -> tuple[str | None, str | None]:
    """Returns (value, error) like cleanText()."""
    if raw is UNDEFINED or raw is None or raw == "":
        return (None, f"{field} is required") if required else (None, None)
    if not isinstance(raw, str) and not (isinstance(raw, (int, float)) and not isinstance(raw, bool)):
        return None, f"{field} must be text"
    value = js_trim(js_string(raw))
    if not value:
        return (None, f"{field} is required") if required else (None, None)
    if js_length(value) > max:
        return None, f"{field} must be at most {max} characters"
    if not allow_markup_chars and ("<" in value or ">" in value):
        return None, f"{field} must not contain < or > characters"
    return value, None


def is_valid_email(email: Any) -> bool:
    return isinstance(email, str) and js_length(email) <= LIMITS["email"] and bool(EMAIL_RE.fullmatch(email))


def is_valid_payment_reference(ref: Any) -> bool:
    return isinstance(ref, str) and bool(PAYMENT_REFERENCE_RE.fullmatch(js_trim(ref)))


# ── Amounts and dates for ledger rows (audit M4) ──────────────────────────────
MAX_LEDGER_AMOUNT = 9_999_999_999


def read_amount(raw: Any, *, field: str, allow_zero: bool = False) -> tuple[float | None, str | None]:
    """(value, error): a finite number > 0 (or ≥ 0 with allow_zero), at most MAX_LEDGER_AMOUNT."""
    if raw is UNDEFINED or raw is None or raw == "":
        return None, f"{field} is required"
    if isinstance(raw, bool) or not isinstance(raw, (int, float, str)):
        return None, f"{field} must be a number"
    try:
        n = float(raw) if not isinstance(raw, str) else float(js_trim(raw))
    except ValueError:
        return None, f"{field} must be a number"
    if n != n or n in (float("inf"), float("-inf")):
        return None, f"{field} must be a number"
    if n < 0 or (n == 0 and not allow_zero):
        return None, f"{field} must be {'0 or more' if allow_zero else 'greater than 0'}"
    if n > MAX_LEDGER_AMOUNT:
        return None, f"{field} is too large"
    return n, None


def check_date(raw: Any, *, field: str = "Date") -> str | None:
    """Error unless raw starts with a real calendar date (YYYY-MM-DD)."""
    from .dates import is_valid_date

    if not isinstance(raw, str) or not is_valid_date(raw[:10]):
        return f"{field} must be a valid date (YYYY-MM-DD)"
    return None


FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def spreadsheet_text(value: Any) -> Any:
    """Audit L4: text a spreadsheet would run as a formula (=, +, -, @, tab, CR first)
    gets a leading apostrophe; other values pass through unchanged."""
    if isinstance(value, str) and value.startswith(FORMULA_PREFIXES):
        return "'" + value
    return value
