"""`db.execute(sql, params)` with node-pg semantics, for verbatim SQL ports.

  • SQL keeps the `?` placeholders of the Express models (copied unchanged).
  • Parameters are sent the way node-pg sends them: as untyped text
    (String(value), JSON for objects, NULL for null/undefined), so PostgreSQL
    infers and casts types exactly as before — '5' matches an integer column,
    'abc' fails in the database with the same error.
  • SELECT/WITH → list of dict rows; INSERT → {"insertId", "affectedRows"}
    (RETURNING id appended except for tables without an id column);
    anything else → {"insertId": None, "affectedRows"}.
"""

from __future__ import annotations

import re
from typing import Any, Sequence

from sqlalchemy import Connection, text

from .jsonutil import pg_param

SELECT_RE = re.compile(r"^\s*(SELECT|WITH)\b", re.IGNORECASE)
INSERT_RE = re.compile(r"^\s*INSERT\b", re.IGNORECASE)
INSERT_TABLE_RE = re.compile(r'^\s*INSERT\s+INTO\s+"?([A-Za-z_][A-Za-z0-9_]*)"?', re.IGNORECASE)
RETURNING_RE = re.compile(r"\bRETURNING\b", re.IGNORECASE)
TABLES_WITHOUT_ID = {"settings", "live_rates", "invoice_sequences", "zoho_void_failures"}


def _to_sqlalchemy(sql: str) -> str:
    sql = sql.replace(":", r"\:")  # literal colons (casts, times) are not bind names
    counter = iter(range(1, 10_000))
    return re.sub(r"\?", lambda _: f":p{next(counter)}", sql)


def execute(conn: Connection, sql: str, params: Sequence[Any] = ()) -> Any:
    sql = sql.strip()
    is_select = bool(SELECT_RE.match(sql))
    is_insert = bool(INSERT_RE.match(sql))
    if is_insert and not RETURNING_RE.search(sql):
        m = INSERT_TABLE_RE.match(sql)
        if not (m and m.group(1).lower() in TABLES_WITHOUT_ID):
            sql += " RETURNING id"
    binds = {f"p{i}": pg_param(v) for i, v in enumerate(params, start=1)}
    result = conn.execute(text(_to_sqlalchemy(sql)), binds)
    if is_select:
        return [dict(r) for r in result.mappings().all()]
    if is_insert and result.returns_rows:
        row = result.first()
        return {"insertId": int(row[0]) if row is not None else None, "affectedRows": result.rowcount or 0}
    return {"insertId": None, "affectedRows": result.rowcount or 0}


def db_error_message(err: BaseException) -> str:
    """The `err.message` Express sent for a database error (PostgreSQL's primary message)."""
    orig = getattr(err, "orig", None)
    diag = getattr(orig, "diag", None)
    primary = getattr(diag, "message_primary", None)
    if primary:
        return primary
    return str(orig or err)


class JsError(Exception):
    """An error whose message an Express controller sent to the client as-is
    (`res.status(500).json({ message: error.message })`)."""


def error_text(err: BaseException) -> str:
    return str(err) if isinstance(err, JsError) else db_error_message(err)


def sqlstate(err: BaseException) -> str | None:
    """PostgreSQL error code (node-pg's err.code), e.g. '23503' for a foreign-key violation."""
    return getattr(getattr(err, "orig", None), "sqlstate", None) or getattr(err, "sqlstate", None)
