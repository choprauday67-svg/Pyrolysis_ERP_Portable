"""GST tax-invoice PDF — port of backend/services/invoicePdfService.js (Phase 5, step 8).

`invoice_doc_definition()` builds the same pdfmake document definition the
Node service built (same texts, numbers, colours, widths, margins and table
layouts); app/pdf/engine.py lays it out with pdfmake's algorithms and the
same Roboto fonts. Values follow the JavaScript semantics of the original
(`||` fallbacks, Number(), toFixed, en-IN formatting, dates read with
`new Date()` and formatted in UTC like the production runtime).
"""

from __future__ import annotations

import datetime as dt
import math
import re
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from ..dates import js_date_parse
from ..intl import _group_indian, to_locale_string_en_in
from ..jsonutil import js_number, js_string, js_to_fixed, js_trim, js_truthy
from .engine import create_pdf

MONTHS_EN_IN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"]


# ── JS helpers ─────────────────────────────────────────────────────────────────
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


def fmt_cur(v: Any) -> str:
    """`₹ ${n.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`."""
    x = safe_number(v)
    negative = math.copysign(1.0, x) < 0 and x != 0
    d = Decimal(repr(abs(x))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    whole, _, frac = format(d, "f").partition(".")
    return f"₹ {'-' if negative else ''}{_group_indian(whole)}.{frac}"


def fmt_date(value: Any) -> str:
    """new Date(value).toLocaleDateString('en-IN', {day: '2-digit', month: 'short', year: 'numeric'}) in UTC."""
    if isinstance(value, dt.datetime):
        parsed = (value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)).astimezone(dt.timezone.utc)
    elif isinstance(value, dt.date):
        parsed = dt.datetime(value.year, value.month, value.day, tzinfo=dt.timezone.utc)
    else:
        parsed = js_date_parse(js_string(value))
    if parsed is None:
        return "Invalid Date"
    return f"{parsed.day:02d} {MONTHS_EN_IN[parsed.month - 1]} {parsed.year}"


_ONES = ["", "One ", "Two ", "Three ", "Four ", "Five ", "Six ", "Seven ", "Eight ", "Nine ", "Ten ", "Eleven ",
         "Twelve ", "Thirteen ", "Fourteen ", "Fifteen ", "Sixteen ", "Seventeen ", "Eighteen ", "Nineteen "]
_TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]
_WORDS_RE = re.compile(r"(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})\.(\d{2})")


def _pair(s: str) -> str:
    n = int(s)
    return _ONES[n] if n < 20 else _TENS[int(s[0])] + " " + _ONES[int(s[1])]


def number_to_words(num: Any) -> str:
    rounded = js_to_fixed(safe_number(num), 2)
    m = _WORDS_RE.fullmatch(("000000000" + rounded)[-12:])
    if not m:
        return "Zero Rupees Only"
    n = m.groups()
    out = ""
    out += _pair(n[0]) + "Crore " if int(n[0]) else ""
    out += _pair(n[1]) + "Lakh " if int(n[1]) else ""
    out += _pair(n[2]) + "Thousand " if int(n[2]) else ""
    out += _pair(n[3]) + "Hundred " if int(n[3]) else ""
    if int(n[4]):
        out += ("and " if out else "") + _pair(n[4]) + "Rupees "
    else:
        out += "Rupees " if out else ""
    out += (("and " if out else "") + _pair(n[5]) + "Paise ") if int(n[5]) else ""
    out = out.strip(" ")
    return out + " Only" if out else "Zero Rupees Only"


def derive_unit(item: dict | None) -> str:
    if not item:
        return "Units"
    unit = item.get("unit")
    if js_truthy(unit) and unit != "MT" and unit != "Units":
        return unit
    desc = js_string(_or(item.get("product_description"), item.get("commodity"), item.get("product_type"),
                         "")).lower()
    if "oil" in desc:
        return "Litre"
    for word in ("carbon", "steel", "wire", "tyre", "gas"):
        if word in desc:
            return "kg"
    if js_truthy(unit):
        return unit
    return "Units"


