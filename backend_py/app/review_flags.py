"""Things in the sales records an Admin or CA should look at before filing. They are pointed out,
never corrected, and never stop an export. Used by the GST register PDF and the Reports page."""

from __future__ import annotations

import re
from typing import Any

from . import gst
from .hsn import hsn_issue, stored_hsn
from .jsonutil import js_string
from .money import from_paise, to_paise
from .reports_export import gstin_of, money, num, place_of_supply

# Taxable value from which a sale without a GSTIN is worth a second look. Our choice, following
# CGST Rule 46(e): from ₹ 50,000 an unregistered buyer's name and address must be on the invoice.
HIGH_VALUE = 50_000
# Inter-state sales to unregistered buyers above this invoice value go invoice by invoice in GSTR-1
# table 5 (B2C Large; ₹ 1,00,000 since August 2024).
B2CL_LIMIT = 100_000

_PLACEHOLDER = re.compile(r"\b(test|testing|tester|dummy|sample|demo|asdf\w*|qwerty|foo|lorem)\b|"
                          r"^\s*(abc|xyz|aaa+|xxx+|na|n/a|none|customer|buyer|name)\s*\d*\s*$", re.I)


def company_state(company: dict) -> str:
    return gst.company_state_code(company or {})


def is_interstate(inv: dict, home: str) -> bool:
    """By place of supply; by the tax charged when the invoice has none."""
    code = re.search(r"\((\d{2})\)\s*$", place_of_supply(inv))
    return code.group(1) != home if code else num(inv.get("igst")) > 0


def is_placeholder_name(name: Any) -> bool:
    """'Test', 'xyz', '12345', 'dhcb'. Capitals are taken for an abbreviation (HPCL, BPCL)."""
    s = js_string(name or "").strip()
    if len(s) < 3 or _PLACEHOLDER.search(s) or re.fullmatch(r"[\W\d_]+", s):
        return True
    letters = re.sub(r"[^A-Za-z]", "", s)
    return bool(letters) and " " not in s and not s.isupper() and not re.search(r"[aeiouy]", letters, re.I)


def _flag(key: str, title: str, action: str, rows: list[dict]) -> dict:
    return {"key": key, "title": title, "action": action, "count": len(rows),
            "taxable": from_paise(sum(to_paise(num(r.get("taxable_amount"))) for r in rows)),
            "invoices": [js_string(r.get("invoice_number") or "") for r in rows]}


def review_flags(issued: list[dict], items: list[dict], company: dict) -> list[dict]:
    """The flags raised by these issued invoices, most important first; empty when there are none."""
    home = company_state(company)
    unregistered = [i for i in issued if not gstin_of(i)]

    def with_items(*issues: str) -> list[dict]:
        ids = {it.get("invoice_id") for it in items if hsn_issue(it) in issues}
        return [i for i in issued if i.get("id") in ids]

    def bad_gstin(inv: dict) -> bool:
        entered = gst.normalize_gstin(inv.get("gst_number"))
        return bool(re.match(r"\d", entered)) and not gstin_of(inv)  # not "URP …" or "Unregistered"

    legacy = sorted({stored_hsn(it) for it in items if hsn_issue(it) == "legacy"})
    flags = [
        _flag("high_value_unregistered", f"No GSTIN on a sale of ₹ {HIGH_VALUE:,} or more",
              "Ask the buyer for a GSTIN. If there is none, keep their name and address.",
              [i for i in unregistered if money(i.get("taxable_amount")) >= HIGH_VALUE]),
        _flag("invalid_gstin", "GSTIN entered but not valid (treated as B2C here)",
              "Check the number with the buyer before filing.", [i for i in issued if bad_gstin(i)]),
        _flag("interstate_unregistered", "Sale to an unregistered buyer in another state",
              "Confirm the place of supply and that IGST applies.",
              [i for i in unregistered if is_interstate(i, home)]),
        _flag("legacy_hsn", f"Oil invoiced under the old HSN {', '.join(legacy) or '3811'}",
              "Shown under 27101990 in this report. Decide with your CA whether to amend the invoice.",
              with_items("legacy")),
        _flag("hsn_review", "HSN missing, or not the plant's code for the product",
              "Confirm the right code before filing.", with_items("missing", "differs")),
        _flag("placeholder_name", "Customer name looks like a test entry",
              "Cancel the invoice if it isn't a real sale.",
              [i for i in issued if is_placeholder_name(i.get("customer_name"))]),
    ]
    return [f for f in flags if f["count"]]
