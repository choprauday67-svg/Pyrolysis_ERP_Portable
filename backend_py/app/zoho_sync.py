"""Glue between the invoice/order routes and Zoho Invoice (app/zoho.py).

Each function is called only when zoho.enabled(); the routes keep their old
behaviour otherwise. Zoho calls are made outside database transactions.

invoices.zoho_status:
  sent             issued in Zoho
  paid             payment recorded in Zoho
  void             voided in Zoho
  payment_pending  the ERP says Paid but recording the payment in Zoho failed
  void_pending     the ERP cancelled it but voiding it in Zoho failed
POST /api/invoices/:id/zoho-sync retries the two *_pending states.
"""

from __future__ import annotations

import datetime as dt
import logging
import re
from typing import Any
from zoneinfo import ZoneInfo

from . import zoho
from .dates import TIME_ZONE, today_local
from .db import connection, transaction
from .jsonutil import js_truthy
from .sqlcompat import execute

log = logging.getLogger("pyrolysis.zoho")


def business_date(value: Any) -> str:
    if isinstance(value, dt.datetime):
        if value.tzinfo is not None:
            value = value.astimezone(ZoneInfo(TIME_ZONE))
        return value.strftime("%Y-%m-%d")
    if isinstance(value, dt.date):
        return value.isoformat()
    return str(value or "")[:10]


def _state_code(place_of_supply: Any) -> str | None:
    m = re.search(r"\((\d{2})\)\s*$", str(place_of_supply or ""))
    return m.group(1) if m else None


def issue(data: dict, items: list) -> dict:
    """Creates the invoice in Zoho (contact first). `data` holds the invoice
    fields as they will be stored; `items` the normalised items with
    product_description. Returns the columns to store with the invoice."""
    known = None
    customer_id = data.get("customer_id")
    if js_truthy(customer_id):
        with connection() as conn:
            rows = execute(conn, "SELECT zoho_contact_id FROM customers WHERE id = ?", [customer_id])
        known = rows[0]["zoho_contact_id"] if rows else None
    state = _state_code(data.get("place_of_supply"))
    contact_id = zoho.ensure_contact(name=str(data["customer_name"]), gstin=data.get("gst_number"),
                                     address=data.get("address"), phone=data.get("phone"),
                                     state_code=state, known_id=known)
    if js_truthy(customer_id) and not known:
        try:
            with transaction() as conn:
                execute(conn, "UPDATE customers SET zoho_contact_id = ? WHERE id = ? AND zoho_contact_id IS NULL",
                        [contact_id, customer_id])
        except Exception:  # noqa: BLE001 — only a cache
            log.warning("Could not cache the Zoho contact of customer %s", customer_id, exc_info=True)
    issued = zoho.issue_invoice({**data, "invoice_date": business_date(data["invoice_date"])}, items,
                                contact_id, state)
    return {"invoice_number": issued["invoice_number"], "zoho_invoice_id": issued["zoho_invoice_id"],
            "zoho_contact_id": contact_id, "zoho_status": "sent"}


def _set_status(invoice_id: Any, status: str) -> None:
    try:
        with transaction() as conn:
            execute(conn, "UPDATE invoices SET zoho_status = ? WHERE id = ?", [status, invoice_id])
    except Exception:  # noqa: BLE001
        log.error("Could not record Zoho status %s on invoice %s", status, invoice_id, exc_info=True)


def record_paid(invoice: dict, method: Any = None, reference: Any = None, date: str | None = None) -> bool:
    """After the ERP marked an issued invoice Paid. Never raises."""
    zid = invoice.get("zoho_invoice_id")
    if not zid or invoice.get("zoho_status") in ("paid", "void", "void_pending"):
        return True
    try:
        zoho.record_payment(zid, invoice["zoho_contact_id"], float(invoice["total_amount"] or 0),
                            date or today_local(), method, reference)
    except zoho.ZohoError as err:
        log.error("Recording payment of invoice %s in Zoho failed: %s", invoice.get("id"), err)
        _set_status(invoice["id"], "payment_pending")
        return False
    _set_status(invoice["id"], "paid")
    return True


def void(invoice: dict) -> None:
    """Before the ERP cancels an issued invoice. Raises zoho.ZohoError."""
    zid = invoice.get("zoho_invoice_id")
    if zid and invoice.get("zoho_status") != "void":
        zoho.void_invoice(zid)


def void_after_cancel(invoice_id: Any) -> None:
    """After an order cancel/reject cancelled its invoice. Never raises."""
    with connection() as conn:
        rows = execute(conn, "SELECT id, zoho_invoice_id, zoho_status FROM invoices WHERE id = ?", [invoice_id])
    if not rows or not rows[0]["zoho_invoice_id"]:
        return
    try:
        void(rows[0])
    except zoho.ZohoError as err:
        log.error("Voiding invoice %s in Zoho failed: %s", invoice_id, err)
        _set_status(invoice_id, "void_pending")
        return
    _set_status(invoice_id, "void")


def retry(invoice: dict) -> str:
    """Retries a *_pending state. Returns the Zoho status afterwards. Raises zoho.ZohoError."""
    status = invoice.get("zoho_status")
    if invoice.get("payment_status") == "Cancelled" and status != "void":
        void(invoice)
        _set_status(invoice["id"], "void")
        return "void"
    if invoice.get("payment_status") == "Paid" and status in ("sent", "payment_pending"):
        zoho.record_payment(invoice["zoho_invoice_id"], invoice["zoho_contact_id"],
                            float(invoice["total_amount"] or 0), today_local())
        _set_status(invoice["id"], "paid")
        return "paid"
    return status or "sent"
