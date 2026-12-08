"""Port of backend/utils/gst.js: GST state codes, GSTIN format, place of supply.

JavaScript regexes are matched with re.ASCII and fullmatch (JS `\\d` is ASCII
only and `$` does not accept a trailing newline).
"""

from __future__ import annotations

import re
from typing import Any

from .jsonutil import UNDEFINED, js_string, js_trim

STATES = {
    "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh",
    "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
    "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
    "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
    "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
    "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka",
    "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
    "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
}

GSTIN_RE = re.compile(r"(\d{2})[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]", re.ASCII)
DEFAULT_COMPANY_STATE_CODE = "23"  # Madhya Pradesh (company GSTIN 23…)


def _upper(s: str) -> str:
    return s.upper()  # String.prototype.toUpperCase for the characters a GSTIN can hold


def normalize_gstin(value: Any) -> str:
    return _upper(js_trim(value)) if isinstance(value, str) else ""


def is_valid_gstin(value: Any) -> bool:
    m = GSTIN_RE.fullmatch(normalize_gstin(value))
    return bool(m and m.group(1) in STATES)


def state_name(code: Any):
    return STATES.get(code) if isinstance(code, str) else None


def resolve_state_code(value: Any):
    if value is UNDEFINED or value is None or value == "":
        return None
    s = js_trim(js_string(value))
    if re.fullmatch(r"\d{1,2}", s, re.ASCII):
        code = s.rjust(2, "0")
        return code if code in STATES else None
    lower = s.lower()
    for code, name in STATES.items():
        if name.lower() == lower:
            return code
    return None


def company_state_code(settings_map: dict) -> str:
    g = normalize_gstin(settings_map.get("COMPANY_GST"))
    return g[:2] if re.match(r"\d{2}", g, re.ASCII) and g[:2] in STATES else DEFAULT_COMPANY_STATE_CODE


def place_of_supply(code: Any):
    return f"{STATES[code]} ({code})" if isinstance(code, str) and code in STATES else None
