"""/api/invoices — port of backend/routes/invoiceRoutes.js and
controllers/invoiceController.js (Phase 3 / H5 lifecycle).

  GET    /api/invoices              Accountant  {success, invoices}
  GET    /api/invoices/:id          Accountant  {success, invoice, items} | 404
  GET    /api/invoices/:id/preview  Accountant  {success, invoice, items, preview} | 404
  POST   /api/invoices              Accountant  201 {success, invoice, invoice_number} | 400
  PUT    /api/invoices/:id          Accountant  {success, message[, invoice_number]} | 400 | 404 | 409
  PATCH  /api/invoices/:id/status   Accountant  {success, message, invoice} | 400 | 404 | 409
  POST   /api/invoices/:id/cancel   Accountant  {success, message, invoice[, alreadyCancelled]} | 400 | 404 | 409
  DELETE /api/invoices/:id          Admin       {success, message} | 404 | 409
  GET    /api/invoices/:id/pdf      Accountant  application/pdf attachment | 404 | 500 (step 8)
  POST   /api/invoices/:id/zoho-sync Accountant {success, message, zoho_status} | 400 | 404 | 502 (Phase 6)
  GET    /api/invoices/zoho-void-failures        Admin  Zoho invoices issued but not stored nor voided (M8)
  POST   /api/invoices/zoho-void-failures/retry  Admin  void them again in Zoho

Zoho Invoice (Phase 6, app/zoho.py, only when the ZOHO_* keys are set): an
invoice is issued in Zoho first and takes Zoho's number; cancel voids it in
Zoho first (502 and no change when Zoho refuses); Paid records a payment in
Zoho after the ERP change (a failure is kept as zoho_status payment_pending
and retried with /zoho-sync); the PDF comes from Zoho. Without the keys the
ERP numbers and draws invoices itself.

Lifecycle (unchanged):
  Draft      editable and deletable; temporary DRAFT-… number.
  Pending / Paid / Overdue (issued)  content locked; only the payment status
             changes; never deleted (cancel instead).
  Cancelled  final; keeps its number, records when and why.
Numbers come from invoice_sequences (app/invoice_numbering.py), never reused.
Money is computed in whole paise (app/money.py) and GST from the buyer's
GSTIN state against the company state (app/gst.py).

Transaction boundaries are the same as Express: create, Draft edit/issue,
status change and delete each run in one transaction (status change and
delete roll back when the compare-and-set finds the invoice changed);
every other statement runs on its own.
"""

from __future__ import annotations

import logging
import math
import secrets
import time
from typing import Any

from fastapi import APIRouter, Depends, Request

from .. import gst, zoho, zoho_sync
from ..auth import CurrentUser, require_admin, require_roles
from ..dates import is_valid_date, today_local
from ..db import connection, transaction
from ..invoice_numbering import next_invoice_number
from ..jsonutil import (UNDEFINED, api_response, error_response, js_date, js_get, js_number, js_string, js_trim,
                        js_truthy)
from ..money import gst_breakdown, round2, sum_money, to_paise
from ..sqlcompat import execute
from ..pdf import data as pdf_data
from ..pdf.invoice import generate_invoice_pdf
from ..validation import clean_text

log = logging.getLogger("pyrolysis.invoices")
router = APIRouter(prefix="/api/invoices")
accountant = require_roles("Accountant")

ISSUED = ["Pending", "Paid", "Overdue"]
WRITABLE_STATUSES = ["Draft", *ISSUED]
# A linked order's invoice may be cancelled only once the order is closed unsupplied.
ORDER_CLOSED = ["Rejected", "Cancelled"]
ORDER_DELIVERED = ["Shipped", "Completed"]
MAX_AMOUNT = 9999999999
DEFAULT_TAX_PERCENT = 18  # items sent without tax_percent
TAX_FIELDS = (("taxable_amount", "taxable amount"), ("cgst", "CGST"), ("sgst", "SGST"), ("igst", "IGST"),
              ("total_amount", "total"))

UPDATE_KEYS = ["customer_id", "customer_name", "gst_number", "address", "phone", "invoice_date",
               "taxable_amount", "cgst", "sgst", "igst", "total_amount", "payment_status", "place_of_supply"]


class _Stale(Exception):
    """Compare-and-set lost: roll the transaction back."""


# ── Model queries (invoiceModel.js / invoiceItemModel.js / bookingModel.js) ────
def _get_by_id(conn, invoice_id: Any):
    rows = execute(conn, "SELECT * FROM invoices WHERE id = ?", [invoice_id])
    return rows[0] if rows else None


def _items_of(conn, invoice_id: Any):
    return execute(conn, "SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC", [invoice_id])


def _order_of(conn, invoice_id: Any):
    rows = execute(conn, "SELECT * FROM bookings WHERE invoice_id = ?", [invoice_id])
    return rows[0] if rows else None


def _read(fn, *args):
    """A single read on its own connection (Express runs each query on its own)."""
    with connection() as conn:
        return fn(conn, *args)


ZOHO_COLUMNS = ("zoho_invoice_id", "zoho_contact_id", "zoho_status")
# Dispatch details printed on the invoice (migration 008): optional text, written
# only when given (or when the row already has the columns), so this code also runs
# on a database without the migration as long as nobody fills them in.
TRANSPORT_FIELDS = (("transport_name", "Transport"), ("vehicle_number", "Vehicle number"), ("station", "Station"),
                    ("eway_bill_number", "E-way bill number"), ("gr_rr_number", "GR/RR number"))
