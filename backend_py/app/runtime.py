"""Startup work for a long-lived server process — port of backend/config/runtime.js
and the `require.main === module` block of backend/server.js (Phase 5, step 8).

When the API runs under uvicorn (local, Docker) the lifespan in app/main.py:
  1. checks the database connection (SELECT 1); a failure stops the server,
  2. creates the missing demo accounts, only with SEED_DEMO_USERS=true and
     never in production (NODE_ENV=production or Vercel),
  3. starts the 60-second simulated market feed (app/market.py).
On Vercel (VERCEL set) none of this runs, exactly as Express never ran it there.
"""

from __future__ import annotations

import logging
import os

from .db import connection, transaction
from .security import hash_password
from .sqlcompat import execute

log = logging.getLogger("pyrolysis.runtime")

DEMO_USERS = [
    ("Admin User", "admin@pyrolysis.com", "admin123", "Admin"),
    ("Plant Operator", "employee@pyrolysis.com", "employee123", "Production Employee"),
    ("Senior Accountant", "accountant@pyrolysis.com", "accountant123", "Accountant"),
    ("Key Buyer", "buyer@pyrolysis.com", "buyer123", "Buyer"),
]


def is_production_runtime() -> bool:
    return os.environ.get("NODE_ENV") == "production" or bool(os.environ.get("VERCEL"))


def should_seed_demo_users() -> bool:
    return os.environ.get("SEED_DEMO_USERS") == "true" and not is_production_runtime()


def test_connection() -> None:
    with connection() as conn:
        execute(conn, "SELECT 1")
    log.info("PostgreSQL connection OK")


def seed_demo_users() -> None:
    """Creates missing demo accounts only; existing accounts are never modified."""
    if not should_seed_demo_users():
        return
    for name, email, password, role in DEMO_USERS:
        with transaction() as conn:
            rows = execute(conn, "SELECT id FROM users WHERE LOWER(TRIM(email)) = ?", [email])
            if not rows:
                execute(conn, "INSERT INTO users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, 1)",
                        [name, email, hash_password(password), role])
                log.info("Created demo %s account (%s) because SEED_DEMO_USERS=true", role, email)

