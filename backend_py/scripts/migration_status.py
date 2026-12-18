"""Read-only report of which migrations (backend/migrations/001–008) a database has.

    python scripts/migration_status.py --label staging    --url-env STAGING_DATABASE_URL
    python scripts/migration_status.py --label production --url-env PRODUCTION_DATABASE_URL
    python scripts/migration_status.py --label local      --url postgresql://…   (avoid: lands in shell history)

The database must be named explicitly: there is no default, DATABASE_URL and
backend/.env are never read unless you pass `--url-env DATABASE_URL` yourself.
Only catalog queries are run, in a READ ONLY session and transaction that is
rolled back; nothing is created, changed or applied. Credentials are never
printed (only host and database name).

Exit status: 0 every migration present, 1 something missing or partial,
2 bad arguments or connection/query error.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from urllib.parse import urlsplit

# (migration, description, kind, args) — kind: column | table | index | function | fk_restrict
CHECKS: list[tuple[str, str, str, tuple]] = [
    ("001", "users.token_version", "column", ("users", "token_version")),
    ("001", "auth_attempts", "table", ("auth_attempts",)),
    ("001", "idx_auth_attempts_email", "index", ("idx_auth_attempts_email",)),
    ("001", "idx_auth_attempts_ip", "index", ("idx_auth_attempts_ip",)),
    ("002", "strftime(text, timestamptz)", "function", ("strftime", "text, timestamp with time zone")),
    ("002", "strftime(text, date)", "function", ("strftime", "text, date")),
    *[("003", f"bookings.{c}", "column", ("bookings", c)) for c in
      ("billing_name", "billing_gstin", "billing_address", "billing_state", "billing_state_code", "refund_due")],
    ("003", "invoice_items.hsn_code", "column", ("invoice_items", "hsn_code")),
    ("003", "invoice_items.unit", "column", ("invoice_items", "unit")),
    *[("003", f"invoices.{c}", "column", ("invoices", c)) for c in ("place_of_supply", "cancelled_at", "cancel_reason")],
    ("003", "invoice_sequences", "table", ("invoice_sequences",)),
    ("003", "sales.booking_id", "column", ("sales", "booking_id")),
    ("003", "idx_sales_booking", "index", ("idx_sales_booking",)),
    ("003", "booking_events", "table", ("booking_events",)),
    ("003", "idx_booking_events_booking", "index", ("idx_booking_events_booking",)),
    ("003", "bookings_user_id_fkey ON DELETE RESTRICT", "fk_restrict", ("bookings_user_id_fkey",)),
    ("004", "rate_history", "table", ("rate_history",)),
    ("004", "idx_rate_history_product_time", "index", ("idx_rate_history_product_time",)),
    *[("005", f"invoices.{c}", "column", ("invoices", c)) for c in ("zoho_invoice_id", "zoho_contact_id", "zoho_status")],
    ("005", "customers.zoho_contact_id", "column", ("customers", "zoho_contact_id")),
    ("005", "idx_invoices_zoho_id", "index", ("idx_invoices_zoho_id",)),
    *[("006", t, "table", (t,)) for t in ("workers", "salary_advances", "advance_actions", "payroll_records")],
    ("006", "idx_salary_advances_worker", "index", ("idx_salary_advances_worker",)),
    ("006", "idx_payroll_records_period", "index", ("idx_payroll_records_period",)),
    *[("007", f"bookings.{c}", "column", ("bookings", c)) for c in
      ("refund_reference", "refund_date", "refund_note", "refunded_at", "refunded_by")],
    ("007", "zoho_void_failures", "table", ("zoho_void_failures",)),
    *[("008", f"invoices.{c}", "column", ("invoices", c)) for c in
      ("transport_name", "vehicle_number", "station", "eway_bill_number", "gr_rr_number")],
]

SQL = {
    "column": "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' "
              "AND table_name = %s AND column_name = %s",
    "table": "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = %s",
    "index": "SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = %s",
    "fk_restrict": "SELECT 1 FROM pg_constraint WHERE conname = %s AND contype = 'f' AND confdeltype = 'r'",
}
# Argument types only, e.g. "text, timestamp with time zone".
FUNCTION_SQL = ("SELECT oidvectortypes(p.proargtypes) FROM pg_proc p "
                "JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = %s")

# The 003 cutover risk: a counter behind the highest INVyyyymm-nnnn number already issued.
SEQUENCE_LAG_SQL = """
SELECT s.prefix, s.last_value, m.max_used
FROM invoice_sequences s
JOIN (SELECT split_part(invoice_number, '-', 1) AS prefix,
             MAX(CAST(split_part(invoice_number, '-', 2) AS INTEGER)) AS max_used
      FROM invoices WHERE invoice_number ~ '^INV[0-9]{6}-[0-9]{1,6}$' GROUP BY 1) m ON m.prefix = s.prefix
