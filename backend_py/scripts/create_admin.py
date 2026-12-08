"""Create (or promote) an administrator without any default password.

    $env:PREVIEW_DATABASE_URL = '<connection string>'     # set in your own shell
    $env:ADMIN_EMAIL = 'owner@example.test'; $env:ADMIN_NAME = 'Owner'; $env:ADMIN_PASSWORD = '...'
    python scripts/create_admin.py --url-env PREVIEW_DATABASE_URL --expect-host ep-proud-river-aeif02oi

Run from backend_py/. The target database must be named twice, on purpose:
  --url-env NAME       environment variable holding the connection string
  --expect-host HOST   the host it must point at: the full host name, or a Neon
                       endpoint id (ep-…, the "-pooler" form is accepted too)
Anything else is refused before connecting. DATABASE_URL, POSTGRES_URL and
backend/.env are never used to choose the database (backend/.env is still read
for JWT_SECRET, which the app settings require). The connection string and
password are never printed; the password is read from the environment only.
If the email already exists the script refuses, unless --promote-existing is
given: then the account is made an active Admin, the password is replaced and
all its existing sessions are ended (token_version + 1).

Exit status: 0 done, 1 refused or failed.

Port of backend/scripts/create_admin.js (Phase 5, step 8).
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def host_matches(host: str, expected: str) -> bool:
    """True when `host` is `expected`, or a Neon host whose endpoint id (pooled or not) is `expected`."""
    host, expected = host.lower(), expected.strip().lower()
    if not host or not expected:
        return False
    if host == expected:
        return True
    endpoint = host.split(".", 1)[0]
    endpoint = endpoint[: -len("-pooler")] if endpoint.endswith("-pooler") else endpoint
    return "." in host and endpoint == expected


def select_target(argv: list[str] | None = None) -> tuple[str, bool]:
    """Check the arguments; returns (connection string, promote_existing). Raises ValueError when refused."""
    ap = argparse.ArgumentParser(description="Create or promote an Admin on one explicitly named database.")
    ap.add_argument("--url-env", required=True, metavar="NAME",
                    help="environment variable holding the database URL")
    ap.add_argument("--expect-host", required=True, metavar="HOST",
                    help="host (or Neon endpoint id) the URL must point at")
    ap.add_argument("--promote-existing", action="store_true",
                    help="if the email already has an account, make it an Admin and replace its password")
    a = ap.parse_args(argv)
    url = (os.environ.get(a.url_env) or "").strip()
    if not url:
        raise ValueError(f"environment variable {a.url_env} is empty or not set")
    if not url.startswith(("postgresql://", "postgres://", "postgresql+psycopg://")):
        raise ValueError(f"{a.url_env} is not a postgresql:// URL")
    try:
        host = urlsplit(url).hostname or ""
    except ValueError:
        host = ""
    if not host_matches(host, a.expect_host):
        raise ValueError(f"{a.url_env} points at host {host or '?'}, not {a.expect_host!r}; refusing to connect")
    print(f"Target: host {host}, database {(urlsplit(url).path or '/').lstrip('/') or '?'}")
    return url, a.promote_existing


def main(argv: list[str] | None = None) -> int:
    url, promote_existing = select_target(argv)
    # Pin the app's database to the checked URL before app.config loads backend/.env
    # (load_dotenv never overrides a variable that is already set).
    os.environ["DATABASE_URL"] = url
    os.environ.pop("POSTGRES_URL", None)

    from app.config import get_settings
    from app.db import transaction
    from app.security import hash_password
    from app.sqlcompat import execute
    from app.validation import check_new_password, is_valid_email

    if get_settings().database_url != url:
        raise ValueError("the app settings did not pick up the checked database URL; refusing to continue")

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
        if rows and not promote_existing:
            raise ValueError(f"{email} already has an account (id {rows[0]['id']}); nothing was changed. "
                             "Pass --promote-existing to make it an Admin and replace its password.")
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
        message = str(err)
        url = os.environ.get("DATABASE_URL") or ""
        if url:
            message = message.replace(url, "<database-url>")
            try:
                if urlsplit(url).password:
                    message = message.replace(urlsplit(url).password, "***")
            except ValueError:
                pass
        print(f"Error: {message}", file=sys.stderr)
        sys.exit(1)