TRANSPORT_COLUMNS = tuple(k for k, _ in TRANSPORT_FIELDS)
TRANSPORT_MAX = 100


def create_invoice_row(conn, data: dict) -> Any:
    """Invoice.create(): returns the new id. booking_id/order_ref default to NULL.
    The zoho_* columns (migration 005) are written only when Zoho issued it, the
    transport columns (migration 008) only when filled in."""
    zoho_cols = [k for k in ZOHO_COLUMNS + TRANSPORT_COLUMNS if data.get(k)]
    extra_cols = "".join(f", {k}" for k in zoho_cols)
    extra_marks = ", ?" * len(zoho_cols)
    return execute(conn, f"""INSERT INTO invoices
        (invoice_number, customer_id, customer_name, gst_number, address, phone, invoice_date, taxable_amount, cgst, sgst, igst, total_amount, payment_status, booking_id, order_ref, place_of_supply{extra_cols})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?{extra_marks})""", [
        data["invoice_number"],
        data["customer_id"] if js_truthy(data["customer_id"]) else None,
        data["customer_name"], data["gst_number"], data["address"], data["phone"], data["invoice_date"],
        data["taxable_amount"], data["cgst"], data["sgst"], data["igst"], data["total_amount"],
        data["payment_status"], data.get("booking_id"), data.get("order_ref"), data["place_of_supply"],
        *[data[k] for k in zoho_cols],
    ])["insertId"]


def create_item_row(conn, invoice_id: Any, data: dict) -> Any:
    """InvoiceItem.create(): empty hsn_code / unit are stored as NULL."""
    return execute(conn, """INSERT INTO invoice_items (invoice_id, product_description, quantity, rate, taxable_amount, cgst, sgst, igst, total_amount, hsn_code, unit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""", [
        invoice_id, data["product_description"], data["quantity"], data["rate"], data["taxable_amount"],
        data["cgst"], data["sgst"], data["igst"], data["total_amount"],
        data["hsn_code"] if js_truthy(data.get("hsn_code")) else None,
        data["unit"] if js_truthy(data.get("unit")) else None,
    ])["insertId"]


def cancel_invoice_row(conn, invoice_id: Any, reason: Any) -> int:
    """Invoice.cancel(): the number stays used; returns affectedRows."""
    return execute(conn, """UPDATE invoices SET payment_status = 'Cancelled', cancelled_at = CURRENT_TIMESTAMP, cancel_reason = ?,
              updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND payment_status <> 'Cancelled'""", [reason, invoice_id])["affectedRows"]


def get_invoice(conn, invoice_id: Any):
    """Invoice.getById(): the row, or None (undefined)."""
    return _get_by_id(conn, invoice_id)


def _update_invoice_row(conn, invoice_id: Any, data: dict) -> None:
    fields, values = [], []
    for key in UPDATE_KEYS + list(TRANSPORT_COLUMNS):
        if key in data and data[key] is not UNDEFINED:
            fields.append(f"{key} = ?")
            values.append(data[key])
    if not fields:
        return
    values.append(invoice_id)
    execute(conn, f"UPDATE invoices SET {', '.join(fields)} WHERE id = ?", values)


def _write_items(conn, invoice_id: Any, items: list, normalized: list) -> None:
    execute(conn, "DELETE FROM invoice_items WHERE invoice_id = ?", [invoice_id])
    for item, n in zip(items, normalized):
        create_item_row(conn, invoice_id, {**n, "product_description": js_trim(js_string(js_get(item, "product_description")))})


# ── Helpers (same rules as the controller) ─────────────────────────────────────
def _with(payload: dict, **optional) -> dict:
    """Adds keys whose value is not undefined (JSON.stringify drops undefined)."""
    for k, v in optional.items():
        if v is not None and v is not UNDEFINED:
            payload[k] = v
    return payload


def _conflict(message: str, invoice=None):
    payload = {"success": False, "message": message}
    if invoice:  # a stored NULL stays null; no invoice → the key is left out (undefined)
        payload["payment_status"] = invoice["payment_status"]
    return api_response(payload, 409)


def _is_draft(inv) -> bool:
    return inv["payment_status"] == "Draft"


def _is_cancelled(inv) -> bool:
    return inv["payment_status"] == "Cancelled"


def _unpay_conflict(invoice, target: Any):
    """409 when a Paid invoice linked to an order would leave Paid (the order stays paid); else None."""
    if invoice["payment_status"] != "Paid" or target == "Paid":
        return None
    order = _read(_order_of, invoice["id"])
    if not (js_truthy(invoice["booking_id"]) or order):
        return None
    ref = order["order_ref"] if order and js_truthy(order["order_ref"]) else invoice.get("order_ref")
    return _conflict(f"This invoice belongs to order {js_string(ref or '')}, whose payment is verified, so it "
                     f"cannot be changed from Paid to {js_string(target)}.", invoice)


def _base36(n: int) -> str:
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = ""
    while True:
        n, r = divmod(n, 36)
        out = digits[r] + out
        if n == 0:
            return out


def _draft_number() -> str:
    rand = "".join(secrets.choice("0123456789abcdefghijklmnopqrstuvwxyz") for _ in range(4))
    return f"DRAFT-{_base36(int(time.time() * 1000)).upper()}{rand.upper()}"


def _safe_number(value: Any) -> float:
    n = js_number(value)
    return n if math.isfinite(n) else 0.0


