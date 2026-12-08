"""Apply backend/schema.pg.sql to the PostgreSQL database and list what exists.

    python scripts/apply_schema.py        (run from backend_py/)

For initialising an EMPTY database (a new Neon branch or a local
PostgreSQL). Uses DATABASE_URL or POSTGRES_URL (backend/.env is read like
the API reads it); the connection string is never printed. Afterwards mark
the schema as current for Alembic with `alembic stamp head` (see
FASTAPI_MIGRATION.md) — never stamp a database you have not checked.

Port of backend/apply_schema_pg.js (Phase 5, step 8).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import text  # noqa: E402

from app.config import REPO_ROOT, get_settings  # noqa: E402
from app.db import get_engine  # noqa: E402

SCHEMA = REPO_ROOT / "backend" / "schema.pg.sql"


def main() -> int:
    get_settings()
    if not SCHEMA.exists():
        raise FileNotFoundError(f"Schema file not found at {SCHEMA}")
    engine = get_engine()
    with engine.connect() as conn:
        print("Server:", conn.execute(text("SELECT version()")).scalar())
    # The schema file holds several statements (and $$ function bodies): run it
    # as one simple-protocol script through the driver connection.
    raw = engine.raw_connection()
    try:
        with raw.cursor() as cur:
            cur.execute(SCHEMA.read_text(encoding="utf-8"))
        raw.commit()
    finally:
        raw.close()
    print("backend/schema.pg.sql executed successfully.")

    with engine.connect() as conn:
        tables = conn.execute(text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' "
                                   "AND table_type = 'BASE TABLE' ORDER BY table_name")).scalars().all()
        print(f"\nPublic tables ({len(tables)}):")
        for name in tables:
            print("  [OK]", name)
        indexes = conn.execute(text("SELECT tablename, indexname FROM pg_indexes WHERE schemaname = 'public' "
                                    "ORDER BY tablename, indexname")).all()
        print(f"\nIndexes ({len(indexes)}):")
        for table, index in indexes:
            print(f"  [OK] {table}.{index}")
        fks = conn.execute(text("SELECT conname, conrelid::regclass::text FROM pg_constraint WHERE contype = 'f' "
                                "AND connamespace = 'public'::regnamespace ORDER BY 2, 1")).all()
        print(f"\nForeign keys ({len(fks)}):")
        for name, table in fks:
            print(f"  [OK] {table} -> {name}")
        funcs = conn.execute(text("SELECT count(*) FROM information_schema.routines WHERE routine_schema = 'public' "
                                  "AND routine_name = 'strftime'")).scalar()
        print(f"\nCompatibility functions: {funcs} strftime variant(s) present.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as err:  # noqa: BLE001
        print(f"Schema initialisation failed: {type(err).__name__}", file=sys.stderr)
        sys.exit(1)
