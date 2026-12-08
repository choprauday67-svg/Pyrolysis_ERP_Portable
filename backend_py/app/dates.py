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


# ── Phase 5, step 7 (reports and dashboards) ───────────────────────────────────

def current_month_local(now: dt.datetime | None = None) -> str:
    return today_local(now)[:7]


def _js_utc_year(y: int) -> int:
    return y + 1900 if 0 <= y <= 99 else y  # Date.UTC maps years 0–99 to 1900–1999


def add_days(ymd: str, days: int) -> str:
    """addDays(): calendar arithmetic on 'YYYY-MM-DD' (Date.UTC, day overflow rolls over)."""
    y, m, d = (int(p) for p in ymd.split("-"))
    base = dt.date(_js_utc_year(y), 1, 1)
    month_start = _add_months(base, m - 1)
    return (month_start + dt.timedelta(days=d - 1 + days)).isoformat()


def _add_months(first: dt.date, months: int) -> dt.date:
    total = first.year * 12 + (first.month - 1) + months
    return dt.date(total // 12, total % 12 + 1, 1)


def month_range(month: str) -> dict:
    """monthRange('YYYY-MM') → {start: 'YYYY-MM-01', end: first day of the next month}."""
    y, m = (int(p) for p in month.split("-"))
    end = _add_months(dt.date(_js_utc_year(y), 1, 1), m)
    return {"start": f"{month}-01", "end": end.isoformat()}


# `new Date(string)` for the forms a report filter can realistically carry.
# Node interprets strings without an offset in the server's time zone; the
# production runtime (Vercel) runs in UTC, so they are read as UTC here.
_ISO = re.compile(r"([+-][0-9]{6}|[0-9]{4})(?:-([0-9]{2})(?:-([0-9]{2}))?)?"
                  r"(?:T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?(Z|[+-][0-9]{2}:[0-9]{2})?)?")
_LEGACY_YMD = re.compile(r"([0-9]{4})[-/]([0-9]{1,2})[-/]([0-9]{1,2})(?:[ T]([0-9]{1,2}):([0-9]{2})(?::([0-9]{2}))?)?")
_LEGACY_MDY = re.compile(r"([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})")
_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
_LEGACY_MON_D_Y = re.compile(r"([A-Za-z]{3,9})\.? ([0-9]{1,2}),? ([0-9]{4})")
_LEGACY_D_MON_Y = re.compile(r"([0-9]{1,2}) ([A-Za-z]{3,9})\.?,? ([0-9]{4})")
_JS_WS = " \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a" \
         "\u2028\u2029\u202f\u205f\u3000\ufeff"


def _month_name(name: str) -> int | None:
    low = name.lower()
    for i, short in enumerate(_MONTHS):
        if low.startswith(short) and ("january february march april may june july august september october "
                                      "november december".split()[i]).startswith(low):
            return i + 1
    return None


def js_date_parse(s: str) -> dt.datetime | None:
    """new Date(s) as a UTC datetime, or None for an Invalid Date (subset, see above)."""
    m = _ISO.fullmatch(s)
    if m:
        year_s, mo, d, hh, mi, ss, frac, off = m.groups()
        if year_s == "-000000":
            return None
        mo_i, d_i = int(mo or 1), int(d or 1)
        hh_i, mi_i, ss_i = int(hh or 0), int(mi or 0), int(ss or 0)
        if not (1 <= mo_i <= 12 and 1 <= d_i <= 31 and mi_i <= 59 and ss_i <= 59):
            return None
        if hh_i > 24 or (hh_i == 24 and (mi_i or ss_i or (frac and int(frac)))):
            return None
        try:
            base = dt.datetime(int(year_s), mo_i, 1, tzinfo=dt.timezone.utc)
        except ValueError:
            return None
        ms = int((frac or "0")[:3].ljust(3, "0"))
        value = base + dt.timedelta(days=d_i - 1, hours=hh_i, minutes=mi_i, seconds=ss_i, milliseconds=ms)
        if off and off != "Z":
            sign = 1 if off[0] == "+" else -1
            value -= sign * dt.timedelta(hours=int(off[1:3]), minutes=int(off[4:6]))
        return value
    s = s.strip(_JS_WS)
    try:
        m = _LEGACY_YMD.fullmatch(s)
        if m:
            y, mo, d, hh, mi, ss = m.groups()
            return dt.datetime(int(y), int(mo), int(d), int(hh or 0), int(mi or 0), int(ss or 0),
                               tzinfo=dt.timezone.utc)
        m = _LEGACY_MDY.fullmatch(s)
        if m:
            mo, d, y = m.groups()
            return dt.datetime(int(y), int(mo), int(d), tzinfo=dt.timezone.utc)
        for rx, order in ((_LEGACY_MON_D_Y, "mdy"), (_LEGACY_D_MON_Y, "dmy")):
            m = rx.fullmatch(s)
            if m:
                a, b, y = m.groups()
                name, day = (a, b) if order == "mdy" else (b, a)
                mo_i = _month_name(name)
                return None if mo_i is None else dt.datetime(int(y), mo_i, int(day), tzinfo=dt.timezone.utc)
    except ValueError:
        return None
    return None


def parse_date_input(value: Any) -> str | None:
    """parseDateInput() in reportController.js: 'YYYY-MM-DD', or None when missing or not a date."""
    from .jsonutil import js_string, js_truthy
    if not js_truthy(value):
        return None
    if is_valid_date(value):
        return value
    parsed = js_date_parse(js_string(value))  # new Date(array) parses String(array)
    return parsed.date().isoformat() if parsed else None


def to_locale_date_string(value: Any) -> str:
    """new Date(value).toLocaleDateString() on the production runtime (UTC, en-US): 'M/D/YYYY'."""
    from .jsonutil import js_string
    if value is None:
        parsed = dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)
    elif isinstance(value, dt.datetime):
        parsed = value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)
        parsed = parsed.astimezone(dt.timezone.utc)
    elif isinstance(value, dt.date):
        parsed = dt.datetime(value.year, value.month, value.day, tzinfo=dt.timezone.utc)
    else:
        parsed = js_date_parse(js_string(value))
    if parsed is None:
        return "Invalid Date"
    return f"{parsed.month}/{parsed.day}/{parsed.year}"