def _has_value(v: Any) -> bool:
    """v !== undefined && v !== null && v !== ''"""
    return not (v is UNDEFINED or v is None or (isinstance(v, str) and v == ""))


def _is_object(v: Any) -> bool:
    return isinstance(v, (dict, list))


def _slice10(value: Any) -> str:
    """String(value).slice(0, 10) (UTF-16 units)."""
    s = js_string(value)
    units = s.encode("utf-16-le", "surrogatepass")[:20]
    return units.decode("utf-16-le", "surrogatepass")


def _normalize_item(item: Any, interstate) -> dict:
    quantity = _safe_number(js_get(item, "quantity"))
    rate = _safe_number(js_get(item, "rate"))
    hsn = js_get(item, "hsn_code")
    unit = js_get(item, "unit")
    hsn = hsn if js_truthy(hsn) else ""
    unit = unit if js_truthy(unit) else ""

    if _has_value(js_get(item, "tax_percent")):
        b = gst_breakdown(round2(quantity * rate), _safe_number(js_get(item, "tax_percent")),
                          interstate=js_truthy(interstate))
        return {"quantity": quantity, "rate": rate, "taxable_amount": b["taxable"], "cgst": b["cgst"],
                "sgst": b["sgst"], "igst": b["igst"], "total_amount": b["total"], "hsn_code": hsn, "unit": unit}

    # No tax_percent: the default rate (18%). Client tax amounts are never used;
    # _tax_errors() rejects any that differ from these by more than 1 paisa.
    t = _safe_number(js_get(item, "taxable_amount"))
    b = gst_breakdown(round2(t if t != 0 else quantity * rate), DEFAULT_TAX_PERCENT,
                      interstate=js_truthy(interstate))
    return {"quantity": quantity, "rate": rate, "taxable_amount": b["taxable"], "cgst": b["cgst"],
            "sgst": b["sgst"], "igst": b["igst"], "total_amount": b["total"], "hsn_code": hsn, "unit": unit}


def _tax_errors(items: list, normalized: list) -> list[str]:
    """Client-sent amounts must be 0 or more and within 1 paisa of the server's figures."""
    errors: list[str] = []
    for i, (item, n) in enumerate(zip(items, normalized)):
        # Without tax_percent, 0 keeps its old meaning "calculate it": a 0 taxable
        # amount means quantity × rate, and all-zero taxes mean the default rate.
        no_rate = not _has_value(js_get(item, "tax_percent"))
        taxes_blank = no_rate and all(_safe_number(js_get(item, k)) == 0 for k in ("cgst", "sgst", "igst"))
        for key, label in TAX_FIELDS:
            v = js_get(item, key)
            if not _has_value(v):
                continue
            sent = js_number(v)
            if sent == 0 and ((no_rate and key == "taxable_amount") or taxes_blank):
                continue
            if not math.isfinite(sent) or sent < 0:
                errors.append(f"Item {i + 1}: {label} must be 0 or more")
            elif abs(to_paise(sent) - to_paise(n[key])) > 1:
                rate = js_get(item, "tax_percent")
                rate = js_number(rate) if _has_value(rate) else DEFAULT_TAX_PERCENT
                supply = "IGST" if n["igst"] > 0 else "CGST + SGST"
                errors.append(f"Item {i + 1}: {label} {js_string(sent)} does not match the calculated "
                              f"{js_string(n[key])} ({js_string(rate)}% GST, {supply})")
    return errors


def _validate_items(items: Any) -> list[str]:
    errors: list[str] = []
    if not isinstance(items, list) or len(items) == 0:
        return ["At least one invoice item is required"]
    if len(items) > 200:
        return ["Too many invoice items (maximum 200)"]

    def num(v):
        return js_number(v) if _has_value(v) else 0.0

    for i, item in enumerate(items):
        n = i + 1
        if not js_truthy(item) or not _is_object(item):
            errors.append(f"Item {n} is invalid")
            continue
        desc = js_get(item, "product_description")
        if not js_trim(js_string(desc if js_truthy(desc) else "")):
            errors.append(f"Item {n}: description is required")
        q = num(js_get(item, "quantity"))
        r = num(js_get(item, "rate"))
        t = num(js_get(item, "taxable_amount"))
        if not math.isfinite(q) or q < 0 or q > MAX_AMOUNT:
            errors.append(f"Item {n}: quantity must be 0 or more")
        if not math.isfinite(r) or r < 0 or r > MAX_AMOUNT:
            errors.append(f"Item {n}: rate must be 0 or more")
        if not math.isfinite(t) or t < 0 or t > MAX_AMOUNT:
            errors.append(f"Item {n}: taxable amount must be 0 or more")
        tax = js_get(item, "tax_percent")
        if _has_value(tax) and not (q > 0):
            errors.append(f"Item {n}: quantity must be greater than 0")
        elif not (q > 0) and not (t > 0):
            errors.append(f"Item {n}: enter a quantity or a taxable amount")
        if _has_value(tax):
            tp = js_number(tax)
            if not math.isfinite(tp) or tp < 0 or tp > 28:
                errors.append(f"Item {n}: tax % must be between 0 and 28")
    return errors


def _optional_phone(body: dict) -> str | None:
    phone = body.get("phone", UNDEFINED)
    text = js_trim(js_string(phone)) if js_truthy(phone) else ""
    return text or None


