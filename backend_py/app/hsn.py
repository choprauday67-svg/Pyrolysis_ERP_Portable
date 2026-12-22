"""The plant's three commodities and the HSN codes it bills them under (owner, 2026-12-18).

One table for new order invoices (routers/bookings.py), the monthly workbook and the GST
register. The invoice form (web invoices.tsx) fills in the same codes.

Issued invoices are never rewritten: `filing_hsn` gives the code a report should group a
stored line under, and `hsn_issue` says when the invoice itself carries something else.
"""

from __future__ import annotations

import re
from typing import Any

from .jsonutil import js_string

HSN = {"Oil": "27101990", "Pyrolysis Oil": "27101990", "Carbon Black": "28030010", "Steel": "72044900",
       "Steel Wire": "72044900"}
COMMODITIES = ("Pyrolysis Oil", "Steel Wire", "Carbon Black")
OTHER = "Other"
_PATTERNS = (("Carbon Black", re.compile(r"\bcarbon", re.I)), ("Steel Wire", re.compile(r"\b(steel|wire)", re.I)),
             ("Pyrolysis Oil", re.compile(r"\boil", re.I)))
LEGACY_PREFIX = "3811"  # used for oil before 2026-12-18


def commodity_of(description: Any) -> str:
    """'Oil (Recovered Secondary Commodity)' → 'Pyrolysis Oil'; anything unrecognised → 'Other'."""
    s = js_string(description or "")
    return next((name for name, pattern in _PATTERNS if pattern.search(s)), OTHER)


def stored_hsn(item: dict) -> str:
    return js_string(item.get("hsn_code") or "").strip()


def is_legacy(item: dict) -> bool:
    return stored_hsn(item).startswith(LEGACY_PREFIX)


def filing_hsn(item: dict) -> str:
    """The code to report the line under: the plant's code when the stored one is the 3811 legacy
    code or blank; any other stored code is kept as it is (someone chose it)."""
    stored = stored_hsn(item)
    if stored and not is_legacy(item):
        return stored
    return HSN.get(commodity_of(item.get("product_description")), stored)


def hsn_issue(item: dict) -> str | None:
    """'legacy' (3811), 'missing', 'differs' (not the plant's code for this commodity) or None."""
    stored = stored_hsn(item)
    if not stored:
        return "missing"
    if is_legacy(item):
        return "legacy"
    expected = HSN.get(commodity_of(item.get("product_description")))
    return "differs" if expected and stored != expected else None
