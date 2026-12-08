"""Zoho Invoice link (Phase 6): issued invoices are created in Zoho Invoice.

When the four ZOHO_* keys below are set (and ZOHO_ENABLED is not "false"),
every invoice the ERP issues is first created in Zoho Invoice and marked
sent; Zoho's invoice number becomes the ERP's number and Zoho's invoice id
is stored in invoices.zoho_invoice_id. Cancelling voids it in Zoho, marking
it Paid records a customer payment in Zoho, and the PDF comes from Zoho.
Drafts stay in the ERP only. The ERP keeps its own copy of every invoice and
runs its own reports on it.

Without the keys nothing here is called and the ERP numbers and draws
invoices itself, as before (and the zoho_* columns of migration 005 are
never read or written, so the code works before that migration).

Environment:
  ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN   OAuth Self Client
  ZOHO_ORG_ID      Zoho Invoice organisation id
  ZOHO_DC          data centre: in (default), com, eu, com.au, jp, ca, sa
  ZOHO_ENABLED     "false" switches the link off while keeping the keys
  ZOHO_TIMEOUT     seconds per request (default 20)

Tax: line items use the Zoho tax whose percentage matches the line's GST
rate: an IGST tax for inter-state supply, a CGST+SGST tax group for
intra-state supply. Set those taxes up in Zoho first (Settings → Taxes).
"""

from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any

import httpx

from . import gst
from .money import round2

log = logging.getLogger("pyrolysis.zoho")

DATA_CENTRES = {"in", "com", "eu", "com.au", "jp", "ca", "sa"}

# GST state code → Zoho Invoice state code (place_of_supply / place_of_contact).
ZOHO_STATE = {
    "01": "JK", "02": "HP", "03": "PB", "04": "CH", "05": "UK", "06": "HR", "07": "DL", "08": "RJ",
    "09": "UP", "10": "BR", "11": "SK", "12": "AR", "13": "NL", "14": "MN", "15": "MZ", "16": "TR",
    "17": "ML", "18": "AS", "19": "WB", "20": "JH", "21": "OR", "22": "CG", "23": "MP", "24": "GJ",
    "26": "DN", "27": "MH", "29": "KA", "30": "GA", "31": "LD", "32": "KL", "33": "TN", "34": "PY",
    "35": "AN", "36": "TS", "37": "AD", "38": "LA",
}

PAYMENT_MODES = (("upi", "upi"), ("cash", "cash"), ("cheque", "check"), ("check", "check"),
                 ("card", "creditcard"))


class ZohoError(Exception):
    """A Zoho Invoice call failed; the message is safe to show to staff."""


# ── Configuration ──────────────────────────────────────────────────────────────
def _env(name: str) -> str:
    return (os.environ.get(name) or "").strip()


def enabled() -> bool:
    if _env("ZOHO_ENABLED").lower() in ("false", "0", "no", "off"):
        return False
    return all(_env(k) for k in ("ZOHO_CLIENT_ID", "ZOHO_CLIENT_SECRET", "ZOHO_REFRESH_TOKEN", "ZOHO_ORG_ID"))


def _dc() -> str:
    dc = _env("ZOHO_DC").lower() or "in"
    if dc not in DATA_CENTRES:
        raise ZohoError(f"ZOHO_DC must be one of: {', '.join(sorted(DATA_CENTRES))}")
    return dc


def _accounts_url() -> str:
    return f"https://accounts.zoho.{_dc()}/oauth/v2/token"


def _api_base() -> str:
    return f"https://www.zohoapis.{_dc()}/invoice/v3"


def _timeout() -> float:
    try:
        return float(_env("ZOHO_TIMEOUT") or 20)
    except ValueError:
        return 20.0


# The harness replaces this with an httpx.MockTransport; None = real network.
_transport: httpx.BaseTransport | None = None
_lock = threading.Lock()
_token: dict = {"value": None, "expires": 0.0}
_tax_cache: dict = {"at": 0.0, "taxes": None}


