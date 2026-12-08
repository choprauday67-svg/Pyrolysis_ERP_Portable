"""Baseline: the schema as it is today.

Stands for backend/schema.pg.sql plus backend/migrations/001-003 (already
applied wherever the app runs). It changes nothing. Marking an existing
database as being at this revision (`alembic stamp 0001_baseline`) creates the
alembic_version table and needs approval first; see docs/FASTAPI_MIGRATION.md.

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-06
"""

revision = "0001_baseline"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
