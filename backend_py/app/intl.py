"""Number.prototype.toLocaleString('en-IN') with default options (as V8/ICU
formats it): at most 3 fraction digits, rounded half away from zero from the
shortest decimal form of the double, Indian digit grouping (12,34,567.891)."""

from __future__ import annotations

import math
from decimal import ROUND_HALF_UP, Decimal


def _group_indian(digits: str) -> str:
    if len(digits) <= 3:
        return digits
    head, tail = digits[:-3], digits[-3:]
    groups = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    if head:
        groups.insert(0, head)
    return ",".join(groups) + "," + tail


def inr_amount(x: float) -> str:
    """A rupee amount for messages: Indian digit grouping, always 2 decimals
    (20602.8 -> "20,602.80")."""
    d = Decimal(repr(float(x))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    whole, _, frac = format(abs(d), "f").partition(".")
    return ("-" if d < 0 else "") + _group_indian(whole) + "." + frac


def to_locale_string_en_in(x: float) -> str:
    x = float(x)
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "-∞" if x < 0 else "∞"
    negative = math.copysign(1.0, x) < 0
    d = Decimal(repr(abs(x))).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
    text = format(d, "f")
    whole, _, frac = text.partition(".")
    frac = frac.rstrip("0")
    out = _group_indian(whole) + ("." + frac if frac else "")
    return ("-" if negative else "") + out
