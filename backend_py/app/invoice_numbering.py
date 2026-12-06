"""Port of backend/services/invoiceNumbering.js (Phase 3 / H5).

INVyyyymm-nnnn, month in business time (Asia/Kolkata); the counter in
invoice_sequences only goes up, so numbers are never reused. Runs on the
caller's transaction under the same advisory lock as Node ('invoice_number'),
so both services serialise against each other. Bookings (still Node) use the
Node copy; both read and write the same counter.
"""

from __future__ import annotations

import math

from sqlalchemy import Connection

from .dates import today_local
from .db import advisory_lock
from .jsonutil import js_number, js_string
from .sqlcompat import execute


def next_invoice_number(conn: Connection) -> str:
    advisory_lock(conn, "invoice_number")
    prefix = "INV" + today_local()[:7].replace("-", "", 1)
    execute(conn, "INSERT INTO invoice_sequences (prefix, last_value) VALUES (?, 0) ON CONFLICT (prefix) DO NOTHING",
            [prefix])
    seq_rows = execute(conn, "SELECT last_value FROM invoice_sequences WHERE prefix = ?", [prefix])
    existing = execute(conn, "SELECT invoice_number FROM invoices WHERE invoice_number LIKE ?", [f"{prefix}-%"])
    max_existing = 0.0
    for row in existing:
        n = js_number(str(row["invoice_number"])[len(prefix) + 1:])
        if math.isfinite(n) and n == math.floor(n) and n > max_existing:
            max_existing = n
    last = js_number(seq_rows[0]["last_value"])
    last = 0.0 if (math.isnan(last) or last == 0) else last
    nxt = max(last, max_existing) + 1
    execute(conn, "UPDATE invoice_sequences SET last_value = ? WHERE prefix = ?", [nxt, prefix])
    return f"{prefix}-{js_string(nxt).rjust(4, '0')}"
