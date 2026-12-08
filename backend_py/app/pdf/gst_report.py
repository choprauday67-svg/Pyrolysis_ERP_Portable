"""GST sales report PDF — port of exportGstSalesPdf in backend/controllers/reportController.js
(pdfkit) (Phase 5, step 8).

The report is drawn the way pdfkit drew it, so the output matches the
Express version: A4, 40 pt margins, the PDF standard fonts Helvetica and
Helvetica-Bold with pdfkit's AFM metrics and kerning (app/fonts/*.afm,
Adobe's freely distributable core-font metrics, as shipped with pdfkit),
pdfkit's line wrapper (word breaks, over-long words split by width,
automatic page continuation) and pdfkit's text encoding.

Known quirks of the original that are reproduced on purpose (listed in
docs/KNOWN_ISSUES.md for the final audit; fixing them would change the PDF):
  • "₹" is not in the standard fonts' WinAnsi encoding: pdfkit measured it as
    zero width and wrote the bytes 0x20 0xB9, which show as " ¹";
  • invoice_date is a timestamp, printed as JavaScript's Date#toString()
    ("Mon Nov 02 2026 00:00:00 GMT+0000 (Coordinated Universal Time)") in a
    45 pt column, so it wraps over several lines;
  • each row starts below the last column (Status) of the previous row, so
    rows whose other cells wrap overlap the next row.
"""

from __future__ import annotations

import datetime as dt
import io
import math
import struct
from pathlib import Path
from typing import Any

from reportlab.lib.colors import HexColor
from reportlab.pdfgen import canvas as rl_canvas

from ..jsonutil import js_number, js_string, js_to_fixed, js_truthy
from .engine import break_text

FONT_DIR = Path(__file__).resolve().parent.parent / "fonts"
PAGE_W, PAGE_H = 595.28, 841.89
MARGIN = 40

WIN_ANSI_MAP = {402: 131, 8211: 150, 8212: 151, 8216: 145, 8217: 146, 8218: 130, 8220: 147, 8221: 148, 8222: 132,
                8224: 134, 8225: 135, 8226: 149, 8230: 133, 8364: 128, 8240: 137, 8249: 139, 8250: 155, 710: 136,
                8482: 153, 338: 140, 339: 156, 732: 152, 352: 138, 353: 154, 376: 159, 381: 142, 382: 158}

