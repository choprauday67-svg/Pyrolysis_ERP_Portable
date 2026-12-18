"""GST tax-invoice PDF in the plant's own invoice format (the "AHBRICKS" reference
invoice, December 2026): one ruled frame per page with

  header      logo, "Original Copy", ITC note, TAX INVOICE, company name,
              address, GSTIN, Tel/email (all from the COMPANY_* settings;
              nothing is invented when a setting is missing)
  details     Invoice No. / Dated / Place of Supply / Reverse Charge / GR/RR No.
              beside Transport / Vehicle No. / Station / E-Way Bill No.
  parties     Billed to and Shipped to (the same party: the ERP stores one),
              with Party PAN (from the GSTIN), mobile, state, pincode, GSTIN
  items       S.N., Description, HSN/SAC, Qty., Unit, List Price, Discount,
              Price, Amount
  totals      sub-total, Add CGST/SGST or IGST per rate, Rounded Off (always
              0.00: the total is the stored one, which is what the buyer paid),
              Grand Total with total quantity
  footer      HSN/SAC tax summary, amount in words, declaration, bank details
              (app/payment_details, a warning when missing), terms, receiver's
              signature, "for <company> / Authorised Signatory"

Long invoices continue on further pages: every page repeats the header,
details, parties and the item columns; the totals and footer close the last
page. Cancelled and draft invoices carry a large CANCELLED / DRAFT mark.

Drawn straight on a reportlab canvas (the layout needs an image and merged
cells, which the pdfmake port in engine.py does not support) with the Roboto
fonts in app/fonts. Coordinates below are points from the top-left corner of
the page, taken from the reference (a US Letter PDF); the same layout is
printed on A4, centred, with the extra height given to the item rows.
"""

from __future__ import annotations

import datetime as dt
import io
import math
import re
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas as rl_canvas

from .. import gst, payment_details
from ..dates import js_date_parse
from ..intl import _group_indian
from ..jsonutil import js_number, js_string, js_trim, js_truthy
from ..money import sum_money
from .engine import roboto

LOGO = Path(__file__).with_name("logo-mark.png")
PAGE_W, PAGE_H = A4  # 595.28 x 841.89
REF_W = 612.0                     # the reference page width (US Letter) the x positions come from
X_SHIFT = (REF_W - PAGE_W) / 2    # centres that layout on A4

# Frame and rules (reference geometry)
FL, FR, FT = 28.9, 587.3, 28.6
FB = PAGE_H - 34.3                # frame bottom: the reference margin, on the taller A4 page
MID = 304.7                       # details / parties divider
HEADER_RULE, DETAILS_RULE, PARTIES_RULE = 142.0, 213.4, 355.7
TABLE_TOP, TABLE_HEAD_BOTTOM = 378.4, 413.6
COLS = [51.6, 216.6, 260.8, 301.0, 337.3, 401.7, 453.8, 518.2]  # item column rules
AMOUNT_RULE = 518.2
LINE = 11.9                       # line pitch of 10 pt / 8 pt rows
ROW_PAD = 7.3                     # first item row below the column heads
CONTINUED_BAND = 18.0             # "Continued..." strip on non-final pages
DESC_X, DESC_W = 53.6, 160.0
DESC_MAX_LINES = 12
RULE_WIDTH = 0.5

INK = HexColor("#000000")
STANDARD_RATES = (0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40)

DECLARATION = ("WE DECLARE THAT THIS INVOICE SHOWS THE ACTUAL PRICE OF GOODS DESCRIBED AND THAT "
               "ALL PARTICULARS ARE TRUE AND CORRECT")
TERMS = ["E.& O.E.", "1. Goods once sold will not be taken back.",
         "2. Interest @ 18% p.a. will be charged if the payment", "is not made within the stipulated time.",
         "3. Subject to 'GWALIOR' Jurisdiction only."]


# ── Values ─────────────────────────────────────────────────────────────────────
def _or(*values: Any) -> Any:
    """a || b || c."""
    for v in values[:-1]:
        if js_truthy(v):
            return v
    return values[-1]


def safe_number(v: Any) -> float:
    n = js_number(v)
    return n if math.isfinite(n) else 0.0


def round2(v: Any) -> float:
    """Math.round((safeNumber(v) + Number.EPSILON) * 100) / 100."""
    x = (safe_number(v) + 2.220446049250313e-16) * 100
    return math.floor(x + 0.5) / 100


