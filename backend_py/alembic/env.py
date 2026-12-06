"""Alembic environment.

target_metadata is deliberately None: app/tables.py declares only the tables
migrated modules use, so autogenerate against it would propose dropping the
rest. Write revisions by hand.
"""

import os

from alembic import context
from sqlalchemy import create_engine
from sqlalchemy.pool import NullPool

from app.config import get_settings  # loads backend/.env
from app.db import sqlalchemy_url

target_metadata = None


def _url() -> str:
    raw = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or get_settings().database_url
    return sqlalchemy_url(raw)


def run_migrations_offline() -> None:
    context.configure(url=_url(), target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    engine = create_engine(_url(), poolclass=NullPool)
    with engine.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata,
                          transaction_per_migration=True)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
