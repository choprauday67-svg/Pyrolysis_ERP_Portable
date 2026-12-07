"""Create (or promote) an administrator without any default password.

    ADMIN_EMAIL=owner@example.com ADMIN_NAME="Owner" ADMIN_PASSWORD='...' python scripts/create_admin.py

Run from backend_py/. Uses the PostgreSQL database in DATABASE_URL (or
POSTGRES_URL; backend/.env is read like the API reads it). The password is
read from the environment only, never from the command line or a file.
If the email already exists the account is made an active Admin, the password
is replaced and all its existing sessions are ended (token_version + 1).

Port of backend/scripts/create_admin.js (Phase 5, step 8).
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import get_settings  # noqa: E402  (loads backend/.env first)
from app.db import transaction  # noqa: E402
from app.security import hash_password  # noqa: E402
from app.sqlcompat import execute  # noqa: E402
from app.validation import check_new_password, is_valid_email  # noqa: E402


def main() -> int:
    get_settings()
    email = (os.environ.get("ADMIN_EMAIL") or "").strip().lower()
    name = (os.environ.get("ADMIN_NAME") or "Administrator").strip()
    password = os.environ.get("ADMIN_PASSWORD") or ""

    if not is_valid_email(email):
        raise ValueError("Set ADMIN_EMAIL to a valid email address")
    error = check_new_password(password)
    if error:
        raise ValueError(f"ADMIN_PASSWORD: {error}")

    hashed = hash_password(password)
    with transaction() as conn:
        rows = execute(conn, "SELECT id FROM users WHERE LOWER(TRIM(email)) = ?", [email])
        if rows:
            execute(conn, "UPDATE users SET role = 'Admin', is_active = 1, password = ?, "
                          "token_version = COALESCE(token_version, 0) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    [hashed, rows[0]["id"]])
            print(f"Existing account promoted to active Admin (id {rows[0]['id']}); its old sessions are ended.")
        else:
            result = execute(conn, "INSERT INTO users (name, email, password, role, is_active) "
                                   "VALUES (?, ?, ?, 'Admin', 1)", [name, email, hashed])
            print(f"Admin account created (id {result['insertId']}).")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as err:  # noqa: BLE001
        print(f"Error: {err}", file=sys.stderr)
        sys.exit(1)