def normalize_item(item: dict) -> dict:
    quantity = safe_number(item.get("quantity"))
    rate = safe_number(item.get("rate"))
    taxable = round2(_or(safe_number(item.get("taxable_amount")), quantity * rate))
    cgst = round2(item.get("cgst"))
    sgst = round2(item.get("sgst"))
    igst = round2(item.get("igst"))
    tax_percent = safe_number(item.get("tax_percent"))
    if not cgst and not sgst and not igst:
        if tax_percent > 0:
            cgst = round2((tax_percent / 200) * taxable)
            sgst = round2((tax_percent / 200) * taxable)
        else:
            cgst = round2(0.09 * taxable)
            sgst = round2(0.09 * taxable)
    if igst > 0:
        cgst = sgst = 0.0
    return {
        "product_description": _or(item.get("product_description"), "-"),
        "hsn_code": _or(item.get("hsn_code"), "3811"),
        "unit": derive_unit(item),
        "tax_percent": _or(tax_percent, 18),
        "quantity": quantity,
        "rate": rate,
        "taxable_amount": taxable,
        "cgst": cgst,
        "sgst": sgst,
        "igst": igst,
        "total_amount": round2(taxable + cgst + sgst + igst),
    }


def compute_totals(items: list[dict]) -> dict:
    acc = {"taxable": 0.0, "cgst": 0.0, "sgst": 0.0, "igst": 0.0, "total": 0.0}
    for it in items:
        ni = normalize_item(it)
        acc["taxable"] += ni["taxable_amount"]
        acc["cgst"] += ni["cgst"]
        acc["sgst"] += ni["sgst"]
        acc["igst"] += ni["igst"]
        acc["total"] += ni["total_amount"]
    return {"taxable_amount": round2(acc["taxable"]), "cgst": round2(acc["cgst"]), "sgst": round2(acc["sgst"]),
            "igst": round2(acc["igst"]), "total_amount": round2(acc["total"])}


_POS_RE = re.compile(r"([^\n\r  ]*)\s\((\d{2})\)", re.ASCII)


def buyer_state_label(inv: dict) -> str:
    if js_truthy(inv.get("state")) or js_truthy(inv.get("state_code")):
        return f"{js_string(_or(inv.get('state'), 'Madhya Pradesh'))} ({js_string(_or(inv.get('state_code'), '23'))})"
    m = _POS_RE.fullmatch(js_string(_or(inv.get("place_of_supply"), "")))
    return f"{m.group(1)} ({m.group(2)})" if m else "Madhya Pradesh (23)"


def _fixed(v: Any) -> str:
    return js_to_fixed(safe_number(v), 2)


# ── Document definition ───────────────────────────────────────────────────────
def _box_layout(width: float, color: str) -> dict:
    return {"hLineWidth": lambda i, node: width, "vLineWidth": lambda i, node: width,
            "hLineColor": lambda i, node, *_: color, "vLineColor": lambda i, node, *_: color}