# pdfkit's glyph names for the 256 WinAnsi codes.
CHARACTERS = [
    '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef',
    '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef',
    '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef',
    '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef', '.notdef',
    'space', 'exclam', 'quotedbl', 'numbersign', 'dollar', 'percent', 'ampersand', 'quotesingle',
    'parenleft', 'parenright', 'asterisk', 'plus', 'comma', 'hyphen', 'period', 'slash',
    'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven',
    'eight', 'nine', 'colon', 'semicolon', 'less', 'equal', 'greater', 'question',
    'at', 'A', 'B', 'C', 'D', 'E', 'F', 'G',
    'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O',
    'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W',
    'X', 'Y', 'Z', 'bracketleft', 'backslash', 'bracketright', 'asciicircum', 'underscore',
    'grave', 'a', 'b', 'c', 'd', 'e', 'f', 'g',
    'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o',
    'p', 'q', 'r', 's', 't', 'u', 'v', 'w',
    'x', 'y', 'z', 'braceleft', 'bar', 'braceright', 'asciitilde', '.notdef',
    'Euro', '.notdef', 'quotesinglbase', 'florin', 'quotedblbase', 'ellipsis', 'dagger', 'daggerdbl',
    'circumflex', 'perthousand', 'Scaron', 'guilsinglleft', 'OE', '.notdef', 'Zcaron', '.notdef',
    '.notdef', 'quoteleft', 'quoteright', 'quotedblleft', 'quotedblright', 'bullet', 'endash', 'emdash',
    'tilde', 'trademark', 'scaron', 'guilsinglright', 'oe', '.notdef', 'zcaron', 'ydieresis',
    'space', 'exclamdown', 'cent', 'sterling', 'currency', 'yen', 'brokenbar', 'section',
    'dieresis', 'copyright', 'ordfeminine', 'guillemotleft', 'logicalnot', 'hyphen', 'registered', 'macron',
    'degree', 'plusminus', 'twosuperior', 'threesuperior', 'acute', 'mu', 'paragraph', 'periodcentered',
    'cedilla', 'onesuperior', 'ordmasculine', 'guillemotright', 'onequarter', 'onehalf', 'threequarters', 'questiondown',
    'Agrave', 'Aacute', 'Acircumflex', 'Atilde', 'Adieresis', 'Aring', 'AE', 'Ccedilla',
    'Egrave', 'Eacute', 'Ecircumflex', 'Edieresis', 'Igrave', 'Iacute', 'Icircumflex', 'Idieresis',
    'Eth', 'Ntilde', 'Ograve', 'Oacute', 'Ocircumflex', 'Otilde', 'Odieresis', 'multiply',
    'Oslash', 'Ugrave', 'Uacute', 'Ucircumflex', 'Udieresis', 'Yacute', 'Thorn', 'germandbls',
    'agrave', 'aacute', 'acircumflex', 'atilde', 'adieresis', 'aring', 'ae', 'ccedilla',
    'egrave', 'eacute', 'ecircumflex', 'edieresis', 'igrave', 'iacute', 'icircumflex', 'idieresis',
    'eth', 'ntilde', 'ograve', 'oacute', 'ocircumflex', 'otilde', 'odieresis', 'divide',
    'oslash', 'ugrave', 'uacute', 'ucircumflex', 'udieresis', 'yacute', 'thorn', 'ydieresis\\',
]


def pdf_number(n: float) -> float:
    """pdfkit's PDFNumber(): the largest float32 that is <= n."""
    f = struct.unpack("<f", struct.pack("<f", n))[0]
    if f <= n:
        return f
    bits = struct.unpack("<I", struct.pack("<f", n))[0]
    bits = bits + 1 if n <= 0 else bits - 1
    return struct.unpack("<f", struct.pack("<I", bits))[0]


def _code_units(text: str) -> list[int]:
    data = text.encode("utf-16-be", "surrogatepass")
    return [int.from_bytes(data[i:i + 2], "big") for i in range(0, len(data), 2)]


class AfmFont:
    def __init__(self, name: str):
        self.name = name
        self.widths: dict[str, int] = {}
        self.kern: dict[tuple[str, str], int] = {}
        attrs: dict[str, str] = {}
        section = ""
        for line in (FONT_DIR / f"{name}.afm").read_text(encoding="latin-1").split("\n"):
            line = line.rstrip("\r")
            if line.startswith("Start"):
                section = line[5:].split()[0]
                continue
            if line.startswith("End"):
                section = ""
                continue
            if section == "FontMetrics":
                key, _, value = line.partition(" ")
                attrs.setdefault(key, value.strip())
            elif section == "CharMetrics" and (line.startswith("C ") or line.startswith("CH ")):
                fields = dict(part.strip().split(" ", 1) for part in line.split(";") if part.strip())
                self.widths[fields["N"].strip()] = int(fields["WX"])
            elif section == "KernPairs" and line.startswith("KPX"):
                _, left, right, amount = line.split()
                self.kern[(left, right)] = int(amount)
        bbox = [float(v) for v in attrs["FontBBox"].split()]
        self.ascender = float(attrs.get("Ascender", 0))
        self.descender = float(attrs.get("Descender", 0))
        self.line_gap = bbox[3] - bbox[1] - (self.ascender - self.descender)

    def glyphs(self, text: str) -> list[str]:
        out = []
        for code in _code_units(text):
            code = WIN_ANSI_MAP.get(code, code)
            out.append(CHARACTERS[code] if code < 256 else ".notdef")
        return out

    def advances(self, glyphs: list[str]) -> list[float]:
        return [self.widths.get(g, 0) + self.kern.get((g, glyphs[i + 1]) if i + 1 < len(glyphs) else (g, None), 0)
                for i, g in enumerate(glyphs)]

    def width_of_string(self, text: str, size: float) -> float:
        return sum(self.advances(self.glyphs(text))) * size / 1000

    def encode(self, text: str) -> list[str]:
        return [format(WIN_ANSI_MAP.get(code, code), "x") for code in _code_units(text)]

    def line_height(self, size: float, include_gap: bool = False) -> float:
        return (self.ascender + (self.line_gap if include_gap else 0) - self.descender) / 1000 * size