def set_transport(transport: httpx.BaseTransport | None) -> None:
    """Test hook: route every Zoho call through `transport` and forget cached state."""
    global _transport
    _transport = transport
    reset_cache()


def reset_cache() -> None:
    with _lock:
        _token.update(value=None, expires=0.0)
        _tax_cache.update(at=0.0, taxes=None)


def _client() -> httpx.Client:
    return httpx.Client(timeout=_timeout(), transport=_transport)


# ── HTTP ───────────────────────────────────────────────────────────────────────
def _access_token(force: bool = False) -> str:
    with _lock:
        if not force and _token["value"] and time.time() < _token["expires"]:
            return _token["value"]
        try:
            with _client() as c:
                r = c.post(_accounts_url(), data={
                    "refresh_token": _env("ZOHO_REFRESH_TOKEN"), "client_id": _env("ZOHO_CLIENT_ID"),
                    "client_secret": _env("ZOHO_CLIENT_SECRET"), "grant_type": "refresh_token",
                })
            body = r.json()
        except (httpx.HTTPError, ValueError) as err:
            log.warning("Zoho token request failed: %s", err)
            raise ZohoError("Could not reach Zoho to sign in. Try again in a minute.") from err
        if r.status_code != 200 or not body.get("access_token"):
            # Never log the response body's secrets; the error code is enough.
            log.warning("Zoho token refresh refused: HTTP %s %s", r.status_code, body.get("error"))
            raise ZohoError("Zoho Invoice refused the ERP's sign-in. Check the ZOHO_* keys.")
        _token["value"] = body["access_token"]
        _token["expires"] = time.time() + max(60, int(body.get("expires_in") or 3600) - 120)
        return _token["value"]


def _request(method: str, path: str, *, json: Any = None, params: dict | None = None, raw: bool = False):
    params = dict(params or {})
    for attempt in (1, 2):
        headers = {"Authorization": f"Zoho-oauthtoken {_access_token(force=attempt == 2)}",
                   "X-com-zoho-invoice-organizationid": _env("ZOHO_ORG_ID")}
        try:
            with _client() as c:
                r = c.request(method, _api_base() + path, json=json, params=params, headers=headers)
        except httpx.TimeoutException as err:
            raise ZohoError("Zoho Invoice did not answer in time. Try again.") from err
        except httpx.HTTPError as err:
            log.warning("Zoho %s %s failed: %s", method, path, err)
            raise ZohoError("Could not reach Zoho Invoice. Try again in a minute.") from err
        if r.status_code == 401 and attempt == 1:
            continue  # token revoked or expired early: refresh once
        if r.status_code == 429:
            raise ZohoError("Zoho Invoice's request limit was reached. Try again in a minute.")
        if raw and r.status_code == 200:
            return r.content
        try:
            body = r.json()
        except ValueError:
            body = {}
        if r.status_code >= 400 or body.get("code", 0) != 0:
            message = body.get("message") or f"HTTP {r.status_code}"
            log.warning("Zoho %s %s refused: HTTP %s code %s: %s", method, path, r.status_code,
                        body.get("code"), message)
            raise ZohoError(f"Zoho Invoice: {message}")
        return body
    raise ZohoError("Zoho Invoice refused the ERP's sign-in. Check the ZOHO_* keys.")


# ── Contacts ───────────────────────────────────────────────────────────────────
def _gst_fields(gstin: Any) -> dict:
    g = gst.normalize_gstin(gstin)
    if gst.is_valid_gstin(g):
        return {"gst_treatment": "business_gst", "gst_no": g}
    return {"gst_treatment": "consumer"}


def _state_of(gstin: Any, fallback_code: str | None) -> str | None:
    g = gst.normalize_gstin(gstin)
    code = g[:2] if gst.is_valid_gstin(g) else fallback_code
    return ZOHO_STATE.get(code) if code else None


