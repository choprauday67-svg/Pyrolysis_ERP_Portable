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
        n = _number(float(value)) if isinstance(value, float) else value
        return "NaN" if n is None else str(n)
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def js_length(value: str) -> int:
    """String length in UTF-16 code units, as JavaScript counts it."""
    return len(value.encode("utf-16-le")) // 2