def _text(v: Any) -> str:
    """A stored text value for printing: '' for null/blank, whitespace collapsed per line."""
    if v is None or not js_truthy(v):
        return ""
    return js_trim(js_string(v))


def fmt_amount(v: Any) -> str:
    """38280 → '38,280.00' (en-IN grouping, two decimals, half away from zero)."""
    x = safe_number(v)
    negative = x < 0
    d = Decimal(repr(abs(x))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    whole, _, frac = format(d, "f").partition(".")
    return f"{'-' if negative else ''}{_group_indian(whole)}.{frac}"


def fmt_rate(v: float) -> str:
    return f"{v:.2f}"


def fmt_date(value: Any) -> str:
    """dd-mm-yyyy of the stored invoice date (read in UTC, like the earlier PDF)."""
    if isinstance(value, dt.datetime):
        parsed = (value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)).astimezone(dt.timezone.utc)
    elif isinstance(value, dt.date):
        parsed = dt.datetime(value.year, value.month, value.day, tzinfo=dt.timezone.utc)
    else:
        parsed = js_date_parse(js_string(value))
    if parsed is None:
        return ""
    return f"{parsed.day:02d}-{parsed.month:02d}-{parsed.year}"


_ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
         "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"]
_TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]


def _below_hundred(n: int) -> list[str]:
    if n < 20:
        return [_ONES[n]] if n else []
    return [_TENS[n // 10]] + ([_ONES[n % 10]] if n % 10 else [])


def _indian_words(n: int) -> list[str]:
    """Words in the Indian system (Crore, Lakh, Thousand, Hundred)."""
    if n == 0:
        return []
    out: list[str] = []
    crore, n = divmod(n, 10_000_000)
    if crore:
        out += _indian_words(crore) + ["Crore"]
    lakh, n = divmod(n, 100_000)
    if lakh:
        out += _below_hundred(lakh) + ["Lakh"]
    thousand, n = divmod(n, 1000)
    if thousand:
        out += _below_hundred(thousand) + ["Thousand"]
    hundred, n = divmod(n, 100)
    if hundred:
        out += [_ONES[hundred], "Hundred"]
    return out + _below_hundred(n)


def amount_in_words(v: Any) -> str:
    """45170 → 'Rupees Forty Five Thousand One Hundred Seventy Only' (paise as '... and Forty Paise')."""
    paise_total = int(Decimal(repr(abs(safe_number(v)))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) * 100)
    rupees, paise = divmod(paise_total, 100)
    words = " ".join(_indian_words(rupees)) or "Zero"
    if paise:
        words += " and " + " ".join(_below_hundred(paise)) + " Paise"
    return f"Rupees {words} Only"


def derive_unit(item: dict | None) -> str:
    """The item's unit; older rows without one get the unit their product is sold in."""
    if not item:
        return ""
    unit = item.get("unit")
    if js_truthy(unit) and unit != "MT" and unit != "Units":
        return js_string(unit)
    desc = js_string(_or(item.get("product_description"), item.get("commodity"), item.get("product_type"),
                         "")).lower()
    if "oil" in desc:
        return "Litre"
    for word in ("carbon", "steel", "wire", "tyre", "gas"):
        if word in desc:
            return "kg"
    return js_string(unit) if js_truthy(unit) else ""


def _tax_rate(taxable: float, tax: float, fallback: Any) -> float:
    """The GST rate of a line, read back from its stored amounts (rows keep no rate)."""
    if taxable > 0:
        rate = tax / taxable * 100
        nearest = min(STANDARD_RATES, key=lambda r: abs(r - rate))
        return float(nearest) if abs(nearest - rate) < 0.1 else round(rate, 2)
    f = safe_number(fallback)
    return f if f > 0 else 0.0


def normalize_item(item: dict) -> dict:
    quantity = safe_number(item.get("quantity"))
    rate = safe_number(item.get("rate"))
    taxable = round2(_or(safe_number(item.get("taxable_amount")), quantity * rate))
    cgst, sgst, igst = round2(item.get("cgst")), round2(item.get("sgst")), round2(item.get("igst"))
    if igst > 0:
        cgst = sgst = 0.0
    return {
        "description": _text(item.get("product_description")) or "-",
        "hsn": _text(item.get("hsn_code")),
        "unit": derive_unit(item),
        "quantity": quantity,
        "rate": rate,
        "taxable": taxable,
        "cgst": cgst, "sgst": sgst, "igst": igst,
        "tax_rate": _tax_rate(taxable, cgst + sgst + igst, item.get("tax_percent")),
    }


def party_pan(gstin: str) -> str:
    """Characters 3–12 of a valid GSTIN are the holder's PAN."""
    g = gst.normalize_gstin(gstin)
    return g[2:12] if gst.is_valid_gstin(g) else ""


def party_state(inv: dict) -> str:
    g = gst.normalize_gstin(inv.get("gst_number"))
    if gst.is_valid_gstin(g):
        return gst.place_of_supply(g[:2]) or ""
    return _text(inv.get("place_of_supply"))


def _place_of_supply(inv: dict) -> str:
    """'Uttar Pradesh (09)' as stored; a bare state code is spelt out; missing → the buyer's state."""
    place = _text(inv.get("place_of_supply"))
    code = gst.resolve_state_code(place) if re.fullmatch(r"\d{1,2}", place, re.ASCII) else None
    return (gst.place_of_supply(code) if code else place) or party_state(inv)


_PIN_RE = re.compile(r"(?<!\d)([1-9]\d{5})(?!\d)", re.ASCII)


def party_pincode(address: str) -> str:
    """The last six-digit PIN code written in the address, if any."""
    found = _PIN_RE.findall(address or "")
    return found[-1] if found else ""


# ── Drawing helpers ────────────────────────────────────────────────────────────
REG, BOLD, ITAL, BOLD_ITAL = roboto(False, False), roboto(True, False), roboto(False, True), roboto(True, True)


def _wrap(text: str, face, size: float, width: float) -> list[str]:
    """Word-wrap each line of text to width; words longer than a line are split."""
    out: list[str] = []
    for para in (text or "").replace("\r\n", "\n").split("\n"):
        words = para.split()
        if not words:
            continue
        line = ""
        for word in words:
            while face.width(word, size) > width:  # hard-break a very long word
                cut = len(word)
                while cut > 1 and face.width(word[:cut], size) > width:
                    cut -= 1
                if line:
                    out.append(line)
                    line = ""
                out.append(word[:cut])
                word = word[cut:]
            candidate = f"{line} {word}" if line else word
            if face.width(candidate, size) <= width:
                line = candidate
            else:
                out.append(line)
                line = word
        if line:
            out.append(line)
    return out


def _clip(text: str, face, size: float, width: float) -> str:
    if face.width(text, size) <= width:
        return text
    while text and face.width(text + "…", size) > width:
        text = text[:-1]
    return text + "…"


class _Page:
    def __init__(self, c: rl_canvas.Canvas):
        self.c = c

    def text(self, x: float, top: float, s: str, face=REG, size: float = 10, align: str = "left",
             width: float | None = None, min_size: float | None = None) -> None:
        """Draws s with its top edge at `top`; shrinks it (down to min_size) or clips it to width."""
        if not s:
            return
        if width is not None:
            if min_size is not None:
                while size > min_size and face.width(s, size) > width:
                    size = max(min_size, size - 0.25)
            s = _clip(s, face, size, width)
        w = face.width(s, size)
        if align == "right":
            x -= w
        elif align == "center":
            x -= w / 2
        self.c.setFont(face.name, size)
        self.c.setFillColor(INK)
        self.c.drawString(x, PAGE_H - (top + size * 0.93), s)

    def hline(self, x1: float, x2: float, y: float) -> None:
        self.c.line(x1, PAGE_H - y, x2, PAGE_H - y)

    def vline(self, x: float, y1: float, y2: float) -> None:
        self.c.line(x, PAGE_H - y1, x, PAGE_H - y2)


# ── Page parts ─────────────────────────────────────────────────────────────────
def _draw_header(p: _Page, co: dict, page_no: int, pages: int) -> None:
    if LOGO.exists():
        p.c.drawImage(str(LOGO), 33.4, PAGE_H - 101.5, width=68, height=68, mask="auto",
                      preserveAspectRatio=True)
    p.text(585, 33.2, "Original Copy", ITAL, 10, align="right")
    if pages > 1:
        p.text(585, 46, f"Page {page_no} of {pages}", ITAL, 8, align="right")
    cx = 306
    p.text(cx, 45.1, "( Input Tax Credit is available to a taxable person against this copy )", BOLD, 8,
           align="center")
    p.text(cx, 57.0, "TAX INVOICE", BOLD, 11, align="center")
    w = BOLD.width("TAX INVOICE", 11)
    p.hline(cx - w / 2 - 1, cx + w / 2 + 1, 69.6)
    p.text(cx, 69.5, co["name"], BOLD, 18, align="center", width=400, min_size=12)

    size, lines = 10.0, _wrap(co["address"], REG, 10, 400)
    if len(lines) > 2:
        size = 8.5
        lines = _wrap(co["address"], REG, size, 400)
    pitch = LINE if size == 10 else 10.0
    y = 88.6
    for line in lines[:3]:
        p.text(cx, y, line, REG, size, align="center")
        y += pitch
    if co["gst"]:
        p.text(cx, y, f"GSTIN : {co['gst']}", BOLD, 10, align="center")
        y += LINE
    contact = "   ".join(part for part in (f"Tel. : {co['phone']}" if co["phone"] else "",
                                            f"email : {co['email']}" if co["email"] else "") if part)
    p.text(cx, y, contact, BOLD_ITAL, 8, align="center", width=540, min_size=6.5)


def _kv(p: _Page, x_label: float, x_value: float, top: float, label: str, value: str, width: float,
        face=REG) -> None:
    p.text(x_label, top, label, REG, 10)
    p.text(x_value, top, f": {value}" if value else ":", face, 10, width=width, min_size=7)


def _draw_details(p: _Page, inv: dict, details: dict) -> None:
    left = [("Invoice No.", details["number"]), ("Dated", details["date"]),
            ("Place of Supply", details["place"]), ("Reverse Charge", "N"), ("GR/RR No.", details["gr_rr"])]
    right = [("Transport", details["transport"]), ("Vehicle No.", details["vehicle"]),
             ("Station", details["station"]), ("E-Way Bill No.", details["eway"])]
    for i, (label, value) in enumerate(left):
        _kv(p, 33.4, 119.1, 147.7 + i * LINE, label, value, MID - 121)
    for i, (label, value) in enumerate(right):
        _kv(p, 308.1, 393.7, 147.7 + i * LINE, label, value, FR - 396)


def _draw_party(p: _Page, x_label: float, x_value: float, title: str, party: dict) -> None:
    p.text(x_label, 219.1, title, BOLD_ITAL, 10)
    width = (MID - 4.4) - x_label if x_label < MID else (FR - 4) - x_label
    p.text(x_label, 231.0, party["name"], REG, 10, width=width, min_size=8)
    size, lines = 10.0, _wrap(party["address"], REG, 10, width)
    while len(lines) > 4 and size > 8:
        size -= 0.5
        lines = _wrap(party["address"], REG, size, width)
    if len(lines) > 4:
        lines = lines[:3] + [_clip(" ".join(lines[3:]), REG, size, width)]
    for i, line in enumerate(lines):
        p.text(x_label, 242.9 + i * LINE, line, REG, size)
    rows = [("Party PAN", party["pan"]), ("Party Mobile No", party["phone"]), ("State", party["state"]),
            ("Party Pincode", party["pincode"]), ("GSTIN / UIN", party["gstin"])]
    vw = (MID - 3) - x_value if x_value < MID else (FR - 3) - x_value
    for i, (label, value) in enumerate(rows):
        _kv(p, x_label, x_value, 290.6 + i * LINE, label, value, vw)


def _draw_table_head(p: _Page) -> None:
    top = 385.2
    p.text(33.7, top, "S.N.", BOLD, 7)
    p.text(DESC_X, top, "Description of Goods", BOLD, 8)
    p.text(218.6, top, "HSN/SAC", BOLD, 8)
    p.text(218.6, top + LINE, "Code", BOLD, 8)
    p.text(298.7, top, "Qty.", BOLD, 8, align="right")
    p.text(303.0, top, "Unit", BOLD, 8)
    p.text(398.7, top, "List Price", BOLD, 8, align="right")
    p.text(403.7, top, "Discount", BOLD, 8)
    p.text(515.5, top, "Price", BOLD, 8, align="right")
    p.text(581.3, top, "Amount (₹)", BOLD, 8, align="right")


def _item_lines(item: dict) -> list[str]:
    lines = _wrap(item["description"], REG, 8, DESC_W) or ["-"]
    if len(lines) > DESC_MAX_LINES:
        lines = lines[:DESC_MAX_LINES - 1] + [_clip(" ".join(lines[DESC_MAX_LINES - 1:]), REG, 8, DESC_W)]
    return lines


def _draw_item(p: _Page, top: float, sn: int, item: dict, lines: list[str]) -> None:
    p.text(48.1, top, f"{sn}.", REG, 8, align="right")
    for i, line in enumerate(lines):
        p.text(DESC_X, top + i * LINE, line, REG, 8)
    p.text(218.6, top, item["hsn"], REG, 8, width=40, min_size=6)
    p.text(299.4, top, fmt_amount(item["quantity"]), REG, 8, align="right", width=37, min_size=5.5)
    p.text(303.0, top, item["unit"], REG, 8, width=33, min_size=6)
    p.text(398.7, top, fmt_amount(item["rate"]), REG, 8, align="right", width=60, min_size=6)
    p.text(405.5, top, "0.00", REG, 8)
    p.text(432.0, top, "%", REG, 8)
    p.text(515.5, top, fmt_amount(item["rate"]), REG, 8, align="right", width=60, min_size=6)
    p.text(580.0, top, fmt_amount(item["taxable"]), REG, 8, align="right", width=60, min_size=6)


def _draw_frame(p: _Page, items_bottom: float) -> None:
    p.c.setLineWidth(RULE_WIDTH)
    p.c.setStrokeColor(INK)
    p.c.rect(FL, PAGE_H - FB, FR - FL, FB - FT, stroke=1, fill=0)
    for y in (HEADER_RULE, DETAILS_RULE, PARTIES_RULE, TABLE_TOP, TABLE_HEAD_BOTTOM, items_bottom):
        p.hline(FL, FR, y)
    p.vline(MID, HEADER_RULE, PARTIES_RULE)
    for x in COLS:
        p.vline(x, TABLE_TOP, items_bottom)


def _draw_mark(c: rl_canvas.Canvas, mark: str | None) -> None:
    if not mark:
        return
    c.saveState()
    c.setFillColor(HexColor("#dc2626" if mark == "CANCELLED" else "#64748b"), alpha=0.22)
    c.translate(REF_W / 2, PAGE_H / 2)
    c.rotate(35)
    c.setFont(BOLD.name, 84 if mark == "CANCELLED" else 110)
    c.drawCentredString(0, -30, mark)
    c.restoreState()


# ── Totals and footer (last page) ──────────────────────────────────────────────
def _tax_groups(items: list[dict], totals: dict, inter: bool) -> list[tuple[str, float, float]]:
    """[(label, rate, amount)] for the 'Add :' lines: one IGST line, or CGST and SGST, per GST rate."""
    rates: dict[float, list[dict]] = {}
    for it in items:
        rates.setdefault(it["tax_rate"], []).append(it)
    out = []
    single = len(rates) == 1
    for rate in sorted(rates):
        group = rates[rate]
        if inter:
            amount = totals["igst"] if single else sum_money(i["igst"] for i in group)
            out.append(("IGST", rate, amount))
        else:
            cgst = totals["cgst"] if single else sum_money(i["cgst"] for i in group)
            sgst = totals["sgst"] if single else sum_money(i["sgst"] for i in group)
            out.append(("CGST", rate / 2, cgst))
            out.append(("SGST", rate / 2, sgst))
    return out


def _hsn_summary(items: list[dict], inter: bool) -> list[dict]:
    groups: dict[tuple[str, float], list[dict]] = {}
    for it in items:
        groups.setdefault((it["hsn"], it["tax_rate"]), []).append(it)
    out = []
    for (hsn, rate), group in groups.items():
        row = {"hsn": hsn, "rate": rate, "taxable": sum_money(i["taxable"] for i in group)}
        if inter:
            row["igst"] = sum_money(i["igst"] for i in group)
            row["tax"] = row["igst"]
        else:
            row["cgst"] = sum_money(i["cgst"] for i in group)
            row["sgst"] = sum_money(i["sgst"] for i in group)
            row["tax"] = sum_money([row["cgst"], row["sgst"]])
        out.append(row)
    return out


def _rate_label(rate: float) -> str:
    return f"{rate:g}%"


def _footer_height(tax_lines: int, hsn_rows: int, word_lines: int) -> float:
    totals_block = 5.7 + LINE * (2 + tax_lines) + 6.2
    return totals_block + 247.2 + LINE * (hsn_rows - 1 + word_lines - 1)


def _draw_footer(p: _Page, top: float, ctx: dict) -> None:
    inter, totals = ctx["inter"], ctx["totals"]
    tax_lines, hsn_rows, words = ctx["tax_lines"], ctx["hsn_rows"], ctx["words"]
    F = top
    tb = 5.7 + LINE * (2 + len(tax_lines)) + 6.2
    G = F + tb

    # totals block
    p.text(580.6, F + 5.7, fmt_amount(totals["taxable_amount"]), BOLD, 8, align="right")
    y = F + 5.7 + LINE
    for label, rate, amount in tax_lines:
        p.text(294.8, y, "Add", ITAL, 8)
        p.text(318.0, y, f":  {label}", ITAL, 8)
        p.text(448.4, y, f"@   {fmt_rate(rate)} %", ITAL, 8)
        p.text(580.4, y, fmt_amount(amount), REG, 8, align="right")
        y += LINE
    p.text(294.8, y, "Less", ITAL, 8)
    p.text(318.0, y, ":  Rounded Off (-)", ITAL, 8)
    p.text(580.4, y, "0.00", REG, 8, align="right")
    p.hline(FL, FR, G)
    p.vline(AMOUNT_RULE, F, G + 22.1)

    # grand total row
    p.text(252.0, G + 5.7, "Grand Total", BOLD, 8, align="right")
    if ctx["total_qty"] is not None:
        p.text(299.0, G + 6.0, fmt_amount(ctx["total_qty"]), BOLD, 7, align="right", width=40, min_size=5)
        p.text(303.0, G + 5.7, ctx["total_unit"], BOLD, 8, width=33, min_size=6)
        p.hline(258.8, 299.1, G + 22.1)
    p.text(510.0, G + 4.4, "₹", BOLD, 10)
    p.text(580.6, G + 5.7, fmt_amount(totals["total_amount"]), BOLD, 8.5, align="right")
    p.hline(AMOUNT_RULE, FR, G + 22.1)

    # HSN/SAC summary
    h = G + 29.5
    cols = ([("HSN/SAC", 33.4, "l"), ("Tax Rate", 73.7, "l"), ("Taxable Amt.", 170.1, "r"),
             ("IGST Amt.", 215.0, "r"), ("Total Tax", 262.5, "r")] if inter else
            [("HSN/SAC", 33.4, "l"), ("Tax Rate", 73.7, "l"), ("Taxable Amt.", 170.1, "r"),
             ("CGST Amt.", 215.0, "r"), ("SGST Amt.", 262.5, "r"), ("Total Tax", 310.0, "r")])
    for label, x, align in cols:
        p.text(x, h, label, BOLD, 7.5, align="right" if align == "r" else "left")
        w = BOLD.width(label, 7.5)
        x0 = x - w if align == "r" else x
        p.hline(x0, x0 + w, G + 39.7)
    for i, row in enumerate(ctx["hsn"]):
        ry = G + 40.8 + i * LINE
        values = [row["hsn"], _rate_label(row["rate"]), fmt_amount(row["taxable"])]
        values += [fmt_amount(row["igst"])] if inter else [fmt_amount(row["cgst"]), fmt_amount(row["sgst"])]
        values.append(fmt_amount(row["tax"]))
        for (label, x, align), value in zip(cols, values):
            p.text(x, ry, value, REG, 8, align="right" if align == "r" else "left",
                   width=38 if label == "HSN/SAC" else None)

    wy = G + 40.8 + LINE * (hsn_rows - 1) + 23.3
    for i, line in enumerate(words):
        p.text(33.4, wy + i * LINE, line, BOLD, 10)
    D = wy + 18.1 + LINE * (len(words) - 1)

    # declaration
    p.hline(FL, FR, D)
    p.text(306, D + 5.7, "Declaration", BOLD, 11, align="center")
    w = BOLD.width("Declaration", 11)
    p.hline(306 - w / 2 - 1, 306 + w / 2 + 1, D + 18.3)
    p.text(306, D + 19.8, DECLARATION, REG, 7.5, align="center", width=550, min_size=6)

    # bank details
    B = D + 35.7
    p.hline(FL, FR, B)
    p.text(33.4, B + 5.7, "Bank Details", BOLD, 10)
    p.text(101.8, B + 5.7, ":", BOLD, 10)
    bank = ctx["bank"]
    if bank["bank_name"] or bank["ifsc"] or bank["account_number"]:
        first = "   ".join(x for x in (f"BANK : {bank['bank_name']}" if bank["bank_name"] else "",
                                       f"IFS CODE:{bank['ifsc']}" if bank["ifsc"] else "") if x)
        second = "   ".join(x for x in (f"A/C NO :{bank['account_number']}" if bank["account_number"] else "",
                                        f"UPI : {bank['upi_id']}" if bank["upi_id"] else "") if x)
        p.text(113.1, B + 5.7, first, REG, 10, width=470, min_size=7)
        p.text(113.1, B + 17.6, second, REG, 10, width=470, min_size=7)
        if not (bank["bank_name"] and bank["ifsc"] and bank["account_number"]):
            p.text(583, B + 23.0, "Bank details incomplete — please contact plant accounts.", ITAL, 7,
                   align="right")
    else:
        p.text(113.1, B + 5.7, "Not configured. Please contact plant accounts before paying.", ITAL, 10)
        if bank["upi_id"]:
            p.text(113.1, B + 17.6, f"UPI : {bank['upi_id']}", REG, 10, width=470, min_size=7)

    # terms and signatures
    T = B + 35.8
    p.hline(FL, FR, T)
    p.vline(276.7, T, FB)
    p.text(33.4, T + 5.6, "Terms & Conditions", BOLD, 6.5)
    p.hline(33.4, 33.4 + BOLD.width("Terms & Conditions", 6.5), T + 14.6)
    for i, line in enumerate(TERMS):
        p.text(33.4, T + 17.5 + i * LINE, line, REG, 8)
    p.text(278.6, T + 5.6, "Receiver's Signature", BOLD, 7)
    p.text(359.1, T + 5.6, ":", BOLD, 8)
    p.hline(276.9, FR, T + 34.0)
    if ctx["company"]:
        p.text(583, T + 41.3, f"for {ctx['company']}", BOLD, 10, align="right", width=300, min_size=7)
    p.text(575.1, T + 77.1, "Authorised Signatory", BOLD, 10, align="right")


# ── Document ───────────────────────────────────────────────────────────────────
def _settings_map(settings_rows: list[dict] | None) -> dict:
    s: dict = {}
    for r in settings_rows or []:
        if r and js_truthy(r.get("setting_key")):
            s[r["setting_key"]] = r.get("setting_value")
    return s


def _paginate(heights: list[float], cap_last: float, cap_cont: float) -> list[list[int]]:
    """Item indexes per page: continuation pages take what fits; the last page keeps room for the totals."""
    pages: list[list[int]] = []
    i, n = 0, len(heights)
    while i < n and sum(heights[i:]) > cap_last:
        j, used = i, 0.0
        while j < n and used + heights[j] <= cap_cont:
            used += heights[j]
            j += 1
        if j == n:
            # Everything left fits here: keep back the tail that fits beside the totals
            # (none when the totals fill the last page).
            j = next(k for k in range(i, n + 1) if sum(heights[k:]) <= cap_last)
        pages.append(list(range(i, max(j, i + 1))))
        i = max(j, i + 1)
    pages.append(list(range(i, n)))
    return pages


def generate_invoice_pdf(invoice: dict, items: list[dict], settings_rows: list[dict] | None,
                         now: dt.datetime | None = None) -> bytes:
    """The invoice PDF. settings_rows is None when the settings query failed (company and bank
    details then print blank / as not configured)."""
    if not isinstance(items, list) or len(items) == 0:
        raise ValueError("At least one invoice item is required to generate PDF.")
    s = _settings_map(settings_rows)
    inv = invoice
    lines = [normalize_item(i) for i in items]

    stored_total = safe_number(inv.get("total_amount"))
    if stored_total > 0:
        totals = {k: round2(inv.get(k)) for k in ("taxable_amount", "cgst", "sgst", "igst", "total_amount")}
    else:
        totals = {"taxable_amount": sum_money(i["taxable"] for i in lines),
                  "cgst": sum_money(i["cgst"] for i in lines), "sgst": sum_money(i["sgst"] for i in lines),
                  "igst": sum_money(i["igst"] for i in lines)}
        totals["total_amount"] = sum_money([totals["taxable_amount"], totals["cgst"], totals["sgst"],
                                            totals["igst"]])
    inter = totals["igst"] > 0

    company = {"name": _text(s.get("COMPANY_NAME")), "address": _text(s.get("COMPANY_ADDRESS")),
               "gst": _text(s.get("COMPANY_GST")), "phone": _text(s.get("COMPANY_PHONE")),
               "email": _text(s.get("COMPANY_EMAIL"))}
    now = now or dt.datetime.now(dt.timezone.utc)
    details = {
        "number": _text(inv.get("invoice_number")),
        "date": fmt_date(inv["invoice_date"]) if js_truthy(inv.get("invoice_date")) else fmt_date(now),
        "place": _place_of_supply(inv),
        "gr_rr": _text(inv.get("gr_rr_number")), "transport": _text(inv.get("transport_name")),
        "vehicle": _text(inv.get("vehicle_number")), "station": _text(inv.get("station")),
        "eway": _text(inv.get("eway_bill_number")),
    }
    address = _text(inv.get("address"))
    party = {"name": _text(inv.get("customer_name")), "address": address,
             "pan": party_pan(inv.get("gst_number")), "phone": _text(inv.get("phone")),
             "state": party_state(inv), "pincode": party_pincode(address),
             "gstin": _text(inv.get("gst_number"))}

    units = {i["unit"] for i in lines}
    ctx = {
        "inter": inter, "totals": totals, "company": company["name"],
        "tax_lines": _tax_groups(lines, totals, inter), "hsn": _hsn_summary(lines, inter),
        "words": _wrap(amount_in_words(totals["total_amount"]), BOLD, 10, 550),
        "total_qty": sum_money(i["quantity"] for i in lines) if len(units) == 1 else None,
        "total_unit": next(iter(units)) if len(units) == 1 else "",
        "bank": payment_details.from_settings(s),
    }
    ctx["hsn_rows"] = len(ctx["hsn"])
    footer_h = _footer_height(len(ctx["tax_lines"]), ctx["hsn_rows"], len(ctx["words"]))
    footer_top = FB - footer_h

    status = js_string(_or(inv.get("payment_status"), ""))
    mark = ("CANCELLED" if status == "Cancelled"
            else "DRAFT" if status == "Draft" or details["number"].startswith("DRAFT-") else None)

    item_lines = [_item_lines(i) for i in lines]
    heights = [LINE * len(ls) for ls in item_lines]
    first_row = TABLE_HEAD_BOTTOM + ROW_PAD
    cap_last = max(0.0, footer_top - first_row - 3)
    cap_cont = (FB - CONTINUED_BAND) - first_row - 3
    pages = _paginate(heights, cap_last, cap_cont)

    buf = io.BytesIO()
    c = rl_canvas.Canvas(buf, pagesize=A4, pageCompression=1, invariant=1)
    c.setTitle(f"Tax Invoice {details['number']}".strip())
    c.setAuthor(company["name"])
    c.setCreator("Harit Mangal ERP")
    for page_no, idxs in enumerate(pages, start=1):
        c.translate(-X_SHIFT, 0)
        p = _Page(c)
        last = page_no == len(pages)
        items_bottom = footer_top if last else FB - CONTINUED_BAND
        _draw_frame(p, items_bottom)
        _draw_header(p, company, page_no, len(pages))
        _draw_details(p, inv, details)
        _draw_party(p, 33.4, 119.1, "Billed to   :", party)
        _draw_party(p, 308.1, 393.7, "Shipped to :", party)
        _draw_table_head(p)
        y = first_row
        for i in idxs:
            _draw_item(p, y, i + 1, lines[i], item_lines[i])
            y += heights[i]
        if last:
            _draw_footer(p, footer_top, ctx)
        else:
            p.text(583, FB - CONTINUED_BAND + 5, "Continued on next page...", ITAL, 8, align="right")
        _draw_mark(c, mark)
        c.showPage()
    c.save()
    return buf.getvalue()