def _transport(body: dict) -> tuple[dict, list[str]]:
    """The dispatch fields the request sends ({column: text or None}); absent ones are left out."""
    values, errors = {}, []
    for key, label in TRANSPORT_FIELDS:
        raw = body.get(key, UNDEFINED)
        if raw is UNDEFINED:
            continue
        value, error = clean_text(raw, field=label, max=TRANSPORT_MAX)
        if error:
            errors.append(error)
        else:
            values[key] = value
    return values, errors


def _validate_payload(body: dict) -> list[str]:
    """validateInvoicePayload; like Express it defaults body.payment_status to 'Pending'."""
    errors: list[str] = []
    if not js_truthy(body.get("customer_name", UNDEFINED)):
        errors.append("Customer name is required")
    if not js_truthy(body.get("gst_number", UNDEFINED)):
        errors.append("GST number is required")
    if not js_truthy(body.get("address", UNDEFINED)):
        errors.append("Address is required")
    # Phone is optional (the form says so, saved customers may have none and the
    # column is nullable); a blank one is stored as NULL.
    date = body.get("invoice_date", UNDEFINED)
    if not js_truthy(date):
        errors.append("Invoice date is required")
    elif not is_valid_date(_slice10(date)):
        errors.append("Invoice date must be a valid date (YYYY-MM-DD)")
    if not js_truthy(body.get("payment_status", UNDEFINED)):
        body["payment_status"] = "Pending"
    status = body["payment_status"]
    if not (isinstance(status, str) and status in WRITABLE_STATUSES):
        errors.append(f"Payment status must be one of: {', '.join(WRITABLE_STATUSES)}")
    supply_type = body.get("supply_type", UNDEFINED)
    if supply_type is not UNDEFINED and not (isinstance(supply_type, str) and supply_type in ("intra", "inter")):
        errors.append("Supply type must be 'intra' or 'inter'")
    errors += _transport(body)[1]
    return errors + _validate_items(body.get("items", UNDEFINED))


def _resolve_supply(body: dict) -> dict:
    with connection() as conn:
        rows = execute(conn, "SELECT setting_key, setting_value FROM settings")
    settings_map = {}
    for r in rows:
        settings_map[js_string(r["setting_key"])] = r["setting_value"]
    company_state = gst.company_state_code(settings_map)
    gstin = gst.normalize_gstin(body.get("gst_number", UNDEFINED))
    if gst.is_valid_gstin(gstin):
        buyer_state = gstin[:2]
    else:
        sc = body.get("state_code", UNDEFINED)
        buyer_state = gst.resolve_state_code(sc if js_truthy(sc) else body.get("state", UNDEFINED))

    supply_type = body.get("supply_type", UNDEFINED)
    if buyer_state:
        interstate = buyer_state != company_state
        if js_truthy(supply_type) and (supply_type == "inter") != interstate:
            name = gst.state_name(buyer_state)
            return {"error": f"The buyer is in {name}, so this is an inter-state supply (IGST)." if interstate
                    else f"The buyer is in {name}, the same state as the company, so CGST + SGST apply."}
        return {"interstate": interstate, "place_of_supply": gst.place_of_supply(buyer_state)}

    items = body.get("items", UNDEFINED)
    items = items if js_truthy(items) else []
    interstate = None
    if js_truthy(supply_type):
        interstate = supply_type == "inter"
    elif any(_safe_number(js_get(i, "igst")) > 0 for i in items):
        interstate = True
    elif any(_has_value(js_get(i, "tax_percent")) for i in items):
        interstate = False
    return {"interstate": interstate,
            "place_of_supply": gst.place_of_supply(company_state) if interstate is False else None}


def _totals(normalized: list) -> dict:
    return {k: sum_money(n[k] for n in normalized)
            for k in ("taxable_amount", "cgst", "sgst", "igst", "total_amount")}


def _prepare(body: dict) -> dict:
    errors = _validate_payload(body)
    if errors:
        return {"status": 400, "message": ", ".join(errors)}
    supply = _resolve_supply(body)
    if "error" in supply:
        return {"status": 400, "message": supply["error"]}
    normalized = [_normalize_item(item, supply["interstate"]) for item in body["items"]]
    tax_errors = _tax_errors(body["items"], normalized)
    if tax_errors:
        return {"status": 400, "message": ", ".join(tax_errors)}
    return {"supply": supply, "normalized": normalized, "totals": _totals(normalized)}


def _date_only(v: Any) -> str:
    import datetime as dt
    if isinstance(v, dt.datetime):
        return js_date(v)[:10]  # Date#toISOString (UTC)
    if isinstance(v, dt.date):
        return v.isoformat()
    return _slice10(v if js_truthy(v) else "")


def _same_text(a: Any, b: Any) -> bool:
    return js_trim(js_string(a if js_truthy(a) else "")) == js_trim(js_string(b if js_truthy(b) else ""))


def _changes_content(invoice, items, body: dict, prepared: dict) -> bool:
    for key in ("customer_name", "gst_number", "address", "phone"):
        if not _same_text(invoice[key], body.get(key, UNDEFINED)):
            return True
    for key, value in _transport(body)[0].items():
        if not _same_text(invoice.get(key), value):
            return True
    if _date_only(invoice["invoice_date"]) != _date_only(body.get("invoice_date", UNDEFINED)):
        return True
    cid = body.get("customer_id", UNDEFINED)
    if _has_value(cid) and js_number(cid) != js_number(invoice["customer_id"]):
        return True
    for key in ("taxable_amount", "cgst", "sgst", "igst", "total_amount"):
        if to_paise(invoice[key]) != to_paise(prepared["totals"][key]):
            return True
    if len(items) != len(body["items"]):
        return True
    for i, stored in enumerate(items):
        n = prepared["normalized"][i]
        if (not _same_text(stored["product_description"], js_get(body["items"][i], "product_description"))
                or js_number(stored["quantity"]) != n["quantity"]
                or to_paise(stored["rate"]) != to_paise(n["rate"])
                or to_paise(stored["total_amount"]) != to_paise(n["total_amount"])):
            return True
        for key in ("hsn_code", "unit"):  # printed on the invoice; not sent = unchanged
            sent = js_get(body["items"][i], key)
            if sent is not UNDEFINED and not _same_text(stored[key], sent):
                return True
    return False


