"""Port of backend/utils/money.js: amounts rounded and taxed in whole paise.

Computed with JavaScript double semantics (same IEEE arithmetic, same
toPrecision(15) clean-up, same Math.round), so every amount equals what the
Node helpers produce, including the half-paisa cases the helpers exist for.
"""

from __future__ import annotations

import math
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Iterable

from .jsonutil import js_number


def _to_precision_15(n: float) -> float:
    """Number(n.toPrecision(15)): nearest 15-significant-digit value, ties away from zero."""
    if not math.isfinite(n) or n == 0:
        return n
    d = Decimal(n)  # exact binary value, as toPrecision uses
    exp = d.copy_abs().adjusted()
    q = d.copy_abs().quantize(Decimal(1).scaleb(exp - 14), rounding=ROUND_HALF_UP)
    if q.adjusted() > exp:  # rounding carried into a new digit (e.g. 9.99… → 10.0…)
        q = d.copy_abs().quantize(Decimal(1).scaleb(exp - 13), rounding=ROUND_HALF_UP)
    v = float(q)
    return -v if n < 0 else v


def _math_round(x: float) -> float:
    """Math.round: nearest integer, ties toward +Infinity."""
    if not math.isfinite(x):
        return x
    f = math.floor(x)
    return float(f + 1) if x - f >= 0.5 else float(f)


def _sign(x: float) -> float:
    if math.isnan(x):
        return math.nan
    if x == 0:
        return x
    return 1.0 if x > 0 else -1.0


def _or_zero(x: float) -> float:
    """`x || 0` for a number: NaN and ±0 become 0."""
    return 0.0 if (math.isnan(x) or x == 0) else x


def _round_half_away(n: float) -> float:
    c = _to_precision_15(n)
    return _sign(c) * _math_round(abs(c))


def to_paise(value: Any) -> float:
    n = js_number(value)
    if not math.isfinite(n):
        return 0.0
    return _or_zero(_round_half_away(n * 100))


def from_paise(paise: float) -> float:
    return paise / 100


def round2(value: Any) -> float:
    return from_paise(to_paise(value))


def percent_of_paise(paise: float, rate_percent: Any) -> float:
    return _or_zero(_round_half_away((paise * js_number(rate_percent)) / 100))


def gst_breakdown(taxable: Any, rate_percent: Any = 18, interstate: bool = False) -> dict:
    taxable_paise = to_paise(taxable)
    cgst = sgst = igst = 0.0
    if interstate:
        igst = percent_of_paise(taxable_paise, rate_percent)
    else:
        cgst = percent_of_paise(taxable_paise, js_number(rate_percent) / 2)
        sgst = cgst
    tax = cgst + sgst + igst
    return {
        "taxable": from_paise(taxable_paise),
        "cgst": from_paise(cgst),
        "sgst": from_paise(sgst),
        "igst": from_paise(igst),
        "tax": from_paise(tax),
        "total": from_paise(taxable_paise + tax),
    }


def sum_money(values: Iterable[Any]) -> float:
    acc = 0.0
    for v in values:
        acc = acc + to_paise(v)
    return from_paise(acc)
