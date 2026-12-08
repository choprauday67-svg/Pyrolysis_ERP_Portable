"""JSON output identical to Express `res.json` over node-pg.

node-pg (with the type parsers in backend/config/db.js) returns NUMERIC and
BIGINT as JS numbers, DATE as 'YYYY-MM-DD' and timestamps as JS Date, which
JSON.stringify writes as UTC with milliseconds and 'Z'. JSON.stringify also
writes integral floats without '.0' and NaN/Infinity as null.
Also holds the small JavaScript-semantics helpers handlers need to keep the
Express validation behaviour (truthiness, String(value)).
"""

from __future__ import annotations

import datetime as dt
import json
import math
import uuid
from decimal import Decimal
from typing import Any

from starlette.responses import JSONResponse

MAX_SAFE_INTEGER = 2 ** 53 - 1


def js_date(value: dt.datetime) -> str:
    # Naive timestamps (timestamp without time zone) are read as UTC, the time
    # zone of the Vercel runtime that node-pg uses for them.
    if value.tzinfo is None:
        value = value.replace(tzinfo=dt.timezone.utc)
    value = value.astimezone(dt.timezone.utc)
    # JS Date keeps whole milliseconds (the rest is truncated, not rounded).
    return value.strftime("%Y-%m-%dT%H:%M:%S.") + f"{value.microsecond // 1000:03d}Z"


def _number(value: float) -> Any:
    if not math.isfinite(value):
        return None
    if value.is_integer() and abs(value) < 1e21:
        return int(value)
    return value