def _body_dict(request: Request) -> dict:
    """req.body for code that reads its fields (a TypeError when there is none)."""
    body = request.state.body
    if body is UNDEFINED or body is None:
        raise TypeError("Cannot read properties of undefined (reading 'customer_name')")
    return dict(body) if isinstance(body, dict) else {}


def _body_field(request: Request, key: str) -> Any:
    """`req.body ? req.body[key] : undefined`."""
    return js_get(request.state.body, key)


def _fail(message: str, label: str):
    log.exception(label)
    return error_response(500, message)


def _zoho_items(body_items: list, normalized: list) -> list:
    return [{**n, "product_description": js_trim(js_string(js_get(item, "product_description")))}
            for item, n in zip(body_items, normalized)]


def _zoho_failed(err: Exception):
    text = str(err).rstrip()
    return error_response(502, f"{text}{'' if text.endswith(('.', '!', '?')) else '.'} Nothing was changed in the ERP.")


def _zoho_paid(invoice_id: Any) -> None:
    """After a change to Paid: record the payment in Zoho (never raises)."""
    if zoho.enabled():
        inv = _read(_get_by_id, invoice_id)
        if inv and inv["payment_status"] == "Paid":
            zoho_sync.record_paid(inv, date=today_local())


# ── Routes ─────────────────────────────────────────────────────────────────────
@router.get("")
def get_all_invoices(user: CurrentUser = Depends(accountant)):
    try:
        invoices = _read(lambda c: execute(c, "SELECT * FROM invoices ORDER BY invoice_date DESC, id DESC"))
        return api_response({"success": True, "invoices": invoices})
    except Exception:
        return _fail("Unable to fetch invoices", "Invoices fetch error")


@router.get("/zoho-void-failures")
def list_zoho_void_failures(_: CurrentUser = Depends(require_admin)):
    """Audit M8: invoices Zoho issued that the ERP could not store and could not void."""
    try:
        with connection() as conn:
            rows = execute(conn, "SELECT * FROM zoho_void_failures WHERE resolved_at IS NULL ORDER BY created_at ASC")
        return api_response({"success": True, "data": rows})
    except Exception:
        return _fail("Unable to list Zoho void failures", "Zoho void failures list error")


@router.post("/zoho-void-failures/retry")
def retry_zoho_void_failures(_: CurrentUser = Depends(require_admin)):
    try:
        if not zoho.enabled():
            return error_response(400, "Zoho Invoice is not connected.")
        with connection() as conn:
            rows = execute(conn, "SELECT zoho_invoice_id FROM zoho_void_failures WHERE resolved_at IS NULL")
        voided, failed = 0, 0
        for row in rows:
            try:
                zoho.void_invoice(row["zoho_invoice_id"])
            except zoho.ZohoError as err:
                failed += 1
                with transaction() as conn:
                    execute(conn, "UPDATE zoho_void_failures SET last_error = ?, attempts = attempts + 1 "
                                  "WHERE zoho_invoice_id = ?", [str(err)[:500], row["zoho_invoice_id"]])
                continue
            voided += 1
            with transaction() as conn:
                execute(conn, "UPDATE zoho_void_failures SET resolved_at = CURRENT_TIMESTAMP, "
                              "attempts = attempts + 1 WHERE zoho_invoice_id = ?", [row["zoho_invoice_id"]])
        return api_response({"success": True, "voided": voided, "failed": failed,
                             "message": f"{voided} voided in Zoho Invoice, {failed} still failing"})
    except Exception:
        return _fail("Unable to retry Zoho voids", "Zoho void retry error")


@router.get("/{invoice_id}")
def get_invoice_by_id(invoice_id: str, user: CurrentUser = Depends(accountant)):
    try:
        invoice = _read(_get_by_id, invoice_id)
        if not invoice:
            return error_response(404, "Invoice not found")
        items = _read(_items_of, invoice["id"])
        return api_response({"success": True, "invoice": invoice, "items": items})
    except Exception:
        return _fail("Unable to fetch invoice", "Invoice fetch error")


@router.get("/{invoice_id}/preview")
def get_invoice_preview(invoice_id: str, user: CurrentUser = Depends(accountant)):
    try:
        invoice = _read(_get_by_id, invoice_id)
        if not invoice:
            return error_response(404, "Invoice not found")
        items = _read(_items_of, invoice["id"])
        return api_response({"success": True, "invoice": invoice, "items": items, "preview": True})
    except Exception:
        return _fail("Unable to preview invoice", "Invoice preview error")


