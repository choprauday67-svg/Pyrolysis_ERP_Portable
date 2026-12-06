"""Port of backend/utils/dateRange.js (business calendar, Asia/Kolkata by default)."""

from __future__ import annotations

import datetime as dt
import os
import re
from typing import Any
from zoneinfo import ZoneInfo

TIME_ZONE = os.environ.get("BUSINESS_TIMEZONE") or "Asia/Kolkata"
DATE_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
MONTH_RE = re.compile(r"[0-9]{4}-(0[1-9]|1[0-2])")


def today_local(now: dt.datetime | None = None) -> str:
    now = now or dt.datetime.now(dt.timezone.utc)
    return now.astimezone(ZoneInfo(TIME_ZONE)).strftime("%Y-%m-%d")


def is_valid_date(value: Any) -> bool:
    if not isinstance(value, str) or not DATE_RE.fullmatch(value):
        return False
    y, m, d = (int(p) for p in value.split("-"))
    if y < 100:  # Date.UTC maps years 0–99 to 1900–1999, so JS rejects them
        return False
    try:
        dt.date(y, m, d)
        return True
    except ValueError:
        return False


def is_valid_month(value: Any) -> bool:
    return isinstance(value, str) and bool(MONTH_RE.fullmatch(value))


def now_stamp() -> str:
    """new Date().toISOString().slice(0, 19).replace('T', ' ') — UTC."""
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