def to_jsonable(value: Any) -> Any:
    if value is None or isinstance(value, (str, bool)):
        return value
    if isinstance(value, int):
        # node-pg returns BIGINT values beyond 2^53 as strings.
        return value if abs(value) <= MAX_SAFE_INTEGER else str(value)
    if isinstance(value, float):
        return _number(value)
    if isinstance(value, Decimal):
        return _number(float(value))
    if isinstance(value, dt.datetime):
        return js_date(value)
    if isinstance(value, dt.date):
        return value.isoformat()
    if isinstance(value, (dt.time, uuid.UUID)):
        return str(value)
    if isinstance(value, dict):
        return {str(k): to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [to_jsonable(v) for v in value]
    if hasattr(value, "_mapping"):  # SQLAlchemy Row
        return to_jsonable(dict(value._mapping))
    raise TypeError(f"Cannot serialise {type(value).__name__}")


class ExpressJSONResponse(JSONResponse):
    media_type = "application/json; charset=utf-8"

    def render(self, content: Any) -> bytes:
        return json.dumps(to_jsonable(content), ensure_ascii=False, separators=(",", ":"),
                          allow_nan=False).encode("utf-8")


def api_response(content: Any, status_code: int = 200) -> ExpressJSONResponse:
    return ExpressJSONResponse(content, status_code=status_code)


def error_response(status_code: int, message: str) -> ExpressJSONResponse:
    return ExpressJSONResponse({"success": False, "message": message}, status_code=status_code)


# ── JavaScript semantics used by ported validation code ────────────────────────
class _Undefined:
    """Stands for JavaScript `undefined` (e.g. a request without a body)."""

    def __repr__(self) -> str:
        return "undefined"

    def __bool__(self) -> bool:
        return False


UNDEFINED = _Undefined()


def js_truthy(value: Any) -> bool:
    if value is None or value is UNDEFINED or value is False:
        return False
    if isinstance(value, Decimal):  # NUMERIC from the database: a number in node-pg
        return value != 0 and not value.is_nan()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value != 0 and not (isinstance(value, float) and math.isnan(value))
    if isinstance(value, str):
        return value != ""
    return True


def js_get(obj: Any, key: str) -> Any:
    """`obj.key` for a parsed JSON body (dict → value or undefined, array → undefined)."""
    if isinstance(obj, dict):
        return obj.get(key, UNDEFINED)
    return UNDEFINED


def pg_param(value: Any) -> Any:
    """What node-pg sends for a JS value bound to a text column (String(value), JSON for objects)."""
    if value is None or value is UNDEFINED:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return js_string(value)  # String(n), e.g. 1e-7 → "1e-7"
    if isinstance(value, str):
        return value
    # Values read back from the database (e.g. an existing row reused in an UPDATE).
    if isinstance(value, Decimal):
        return js_string(float(value))
    if isinstance(value, (dt.date, dt.datetime)):
        return value.isoformat()
    if isinstance(value, list):  # node-pg arrayString(): a PostgreSQL array literal
        return _pg_array(value)
    return js_json_stringify(value)


def _pg_array(values: list) -> str:
    parts = []
    for item in values:
        if item is None or item is UNDEFINED:
            parts.append("NULL")
        elif isinstance(item, list):
            parts.append(_pg_array(item))
        else:
            text = pg_param(item)
            parts.append('"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"')
    return "{" + ",".join(parts) + "}"


def js_json_stringify(value: Any) -> str:
    """JSON.stringify for parsed JSON values (numbers written as JavaScript writes them)."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            return "null"
        return js_string(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join("null" if v is UNDEFINED else js_json_stringify(v) for v in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(json.dumps(str(k), ensure_ascii=False) + ":" + js_json_stringify(v)
                              for k, v in value.items() if v is not UNDEFINED) + "}"
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def js_length(value: str) -> int:
    """String length in UTF-16 code units, as JavaScript counts it."""
    return len(value.encode("utf-16-le")) // 2


# ── More JavaScript semantics (Phase 5, step 2) ────────────────────────────────
import re as _re  # noqa: E402

# Characters String.prototype.trim() removes (WhiteSpace + LineTerminator).
_JS_WS = ("\t\n\v\f\r          "
          "        　﻿")
_JS_DECIMAL = _re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?")


def js_trim(value: str) -> str:
    return value.strip(_JS_WS)


def _string_to_number(s: str) -> float:
    s = js_trim(s)
    if s == "":
        return 0.0
    if _re.fullmatch(r"[+-]?Infinity", s):
        return -math.inf if s.startswith("-") else math.inf
    m = _re.fullmatch(r"0([xXoObB])([0-9a-fA-F]+)", s)
    if m:
        base = {"x": 16, "o": 8, "b": 2}[m.group(1).lower()]
        try:
            return float(int(m.group(2), base))
        except ValueError:
            return math.nan
    if _JS_DECIMAL.fullmatch(s):
        return float(s)
    return math.nan


def js_number(value: Any) -> float:
    """JavaScript Number(value) for JSON values (and undefined)."""
    if value is UNDEFINED:
        return math.nan
    if value is None:
        return 0.0
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float, Decimal)):
        return float(value)
    if isinstance(value, str):
        return _string_to_number(value)
    if isinstance(value, list):  # Number([x]) → Number(String([x]))
        return _string_to_number(js_string(value))
    return math.nan  # plain objects


def js_number_to_string(x: float) -> str:
    """Number.prototype.toString() (ECMAScript Number::toString, radix 10)."""
    if math.isnan(x):
        return "NaN"
    if x == 0:
        return "0"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    if x < 0:
        return "-" + js_number_to_string(-x)
    # Shortest round-trip digits, as JS uses.
    digits, exp = repr(float(x)).lower().split("e") if "e" in repr(float(x)).lower() else (repr(float(x)), "0")
    mant = digits.replace(".", "")
    point = digits.index(".") if "." in digits else len(digits)
    lead = len(mant) - len(mant.lstrip("0"))
    mant = mant.strip("0") or "0"
    k = len(mant)
    n = point - lead + int(exp)  # value = 0.mant × 10^n
    if k <= n <= 21:
        return mant + "0" * (n - k)
    if 0 < n <= 21:
        return mant[:n] + "." + mant[n:]
    if -6 < n <= 0:
        return "0." + "0" * (-n) + mant
    e = n - 1
    sign = "+" if e >= 0 else "-"
    body = mant[0] + ("." + mant[1:] if k > 1 else "")
    return f"{body}e{sign}{abs(e)}"


def js_string(value: Any) -> str:
    """JavaScript String(value) / template-literal interpolation."""
    if value is UNDEFINED:
        return "undefined"
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return js_number_to_string(float(value)) if isinstance(value, float) or abs(value) > MAX_SAFE_INTEGER \
            else str(value)
    if isinstance(value, str):
        return value
    if isinstance(value, Decimal):  # NUMERIC: node-pg returns parseFloat(text)
        return js_number_to_string(float(value))
    if isinstance(value, list):  # Array.prototype.join(','): null/undefined → ''
        return ",".join("" if v is None or v is UNDEFINED else js_string(v) for v in value)
    return "[object Object]"


def js_to_string_method(value: Any) -> str:
    """value.toString(): like String(value) but throws on null/undefined."""
    if value is None or value is UNDEFINED:
        raise TypeError(f"Cannot read properties of {js_string(value)} (reading 'toString')")
    return js_string(value)


def js_to_fixed(x: float, digits: int) -> str:
    """Number.prototype.toFixed(digits): exact binary value, ties to the larger n."""
    from decimal import ROUND_HALF_UP
    if math.isnan(x):
        return "NaN"
    if abs(x) >= 1e21:
        return js_number_to_string(x)
    q = Decimal(x).copy_abs().quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    text = f"{q:.{digits}f}"
    return ("-" + text) if x < 0 and q != 0 else text


# ── parseFloat (Phase 5, step 6) ───────────────────────────────────────────────
_PARSE_FLOAT = _re.compile(r"[+-]?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)", _re.ASCII)


def js_parse_float(value: Any) -> float:
    """parseFloat(value): the longest leading decimal literal of String(value), else NaN."""
    s = js_string(value).lstrip(_JS_WS)
    m = _PARSE_FLOAT.match(s)
    if not m:
        return math.nan
    text = m.group(0)
    if text.lstrip("+-") == "Infinity":
        return -math.inf if text.startswith("-") else math.inf
    return float(text)


# ── Phase 5, step 7 ────────────────────────────────────────────────────────────
_PARSE_INT = _re.compile(r"[+-]?[0-9]+", _re.ASCII)


def js_parse_int(value: Any) -> float:
    """parseInt(value) (radix 10 / decimal strings; values here are String(number))."""
    s = js_string(value).lstrip(_JS_WS)
    m = _PARSE_INT.match(s)
    return float(int(m.group(0))) if m else math.nan


def node_value(value: Any) -> Any:
    """A column value as node-pg (with backend/config/db.js parsers) hands it to JS:
    NUMERIC → number, DATE → 'YYYY-MM-DD'; timestamps stay datetimes (JS Date)."""
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, dt.date) and not isinstance(value, dt.datetime):
        return value.isoformat()
    return value


def node_rows(rows: list) -> list:
    return [{k: node_value(v) for k, v in r.items()} for r in rows]


# Keys every JS object inherits (obj[key] is defined even on {}).
OBJECT_PROTO_KEYS = frozenset({"constructor", "__proto__", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable",
                               "toLocaleString", "toString", "valueOf", "__defineGetter__", "__defineSetter__",
                               "__lookupGetter__", "__lookupSetter__"})