def ensure_contact(*, name: str, gstin: Any, address: Any, phone: Any, state_code: str | None,
                   known_id: Any = None) -> str:
    """The Zoho contact id for this buyer: the cached one, a match by name (and
    GSTIN when there is one), or a new contact."""
    if known_id:
        return str(known_id)
    fields = _gst_fields(gstin)
    found = _request("GET", "/contacts", params={"contact_name": name, "per_page": 50})
    for c in found.get("contacts") or []:
        if (c.get("contact_name") or "").strip().lower() != name.strip().lower():
            continue
        if fields.get("gst_no") and (c.get("gst_no") or "").upper() not in ("", fields["gst_no"]):
            continue
        return str(c["contact_id"])
    payload = {"contact_name": name, "contact_type": "customer", **fields,
               "billing_address": {"address": str(address or "")[:500], "phone": str(phone or "")[:50]}}
    state = _state_of(gstin, state_code)
    if state:
        payload["place_of_contact"] = state
    created = _request("POST", "/contacts", json=payload)
    return str(created["contact"]["contact_id"])


# ── Taxes ──────────────────────────────────────────────────────────────────────
def _taxes() -> list:
    with _lock:
        if _tax_cache["taxes"] is not None and time.time() - _tax_cache["at"] < 600:
            return _tax_cache["taxes"]
    taxes = list(_request("GET", "/settings/taxes").get("taxes") or [])
    with _lock:
        _tax_cache.update(at=time.time(), taxes=taxes)
    return taxes


def _tax_id(percent: float, interstate: bool) -> str | None:
    if percent <= 0:
        return None
    for t in _taxes():
        if abs(float(t.get("tax_percentage") or 0) - percent) > 0.001:
            continue
        kind = (t.get("tax_specific_type") or "").lower()
        is_group = bool(t.get("is_tax_group")) or (t.get("tax_type") or "").lower() == "tax_group"
        if interstate and kind == "igst":
            return str(t["tax_id"])
        if not interstate and is_group:
            return str(t["tax_id"])
    label = f"IGST {percent:g}%" if interstate else f"GST {percent:g}% (CGST + SGST group)"
    raise ZohoError(f"Zoho Invoice has no {label} tax. Add it in Zoho Invoice → Settings → Taxes.")


# ── Invoices ───────────────────────────────────────────────────────────────────
def _line(item: dict, interstate: bool) -> dict:
    taxable = round2(float(item["taxable_amount"] or 0))
    tax = round2(float(item["cgst"] or 0) + float(item["sgst"] or 0) + float(item["igst"] or 0))
    percent = round(tax / taxable * 100, 2) if taxable else 0.0
    # Snap to the nearest whole GST rate (the ERP rounds each line in paise).
    if abs(percent - round(percent)) < 0.05:
        percent = float(round(percent))
    quantity = float(item["quantity"] or 0)
    rate = float(item["rate"] or 0)
    if not (quantity > 0 and round2(quantity * rate) == taxable):
        quantity, rate = 1.0, taxable
    line = {"name": str(item["product_description"])[:200], "rate": rate, "quantity": quantity}
    if item.get("hsn_code"):
        line["hsn_or_sac"] = str(item["hsn_code"])
    if item.get("unit"):
        line["unit"] = str(item["unit"])
    tax_id = _tax_id(percent, interstate)
    if tax_id:
        line["tax_id"] = tax_id
    return line