def invoice_doc_definition(invoice: dict, items: list[dict], settings_rows: list[dict] | None,
                           now: dt.datetime | None = None) -> dict:
    if not isinstance(items, list) or len(items) == 0:
        raise ValueError("At least one invoice item is required to generate PDF.")
    s: dict = {}
    for r in settings_rows or []:
        if r and js_truthy(r.get("setting_key")):
            s[r["setting_key"]] = r.get("setting_value")
    inv = invoice

    normalized = [normalize_item(i) for i in items]
    computed = compute_totals(items)
    stored_total = safe_number(inv.get("total_amount"))
    totals = {
        "taxable_amount": round2(inv.get("taxable_amount")), "cgst": round2(inv.get("cgst")),
        "sgst": round2(inv.get("sgst")), "igst": round2(inv.get("igst")), "total_amount": round2(stored_total),
    } if stored_total > 0 else computed

    inter = totals["igst"] > 0
    now = now or dt.datetime.now(dt.timezone.utc)
    inv_date = fmt_date(inv["invoice_date"]) if js_truthy(inv.get("invoice_date")) else fmt_date(now)
    due_date = fmt_date(inv["due_date"]) if js_truthy(inv.get("due_date")) else "-"

    company_name = _or(inv.get("company_name"), s.get("COMPANY_NAME"), "Harit Mangal Industries")
    company_address = _or(inv.get("company_address"), s.get("COMPANY_ADDRESS"),
                          "Antri, Gwalior, Madhya Pradesh - 474006, India")
    company_phone = _or(inv.get("company_phone"), s.get("COMPANY_PHONE"), "9926308444")
    company_gst = _or(inv.get("company_gst"), s.get("COMPANY_GST"), "23AAACH7400M1ZZ")

    payment_mode = js_trim(js_string(_or(inv.get("payment_mode"), inv.get("payment_method"), inv.get("mode"),
                                         s.get("DEFAULT_PAYMENT_MODE"), ""))).lower()
    bank_name = _or(inv.get("bank_name"), s.get("BANK_NAME"), None)
    account_holder = _or(inv.get("account_holder"), s.get("BANK_ACCOUNT_HOLDER"), None)
    account_no = _or(inv.get("account_number"), s.get("BANK_ACCOUNT_NO"), s.get("BANK_ACCOUNT_NUMBER"), None)
    ifsc = _or(inv.get("ifsc_code"), s.get("BANK_IFSC"), s.get("BANK_IFSC_CODE"), None)
    branch = _or(inv.get("branch"), s.get("BANK_BRANCH"), None)
    upi_id = _or(inv.get("upi_id"), s.get("UPI_ID"), s.get("COMPANY_UPI"), None)
    upi_qr = _or(inv.get("upi_qr"), s.get("UPI_QR_INFO"), None)
    payment_ref = js_trim(js_string(_or(inv.get("payment_reference"), inv.get("utr"), inv.get("transaction_id"),
                                        inv.get("ref"), "")))
    raw_method = _or(inv.get("payment_method"), inv.get("payment_mode"), inv.get("mode"), "")
    display_method = _or(raw_method, payment_mode.upper() if payment_mode else "Bank Transfer / NEFT")

    status_upper = js_string(_or(inv.get("payment_status"), "Pending")).upper()
    is_paid = status_upper == "PAID"
    status_bg = "#dcfce7" if is_paid else "#fef3c7"
    status_color = "#15803d" if is_paid else "#b45309"
    S = js_string

    def kv(width, keys, vals):
        return {"columns": [
            {"width": width, "text": keys, "fontSize": 7, "color": "#64748b", "lineHeight": 1.25},
            {"width": "*", "text": vals, "fontSize": 7, "bold": True, "color": "#0f172a", "lineHeight": 1.25},
        ]}

    def heading(text, color="#0f172a"):
        return {"text": text, "fontSize": 7.5, "bold": True, "color": color, "margin": [0, 0, 0, 3]}

    if is_paid:
        keys, vals = ["Payment Status:", "Payment Method:"], ["PAID (Settled)", S(display_method)]
        if payment_ref:
            keys.append("UTR / Trans. Ref:")
            vals.append(payment_ref)
        if js_truthy(bank_name) or js_truthy(account_no):
            keys.append("Beneficiary Bank:")
            vals.append(S(_or(bank_name, "Plant Accounts")) + (" (A/c " + S(account_no) + ")"
                                                                if js_truthy(account_no) else ""))
        elif js_truthy(upi_id):
            keys.append("UPI Settlement ID:")
            vals.append(S(upi_id))
        payment = [heading("PAYMENT DETAILS (SETTLED)", "#047857"), kv(85, "\n".join(keys), "\n".join(vals))]
    elif payment_mode == "cash":
        payment = [heading("PAYMENT METHOD: CASH SETTLEMENT"),
                   kv(85, "Payment Mode:\nStatus:", "Cash Payment\nCash on Delivery Scheduled")]
    elif payment_mode == "upi" or (js_truthy(upi_id) and not js_truthy(bank_name) and not js_truthy(account_no)):
        payment = [heading("PAYMENT METHOD: UPI / DIGITAL SETTLEMENT"),
                   kv(85, "Payment Mode:\nUPI ID / VPA:" + ("\nReference / Note:" if js_truthy(upi_qr) else "")
                      + "\nStatus:",
                      f"UPI Instant Transfer\n{S(_or(upi_id, 'Not provided'))}"
                      + (f"\n{S(upi_qr)}" if js_truthy(upi_qr) else "") + f"\n{status_upper}")]
    elif (js_truthy(bank_name) or js_truthy(account_no) or js_truthy(ifsc) or "bank" in payment_mode
          or "neft" in payment_mode or "rtgs" in payment_mode or "cheque" in payment_mode):
        payment = [heading("BANK SETTLEMENT DETAILS"),
                   kv(80, "Bank Name:\nAccount Name:\nAccount No:\nIFSC Code:\nBranch:\nStatus:",
                      f"{S(_or(bank_name, '-'))}\n{S(_or(account_holder, company_name))}\n{S(_or(account_no, '-'))}\n"
                      f"{S(_or(ifsc, '-'))}\n{S(_or(branch, '-'))}\n{status_upper}")]
    else:
        payment = [heading("PAYMENT DETAILS"),
                   {"text": "Payment details not configured. Please contact plant accounts.", "fontSize": 7,
                    "italics": True, "color": "#64748b"}]

    def th(text, alignment=None):
        cell = {"text": text, "style": "tableHeader"}
        if alignment:
            cell["alignment"] = alignment
        return cell

    header = [th("S.N.", "center"), th("Item Description & Specifications"), th("HSN/SAC", "center"),
              th("Qty", "right"), th("Unit", "center"), th("Rate (₹)", "right"), th("Taxable Val (₹)", "right"),
              th("IGST (₹)", "right") if inter else th("CGST (₹)", "right"),
              th("Total (₹)", "right") if inter else th("SGST (₹)", "right")]
    if not inter:
        header.append(th("Total (₹)", "right"))
    body = [header]
    for index, item in enumerate(normalized):
        bg = "#f8fafc" if index % 2 == 1 else "#ffffff"

        def cell(text, alignment=None, **extra):
            c = {"text": text}
            if alignment:
                c["alignment"] = alignment
            c.update({"fillColor": bg, "fontSize": 8})
            c.update(extra)
            return c

        total_cell = {"text": _fixed(item["total_amount"]), "bold": True, "alignment": "right", "fillColor": bg,
                      "fontSize": 8, "color": "#0f172a"}
        row = [cell(str(index + 1), "center"), cell(item["product_description"]),
               cell(_or(item["hsn_code"], "-"), "center"),
               cell(to_locale_string_en_in(js_number(item["quantity"])), "right"),
               cell(_or(item["unit"], "Units"), "center"), cell(_fixed(item["rate"]), "right"),
               cell(_fixed(item["taxable_amount"]), "right"),
               cell(_fixed(item["igst"]), "right") if inter else cell(_fixed(item["cgst"]), "right"),
               total_cell if inter else cell(_fixed(item["sgst"]), "right")]
        if not inter:
            row.append(dict(total_cell))
        body.append(row)

    col_widths = [22, "*", 45, 35, 30, 52, 62, 52, 70] if inter else [20, "*", 42, 32, 28, 46, 56, 46, 46, 62]
    border = [True, True, True, True]

    def card(fill, border_color, stack, margin):
        return {"fillColor": fill, "border": border, "borderColor": [border_color] * 4, "stack": stack,
                "margin": margin}

    def meta_row(label, value, **extra):
        v = {"text": value, "fontSize": 7.5, "color": "#0f172a"}
        v.update(extra)
        return [{"text": label, "bold": True, "fontSize": 7.5, "color": "#475569"}, v]

    def dispatch_row(label, value, **extra):
        v = {"text": value, "fontSize": 7, "color": "#0f172a"}
        if extra.get("bold"):
            v = {"text": value, "fontSize": 7, "bold": True, "color": "#0f172a"}
        return [{"text": label, "color": "#64748b", "fontSize": 7}, v]

    summary = [[{"text": "Total Taxable Amount:", "style": "summaryLabel"},
                {"text": fmt_cur(totals["taxable_amount"]), "style": "summaryVal", "alignment": "right"}]]
    if inter:
        summary.append([{"text": "Integrated Tax (IGST 18%):", "style": "summaryLabel"},
                        {"text": fmt_cur(totals["igst"]), "style": "summaryVal", "alignment": "right"}])
    else:
        summary.append([{"text": "Central Tax (CGST 9%):", "style": "summaryLabel"},
                        {"text": fmt_cur(totals["cgst"]), "style": "summaryVal", "alignment": "right"}])
        summary.append([{"text": "State Tax (SGST 9%):", "style": "summaryLabel"},
                        {"text": fmt_cur(totals["sgst"]), "style": "summaryVal", "alignment": "right"}])
    summary.append([{"text": "Total GST Amount:", "style": "summaryLabel"},
                    {"text": fmt_cur(totals["igst"] if inter else (totals["cgst"] + totals["sgst"])),
                     "style": "summaryVal", "alignment": "right"}])
    summary.append([{"text": "TOTAL INVOICE VALUE:", "style": "grandTotalLabel", "fillColor": "#ecfdf5"},
                    {"text": fmt_cur(totals["total_amount"]), "style": "grandTotalVal", "alignment": "right",
                     "fillColor": "#ecfdf5"}])

    challan = S(_or(inv.get("challan_number"), "-")) + (
        " / " + S(inv["challan_date"]) if js_truthy(inv.get("challan_date")) else "")

    return {
        "pageSize": "A4",
        "pageOrientation": "portrait",
        "pageMargins": [32, 30, 32, 30],
        "defaultStyle": {"font": "Roboto", "fontSize": 8.5, "color": "#1e293b", "lineHeight": 1.15},
        "styles": {
            # letterSpacing is not a pdfmake property (it has no effect), kept as in Node.
            "companyName": {"fontSize": 15, "bold": True, "color": "#0f172a", "letterSpacing": 0.5},
            "invoiceBadge": {"fontSize": 13, "bold": True, "color": "#065f46", "letterSpacing": 1},
            "cardTitle": {"fontSize": 8, "bold": True, "color": "#065f46", "letterSpacing": 0.5},
            "tableHeader": {"fontSize": 7.5, "bold": True, "color": "#ffffff", "fillColor": "#0f172a"},
            "summaryLabel": {"fontSize": 8, "color": "#475569"},
            "summaryVal": {"fontSize": 8, "bold": True, "color": "#0f172a"},
            "grandTotalLabel": {"fontSize": 9.5, "bold": True, "color": "#065f46"},
            "grandTotalVal": {"fontSize": 10.5, "bold": True, "color": "#065f46"},
        },
        "content": [
            {"columns": [
                {"width": "*", "stack": [
                    {"text": company_name, "style": "companyName"},
                    {"text": "Green Energy & Pyrolysis Resource Recycling Plant", "fontSize": 7.5,
                     "color": "#059669", "bold": True, "margin": [0, 1, 0, 3]},
                    {"text": company_address, "fontSize": 7.5, "color": "#334155"},
                    {"margin": [0, 2, 0, 0], "text": [
                        {"text": "GSTIN: ", "bold": True, "color": "#0f172a", "fontSize": 7.5},
                        {"text": company_gst, "bold": True, "color": "#065f46", "fontSize": 7.5},
                        {"text": "  |  Phone: ", "bold": True, "color": "#0f172a", "fontSize": 7.5},
                        {"text": company_phone, "fontSize": 7.5, "color": "#334155"},
                    ]},
                ]},
                {"width": 175, "stack": [
                    {"table": {"widths": ["*"], "body": [[card("#ecfdf5", "#a7f3d0", [
                        {"text": "TAX INVOICE", "style": "invoiceBadge", "alignment": "center"},
                        {"text": "ORIGINAL FOR RECIPIENT", "fontSize": 6.5, "color": "#047857", "bold": True,
                         "alignment": "center", "margin": [0, 1, 0, 0]},
                    ], [3, 3, 3, 3])]]},
                     "layout": _box_layout(1, "#a7f3d0")},
                    {"margin": [0, 4, 0, 0], "table": {"widths": [65, "*"], "body": [
                        meta_row("Invoice No:", _or(inv.get("invoice_number"), "INV-DRAFT"), bold=True),
                        meta_row("Invoice Date:", inv_date),
                        meta_row("Due Date:", due_date),
                        [{"text": "Status:", "bold": True, "fontSize": 7.5, "color": "#475569"},
                         {"text": f" {status_upper} ", "fontSize": 7, "bold": True, "color": status_color,
                          "fillColor": status_bg, "alignment": "center"}],
                    ]}, "layout": "noBorders"},
                ]},
            ], "margin": [0, 0, 0, 8]},

            {"table": {"widths": ["*"], "body": [[{"text": "", "fillColor": "#059669", "height": 2}]]},
             "layout": "noBorders", "margin": [0, 0, 0, 8]},

            {"columns": [
                {"width": "*", "table": {"widths": ["*"], "body": [[card("#f8fafc", "#cbd5e1", [
                    {"text": "BILLED TO (BUYER DETAILS)", "style": "cardTitle", "margin": [0, 0, 0, 3]},
                    {"text": _or(inv.get("customer_name"), "Cash Sale / Unregistered Buyer"), "bold": True,
                     "fontSize": 8.5, "color": "#0f172a"},
                    {"text": _or(inv.get("address"), "-"), "fontSize": 7.5, "color": "#334155",
                     "margin": [0, 1, 0, 1]},
                    {"margin": [0, 1, 0, 0], "text": [
                        {"text": "GSTIN: ", "bold": True, "fontSize": 7.5, "color": "#0f172a"},
                        {"text": _or(inv.get("gst_number"), "URP (Unregistered)"), "fontSize": 7.5,
                         "color": "#065f46", "bold": True},
                    ]},
                    {"margin": [0, 1, 0, 0], "text": [
                        {"text": "State: ", "color": "#64748b", "fontSize": 7},
                        {"text": buyer_state_label(inv), "fontSize": 7, "color": "#334155"},
                        {"text": "   Phone: ", "color": "#64748b", "fontSize": 7},
                        {"text": _or(inv.get("phone"), "-"), "fontSize": 7, "color": "#334155"},
                    ]},
                ], [6, 5, 6, 5])]]}, "layout": _box_layout(0.75, "#cbd5e1")},
                {"width": 195, "table": {"widths": ["*"], "body": [[card("#f8fafc", "#cbd5e1", [
                    {"text": "DISPATCH & TRANSPORT DETAILS", "style": "cardTitle", "margin": [0, 0, 0, 3]},
                    {"table": {"widths": [65, "*"], "body": [
                        dispatch_row("E-Way Bill No:", _or(inv.get("eway_bill_number"), "-"), bold=True),
                        dispatch_row("Vehicle No:", _or(inv.get("vehicle_number"), "-")),
                        dispatch_row("Transporter:", _or(inv.get("transport_name"), "-")),
                        dispatch_row("Place of Supply:", _or(inv.get("place_of_supply"),
                                                             _or(inv.get("state"), "Madhya Pradesh"))),
                        dispatch_row("Challan No/Date:", challan),
                    ]}, "layout": "noBorders"},
                ], [6, 5, 6, 5])]]}, "layout": _box_layout(0.75, "#cbd5e1"), "margin": [8, 0, 0, 0]},
            ], "margin": [0, 0, 0, 8]},

            {"table": {"headerRows": 1, "widths": col_widths, "body": body}, "layout": {
                "hLineWidth": lambda i, node: 1 if (i == 0 or i == 1 or i == len(node["table"]["body"])) else 0.5,
                "vLineWidth": lambda i, node: 0.5,
                "hLineColor": lambda i, node, *_: "#0f172a" if i == 1 else (
                    "#cbd5e1" if (i == 0 or i == len(node["table"]["body"])) else "#e2e8f0"),
                "vLineColor": lambda i, node, *_: "#e2e8f0",
                "paddingLeft": lambda i, node: 4, "paddingRight": lambda i, node: 4,
                "paddingTop": lambda i, node: 3.5, "paddingBottom": lambda i, node: 3.5,
            }, "margin": [0, 0, 0, 8]},

            {"columns": [
                {"width": "*", "stack": [
                    {"table": {"widths": ["*"], "body": [[card("#f0fdf4", "#bbf7d0", [
                        {"text": "INVOICE AMOUNT IN WORDS:", "fontSize": 7, "bold": True, "color": "#047857"},
                        {"text": number_to_words(totals["total_amount"]), "bold": True, "fontSize": 7.5,
                         "color": "#065f46", "margin": [0, 1, 0, 0]},
                    ], [5, 4, 5, 4])]]}, "layout": _box_layout(0.75, "#bbf7d0"), "margin": [0, 0, 0, 6]},
                    {"table": {"widths": ["*"], "body": [[card("#f8fafc", "#cbd5e1", payment, [5, 4, 5, 4])]]},
                     "layout": _box_layout(0.75, "#cbd5e1")},
                ]},
                {"width": 200, "table": {"widths": [105, "*"], "body": summary}, "layout": {
                    "hLineWidth": lambda i, node: 1 if (i == 0 or i == len(node["table"]["body"]) - 1
                                                        or i == len(node["table"]["body"])) else 0.5,
                    "vLineWidth": lambda i, node: 0.5,
                    "hLineColor": lambda i, node, *_: "#059669" if i == len(node["table"]["body"]) else "#cbd5e1",
                    "vLineColor": lambda i, node, *_: "#e2e8f0",
                    "paddingLeft": lambda i, node: 6, "paddingRight": lambda i, node: 6,
                    "paddingTop": lambda i, node: 3.5, "paddingBottom": lambda i, node: 3.5,
                }, "margin": [8, 0, 0, 0]},
            ], "margin": [0, 0, 0, 10]},

            {"columns": [
                {"width": "*", "stack": [
                    {"text": "TERMS & CONDITIONS:", "fontSize": 7, "bold": True, "color": "#475569"},
                    {"text": "1. Goods once sold will not be accepted back or exchanged.\n2. Interest @ 18% p.a. "
                             "will be levied on payments delayed beyond the due date.\n3. All disputes are subject "
                             "to Gwalior (M.P.) jurisdiction only.",
                     "fontSize": 6.5, "color": "#64748b", "lineHeight": 1.25, "margin": [0, 1, 0, 0]},
                ]},
                {"width": 175, "stack": [
                    {"text": f"For {S(company_name)}", "fontSize": 7.5, "bold": True, "alignment": "right",
                     "color": "#0f172a"},
                    {"text": "", "margin": [0, 12, 0, 12]},
                    {"text": "Authorised Signatory", "fontSize": 7, "bold": True, "color": "#475569",
                     "alignment": "right"},
                ]},
            ]},
        ],
    }


def generate_invoice_pdf(invoice: dict, items: list[dict], settings_rows: list[dict] | None,
                         now: dt.datetime | None = None) -> bytes:
    """generateInvoicePdf(): settings_rows is None when the settings query failed (ignored, as in Node)."""
    return create_pdf(invoice_doc_definition(invoice, items, settings_rows, now))