WHERE s.last_value < m.max_used
ORDER BY s.prefix
"""
UNSEEDED_SQL = """
SELECT DISTINCT split_part(invoice_number, '-', 1) AS prefix FROM invoices
WHERE invoice_number ~ '^INV[0-9]{6}-[0-9]{1,6}$'
  AND split_part(invoice_number, '-', 1) NOT IN (SELECT prefix FROM invoice_sequences)
ORDER BY 1
"""


def redact(text: str, url: str) -> str:
    """Remove the URL, its password and its user name from an error message."""
    out = text.replace(url, "<database-url>")
    try:
        parts = urlsplit(url)
        for secret in (parts.password, parts.username):
            if secret:
                out = out.replace(secret, "***")
    except ValueError:
        pass
    return re.sub(r"(password\s*=\s*)\S+", r"\1***", out, flags=re.I)


def describe(url: str) -> str:
    parts = urlsplit(url)
    host = parts.hostname or "?"
    db = (parts.path or "/").lstrip("/") or "?"
    return f"host {host}, database {db}"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Read-only migration status (001–008) of one PostgreSQL database.")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--url-env", metavar="NAME", help="environment variable holding the database URL (preferred)")
    src.add_argument("--url", help="database URL (ends up in shell history; prefer --url-env)")
    ap.add_argument("--label", required=True, help="name shown in the report, e.g. staging or production")
    a = ap.parse_args(argv)

    url = os.environ.get(a.url_env, "") if a.url_env else a.url
    if not url:
        print(f"[{a.label}] ERROR: environment variable {a.url_env} is empty or not set.", file=sys.stderr)
        return 2
    url = url.strip()
    if url.startswith("postgresql+psycopg://"):
        url = "postgresql://" + url[len("postgresql+psycopg://"):]
    if not url.startswith(("postgresql://", "postgres://")):
        print(f"[{a.label}] ERROR: not a postgresql:// URL.", file=sys.stderr)
        return 2

    import psycopg  # only after the arguments are checked

    target = describe(url)
    print(f"[{a.label}] {target} (read-only check)")
    host = urlsplit(url).hostname or ""
    # Read-only and the timeout are set inside the transaction (Neon's pooler refuses startup "options").
    kwargs: dict = {"connect_timeout": 10, "autocommit": False}
    if host not in ("localhost", "127.0.0.1", "::1") and "sslmode=" not in url:
        kwargs["sslmode"] = "require"
    try:
        with psycopg.connect(url, **kwargs) as conn:
            try:
                with conn.cursor() as cur:
                    cur.execute("SET TRANSACTION READ ONLY")
                    cur.execute("SET LOCAL statement_timeout = 15000")
                    cur.execute("SHOW transaction_read_only")
                    if cur.fetchone()[0] != "on":
                        print(f"[{a.label}] ERROR: could not open a read-only transaction; stopped.", file=sys.stderr)
                        return 2
                    cur.execute("SELECT current_database(), split_part(version(), ' ', 2)")
                    db, version = cur.fetchone()
                    print(f"[{a.label}] connected: database {db}, PostgreSQL {version}")
                    return report(cur, a.label)
            finally:
                conn.rollback()
    except psycopg.Error as err:
        print(f"[{a.label}] CONNECTION/QUERY ERROR ({type(err).__name__}): {redact(str(err).strip(), url)}",
              file=sys.stderr)
        return 2


def report(cur, label: str) -> int:
    results: dict[str, list[tuple[str, bool]]] = {}
    for mig, what, kind, args in CHECKS:
        if kind == "function":
            cur.execute(FUNCTION_SQL, (args[0],))
            ok = any(r[0] == args[1] for r in cur.fetchall())
        else:
            cur.execute(SQL[kind], args)
            ok = cur.fetchone() is not None
        results.setdefault(mig, []).append((what, ok))

    all_ok = True
    for mig in sorted(results):
        items = results[mig]
        present = sum(ok for _, ok in items)
        state = "APPLIED" if present == len(items) else "MISSING" if present == 0 else "PARTIAL"
        all_ok &= state == "APPLIED"
        print(f"  {mig}  {state:8} {present}/{len(items)} objects")
        if state != "APPLIED":
            for what, ok in items:
                if not ok:
                    print(f"         missing: {what}")

    cur.execute("SELECT to_regclass('public.alembic_version') IS NOT NULL")
    print(f"  alembic_version table: {'present' if cur.fetchone()[0] else 'absent'}")

    if all(ok for what, ok in results.get("003", []) if what == "invoice_sequences"):
        cur.execute(SEQUENCE_LAG_SQL)
        lag = cur.fetchall()
        cur.execute(UNSEEDED_SQL)
        unseeded = [r[0] for r in cur.fetchall()]
        if lag or unseeded:
            all_ok = False
            print("  WARNING invoice_sequences behind issued numbers (re-run 003's seed before go-live):")
            for prefix, last, used in lag:
                print(f"         {prefix}: counter {last}, highest issued {used}")
            for prefix in unseeded:
                print(f"         {prefix}: no counter row")
        else:
            print("  invoice_sequences: in step with issued invoice numbers")

    print(f"[{label}] {'all migrations 001-008 present' if all_ok else 'NOT READY: see above'}")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
