"""The plant's payment (beneficiary) details, kept in the `settings` table.

One reader for everything that shows them: the invoice PDF (app/pdf/invoice.py)
and GET /api/settings/payment-details (the buyer's payment screen). Admin sets
them with POST /api/settings/bank-details. Nothing here is a credential: these
are the details a buyer needs to pay the plant. There are no defaults — when a
value is missing it stays missing and the screens say so.

Settings keys, in order of precedence (older aliases still read):
  account_holder  BANK_ACCOUNT_HOLDER
  bank_name       BANK_NAME
  account_number  BANK_ACCOUNT_NO, BANK_ACCOUNT_NUMBER
  ifsc            BANK_IFSC, BANK_IFSC_CODE
  branch          BANK_BRANCH
  upi_id          UPI_ID, COMPANY_UPI
"""

from __future__ import annotations

import re
from typing import Any

from .jsonutil import js_string, js_trim, js_truthy

FIELDS: dict[str, tuple[str, ...]] = {
    "account_holder": ("BANK_ACCOUNT_HOLDER",),
    "bank_name": ("BANK_NAME",),
    "account_number": ("BANK_ACCOUNT_NO", "BANK_ACCOUNT_NUMBER"),
    "ifsc": ("BANK_IFSC", "BANK_IFSC_CODE"),
    "branch": ("BANK_BRANCH",),
    "upi_id": ("UPI_ID", "COMPANY_UPI"),
}
# Every settings key above, aliases included: only POST /api/settings/bank-details
# (validated) may write them; POST /api/settings/bulk refuses them.
SETTING_KEYS = frozenset(k for keys in FIELDS.values() for k in keys)


def is_payment_key(key: Any) -> bool:
    """True for a payment-detail settings key, in any letter case or with stray spaces."""
    return isinstance(key, str) and key.strip().upper() in SETTING_KEYS


# Needed before buyers can pay by bank transfer.
BANK_REQUIRED = ("account_holder", "bank_name", "account_number", "ifsc")

ACCOUNT_RE = re.compile(r"\d{9,18}")
IFSC_RE = re.compile(r"[A-Z]{4}0[A-Z0-9]{6}")
UPI_RE = re.compile(r"[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9]{1,63}")
LABELS = {"account_holder": "Beneficiary name", "bank_name": "Bank name", "account_number": "Account number",
          "ifsc": "IFSC", "branch": "Branch", "upi_id": "UPI ID"}


def from_settings(settings: dict[str, Any]) -> dict[str, str | None]:
    """{field: value or None} from a {setting_key: setting_value} dict (blank → None)."""
    out: dict[str, str | None] = {}
    for field, keys in FIELDS.items():
        value = None
        for key in keys:
            v = settings.get(key)
            if js_truthy(v) and js_trim(js_string(v)):
                value = js_trim(js_string(v))
                break
        out[field] = value
    return out


# Ways a buyer may pay (2026-12-08 owner decision): UPI and Cash always; bank
# transfer only once complete bank details are saved in Settings → Payment details.
UPI_METHOD = "UPI"
CASH_METHOD = "Cash"
BANK_METHOD = "Bank Transfer / NEFT"


def payment_methods(details: dict[str, str | None]) -> list[str]:
    """The payment methods a buyer can choose now, in display order."""
    methods = [UPI_METHOD, CASH_METHOD]
    if all(details.get(f) for f in BANK_REQUIRED):
        methods.append(BANK_METHOD)
    return methods


def summary(details: dict[str, str | None]) -> dict[str, Any]:
    """The read-only answer for buyers and staff: the details plus what is missing."""
    missing = [f for f in BANK_REQUIRED if not details.get(f)]
    return {
        "data": {f: details.get(f) for f in FIELDS},
        "bank_configured": not missing,
        "upi_configured": bool(details.get("upi_id")),
        "missing": [LABELS[f] for f in missing],
        "payment_methods": payment_methods(details),
    }


def validate(body: dict[str, Any]) -> tuple[dict[str, str], str | None]:
    """Admin form → ({field: cleaned value ('' clears it)}, error message or None)."""
    def text(field: str) -> str:
        v = body.get(field)
        return "" if v is None else js_trim(js_string(v))

    clean = {f: text(f) for f in FIELDS}
    clean["account_number"] = re.sub(r"\s+", "", clean["account_number"])
    clean["ifsc"] = clean["ifsc"].upper()
    bank = [clean[f] for f in BANK_REQUIRED]
    if any(bank) and not all(bank):
        names = ", ".join(LABELS[f] for f in BANK_REQUIRED if not clean[f])
        return clean, f"Fill in every bank field ({names}) or leave them all empty."
    if not any(bank) and not clean["upi_id"]:
        return clean, "Enter the bank account details, a UPI ID, or both."
    for f in ("account_holder", "bank_name", "branch"):
        if len(clean[f]) > 100:
            return clean, f"{LABELS[f]} must be at most 100 characters."
    if clean["account_holder"] and len(clean["account_holder"]) < 2:
        return clean, "Beneficiary name is too short."
    if clean["bank_name"] and len(clean["bank_name"]) < 2:
        return clean, "Bank name is too short."
    if clean["account_number"] and not ACCOUNT_RE.fullmatch(clean["account_number"]):
        return clean, "Account number must be 9 to 18 digits."
    if clean["ifsc"] and not IFSC_RE.fullmatch(clean["ifsc"]):
        return clean, "IFSC must be 11 characters: 4 letters, 0, then 6 letters or digits (e.g. ABCD0123456)."
    if clean["upi_id"] and not UPI_RE.fullmatch(clean["upi_id"]):
        return clean, "UPI ID must look like name@bank."
    return clean, None
