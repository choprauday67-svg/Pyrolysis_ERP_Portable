"""The embedded Roboto faces used by every PDF (invoice, GST register, payroll).

This was a port of the pdfmake layout engine; invoice.py and gst_report.py now
draw with reportlab directly, so only the font loader is left (2026-12-22).
"""

from __future__ import annotations

from pathlib import Path

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

FONT_DIR = Path(__file__).resolve().parent.parent / "fonts"


class FontFace:
    """An embedded TrueType face with pdfkit's metrics (hhea ascent/descent)."""

    def __init__(self, name: str, path: Path):
        self.name = name
        if name not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(TTFont(name, str(path)))
        data = path.read_bytes()
        tables = _ttf_tables(data)
        units = int.from_bytes(data[tables["head"] + 18:tables["head"] + 20], "big")
        hhea = tables["hhea"]
        scale = 1000 / units
        self.ascender = _int16(data, hhea + 4) * scale
        self.descender = _int16(data, hhea + 6) * scale
        self.line_gap = _int16(data, hhea + 8) * scale

    def width(self, text: str, size: float) -> float:
        return pdfmetrics.stringWidth(text, self.name, size)

    def line_height(self, size: float) -> float:
        return (self.ascender - self.descender) / 1000 * size


def _int16(data: bytes, offset: int) -> int:
    return int.from_bytes(data[offset:offset + 2], "big", signed=True)


def _ttf_tables(data: bytes) -> dict[str, int]:
    count = int.from_bytes(data[4:6], "big")
    out = {}
    for i in range(count):
        rec = 12 + 16 * i
        out[data[rec:rec + 4].decode("latin-1")] = int.from_bytes(data[rec + 8:rec + 12], "big")
    return out


_FACES: dict[tuple[bool, bool], FontFace] = {}


def roboto(bold: bool, italics: bool) -> FontFace:
    key = (bool(bold), bool(italics))
    if key not in _FACES:
        # pdfmake's Roboto set: bold is Roboto-Medium.
        file = {(False, False): "Roboto-Regular.ttf", (True, False): "Roboto-Medium.ttf",
                (False, True): "Roboto-Italic.ttf", (True, True): "Roboto-MediumItalic.ttf"}[key]
        _FACES[key] = FontFace("PdfRoboto-" + file[7:-4], FONT_DIR / file)
    return _FACES[key]
