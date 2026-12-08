"""SQLAlchemy Core declarations of the existing tables used by migrated modules.

These mirror backend/schema.pg.sql; they are never used to create or alter
tables (no create_all, no Alembic autogenerate). Add a table here only when a
module that uses it is migrated.
"""

from sqlalchemy import Column, DateTime, Integer, MetaData, Table, Text

metadata = MetaData()

customers = Table(
    "customers",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("name", Text, nullable=False),
    Column("gst_number", Text, nullable=False, unique=True),
    Column("address", Text, nullable=False),
    Column("phone", Text),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)