@router.post("")
def create_invoice(request: Request, user: CurrentUser = Depends(accountant)):
    try:
        body = _body_dict(request)
        prepared = _prepare(body)
        if "status" in prepared:
            return error_response(prepared["status"], prepared["message"])
        supply, normalized, totals = prepared["supply"], prepared["normalized"], prepared["totals"]

        data = {
            "customer_id": body.get("customer_id", UNDEFINED),
            "customer_name": body["customer_name"], "gst_number": body["gst_number"],
            "address": body["address"], "phone": _optional_phone(body),
            "invoice_date": _slice10(body["invoice_date"]),
            **totals,
            "payment_status": body["payment_status"],
            "place_of_supply": supply["place_of_supply"],
            **_transport(body)[0],
        }
        # Zoho Invoice issues it (and numbers it) before anything is stored.
        issued_in_zoho = {}
        if body["payment_status"] != "Draft" and zoho.enabled():
            try:
                issued_in_zoho = zoho_sync.issue(data, _zoho_items(body["items"], normalized))
            except zoho.ZohoError as err:
                return _zoho_failed(err)

        # Invoice and items in one transaction; a Draft gets a temporary number,
        # an issued invoice the next number in sequence (or Zoho's number).
        try:
            with transaction() as conn:
                if issued_in_zoho:
                    number = issued_in_zoho["invoice_number"]
                else:
                    number = _draft_number() if body["payment_status"] == "Draft" else next_invoice_number(conn)
                invoice_id = create_invoice_row(conn, {"invoice_number": number, **data, **issued_in_zoho})
                _write_items(conn, invoice_id, body["items"], normalized)
        except Exception:
            if issued_in_zoho:
                zoho.void_quietly(issued_in_zoho["zoho_invoice_id"])
            raise

        if issued_in_zoho and body["payment_status"] == "Paid":
            _zoho_paid(invoice_id)
        created = _read(_get_by_id, invoice_id)
        return api_response(_with({"success": True}, invoice=created) | {"invoice_number": number}, 201)
    except Exception:
        return _fail("Unable to create invoice", "Invoice create error")


@router.put("/{invoice_id}")
def update_invoice(invoice_id: str, request: Request, user: CurrentUser = Depends(accountant)):
    try:
        invoice = _read(_get_by_id, invoice_id)
        if not invoice:
            return error_response(404, "Invoice not found")
        if _is_cancelled(invoice):
            return _conflict("This invoice is cancelled and can no longer be changed.", invoice)

        body = _body_dict(request)
        prepared = _prepare(body)
        if "status" in prepared:
            return error_response(prepared["status"], prepared["message"])

        if not _is_draft(invoice):
            # Issued: only the payment status may change.
            items = _read(_items_of, invoice["id"])
            if _changes_content(invoice, items, body, prepared):
                return _conflict("Issued invoices cannot be edited. Cancel this invoice and issue a new one "
                                 "instead; only the payment status can be changed.", invoice)
            if body["payment_status"] == "Draft":
                return _conflict("An issued invoice cannot be turned back into a draft.", invoice)
            blocked = _unpay_conflict(invoice, body["payment_status"])
            if blocked:
                return blocked
            if body["payment_status"] != invoice["payment_status"]:
                with transaction() as conn:
                    changed = execute(conn, "UPDATE invoices SET payment_status = ?, updated_at = CURRENT_TIMESTAMP "
                                            "WHERE id = ? AND payment_status = ?",
                                      [body["payment_status"], invoice["id"],
                                       invoice["payment_status"]])["affectedRows"]
                if changed != 1:
                    return _conflict("This invoice was changed by someone else just now. Refresh and try again.",
                                     _read(_get_by_id, invoice["id"]))
                if body["payment_status"] == "Paid":
                    _zoho_paid(invoice["id"])
            return api_response({"success": True, "message": "Invoice updated"})

        # Draft: full edit; a non-Draft status issues it with the real number.
        supply, normalized, totals = prepared["supply"], prepared["normalized"], prepared["totals"]
        data = {
            "customer_id": body.get("customer_id", UNDEFINED),
            "customer_name": body["customer_name"], "gst_number": body["gst_number"],
            "address": body["address"], "phone": _optional_phone(body),
            "invoice_date": _slice10(body["invoice_date"]),
            **totals,
            "payment_status": body["payment_status"],
            "place_of_supply": supply["place_of_supply"],
            **{k: v for k, v in _transport(body)[0].items() if v or k in invoice},
        }
        issued_in_zoho = {}
        if body["payment_status"] != "Draft" and zoho.enabled():
            try:
                issued_in_zoho = zoho_sync.issue(data, _zoho_items(body["items"], normalized))
            except zoho.ZohoError as err:
                return _zoho_failed(err)
        issued_number = None
        try:
            with transaction() as conn:
                # Claims the draft: a second request waits here, then finds it issued.
                stale = execute(conn, "UPDATE invoices SET payment_status = ?, updated_at = CURRENT_TIMESTAMP "
                                      "WHERE id = ? AND payment_status = 'Draft'",
                                [body["payment_status"], invoice["id"]])["affectedRows"] != 1
                if not stale:
                    _update_invoice_row(conn, invoice["id"], data)
                    _write_items(conn, invoice["id"], body["items"], normalized)
                    if issued_in_zoho:
                        issued_number = issued_in_zoho["invoice_number"]
                        execute(conn, "UPDATE invoices SET invoice_number = ?, zoho_invoice_id = ?, "
                                      "zoho_contact_id = ?, zoho_status = ? WHERE id = ?",
                                [issued_number, issued_in_zoho["zoho_invoice_id"], issued_in_zoho["zoho_contact_id"],
                                 issued_in_zoho["zoho_status"], invoice["id"]])
                    elif body["payment_status"] != "Draft":
                        issued_number = next_invoice_number(conn)
                        execute(conn, "UPDATE invoices SET invoice_number = ? WHERE id = ?",
                                [issued_number, invoice["id"]])
        except Exception:
            if issued_in_zoho:
                zoho.void_quietly(issued_in_zoho["zoho_invoice_id"])
            raise
        if stale:
            if issued_in_zoho:
                zoho.void_quietly(issued_in_zoho["zoho_invoice_id"])
            return _conflict("This invoice was issued by someone else just now. Refresh and try again.")
        if issued_in_zoho and body["payment_status"] == "Paid":
            _zoho_paid(invoice["id"])

        return api_response({
            "success": True,
            "message": f"Invoice issued as {issued_number}" if issued_number else "Invoice updated",
            "invoice_number": issued_number or invoice["invoice_number"],
        })
    except Exception:
        return _fail("Unable to update invoice", "Invoice update error")


