"""Reads for the invoice PDFs — the Node models the PDF controllers used
(invoiceModel.getById, invoiceItemModel.getByInvoiceId,
bookingModel.getByInvoiceId, settingsModel.getAll). Each read runs on its
own connection, as node-pg ran each statement on its own, so a failed
optional read cannot affect the next one."""

from __future__ import annotations

import logging
from typing import Any

from starlette.responses import Response

from ..db import connection
from ..jsonutil import node_rows
from ..sqlcompat import execute

log = logging.getLogger("pyrolysis.pdf")


def invoice_by_id(invoice_id: Any) -> dict | None:
    with connection() as conn:
        rows = node_rows(execute(conn, "SELECT * FROM invoices WHERE id = ?", [invoice_id]))
    return rows[0] if rows else None


def invoice_items(invoice_id: Any) -> list[dict]:
    with connection() as conn:
        return node_rows(execute(conn, "SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC",
                                 [invoice_id]))


def booking_by_invoice_id(invoice_id: Any) -> dict | None:
    with connection() as conn:
        rows = node_rows(execute(conn, "SELECT * FROM bookings WHERE invoice_id = ?", [invoice_id]))
    return rows[0] if rows else None


def settings_rows() -> list[dict] | None:
    """Settings.getAll(); None when the query fails (the PDF then uses its defaults)."""
    try:
        with connection() as conn:
            return node_rows(execute(conn, "SELECT setting_key, setting_value FROM settings"))
    except Exception:  # noqa: BLE001 — "Graceful fallback if database settings query is unavailable"
        log.warning("Settings unavailable for the invoice PDF; using defaults", exc_info=True)
        return None


def pdf_attachment(body: bytes, filename: str) -> Response:
    return Response(body, media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})