def issue_invoice(invoice: dict, items: list, contact_id: str, state_code: str | None) -> dict:
    """Creates the invoice in Zoho and marks it sent. Returns
    {zoho_invoice_id, invoice_number, total}. Nothing is left in Zoho on failure."""
    interstate = float(invoice.get("igst") or 0) > 0
    payload = {
        "customer_id": contact_id,
        "date": str(invoice["invoice_date"])[:10],
        "line_items": [_line(i, interstate) for i in items],
        **_gst_fields(invoice.get("gst_number")),
    }
    state = _state_of(invoice.get("gst_number"), state_code)
    if state:
        payload["place_of_supply"] = state
    if invoice.get("order_ref"):
        payload["reference_number"] = str(invoice["order_ref"])[:50]
    created = _request("POST", "/invoices", json=payload)["invoice"]
    zid = str(created["invoice_id"])
    try:
        total = round2(float(created.get("total") or 0))
        expected = round2(float(invoice["total_amount"] or 0))
        if abs(total - expected) > 1:
            raise ZohoError(f"Zoho Invoice worked out a total of ₹{total:.2f}, the ERP ₹{expected:.2f}. "
                            "Check the tax rates set up in Zoho; nothing was issued.")
        if abs(total - expected) >= 0.01:
            log.warning("Zoho invoice %s total %.2f differs from ERP total %.2f by rounding", zid, total, expected)
        _request("POST", f"/invoices/{zid}/status/sent")
    except Exception:
        discard_draft(zid)
        raise
    return {"zoho_invoice_id": zid, "invoice_number": str(created["invoice_number"]), "total": total}


def discard_draft(zoho_invoice_id: str) -> None:
    """Deletes an invoice that was never marked sent (best effort)."""
    try:
        _request("DELETE", f"/invoices/{zoho_invoice_id}")
    except ZohoError:
        log.error("Could not delete unsent Zoho invoice %s; delete it in Zoho Invoice", zoho_invoice_id)


def void_invoice(zoho_invoice_id: str) -> None:
    _request("POST", f"/invoices/{zoho_invoice_id}/status/void")


def void_quietly(zoho_invoice_id: str) -> bool:
    """Voids after the ERP could not store an issued invoice. On failure it logs
    loudly and keeps a row in zoho_void_failures (audit M8), which the Admin can
    list and retry (/api/invoices/zoho-void-failures)."""
    try:
        void_invoice(zoho_invoice_id)
        return True
    except ZohoError as err:
        log.error("Zoho invoice %s was issued but not stored in the ERP and could not be voided; "
                  "void it in Zoho Invoice", zoho_invoice_id)
        record_void_failure(zoho_invoice_id, str(err))
        return False


def record_void_failure(zoho_invoice_id: str, error: str) -> None:
    """Never raises: the caller is already handling another failure."""
    try:
        from .db import transaction
        from .sqlcompat import execute

        with transaction() as conn:
            execute(conn, "INSERT INTO zoho_void_failures (zoho_invoice_id, last_error) VALUES (?, ?) "
                          "ON CONFLICT (zoho_invoice_id) DO UPDATE SET last_error = EXCLUDED.last_error, "
                          "resolved_at = NULL", [str(zoho_invoice_id), error[:500]])
    except Exception:  # noqa: BLE001
        log.exception("Could not record the unvoided Zoho invoice %s", zoho_invoice_id)


def payment_mode(method: Any) -> str:
    m = str(method or "").lower()
    for needle, mode in PAYMENT_MODES:
        if needle in m:
            return mode
    return "banktransfer"


def record_payment(zoho_invoice_id: str, contact_id: str, amount: float, date: str,
                   method: Any = None, reference: Any = None) -> None:
    payload = {"customer_id": contact_id, "payment_mode": payment_mode(method), "amount": round2(amount),
               "date": str(date)[:10], "invoices": [{"invoice_id": zoho_invoice_id, "amount_applied": round2(amount)}]}
    if reference:
        payload["reference_number"] = str(reference)[:50]
    _request("POST", "/customerpayments", json=payload)


def invoice_pdf(zoho_invoice_id: str) -> bytes:
    body = _request("GET", f"/invoices/{zoho_invoice_id}", params={"accept": "pdf"}, raw=True)
    if not isinstance(body, (bytes, bytearray)) or not bytes(body).startswith(b"%PDF"):
        raise ZohoError("Zoho Invoice did not return a PDF.")
    return bytes(body)