@router.patch("/{invoice_id}/status")
def update_invoice_status(invoice_id: str, request: Request, user: CurrentUser = Depends(accountant)):
    try:
        target = _body_field(request, "payment_status")
        if not (isinstance(target, str) and target in ISSUED):
            return error_response(400, f"Payment status must be one of: {', '.join(ISSUED)}. "
                                       "Use Cancel to cancel an invoice.")
        invoice = _read(_get_by_id, invoice_id)
        if not invoice:
            return error_response(404, "Invoice not found")
        if _is_cancelled(invoice):
            return _conflict("This invoice is cancelled and can no longer be changed.", invoice)
        blocked = _unpay_conflict(invoice, target)
        if blocked:
            return blocked

        issued_in_zoho = {}
        if _is_draft(invoice) and zoho.enabled():
            try:
                issued_in_zoho = zoho_sync.issue(dict(invoice), _read(_items_of, invoice["id"]))
            except zoho.ZohoError as err:
                return _zoho_failed(err)
        issued_number = None
        try:
            with transaction() as conn:
                if issued_in_zoho:
                    issued_number = issued_in_zoho["invoice_number"]
                    r = execute(conn, "UPDATE invoices SET payment_status = ?, invoice_number = ?, zoho_invoice_id = ?, "
                                      "zoho_contact_id = ?, zoho_status = ?, updated_at = CURRENT_TIMESTAMP "
                                      "WHERE id = ? AND payment_status = 'Draft'",
                                [target, issued_number, issued_in_zoho["zoho_invoice_id"],
                                 issued_in_zoho["zoho_contact_id"], issued_in_zoho["zoho_status"], invoice["id"]])
                elif _is_draft(invoice):
                    issued_number = next_invoice_number(conn)
                    r = execute(conn, "UPDATE invoices SET payment_status = ?, invoice_number = ?, updated_at = "
                                      "CURRENT_TIMESTAMP WHERE id = ? AND payment_status = 'Draft'",
                                [target, issued_number, invoice["id"]])
                else:
                    r = execute(conn, "UPDATE invoices SET payment_status = ?, updated_at = CURRENT_TIMESTAMP "
                                      "WHERE id = ? AND payment_status = ?",
                                [target, invoice["id"], invoice["payment_status"]])
                # Someone else changed it first: roll back (a draft's number is released too).
                if r["affectedRows"] != 1:
                    raise _Stale()
        except _Stale:
            if issued_in_zoho:
                zoho.void_quietly(issued_in_zoho["zoho_invoice_id"])
            return _conflict("This invoice was changed by someone else just now. Refresh and try again.",
                             _read(_get_by_id, invoice["id"]))
        except Exception:
            if issued_in_zoho:
                zoho.void_quietly(issued_in_zoho["zoho_invoice_id"])
            raise
        if target == "Paid":
            _zoho_paid(invoice["id"])
        updated = _read(_get_by_id, invoice["id"])
        return api_response(_with({
            "success": True,
            "message": f"Invoice issued as {issued_number}" if issued_number else "Payment status updated",
        }, invoice=updated))
    except Exception:
        return _fail("Unable to update invoice status", "Invoice status error")


@router.post("/{invoice_id}/cancel")
def cancel_invoice(invoice_id: str, request: Request, user: CurrentUser = Depends(accountant)):
    try:
        reason, error = clean_text(_body_field(request, "reason"), field="Reason", max=500, required=True)
        if error:
            return error_response(400, error)

        invoice = _read(_get_by_id, invoice_id)
        if not invoice:
            return error_response(404, "Invoice not found")
        if _is_cancelled(invoice):
            return api_response({"success": True, "message": "Invoice was already cancelled", "invoice": invoice,
                                 "alreadyCancelled": True})
        if _is_draft(invoice):
            return _conflict("Drafts are not issued, so they are deleted rather than cancelled.", invoice)

        order = _read(_order_of, invoice["id"])
        if order and order["status"] in ORDER_DELIVERED:
            return _conflict(f"This invoice belongs to order {js_string(order['order_ref'])}, which is "
                             f"{js_string(order['status'])}. The goods have been supplied, so the invoice "
                             "cannot be cancelled.", invoice)
        if order and order["status"] not in ORDER_CLOSED:
            return _conflict(f"This invoice belongs to order {js_string(order['order_ref'])}, which is "
                             f"{js_string(order['status'])}. Reject or cancel the order instead; that cancels "
                             "its invoice.", invoice)

        # Void in Zoho first: if Zoho refuses, the ERP invoice stays as it is.
        voided = False
        if zoho.enabled() and invoice.get("zoho_invoice_id"):
            try:
                zoho_sync.void(invoice)
                voided = True
            except zoho.ZohoError as err:
                return _zoho_failed(err)
        with transaction() as conn:
            changed = cancel_invoice_row(conn, invoice["id"], reason)
            if voided:
                execute(conn, "UPDATE invoices SET zoho_status = 'void' WHERE id = ?", [invoice["id"]])
        if changed != 1:
            return _conflict("This invoice was changed by someone else just now. Refresh and try again.",
                             _read(_get_by_id, invoice["id"]))
        return api_response(_with({"success": True,
                                   "message": f"Invoice {js_string(invoice['invoice_number'])} cancelled"},
                                  invoice=_read(_get_by_id, invoice["id"])))
    except Exception:
        return _fail("Unable to cancel invoice", "Invoice cancel error")


