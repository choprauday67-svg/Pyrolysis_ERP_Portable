"""/api/bookings — orders. Port of backend/routes/bookingRoutes.js,
controllers/bookingController.js and models/bookingModel.js (Phase 3 / C5).

  POST  /api/bookings                     Buyer       201 create (priced on the server)
  GET   /api/bookings/all                 Accountant  every order
  GET   /api/bookings/my                  Buyer       own orders
  POST  /api/bookings/:id/payment         Buyer       submit payment details
  POST  /api/bookings/:id/verify-payment  Accountant
  POST  /api/bookings/:id/reject-payment  Accountant
  GET   /api/bookings/:id/events          Accountant  order history
  POST  /api/bookings/:id/accept          Admin       accept + issue the GST invoice
  POST  /api/bookings/:id/reject          Admin
  POST  /api/bookings/:id/refund          Admin       record the refund of a refund-due order (audit M3)
  PATCH /api/bookings/:id/status          Admin       Processing / Shipped / Completed / Cancelled
  GET   /api/bookings/:id                 signed in   own order, or Admin/Accountant
  GET   /api/bookings/:id/invoice         signed in   the order's invoice PDF: own order, or Admin/Accountant
(Admin passes every role check.)

Order rules (unchanged):
  Pending Payment  --buyer submits payment-->  Pending Approval (payment Pending Verification)
  Pending Approval --verify payment-->         payment Paid
  Pending Approval --reject payment-->         Pending Payment (payment Failed; buyer resubmits)
  Pending Approval + Paid --accept-->          Accepted, GST invoice issued
  Accepted --process--> Processing
  Accepted/Processing --ship (paid, invoiced, in stock)--> Shipped (stock deducted once)
  Shipped --complete--> Completed
  before Shipped --reject / cancel--> Rejected / Cancelled; a Paid order gets
      refund_due = 1 and its invoice is cancelled
  refund_due = 1 --record refund (Admin, UTR/reference)--> refund_due = 0, refunded_at set
Every change is a compare-and-set on (status, payment_status) inside a
transaction that also writes booking_events; a lost race is a 409. Shipping
takes the 'stock' advisory lock (shared with Node), checks stock, marks the
order shipped once and records the sale in the same transaction. Accepting
numbers the invoice under the 'invoice_number' lock; the invoice, its line,
the order link and the history row commit together or not at all.
Transaction boundaries are the same as Express.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, Request

from .. import gst, payment_details, zoho, zoho_sync
from ..auth import CurrentUser, get_current_user, require_admin, require_roles
from ..dates import today_local
from ..db import advisory_lock, connection, transaction
from ..intl import inr_amount, to_locale_string_en_in
from ..pdf import data as pdf_data
from ..pdf.invoice import generate_invoice_pdf
from ..invoice_numbering import next_invoice_number
from ..jsonutil import (UNDEFINED, api_response, error_response, js_get, js_number, js_parse_float, js_string,
                        js_trim, js_truthy, node_rows)
from ..money import gst_breakdown, round2
from ..sqlcompat import execute
from ..stock import current_stock
from ..validation import LIMITS, check_date, clean_text, is_valid_payment_reference
from .invoices import cancel_invoice_row, create_invoice_row, create_item_row, get_invoice

log = logging.getLogger("pyrolysis.bookings")
router = APIRouter(prefix="/api/bookings")
buyer = require_roles("Buyer")
accountant = require_roles("Accountant")

GST_RATE_PERCENT = 18
# HSN codes the plant bills under (owner, 2026-12-18); the invoice form uses the same (web invoices.tsx).
HSN = {"Oil": "27101990", "Pyrolysis Oil": "27101990", "Carbon Black": "28030010", "Steel": "72044900",
       "Steel Wire": "72044900"}
UNITS = {"Oil": "Litre", "Pyrolysis Oil": "Litre", "Carbon Black": "kg", "Steel": "kg", "Steel Wire": "kg"}
BEFORE_SHIPPING = ["Pending Payment", "Pending Approval", "Accepted", "Processing"]
FINISHED = ["Completed", "Rejected", "Cancelled"]
VALID_STATUSES = ["Pending Payment", "Pending Approval", "Accepted", "Processing", "Shipped", "Completed",
                  "Rejected", "Cancelled"]
STATUS_RULES = {
    "Processing": ["Accepted"],
    "Shipped": ["Accepted", "Processing"],
    "Completed": ["Shipped"],
    "Cancelled": BEFORE_SHIPPING,
}
USE_ACTION = {
    "Accepted": 'Use "Accept" to accept a paid order; it also issues the GST invoice.',
    "Rejected": 'Use "Reject" to reject an order.',
    "Pending Payment": "An order cannot be moved back to Pending Payment.",
    "Pending Approval": "An order moves to Pending Approval when the buyer submits payment.",
}
STALE_MESSAGE = "This order was changed by someone else just now. Refresh and try again."
NOW = object()  # Booking.NOW: writes CURRENT_TIMESTAMP
TRANSITION_COLUMNS = ["status", "payment_status", "payment_method", "payment_reference", "payment_amount",
                      "payment_date", "payment_verified_at", "payment_verified_by", "rejection_reason", "refund_due"]


class OrderConflict(Exception):
    pass


class AlreadyInvoiced(Exception):
    pass


# ── Model (bookingModel.js) ────────────────────────────────────────────────────
_SELECT = """
            SELECT
                b.*,
                COALESCE(b.order_ref, '#BK-' || substr('0000' || b.id, -4, 4)) AS order_ref,
                u.name AS customer_name,
                u.email AS customer_email,
                u.email AS buyer_email,
                i.invoice_number AS generated_invoice_number,"""


def get_booking(conn, booking_id: Any):
    """Booking.getById(): the row or None (null)."""
    rows = execute(conn, _SELECT + """
                i.payment_status AS invoice_payment_status
            FROM bookings b
            LEFT JOIN users u ON b.user_id = u.id
            LEFT JOIN invoices i ON b.invoice_id = i.id
            WHERE b.id = ?
        """, [booking_id])
    return rows[0] if rows else None


def _get_by_user(conn, user_id: Any):
    return execute(conn, _SELECT + """
                i.id AS linked_invoice_id
            FROM bookings b
            LEFT JOIN users u ON b.user_id = u.id
            LEFT JOIN invoices i ON b.invoice_id = i.id
            WHERE b.user_id = ?
            ORDER BY b.created_at DESC, b.id DESC
        """, [user_id])


def _get_all(conn):
    return execute(conn, _SELECT + """
                i.id AS linked_invoice_id,
                v.name AS verifier_name
            FROM bookings b
            LEFT JOIN users u ON b.user_id = u.id
            LEFT JOIN invoices i ON b.invoice_id = i.id
            LEFT JOIN users v ON b.payment_verified_by = v.id
            ORDER BY b.created_at DESC, b.id DESC
        """)


def _create(conn, data: dict) -> Any:
    """Booking.create(): insert, then set order_ref (same transaction)."""
    def d(key, default):
        v = data.get(key, UNDEFINED)
        return default if v is UNDEFINED else v  # destructuring defaults apply to undefined only
    grand_total = d("grand_total", 0)
    payment_amount = d("payment_amount", 0)
    insert_id = execute(conn, """INSERT INTO bookings (
                user_id, product_type, quantity, unit_price, taxable_amount, tax_amount, grand_total,
                payment_status, payment_method, payment_reference, payment_amount,
                status, delivery_address, notes,
                billing_name, billing_gstin, billing_address, billing_state, billing_state_code
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""", [
        d("user_id", UNDEFINED), d("product_type", UNDEFINED), d("quantity", UNDEFINED), d("unit_price", 0),
        d("taxable_amount", 0), d("tax_amount", 0), grand_total,
        d("payment_status", "Pending"), d("payment_method", "Bank Transfer / NEFT"), d("payment_reference", None),
        payment_amount if js_truthy(payment_amount) else grand_total,
        d("status", "Pending Payment"), d("delivery_address", None), d("notes", None),
        d("billing_name", None), d("billing_gstin", None), d("billing_address", None), d("billing_state", None),
        d("billing_state_code", None),
    ])["insertId"]
    execute(conn, "UPDATE bookings SET order_ref = ? WHERE id = ?", [_order_ref(insert_id), insert_id])
    return insert_id


def _order_ref(booking_id: Any) -> str:
    return "#BK-" + js_string(booking_id).rjust(4, "0")


def _transition(conn, booking_id: Any, expected: dict, changes: dict) -> int:
    parts, values = [], []
    for col, val in changes.items():
        if col not in TRANSITION_COLUMNS:
            raise ValueError(f"transition: column {col} not allowed")
        if val is NOW:
            parts.append(f"{col} = CURRENT_TIMESTAMP")
        else:
            parts.append(f"{col} = ?")
            values.append(val)
    values += [booking_id, expected["status"], expected["payment_status"]]
    return execute(conn, f"""UPDATE bookings SET {', '.join(parts)}, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = ? AND payment_status = ?""", values)["affectedRows"]


def _or_none(v: Any) -> Any:
    return v if js_truthy(v) else None


def _log_event(conn, booking_id, action, *, from_status=None, to_status=None, from_payment_status=None,
               to_payment_status=None, actor_id=None, note=None) -> None:
    execute(conn, """INSERT INTO booking_events
                (booking_id, action, from_status, to_status, from_payment_status, to_payment_status, actor_id, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            [booking_id, action, _or_none(from_status), _or_none(to_status), _or_none(from_payment_status),
             _or_none(to_payment_status), _or_none(actor_id), _or_none(note)])


def _link_invoice(conn, booking_id, invoice_id, invoice_number) -> int:
    return execute(conn, """
            UPDATE bookings
            SET invoice_id = ?,
                invoice_number = ?,
                status = 'Accepted',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND invoice_id IS NULL AND payment_status = 'Paid'
              AND status IN ('Pending Approval', 'Pending Payment')
        """, [invoice_id, invoice_number, booking_id])["affectedRows"]


def _mark_shipped(conn, booking_id, reason) -> int:
    return execute(conn, """
            UPDATE bookings
            SET status = 'Shipped',
                stock_deducted = 1,
                shipped_at = CURRENT_TIMESTAMP,
                rejection_reason = COALESCE(?, rejection_reason),
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND COALESCE(stock_deducted, 0) = 0
              AND status IN ('Accepted', 'Processing') AND payment_status = 'Paid' AND invoice_id IS NOT NULL
        """, [_or_none(reason), booking_id])["affectedRows"]


def _payment_methods() -> list[str]:
    """Methods a buyer may submit now (UPI, Cash; bank transfer once bank details exist)."""
    keys = [k for ks in payment_details.FIELDS.values() for k in ks]
    with connection() as conn:
        rows = execute(conn, "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ("
                       + ", ".join("?" for _ in keys) + ")", keys)
    return payment_details.payment_methods(payment_details.from_settings(
        {r["setting_key"]: r["setting_value"] for r in rows}))


def _read(fn, *args):
    with connection() as conn:
        return fn(conn, *args)


# ── Controller helpers ─────────────────────────────────────────────────────────
def _conflict(message: str, booking=None):
    payload: dict = {"success": False, "message": message}
    if booking:
        payload["status"] = booking["status"]
        payload["payment_status"] = booking["payment_status"]
    return api_response(payload, 409)


def _safe_number(v: Any) -> float:
    import math
    n = js_number(v)
    return n if math.isfinite(n) else 0.0


def _apply_transition(conn, booking, changes: dict, action: str, actor_id, note=None) -> None:
    changed = _transition(conn, booking["id"],
                          {"status": booking["status"], "payment_status": booking["payment_status"]}, changes)
    if changed != 1:
        raise OrderConflict(STALE_MESSAGE)
    _log_event(conn, booking["id"], action,
               from_status=booking["status"],
               to_status=changes.get("status") or booking["status"],
               from_payment_status=booking["payment_status"],
               to_payment_status=changes.get("payment_status") or booking["payment_status"],
               actor_id=actor_id, note=note)


def _close_before_shipping(booking, new_status: str, reason: str, actor_id) -> None:
    with transaction() as conn:
        is_paid = booking["payment_status"] == "Paid"
        _apply_transition(conn, booking, {"status": new_status, "rejection_reason": reason,
                                          "refund_due": 1 if is_paid else 0},
                          "reject" if new_status == "Rejected" else "cancel", actor_id, reason)
        if js_truthy(booking["invoice_id"]):
            ref = booking["order_ref"] if js_truthy(booking["order_ref"]) else booking["id"]
            cancel_invoice_row(conn, booking["invoice_id"],
                               f"Order {js_string(ref)} {new_status.lower()}: {reason}")
    if js_truthy(booking["invoice_id"]) and zoho.enabled():
        zoho_sync.void_after_cancel(booking["invoice_id"])  # never raises; void_pending on failure


def _company_state_code() -> str:
    with connection() as conn:
        rows = execute(conn, "SELECT setting_key, setting_value FROM settings")
    m: dict = {}
    for r in rows:
        m[js_string(r["setting_key"])] = r["setting_value"]
    return gst.company_state_code(m)


def _read_billing(body: Any, company_code: str) -> dict:
    name, err = clean_text(js_get(body, "billing_name"), field="Billing name", max=LIMITS["name"])
    if err:
        return {"error": err}
    address, err = clean_text(js_get(body, "billing_address"), field="Billing address", max=LIMITS["address"])
    if err:
        return {"error": err}

    gstin = gst.normalize_gstin(js_get(body, "billing_gstin"))
    if gstin and not gst.is_valid_gstin(gstin):
        return {"error": "GSTIN must be 15 characters, e.g. 23ABCDE1234F1Z5"}

    state_code = None
    sc = js_get(body, "billing_state_code")
    if sc is not UNDEFINED and sc is not None and sc != "":
        state_code = gst.resolve_state_code(sc)
        if not state_code:
            return {"error": "Unknown billing state code"}
    elif js_truthy(js_get(body, "billing_state")):
        state_code = gst.resolve_state_code(js_get(body, "billing_state"))
        if not state_code:
            return {"error": "Unknown billing state"}
    if gstin:
        from_gstin = gstin[:2]
        if state_code and state_code != from_gstin:
            return {"error": f"GSTIN {gstin} belongs to {js_string(gst.state_name(from_gstin))}, "
                             f"not {js_string(gst.state_name(state_code))}"}
        state_code = from_gstin

    return {
        "value": {
            "billing_name": name or None,
            "billing_gstin": gstin or None,
            "billing_address": address or None,
            "billing_state": gst.state_name(state_code) if state_code else None,
            "billing_state_code": state_code or None,
        },
        "interstate": bool(state_code and state_code != company_code),
    }


def _body(request: Request) -> Any:
    """req.body for code that destructures it (TypeError when there is none)."""
    body = request.state.body
    if body is UNDEFINED or body is None:
        raise TypeError("Cannot destructure property of 'req.body' as it is undefined.")
    return body


def _handle(booking_id: str, fallback: str, label: str, fn):
    """handle(): OrderConflict → 409 with the order as it is now; anything else → 500."""
    try:
        return fn()
    except OrderConflict as exc:
        try:
            current = _read(get_booking, booking_id)
        except Exception:
            current = None
        return _conflict(str(exc), current)
    except Exception:
        log.exception("%s error", label)
        return error_response(500, fallback)


# ── Routes ─────────────────────────────────────────────────────────────────────
@router.post("")
def create_booking(request: Request, user: CurrentUser = Depends(buyer)):
    try:
        body = _body(request)
        product_type = js_get(body, "product_type")
        quantity = js_get(body, "quantity")
        payment_method = js_get(body, "payment_method")
        payment_reference = js_get(body, "payment_reference")
        delivery_address = js_get(body, "delivery_address")
        notes = js_get(body, "notes")

        import math
        num_qty = js_parse_float(quantity)
        if not js_truthy(num_qty) or num_qty <= 0 or not math.isfinite(num_qty):
            return error_response(400, "Invalid quantity for booking")

        _, address_err = clean_text(delivery_address, field="Delivery address", max=LIMITS["address"])
        _, notes_err = clean_text(notes, field="Notes", max=LIMITS["notes"])
        _, method_err = clean_text(payment_method, field="Payment method", max=LIMITS["paymentMethod"])
        text_error = address_err or notes_err or method_err
        if text_error:
            return error_response(400, text_error)
        if (isinstance(payment_reference, str) and js_trim(payment_reference)
                and not is_valid_payment_reference(payment_reference)):
            return error_response(400, "Transaction / UTR reference must be 6-40 letters, digits, '_', '-' or '/'")

        company_code = _company_state_code()
        billing = _read_billing(body, company_code)
        if "error" in billing:
            return error_response(400, billing["error"])

        with connection() as conn:
            rate_rows = execute(conn, "SELECT unit_price FROM live_rates WHERE product_type = ?", [product_type])
        unit_rate = rate_rows[0]["unit_price"] if rate_rows else None
        if not js_truthy(unit_rate):
            return error_response(400, "Invalid commodity type for booking")

        # Server-side pricing: 18% GST, IGST for another state, else 9% + 9%.
        rate = js_parse_float(unit_rate)
        tax = gst_breakdown(rate * num_qty, GST_RATE_PERCENT, interstate=billing["interstate"])
        taxable_amount, tax_amount, grand_total = tax["taxable"], tax["tax"], tax["total"]

        payment_status, order_status = "Pending", "Pending Payment"
        clean_ref = js_trim(payment_reference) if (js_truthy(payment_reference) and isinstance(payment_reference, str)) \
            else None
        if clean_ref:
            payment_status, order_status = "Pending Verification", "Pending Approval"

        with transaction() as conn:
            booking_id = _create(conn, {
                "user_id": user.id, "product_type": product_type, "quantity": num_qty, "unit_price": rate,
                "taxable_amount": taxable_amount, "tax_amount": tax_amount, "grand_total": grand_total,
                "payment_status": payment_status,
                "payment_method": payment_method if js_truthy(payment_method) else payment_details.UPI_METHOD,
                "payment_reference": clean_ref, "payment_amount": grand_total, "status": order_status,
                "delivery_address": delivery_address if js_truthy(delivery_address) else None,
                "notes": notes if js_truthy(notes) else None,
                **billing["value"],
            })
            _log_event(conn, booking_id, "create", to_status=order_status, to_payment_status=payment_status,
                       actor_id=user.id)

        created = _read(get_booking, booking_id)
        return api_response({
            "success": True,
            "message": "Purchase booking submitted successfully",
            "bookingId": booking_id,
            "booking": created,
            "orderRef": created["order_ref"] if created else _order_ref(booking_id),
            "taxableAmount": taxable_amount,
            "taxAmount": tax_amount,
            "grandTotal": grand_total,
        }, 201)
    except Exception:
        log.exception("Booking error")
        return error_response(500, "System error during booking execution")


@router.get("/my")
def get_customer_bookings(user: CurrentUser = Depends(buyer)):
    try:
        return api_response({"success": True, "data": _read(_get_by_user, user.id)})
    except Exception:
        log.exception("Fetch buyer bookings error")
        return error_response(500, "Internal Error")


@router.get("/all")
def get_all_bookings(user: CurrentUser = Depends(accountant)):
    try:
        return api_response({"success": True, "data": _read(_get_all)})
    except Exception:
        log.exception("Fetch all bookings error")
        return error_response(500, "Internal Error")


@router.get("/{booking_id}")
def get_booking_by_id(booking_id: str, user: CurrentUser = Depends(get_current_user)):
    try:
        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        if user.role != "Admin" and user.role != "Accountant" and booking["user_id"] != user.id:
            return error_response(403, "Not authorized to view this booking")
        return api_response({"success": True, "data": booking})
    except Exception:
        log.exception("Fetch booking by id error")
        return error_response(500, "Internal Error")


@router.get("/{booking_id}/events")
def get_booking_events(booking_id: str, user: CurrentUser = Depends(accountant)):
    try:
        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        events = _read(lambda c: execute(c, """SELECT e.*, u.name AS actor_name FROM booking_events e
             LEFT JOIN users u ON u.id = e.actor_id
             WHERE e.booking_id = ? ORDER BY e.created_at ASC, e.id ASC""", [booking["id"]]))
        return api_response({"success": True, "data": events})
    except Exception:
        log.exception("Fetch booking events error")
        return error_response(500, "Internal Error")


@router.post("/{booking_id}/payment")
def submit_payment(booking_id: str, request: Request, user: CurrentUser = Depends(buyer)):
    def run():
        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        if booking["user_id"] != user.id and user.role != "Admin":
            return error_response(403, "Not authorized to update this booking")

        body = _body(request)
        payment_method = js_get(body, "payment_method")
        payment_reference = js_get(body, "payment_reference")
        if not (isinstance(payment_reference, str) and js_trim(payment_reference)):
            return error_response(400, "Transaction / UTR reference number is required")
        if not is_valid_payment_reference(payment_reference):
            return error_response(400, "Transaction / UTR reference must be 6-40 letters, digits, '_', '-' or '/'")
        _, method_err = clean_text(payment_method, field="Payment method", max=LIMITS["paymentMethod"])
        if method_err:
            return error_response(400, method_err)
        allowed = _payment_methods()
        method = js_trim(payment_method) if isinstance(payment_method, str) and js_trim(payment_method) else allowed[0]
        if method not in allowed:
            return error_response(400, f"Payment method must be one of: {', '.join(allowed)}")

        if (booking["payment_status"] not in ("Pending", "Failed")
                or booking["status"] not in ("Pending Payment", "Pending Approval")):
            if booking["payment_status"] == "Pending Verification":
                message = "Payment details were already submitted and are awaiting verification."
            elif booking["payment_status"] == "Paid":
                message = "Payment for this order is already verified."
            else:
                message = f"Payment cannot be submitted for an order that is {js_string(booking['status'])}."
            return _conflict(message, booking)

        with transaction() as conn:
            _apply_transition(conn, booking, {
                "payment_method": method,
                "payment_reference": js_trim(payment_reference),
                "payment_amount": booking["grand_total"],  # authoritative amount
                "payment_status": "Pending Verification",
                "status": "Pending Approval",
                "payment_date": NOW,
            }, "submit_payment", user.id)

        updated = _read(get_booking, booking_id)
        return api_response({"success": True, "message": "Payment details submitted for Admin verification",
                             "booking": updated})
    return _handle(booking_id, "Failed to submit payment details", "Submit payment", run)


@router.post("/{booking_id}/verify-payment")
def verify_payment(booking_id: str, user: CurrentUser = Depends(accountant)):
    def run():
        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        if booking["payment_status"] == "Paid":
            return api_response({"success": True, "message": "Payment is already verified", "booking": booking})
        if booking["payment_status"] != "Pending Verification" or booking["status"] in FINISHED:
            return _conflict("The buyer has not submitted payment details yet."
                             if booking["payment_status"] == "Pending" else
                             f"Payment cannot be verified while the order is {js_string(booking['status'])} "
                             f"(payment {js_string(booking['payment_status'])}).", booking)
        ref = booking["payment_reference"]
        if not js_truthy(ref) or not js_trim(js_string(ref)):
            return _conflict("Payment cannot be verified without a transaction / UTR reference.", booking)

        expected = booking["grand_total"]
        with transaction() as conn:
            _apply_transition(conn, booking, {
                "payment_status": "Paid",
                "payment_verified_at": NOW,
                "payment_verified_by": user.id,
                "payment_amount": expected,
                "status": "Pending Approval" if booking["status"] == "Pending Payment" else booking["status"],
            }, "verify_payment", user.id)

        updated = _read(get_booking, booking_id)
        return api_response({
            "success": True,
            "message": f"Payment of ₹{inr_amount(js_number(expected))} verified successfully",
            "booking": updated,
        })
    return _handle(booking_id, "Failed to verify payment", "Verify payment", run)


@router.post("/{booking_id}/reject-payment")
def reject_payment(booking_id: str, request: Request, user: CurrentUser = Depends(accountant)):
    def run():
        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        if booking["payment_status"] != "Pending Verification" or booking["status"] in FINISHED:
            return _conflict("Only payment details that are awaiting verification can be rejected.", booking)
        reason, err = clean_text(js_get(request.state.body, "reason"), field="Reason", max=LIMITS["notes"])
        if err:
            return error_response(400, err)
        reason = reason or "Payment could not be verified"

        with transaction() as conn:
            _apply_transition(conn, booking, {"payment_status": "Failed", "status": "Pending Payment",
                                              "rejection_reason": reason}, "reject_payment", user.id, reason)

        updated = _read(get_booking, booking["id"])
        return api_response({"success": True, "message": "Payment details rejected. The buyer can submit them again.",
                             "booking": updated})
    return _handle(booking_id, "Failed to reject payment", "Reject payment", run)


def _already_invoiced(invoice, booking):
    payload: dict = {"success": True, "message": "Order already accepted and invoiced"}
    payload["invoice"] = invoice
    payload["booking"] = booking
    return api_response(payload)


@router.post("/{booking_id}/accept")
def accept_booking(booking_id: str, user: CurrentUser = Depends(require_admin)):
    def run():
        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")

        # Idempotent: an order that already has its invoice returns it.
        if js_truthy(booking["invoice_id"]):
            existing = _read(get_invoice, booking["invoice_id"])
            if existing:
                return _already_invoiced(existing, booking)

        if booking["status"] not in ("Pending Approval", "Pending Payment"):
            return _conflict(f"An order that is {js_string(booking['status'])} cannot be accepted.", booking)
        if booking["payment_status"] != "Paid":
            return error_response(400, "Payment must be verified as Paid by Admin before the order can be "
                                       "accepted and invoiced.")

        company_code = _company_state_code()
        buyer_code = booking["billing_state_code"] if js_truthy(booking["billing_state_code"]) else company_code
        interstate = buyer_code != company_code
        base = _safe_number(booking["taxable_amount"])
        if not js_truthy(base):
            base = _safe_number(booking["unit_price"]) * _safe_number(booking["quantity"])
        tax = gst_breakdown(base, GST_RATE_PERCENT, interstate=interstate)
        if booking["grand_total"] is not None and round2(booking["grand_total"]) != tax["total"]:
            log.warning("acceptBooking: booking %s grand_total %s differs from invoice total %s",
                        booking_id, booking["grand_total"], tax["total"])

        customer_id = None
        if js_truthy(booking["billing_gstin"]):
            with connection() as conn:
                cust = execute(conn, "SELECT id FROM customers WHERE gst_number = ?", [booking["billing_gstin"]])
            if cust:
                customer_id = cust[0]["id"]

        product = booking["product_type"]
        invoice_data = {
            "customer_id": customer_id,
            "customer_name": next((v for v in (booking["billing_name"], booking["customer_name"])
                                   if js_truthy(v)), "Valued Buyer"),
            "gst_number": booking["billing_gstin"] if js_truthy(booking["billing_gstin"])
            else "URP (Unregistered / Plant Booking)",
            "address": next((v for v in (booking["billing_address"], booking["delivery_address"])
                             if js_truthy(v)), "Plant Gate Dispatch, Antri, Gwalior"),
            "phone": "Contact On File",
            "invoice_date": today_local(),
            "taxable_amount": tax["taxable"], "cgst": tax["cgst"], "sgst": tax["sgst"], "igst": tax["igst"],
            "total_amount": tax["total"],
            "payment_status": "Paid",
            "booking_id": booking["id"],
            "order_ref": booking["order_ref"] if js_truthy(booking["order_ref"]) else None,
            "place_of_supply": gst.place_of_supply(buyer_code),
        }
        item_data = {
            "product_description": f"{js_string(product)} (Recovered Secondary Commodity)",
            "quantity": _safe_number(booking["quantity"]),
            "rate": _safe_number(booking["unit_price"]),
            "taxable_amount": tax["taxable"], "cgst": tax["cgst"], "sgst": tax["sgst"], "igst": tax["igst"],
            "total_amount": tax["total"],
            "hsn_code": HSN.get(product) if isinstance(product, str) else None,  # blank, never a guess
            "unit": UNITS.get(product, "units") if isinstance(product, str) else "units",
        }
        # Zoho Invoice issues and numbers it first (Phase 6, only when connected).
        issued_in_zoho = {}
        if zoho.enabled():
            try:
                issued_in_zoho = zoho_sync.issue(invoice_data, [item_data])
            except zoho.ZohoError as err:
                return error_response(502, f"{str(err).rstrip('. ')}. The order was not accepted.")
        try:
            with transaction() as conn:
                number = issued_in_zoho["invoice_number"] if issued_in_zoho else next_invoice_number(conn)
                invoice_id = create_invoice_row(conn, {"invoice_number": number, **invoice_data, **issued_in_zoho})
                create_item_row(conn, invoice_id, item_data)
                if _link_invoice(conn, booking_id, invoice_id, number) != 1:
                    raise AlreadyInvoiced()
                _log_event(conn, booking["id"], "accept", from_status=booking["status"], to_status="Accepted",
                           from_payment_status="Paid", to_payment_status="Paid", actor_id=user.id,
                           note=f"Invoice {number}")
        except AlreadyInvoiced:
            # Rolled back. Another request may have invoiced it (idempotent), or the order changed.
            if issued_in_zoho:
                zoho.void_quietly(issued_in_zoho["zoho_invoice_id"])
            current = _read(get_booking, booking_id)
            existing = _read(get_invoice, current["invoice_id"]) if current and js_truthy(current["invoice_id"]) \
                else None
            if existing:
                return _already_invoiced(existing, current)
            return _conflict(STALE_MESSAGE, current)
        except Exception:
            if issued_in_zoho:
                zoho.void_quietly(issued_in_zoho["zoho_invoice_id"])
            raise

        created = _read(get_invoice, invoice_id)
        if issued_in_zoho and created:  # the order is paid: record it in Zoho (never raises)
            zoho_sync.record_paid(created, booking["payment_method"], booking["payment_reference"])
            created = _read(get_invoice, invoice_id)
        updated = _read(get_booking, booking_id)
        payload: dict = {"success": True,
                         "message": f"Order accepted and GST Tax Invoice {number} generated successfully!"}
        if created is not None:
            payload["invoice"] = created
        payload["booking"] = updated
        return api_response(payload)
    return _handle(booking_id, "Failed to accept order and generate invoice", "Accept and auto-invoice", run)


@router.post("/{booking_id}/reject")
def reject_booking(booking_id: str, request: Request, user: CurrentUser = Depends(require_admin)):
    def run():
        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        if booking["status"] == "Rejected":
            return api_response({"success": True, "message": "Order has already been rejected", "booking": booking})
        if booking["status"] not in BEFORE_SHIPPING:
            return _conflict(f"An order that is {js_string(booking['status'])} cannot be rejected.", booking)
        reason, err = clean_text(js_get(request.state.body, "reason"), field="Reason", max=LIMITS["notes"])
        if err:
            return error_response(400, err)
        reason = reason or "Order rejected by plant administration"

        _close_before_shipping(booking, "Rejected", reason, user.id)
        updated = _read(get_booking, booking_id)
        return api_response({
            "success": True,
            "message": "Order has been rejected. The payment is marked for refund." if js_truthy(updated["refund_due"])
            else "Order has been rejected",
            "booking": updated,
        })
    return _handle(booking_id, "Failed to reject order", "Reject booking", run)


@router.post("/{booking_id}/refund")
def record_refund(booking_id: str, request: Request, user: CurrentUser = Depends(require_admin)):
    """Audit M3: the Admin records that a refund-due order's payment was returned.
    Compare-and-set on refund_due = 1, with a booking_events row, in one transaction."""
    def run():
        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        if js_truthy(booking.get("refunded_at")) and not js_truthy(booking.get("refund_due")):
            return api_response({"success": True, "message": "The refund for this order is already recorded",
                                 "booking": booking})
        if not js_truthy(booking.get("refund_due")):
            return _conflict("No refund is due for this order.", booking)

        body = request.state.body
        reference = js_get(body, "refund_reference")
        if not (isinstance(reference, str) and is_valid_payment_reference(reference)):
            return error_response(400, "Refund UTR / reference must be 6-40 letters, digits, '_', '-' or '/'")
        refund_date = js_get(body, "refund_date")
        if refund_date is UNDEFINED or refund_date is None or refund_date == "":
            refund_date = today_local()
        elif check_date(refund_date, field="Refund date"):
            return error_response(400, check_date(refund_date, field="Refund date"))
        elif refund_date[:10] > today_local():
            return error_response(400, "Refund date cannot be in the future")
        note, err = clean_text(js_get(body, "note"), field="Note", max=LIMITS["notes"])
        if err:
            return error_response(400, err)

        ref = js_trim(reference)
        with transaction() as conn:
            changed = execute(conn, """UPDATE bookings
                SET refund_due = 0, refund_reference = ?, refund_date = ?, refund_note = ?,
                    refunded_at = CURRENT_TIMESTAMP, refunded_by = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND refund_due = 1""",
                              [ref, refund_date[:10], note or None, user.id, booking["id"]])["affectedRows"]
            if changed != 1:
                raise OrderConflict(STALE_MESSAGE)
            _log_event(conn, booking["id"], "refund", from_status=booking["status"], to_status=booking["status"],
                       from_payment_status=booking["payment_status"], to_payment_status=booking["payment_status"],
                       actor_id=user.id, note=f"Refund {ref} on {refund_date[:10]}" + (f": {note}" if note else ""))
        updated = _read(get_booking, booking_id)
        return api_response({"success": True, "message": f"Refund {ref} recorded", "booking": updated})
    return _handle(booking_id, "Failed to record the refund", "Record refund", run)


def _commodity(product_type: Any):
    p = js_string(product_type if js_truthy(product_type) else "").lower()
    if "oil" in p:
        return "oil", "Pyrolysis Oil", "L", "Oil"
    if "carbon" in p:
        return "carbon", "Carbon Black", "kg", "Carbon Black"
    if "steel" in p or "wire" in p:
        return "steel", "Recovered Steel Wire", "kg", "Steel"
    return "oil", "Pyrolysis Oil", "L", "Oil"


@router.patch("/{booking_id}/status")
def update_booking_status(booking_id: str, request: Request, user: CurrentUser = Depends(require_admin)):
    def run():
        body = _body(request)
        status = js_get(body, "status")
        reason = js_get(body, "reason")

        booking = _read(get_booking, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        if not (isinstance(status, str) and status in VALID_STATUSES):
            return error_response(400, f"Invalid status. Allowed: {', '.join(VALID_STATUSES)}")
        clean_reason, err = clean_text(reason, field="Reason", max=LIMITS["notes"])
        if err:
            return error_response(400, err)
        clean_reason = clean_reason or None

        if booking["status"] == status:  # double clicks are harmless
            return api_response({"success": True, "message": f"Order is already marked as {booking['status']}",
                                 "booking": booking})
        allowed_from = STATUS_RULES.get(status)
        if allowed_from is None:
            return _conflict(USE_ACTION.get(status) or f"Status cannot be set to {status}.", booking)
        if booking["status"] not in allowed_from:
            return _conflict(f"An order that is {js_string(booking['status'])} cannot be marked {status}.", booking)

        if status == "Cancelled":
            _close_before_shipping(booking, "Cancelled", clean_reason or "Order cancelled", user.id)
            updated = _read(get_booking, booking_id)
            return api_response({
                "success": True,
                "message": "Order cancelled. The payment is marked for refund." if js_truthy(updated["refund_due"])
                else "Order cancelled",
                "booking": updated,
            })

        if status == "Shipped":
            if booking["payment_status"] != "Paid" or not js_truthy(booking["invoice_id"]):
                return _conflict("Only paid orders with an invoice can be shipped.", booking)
            stock_key, display, unit, sales_type = _commodity(booking["product_type"])
            required = js_number(booking["quantity"] if js_truthy(booking["quantity"]) else 0)
            order_ref = booking["order_ref"] if js_truthy(booking["order_ref"]) else _order_ref(booking["id"])
            buyer_name = booking["customer_name"] if js_truthy(booking["customer_name"]) else "Buyer"
            movement = f"Order {js_string(order_ref)} | {js_string(buyer_name)} | Shipped"

            # Stock check, stock movement, status and history in one transaction
            # under the 'stock' lock (no overselling, no double deduction).
            with transaction() as conn:
                advisory_lock(conn, "stock")
                stock = current_stock(conn)
                v = stock.get(stock_key, 0)
                available = js_number(v if js_truthy(v) else 0)
                if available < required:
                    outcome = ("insufficient", available)
                elif _mark_shipped(conn, booking_id, clean_reason) != 1:
                    outcome = ("already", None)
                else:
                    execute(conn, "INSERT INTO sales (product_type, quantity, price_per_unit, buyer, date, booking_id) "
                                  "VALUES (?, ?, ?, ?, ?, ?)",
                            [sales_type, required,
                             js_number(booking["unit_price"] if js_truthy(booking["unit_price"]) else 0),
                             movement, today_local(), _or_none(booking["id"])])
                    _log_event(conn, booking["id"], "ship", from_status=booking["status"], to_status="Shipped",
                               from_payment_status=booking["payment_status"],
                               to_payment_status=booking["payment_status"], actor_id=user.id, note=clean_reason)
                    outcome = ("shipped", None)

            if outcome[0] == "insufficient":
                return error_response(400, f"Insufficient stock for shipment: Available {display} stock is "
                                           f"{to_locale_string_en_in(outcome[1])} {unit}, but required quantity is "
                                           f"{to_locale_string_en_in(required)} {unit}. Shipment cannot be processed.")
            if outcome[0] == "already":
                current = _read(get_booking, booking_id)
                if current and current["status"] in ("Shipped", "Completed"):
                    return api_response({"success": True, "message": f"Order is already marked as {current['status']}",
                                         "booking": current})
                return _conflict(STALE_MESSAGE, current)
            updated = _read(get_booking, booking_id)
            return api_response({
                "success": True,
                "message": f"Order marked as Shipped. Deducted {to_locale_string_en_in(required)} {unit} from "
                           f"{display} stock.",
                "booking": updated,
            })

        # Processing / Completed
        with transaction() as conn:
            changes: dict = {"status": status}
            if clean_reason:
                changes["rejection_reason"] = clean_reason
            _apply_transition(conn, booking, changes, "complete" if status == "Completed" else "process",
                              user.id, clean_reason)
        updated = _read(get_booking, booking_id)
        return api_response({"success": True,
                             "message": "Order marked as Completed" if status == "Completed"
                             else f"Status updated to {status}",
                             "booking": updated})
    return _handle(booking_id, "Status update failed", "Update status", run)


UNITS = {"Oil": "Litre", "Pyrolysis Oil": "Litre", "Carbon Black": "kg", "Steel": "kg", "Steel Wire": "kg"}


@router.get("/{booking_id}/invoice")
def download_booking_invoice(booking_id: str, user: CurrentUser = Depends(get_current_user)):
    """downloadBookingInvoice(): Admin, Accountant or the buyer who placed the order."""
    try:
        with connection() as conn:
            booking = get_booking(conn, booking_id)
        if not booking:
            return error_response(404, "Booking not found")
        booking = node_rows([booking])[0]
        # As in Express: a plain role comparison (no Admin pass-through needed, Admin is listed).
        if user.role != "Admin" and user.role != "Accountant" and booking.get("user_id") != user.id:
            return error_response(403, "Not authorized to download this invoice")
        if not js_truthy(booking.get("invoice_id")):
            return error_response(404, "Invoice has not been generated for this booking yet.")
        invoice = pdf_data.invoice_by_id(booking["invoice_id"])
        if not invoice:
            return error_response(404, "Linked invoice record not found")
        items = pdf_data.invoice_items(invoice["id"])

        def first(*values):
            for v in values[:-1]:
                if js_truthy(v):
                    return v
            return values[-1]

        invoice_data = {
            **invoice,
            "payment_status": "Cancelled" if invoice.get("payment_status") == "Cancelled"
            else first(booking.get("payment_status"), invoice.get("payment_status"), "Paid"),
            "payment_method": first(booking.get("payment_method"), "Bank Transfer / NEFT"),
            "payment_reference": first(booking.get("payment_reference"), ""),
            "payment_amount": first(booking.get("payment_amount"), invoice.get("total_amount")),
            "product_type": booking.get("product_type"),
            "order_ref": booking.get("order_ref"),
        }
        product_type = booking.get("product_type")
        enriched = []
        for item in items:
            desc = item.get("product_description")
            fallback = "Litre" if (js_truthy(desc) and "oil" in js_string(desc).lower()) else "kg"
            unit = first(item.get("unit"), UNITS.get(product_type) if isinstance(product_type, str) else None,
                         fallback)
            enriched.append({**item, "unit": unit})
        body = generate_invoice_pdf(invoice_data, enriched, pdf_data.settings_rows())
        return pdf_data.pdf_attachment(body, f"{js_string(invoice.get('invoice_number'))}.pdf")
    except Exception:  # noqa: BLE001
        log.exception("Download booking invoice PDF error")
        return error_response(500, "Unable to generate invoice PDF")