_FONTS: dict[str, AfmFont] = {}


def afm(name: str) -> AfmFont:
    if name not in _FONTS:
        _FONTS[name] = AfmFont(name)
    return _FONTS[name]


def _fmt(n: float) -> str:
    """pdfkit's number(): at most 6 decimals, no trailing zeros."""
    text = f"{round(n * 1e6) / 1e6:.6f}".rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


class PdfKitDocument:
    """The subset of pdfkit's PDFDocument the report uses."""

    def __init__(self):
        self.pages: list[list[tuple]] = [[]]
        self.x, self.y = float(MARGIN), float(MARGIN)
        self.font_name = "Helvetica"
        self.size = 12.0
        self.fill = "#000000"

    @property
    def font(self) -> AfmFont:
        return afm(self.font_name)

    def set_font(self, name: str) -> "PdfKitDocument":
        self.font_name = name
        return self

    def font_size(self, size: float) -> "PdfKitDocument":
        self.size = float(size)
        return self

    def fill_color(self, color: str) -> "PdfKitDocument":
        self.fill = color
        return self

    def line_height(self, include_gap: bool = False) -> float:
        return self.font.line_height(self.size, include_gap)

    def move_down(self, lines: float = 1) -> "PdfKitDocument":
        self.y += self.line_height(True) * lines
        return self

    def add_page(self) -> "PdfKitDocument":
        self.pages.append([])
        self.x, self.y = float(MARGIN), float(MARGIN)
        return self

    def rect_fill(self, x: float, y: float, w: float, h: float, color: str) -> None:
        self.fill = color
        self.pages[-1].append(("rect", x, y, w, h, color))

    def width_of_string(self, text: str) -> float:
        return self.font.width_of_string(text, self.size)

    # doc.text(text, [x, y], options)
    def text(self, text: Any, x: float | None = None, y: float | None = None, width: float | None = None,
             align: str = "left") -> "PdfKitDocument":
        if x is not None:
            self.x = float(x)
        if y is not None:
            self.y = float(y)
        if width is None:
            width = PAGE_W - self.x - MARGIN
        width = max(width, 0)
        text = "" if text is None else (text if isinstance(text, str) else js_string(text))
        self._wrap(text, width, align)
        return self

    def _wrap(self, text: str, line_width: float, align: str) -> None:
        start_x = self.x
        max_y = pdf_number(PAGE_H - MARGIN)
        state = {"space_left": line_width}

        def next_section():
            self.add_page()
            self.x = start_x

        if self.y > max_y or self.y + self.line_height(True) > max_y:
            next_section()
        buf = {"text": "", "width": 0.0, "wc": 0}

        def emit_line():
            self._fragment(buf["text"], self.x, self.y, align, line_width, buf["width"])
            self.y += self.line_height(True)

        def word_width(word: str) -> float:
            return pdf_number(self.width_of_string(word))

        def on_word(word: str, w: float, required: bool, last_required: bool | None) -> bool | None:
            if last_required is None or last_required:
                state["space_left"] = line_width
            fits = w <= state["space_left"]
            if fits:
                buf["text"] += word
                buf["width"] += w
                buf["wc"] += 1
            if required or not fits:
                lh = self.line_height(True)
                if required and w > state["space_left"]:
                    emit_line()
                    buf.update(text=word, width=w, wc=1)
                emit_line()
                if pdf_number(self.y + lh) > max_y:
                    next_section()
                if required:
                    state["space_left"] = line_width
                    buf.update(text="", width=0.0, wc=0)
                else:
                    state["space_left"] = line_width - w
                    buf.update(text=word, width=w, wc=1)
            else:
                state["space_left"] -= w
            return None

        last_required: bool | None = None
        for word, required in break_text(text):
            w = word_width(word)
            if w > line_width:
                lbk = last_required
                while word:
                    might_grow = False
                    if w > state["space_left"]:
                        n = math.ceil(state["space_left"] / (w / len(word)))
                        w = word_width(word[:n])
                        might_grow = w <= state["space_left"] and n < len(word)
                    else:
                        n = len(word)
                    must_shrink = w > state["space_left"] and n > 0
                    while must_shrink or might_grow:
                        if must_shrink:
                            n -= 1
                            w = word_width(word[:n])
                            must_shrink = w > state["space_left"] and n > 0
                        else:
                            n += 1
                            w = word_width(word[:n])
                            must_shrink = w > state["space_left"] and n > 0
                            might_grow = w <= state["space_left"] and n < len(word)
                    if n == 0 and state["space_left"] == line_width:
                        n = 1
                    on_word(word[:n], w, required or n < len(word), lbk)
                    lbk = False
                    word = word[n:]
                    w = word_width(word)
            else:
                on_word(word, w, required, last_required)
            last_required = required
        if buf["wc"] > 0:
            emit_line()
        self.x = start_x

    def _fragment(self, text: str, x: float, y: float, align: str, line_width: float, text_width: float) -> None:
        text = text.replace("\n", "")
        if not text:
            return
        if align == "right":
            x += line_width - self.width_of_string(text.rstrip())
        elif align == "center":
            x += line_width / 2 - text_width / 2
        dy = self.font.ascender / 1000 * self.size
        self.pages[-1].append(("text", x, y + dy, text, self.font_name, self.size, self.fill))

    def render(self) -> bytes:
        buf = io.BytesIO()
        c = rl_canvas.Canvas(buf, pagesize=(PAGE_W, PAGE_H), pageCompression=1, invariant=1)
        c.setCreator("Pyrolysis ERP")
        c.setProducer("Pyrolysis ERP (pdfkit-compatible layout)")
        for page in self.pages:
            for op in page:
                if op[0] == "rect":
                    _, x, y, w, h, color = op
                    c.setFillColor(HexColor(_hex(color)))
                    c.rect(x, PAGE_H - y - h, w, h, stroke=0, fill=1)
                else:
                    _, x, baseline, text, font_name, size, color = op
                    self._draw_text(c, x, PAGE_H - baseline, text, font_name, size, color)
            c.showPage()
        c.save()
        return buf.getvalue()

    @staticmethod
    def _draw_text(c, x: float, y: float, text: str, font_name: str, size: float, color: str) -> None:
        """Text as pdfkit wrote it: its hex encoding, kerning as TJ adjustments."""
        font = afm(font_name)
        c.setFillColor(HexColor(_hex(color)))
        c.setFont(font_name, size)  # registers the font resource on the page
        internal = c._doc.getInternalFontName(font_name)
        encoded = font.encode(text)
        glyphs = font.glyphs(text)
        advances = font.advances(glyphs)
        commands, last = [], 0
        for i, g in enumerate(glyphs):
            kern = advances[i] - font.widths.get(g, 0)
            if kern != 0:
                commands.append(f"<{''.join(encoded[last:i + 1])}> {_fmt(-kern)}")
                last = i + 1
        if last < len(glyphs):
            commands.append(f"<{''.join(encoded[last:])}> 0")
        c._code.append(f"BT 1 0 0 1 {_fmt(x)} {_fmt(y)} Tm {internal} {_fmt(size)} Tf [{' '.join(commands)}] TJ ET")


