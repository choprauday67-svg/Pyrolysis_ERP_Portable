"""PostgreSQL access (SQLAlchemy 2 Core over psycopg 3).

Mirrors backend/config/db.js:
  • one engine for the process (NullPool on Vercel: one connection per
    invocation);
  • `transaction()` commits when the block finishes and rolls back when it
    raises;
  • `advisory_lock(conn, name)` takes the same transaction-scoped lock as
    `tx.lock(name)` did in Node (`pg_advisory_xact_lock(hashtext(name))`):
    invoice numbering and stock checks serialise on 'invoice_number' and
    'stock' across workers and serverless instances.
The schema is never created or changed here.
"""

from __future__ import annotations

from contextlib import contextmanager
from typing import Iterator

from sqlalchemy import Connection, Engine, create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.pool import NullPool

from .config import get_settings

_engine: Engine | None = None


def sqlalchemy_url(raw: str) -> str:
    """postgres:// or postgresql:// → postgresql+psycopg:// (psycopg 3 driver)."""
    url = make_url(raw)
    return url.set(drivername="postgresql+psycopg").render_as_string(hide_password=False)


def _is_local(raw: str) -> bool:
    return "localhost" in raw or "127.0.0.1" in raw


def get_engine() -> Engine:
    global _engine
    if _engine is None:
        settings = get_settings()
        raw = settings.database_url
        connect_args: dict = {"connect_timeout": 10}
        # Same as the Node pool: TLS for anything but localhost (Neon needs it).
        if not _is_local(raw) and "sslmode=" not in raw:
            connect_args["sslmode"] = "require"
        kwargs: dict = {"connect_args": connect_args, "future": True}
        if settings.serverless:
            kwargs["poolclass"] = NullPool
        else:
            kwargs.update(pool_size=settings.pg_max_pool, max_overflow=0,
                          pool_pre_ping=True, pool_recycle=300)
        _engine = create_engine(sqlalchemy_url(raw), **kwargs)
    return _engine


@contextmanager
def connection() -> Iterator[Connection]:
    """A connection for reads (each statement in its own implicit transaction, rolled back at the end)."""
    with get_engine().connect() as conn:
        yield conn


@contextmanager
def transaction() -> Iterator[Connection]:
    """One database transaction: commit on success, rollback on any exception."""
    with get_engine().begin() as conn:
        yield conn


def advisory_lock(conn: Connection, name: str) -> None:
    """Transaction-scoped lock shared with Node's tx.lock(name)."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext(:name))"), {"name": str(name)})


def is_unique_violation(err: BaseException) -> bool:
    orig = getattr(err, "orig", err)
    return getattr(orig, "sqlstate", None) == "23505"