@router.delete("/{invoice_id}")
def delete_invoice(invoice_id: str, user: CurrentUser = Depends(require_admin)):
    try:
        invoice = _read(_get_by_id, invoice_id)
        if not invoice:
            return error_response(404, "Invoice not found")
        if not _is_draft(invoice):
            return _conflict("Only draft invoices can be deleted. Issued invoices keep their number; cancel the "
                             "invoice instead.", invoice)
        linked = True if js_truthy(invoice["booking_id"]) else bool(_read(_order_of, invoice["id"]))
        if linked:
            return _conflict("This invoice is linked to an order and cannot be deleted.", invoice)

        try:
            with transaction() as conn:
                execute(conn, "DELETE FROM invoice_items WHERE invoice_id = ?", [invoice["id"]])
                r = execute(conn, "DELETE FROM invoices WHERE id = ? AND payment_status = 'Draft'", [invoice["id"]])
                if r["affectedRows"] != 1:
                    raise _Stale()
        except _Stale:
            return _conflict("This invoice was issued by someone else just now. Refresh and try again.")
        return api_response({"success": True, "message": "Invoice deleted"})
    except Exception:
        return _fail("Unable to delete invoice", "Invoice delete error")


@router.get("/{invoice_id}/pdf")
def download_invoice_pdf(invoice_id: str, user: CurrentUser = Depends(accountant)):
    """downloadInvoicePdf(): the linked order's payment details are shown when there is one."""
    try:
        invoice = pdf_data.invoice_by_id(invoice_id)
        if not invoice:
            return error_response(404, "Invoice not found")
        if zoho.enabled() and invoice.get("zoho_invoice_id"):
            try:
                body = zoho.invoice_pdf(invoice["zoho_invoice_id"])
                return pdf_data.pdf_attachment(body, f"{js_string(invoice.get('invoice_number'))}.pdf")
            except zoho.ZohoError as err:
                log.warning("Zoho PDF of invoice %s unavailable (%s); drawing it here", invoice["id"], err)
        items = pdf_data.invoice_items(invoice["id"])
        invoice_data = invoice
        try:
            linked = pdf_data.booking_by_invoice_id(invoice["id"])
            if linked:
                invoice_data = {
                    **invoice,
                    # A cancelled invoice stays "Cancelled" on the PDF whatever the order says.
                    "payment_status": "Cancelled" if invoice.get("payment_status") == "Cancelled"
                    else (linked.get("payment_status") if js_truthy(linked.get("payment_status"))
                          else invoice.get("payment_status")),
                    "payment_method": linked.get("payment_method") if js_truthy(linked.get("payment_method"))
                    else invoice.get("payment_method"),
                    "payment_reference": linked.get("payment_reference")
                    if js_truthy(linked.get("payment_reference")) else "",
                    "payment_amount": linked.get("payment_amount") if js_truthy(linked.get("payment_amount"))
                    else invoice.get("total_amount"),
                    "order_ref": linked.get("order_ref"),
                    "product_type": linked.get("product_type"),
                }
        except Exception:  # noqa: BLE001 — ignored, as in Express
            log.warning("Linked order lookup failed for invoice PDF", exc_info=True)
        body = generate_invoice_pdf(invoice_data, items, pdf_data.settings_rows())
        return pdf_data.pdf_attachment(body, f"{js_string(invoice.get('invoice_number'))}.pdf")
    except Exception as err:  # noqa: BLE001
        log.exception("Invoice PDF error")
        if "Invoice reconciliation failed" in str(err):
            return error_response(400, str(err))
        return error_response(500, "Unable to generate invoice PDF")


@router.post("/{invoice_id}/zoho-sync")
def zoho_sync_invoice(invoice_id: str, user: CurrentUser = Depends(accountant)):
    """Retries a payment or void that could not be sent to Zoho Invoice (Phase 6)."""
    try:
        if not zoho.enabled():
            return error_response(400, "Zoho Invoice is not connected.")
        invoice = _read(_get_by_id, invoice_id)
        if not invoice:
            return error_response(404, "Invoice not found")
        if not invoice.get("zoho_invoice_id"):
            return error_response(400, "This invoice was not issued in Zoho Invoice.")
        try:
            status = zoho_sync.retry(invoice)
        except zoho.ZohoError as err:
            return error_response(502, str(err))
        return api_response({"success": True, "message": f"Zoho Invoice is up to date ({status}).",
                             "zoho_status": status})
    except Exception:
        return _fail("Unable to sync the invoice with Zoho Invoice", "Zoho sync error")