def _hex(color: str) -> str:
    color = color.strip()
    if len(color) == 4 and color.startswith("#"):
        color = "#" + "".join(ch * 2 for ch in color[1:])
    return color


DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def js_cell_text(value: Any) -> str:
    """`${value}` for a cell: a timestamp prints as Date#toString() on the UTC runtime."""
    if value is None:
        return ""
    if isinstance(value, dt.datetime):
        v = (value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)).astimezone(dt.timezone.utc)
        return (f"{DAYS[v.weekday()]} {MONTHS[v.month - 1]} {v.day:02d} {v.year:04d} "
                f"{v.hour:02d}:{v.minute:02d}:{v.second:02d} GMT+0000 (Coordinated Universal Time)")
    return js_string(value)


def format_currency(value: Any) -> str:
    """`₹ ${Number(value || 0).toFixed(2)}`."""
    return f"₹ {js_to_fixed(js_number(value if js_truthy(value) else 0), 2)}"


HEADERS = ["Invoice", "Date", "Customer", "GSTIN", "Taxable", "CGST", "SGST", "IGST", "Total", "Status"]
WIDTHS = [50, 45, 85, 85, 45, 35, 35, 35, 50, 45]


def gst_sales_pdf(report: list[dict], company: dict, date_from: str, date_to: str) -> bytes:
    doc = PdfKitDocument()
    doc.font_size(20).set_font("Helvetica-Bold").fill_color("#2c3e50") \
        .text(js_string(company.get("COMPANY_NAME") if js_truthy(company.get("COMPANY_NAME"))
                        else "Harit Mangal Industries").upper())
    doc.font_size(9).set_font("Helvetica").fill_color("#7f8c8d").text("Sustainable Energy & Pyrolysis Solutions")
    doc.move_down(0.5)

    address_x, address_y = doc.x, doc.y
    doc.font_size(8).fill_color("#34495e")
    address = company.get("COMPANY_ADDRESS")
    doc.text(address if js_truthy(address) else "Antri, Gwalior, Madhya Pradesh - 474006, India",
             address_x, address_y, width=300)
    gst = company.get("COMPANY_GST")
    doc.text(f"GSTIN: {js_string(gst) if js_truthy(gst) else '23AAACH7400M1ZZ'}")

    doc.font_size(16).set_font("Helvetica-Bold").fill_color("#2c3e50").text("GST SALES REPORT", 40, address_y,
                                                                            align="right")
    doc.font_size(10).set_font("Helvetica").fill_color("#7f8c8d").text(f"Range: {date_from} to {date_to}", 40,
                                                                       doc.y, align="right")
    doc.move_down(2)

    table_top = doc.y
    doc.rect_fill(40, table_top - 5, 515, 20, "#ecf0f1")
    x = 40.0
    doc.font_size(9).set_font("Helvetica-Bold").fill_color("#2c3e50")
    for header, width in zip(HEADERS, WIDTHS):
        doc.text(header, x, table_top, width=width)
        x += width
    doc.move_down(1)
    doc.set_font("Helvetica").fill_color("#000")

    for row in report:
        cells = [js_cell_text(row.get("invoice_number")), js_cell_text(row.get("invoice_date")),
                 js_cell_text(row.get("customer_name")), js_cell_text(row.get("gst_number")),
                 format_currency(row.get("taxable_amount")), format_currency(row.get("cgst")),
                 format_currency(row.get("sgst")), format_currency(row.get("igst")),
                 format_currency(row.get("total_amount")), js_cell_text(row.get("payment_status"))]
        row_x, row_y = 40.0, doc.y
        for value, width in zip(cells, WIDTHS):
            doc.text(value, row_x, row_y, width=width)
            row_x += width
        if doc.y > 750:  # "Handle pagination if row is too low"
            doc.add_page()
            doc.y = 40
        else:
            doc.move_down(0.5)

    doc.move_down(2)
    doc.font_size(9).set_font("Helvetica").fill_color("#7f8c8d") \
        .text("This is a computer-generated report and does not require a physical signature.", 40, doc.y,
              align="center")
    return doc.render()
