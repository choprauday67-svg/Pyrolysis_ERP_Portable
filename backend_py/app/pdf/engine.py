"""A small port of the pdfmake 0.3 layout engine, for the invoice PDF (Phase 5, step 8).

Express rendered invoices with pdfmake (backend/services/invoicePdfService.js
→ pdfmake → pdfkit). This module lays out the same kind of document
definition with the same algorithms, ported from pdfmake's sources
(DocumentContext, ElementWriter/PageElementWriter, LayoutBuilder,
TableProcessor, TextInlines/TextBreaker, Line, columnCalculator), and draws
it with reportlab using the same embedded Roboto fonts.

Supported (everything the invoice uses): text (strings and inline arrays),
stack, columns, tables (fixed and '*' widths, layouts as functions or the
named 'noBorders' layout, per-cell border/borderColor/fillColor, headerRows
repeated on new pages, rows broken across pages), margins, named styles,
inherited style properties, alignment, lineHeight, automatic page breaks.
Not supported: colSpan/rowSpan, 'auto' widths, images, lists, snaking
columns, absolute positions, decorations.

Known differences from pdfkit output (not byte-identical):
  • text widths come from the fonts' advance widths without kerning (pdfkit
    applies the fonts' kerning), so a line can be a fraction of a point
    narrower; wrapping only changes when a word is within that margin of
    the cell edge;
  • line-break opportunities follow the common UAX #14 cases (after spaces,
    after '-' and '/' unless a digit follows, explicit newlines) instead of
    the full Unicode table;
  • "star" columns always share the remaining width (pdfmake also falls back
    to minimum widths when a single word is wider than the whole table).
"""

from __future__ import annotations

import copy
import io
import math
import re
from pathlib import Path
from typing import Any, Callable

from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as rl_canvas

INF = math.inf
FONT_DIR = Path(__file__).resolve().parent.parent / "fonts"
A4 = (595.28, 841.89)  # pdfkit's A4 in points

STYLE_PROPS = ("font", "fontSize", "bold", "italics", "alignment", "color", "lineHeight", "fillColor",
               "fillOpacity", "characterSpacing", "noWrap", "preserveLeadingSpaces", "preserveTrailingSpaces")

_COLORS = {"black": "#000000", "white": "#ffffff"}


# ── Fonts ──────────────────────────────────────────────────────────────────────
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


# ── Styles (StyleContextStack) ─────────────────────────────────────────────────
class StyleStack:
    def __init__(self, styles: dict, default: dict):
        self.styles = styles or {}
        self.default = default or {}
        self.stack: list[Any] = []

    def push_node(self, node: Any) -> int:
        if not isinstance(node, dict):
            return 0
        pushed = 0
        style = node.get("style")
        if style is not None:
            for name in (style if isinstance(style, list) else [style]):
                self.stack.append(name)
                pushed += 1
        own = {k: node[k] for k in STYLE_PROPS if k in node and node[k] is not None}
        if own:
            self.stack.append(own)
            pushed += 1
        return pushed

    def pop(self, count: int) -> None:
        if count:
            del self.stack[-count:]

    def get(self, prop: str, default: Any = None) -> Any:
        for item in reversed(self.stack):
            source = self.styles.get(item) if isinstance(item, str) else item
            if source and source.get(prop) is not None:
                return source[prop]
        value = self.default.get(prop)
        return default if value is None else value

    def item_get(self, item: dict, prop: str, default: Any = None) -> Any:
        if item.get(prop) is not None:
            return item[prop]
        return self.get(prop, default)


def node_margin(node: Any, styles: dict) -> list[float] | None:
    if not isinstance(node, dict):
        return None
    margin = None
    style = node.get("style")
    for name in (style if isinstance(style, list) else ([style] if style else [])):
        s = styles.get(name) or {}
        if s.get("margin") is not None:
            margin = s["margin"]
    if node.get("margin") is not None:
        margin = node["margin"]
    if margin is None:
        return None
    if isinstance(margin, (int, float)):
        return [margin] * 4
    if len(margin) == 2:
        return [margin[0], margin[1], margin[0], margin[1]]
    return list(margin)


# ── Text (TextBreaker, TextInlines, Line) ──────────────────────────────────────
_LEADING = re.compile(r"^\s+")
_TRAILING = re.compile(r"\s+$")


_NO_BREAK_BEFORE = set(")]}!?,.:;/")


def break_text(text: str) -> list[tuple[str, bool]]:
    """Line-break opportunities as the npm `linebreak` package reports them (the
    common UAX #14 cases): (word including its trailing spaces or newline, required)."""
    out: list[tuple[str, bool]] = []
    start, n = 0, len(text)
    for i, ch in enumerate(text):
        nxt = text[i + 1] if i + 1 < n else ""
        if ch == "\n":
            out.append((text[start:i + 1], True))
            start = i + 1
            continue
        if not nxt:
            break
        brk = False
        if ch.isspace() and not nxt.isspace():
            brk = nxt not in _NO_BREAK_BEFORE  # LB13: no break before ) ] } ! ? , . : ; /
        elif ch in "-/\u2013\u2014" and not nxt.isdigit() and not nxt.isspace() and i > start:
            brk = True
        if brk:
            out.append((text[start:i + 1], False))
            start = i + 1
    if start < n:
        out.append((text[start:], False))
    return out


def split_words(text: Any) -> list[dict]:
    """pdfmake TextBreaker splitWords(): words with their trailing spaces; a newline ends a line."""
    text = "" if text is None else str(text)
    if text == "":
        return [{"text": ""}]
    words = []
    for word, required in break_text(text):
        if required or word.endswith("\n") or word.endswith("\r"):
            words.append({"text": re.sub(r"(\r?\n|\r)$", "", word), "lineEnd": True})
        else:
            words.append({"text": word})
    return words


def _flatten(text: Any) -> list:
    items = text if isinstance(text, list) else [text]
    out = []
    for item in items:
        if isinstance(item, dict) and isinstance(item.get("text"), list):
            out.extend(_flatten(item["text"]))
        elif isinstance(item, list):
            out.extend(_flatten(item))
        else:
            out.append(item)
    return out


def build_inlines(text: Any, stack: StyleStack) -> list[dict]:
    texts = _flatten(text)
    results: list[dict] = []
    last_word = None
    for idx, item in enumerate(texts):
        style = {}
        if isinstance(item, dict):
            words = split_words(item.get("text"))
            style = {k: item[k] for k in STYLE_PROPS if k in item and item[k] is not None}
        else:
            words = split_words(item)
        if last_word is not None and words:
            if len(split_words(last_word + words[0]["text"])) == 1:
                results[-1]["noNewLine"] = True
        for w in words:
            r = {"text": w["text"], **style}
            if w.get("lineEnd"):
                r["lineEnd"] = True
            results.append(r)
        last_word = None
        if idx + 1 < len(texts) and words and not words[-1].get("lineEnd"):
            last_word = words[-1]["text"]
    for item in results:
        face = roboto(stack.item_get(item, "bold", False), stack.item_get(item, "italics", False))
        item["font"] = face
        item["alignment"] = stack.item_get(item, "alignment", "left")
        item["fontSize"] = stack.item_get(item, "fontSize", 12)
        item["color"] = stack.item_get(item, "color", "black")
        line_height = stack.item_get(item, "lineHeight", 1)
        item["width"] = face.width(item["text"], item["fontSize"])
        item["height"] = face.line_height(item["fontSize"]) * line_height
        item["leadingCut"] = 0
        m = _LEADING.match(item["text"])
        if m:
            item["leadingCut"] += face.width(m.group(0), item["fontSize"])
        item["trailingCut"] = 0
        m = _TRAILING.search(item["text"])
        if m:
            item["trailingCut"] = face.width(m.group(0), item["fontSize"])
    return results


class Line:
    def __init__(self, max_width: float):
        self.max_width = max_width
        self.leading_cut = 0.0
        self.trailing_cut = 0.0
        self.inline_widths = 0.0
        self.inlines: list[dict] = []
        self.new_line_forced = False
        self.x = 0.0
        self.y = 0.0

    def add_inline(self, inline: dict) -> None:
        if not self.inlines:
            self.leading_cut = inline.get("leadingCut", 0)
        self.trailing_cut = inline.get("trailingCut", 0)
        inline["x"] = self.inline_widths - self.leading_cut
        self.inlines.append(inline)
        self.inline_widths += inline["width"]
        if inline.get("lineEnd"):
            self.new_line_forced = True

    def height(self) -> float:
        return max([i.get("height", 0) for i in self.inlines] + [0])

    def ascender_height(self) -> float:
        return max([i["font"].ascender / 1000 * i["fontSize"] for i in self.inlines] + [0])

    def width(self) -> float:
        return self.inline_widths - self.leading_cut - self.trailing_cut

    def available_width(self) -> float:
        return self.max_width - self.width()

    def has_space_for(self, inline: dict, next_inlines: list[dict]) -> bool:
        if not self.inlines:
            return True
        if self.new_line_forced:
            return False
        width = inline["width"]
        trailing = inline.get("trailingCut", 0)
        if inline.get("noNewLine"):
            for nxt in next_inlines:
                width += nxt["width"]
                trailing += nxt.get("trailingCut", 0)
                if not nxt.get("noNewLine"):
                    break
        return (self.inline_widths + width - self.leading_cut - trailing) <= self.max_width

    def clone(self) -> "Line":
        c = copy.copy(self)
        return c


# ── DocumentContext ────────────────────────────────────────────────────────────
def _bottom_most(c1: dict, c2: dict) -> dict:
    if c1["page"] > c2["page"]:
        r = c1
    elif c2["page"] > c1["page"]:
        r = c2
    else:
        r = c1 if c1["y"] > c2["y"] else c2
    return {"page": r["page"], "x": r["x"], "y": r["y"], "ah": r["ah"], "aw": r["aw"]}


class Context:
    def __init__(self):
        self.pages: list[dict] = []
        self.margins: dict | None = None
        self.x = 0.0
        self.y = 0.0
        self.aw = 0.0
        self.ah = 0.0
        self.page = -1
        self.snapshots: list[dict] = []
        self.background_length: list[int] = []
        self.last_column_width = 0.0
        self.margin_x_top_parent = None
        self.height = 0.0

    def state(self) -> dict:
        return {"page": self.page, "x": self.x, "y": self.y, "ah": self.ah, "aw": self.aw}

    def begin_column_group(self, margin_x_top_parent, bottom_by_page) -> None:
        self.snapshots.append({"x": self.x, "y": self.y, "ah": self.ah, "aw": self.aw, "page": self.page,
                               "bottom_by_page": bottom_by_page if bottom_by_page is not None else {},
                               "bottom_most": self.state(), "last_column_width": self.last_column_width})
        self.last_column_width = 0.0
        if margin_x_top_parent:
            self.margin_x_top_parent = margin_x_top_parent

    def update_bottom_by_page(self) -> None:
        if not self.snapshots:
            return
        bbp = self.snapshots[-1]["bottom_by_page"]
        bbp[self.page] = max(bbp.get(self.page, -5e-324), self.y)

    def begin_column(self, width: float, offset: float) -> None:
        saved = self.snapshots[-1]
        saved["bottom_most"] = _bottom_most(self.state(), saved["bottom_most"])
        self.page = saved["page"]
        self.x = self.x + self.last_column_width + (offset or 0)
        self.y = saved["y"]
        self.aw = width
        self.ah = saved["ah"]
        self.last_column_width = width

    def complete_column_group(self, height=None) -> dict:
        saved = self.snapshots.pop()
        saved["bottom_most"] = _bottom_most(self.state(), saved["bottom_most"])
        self.x = saved["x"]
        y = saved["bottom_most"]["y"]
        if height:
            if saved["page"] == saved["bottom_most"]["page"]:
                y = max(y, saved["y"] + height)
            else:
                y += height
        self.y = y
        self.page = saved["bottom_most"]["page"]
        self.aw = saved["aw"]
        self.ah = saved["bottom_most"]["ah"]
        if height:
            self.ah -= y - saved["bottom_most"]["y"]
        self.height = saved["bottom_most"]["y"] - saved["y"]
        self.last_column_width = saved["last_column_width"]
        return saved["bottom_by_page"]

    def add_margin(self, left: float, right: float) -> None:
        self.x += left
        self.aw -= left + (right or 0)

    def move_down(self, offset: float) -> bool:
        self.y += offset
        self.ah -= offset
        return self.ah > 0

    def current_page(self) -> dict | None:
        return self.pages[self.page] if 0 <= self.page < len(self.pages) else None

    def initialize_page(self) -> None:
        size = self.current_page()["size"]
        self.y = self.margins["top"]
        self.ah = size[1] - self.margins["top"] - self.margins["bottom"]
        target = self.snapshots[0] if self.snapshots else None
        width = size[0] - self.margins["left"] - self.margins["right"]
        if target is not None:
            if self.margin_x_top_parent:
                width -= self.margin_x_top_parent[0] + self.margin_x_top_parent[1]
            target["aw"] = width
        else:
            self.aw = width

    def add_page(self, size, margins: dict | None = None) -> None:
        if margins is not None:
            self.margins = margins
            self.x = margins["left"]
            self.aw = size[0] - margins["left"] - margins["right"]
        self.pages.append({"items": [], "size": size})
        self.background_length.append(0)
        self.page = len(self.pages) - 1
        self.initialize_page()

    def move_to_next_page(self) -> dict:
        prev_page, prev_y = self.page, self.y
        if self.snapshots:
            bm = self.snapshots[-1].get("bottom_most")
            if bm and bm["y"]:
                prev_y = max(self.y, bm["y"])
        if self.page + 1 >= len(self.pages):
            aw = self.aw
            self.add_page(self.current_page()["size"])
            self.aw = aw
        else:
            self.page += 1
            self.initialize_page()
        return {"prevPage": prev_page, "prevY": prev_y, "y": self.y}


# ── Writer (ElementWriter + PageElementWriter) ─────────────────────────────────
def _offset_vector(v: dict, x: float, y: float) -> None:
    if v["type"] == "line":
        v["x1"] += x
        v["x2"] += x
        v["y1"] += y
        v["y2"] += y
    else:
        v["x"] += x
        v["y"] += y


class Writer:
    def __init__(self, context: Context):
        self._context = context
        self.context_stack: list[Context] = []
        self.transaction_level = 0
        self.original_x = 0.0
        self.repeatables: list[dict] = []
        self.listeners: list[Callable[[dict], None]] = []

    def context(self) -> Context:
        return self._context

    def emit_page_changed(self, data: dict) -> None:
        for fn in list(self.listeners):
            fn(data)

    # ElementWriter
    def _add_line(self, line: Line) -> bool:
        ctx = self.context()
        height = line.height()
        if ctx.ah < height or ctx.current_page() is None:
            return False
        line.x = ctx.x + (line.x or 0)
        line.y = ctx.y + (line.y or 0)
        alignment = line.inlines[0]["alignment"] if line.inlines else None
        offset = 0.0
        if alignment == "right":
            offset = ctx.aw - line.width()
        elif alignment == "center":
            offset = (ctx.aw - line.width()) / 2
        if offset:
            line.x += offset
        ctx.current_page()["items"].append(("line", line))
        ctx.move_down(height)
        return True

    def add_vector(self, vector: dict, ignore_x: bool = False, ignore_y: bool = False, index: int | None = None,
                   force_page: int | None = None) -> None:
        ctx = self.context()
        page = ctx.pages[force_page] if isinstance(force_page, int) else ctx.current_page()
        if page is None:
            return
        _offset_vector(vector, 0 if ignore_x else ctx.x, 0 if ignore_y else ctx.y)
        if index is None:
            page["items"].append(("vector", vector))
        else:
            page["items"].insert(index, ("vector", vector))

    def _add_fragment(self, block: dict, use_block_x: bool = False, use_block_y: bool = False) -> bool:
        ctx = self.context()
        page = ctx.current_page()
        if not use_block_x and block["height"] > ctx.ah:
            return False
        dx = block.get("xOffset") or 0 if use_block_x else ctx.x
        dy = block.get("yOffset") or 0 if use_block_y else ctx.y
        for kind, item in block["items"]:
            if kind == "line":
                line = item.clone()
                line.x = (line.x or 0) + dx
                line.y = (line.y or 0) + dy
                page["items"].append(("line", line))
            else:
                v = dict(item)
                _offset_vector(v, dx, dy)
                if v.pop("_unbreakable_fill", False):
                    page["items"].insert(ctx.background_length[ctx.page], ("vector", v))
                else:
                    page["items"].append(("vector", v))
        ctx.move_down(block["height"])
        return True

    # PageElementWriter
    def _fit_on_page(self, fn: Callable[[], bool]) -> bool:
        ok = fn()
        if not ok:
            self.move_to_next_page()
            ok = fn()
        return ok

    def add_line(self, line: Line) -> bool:
        return self._fit_on_page(lambda: self._add_line(line))

    def add_fragment(self, block: dict, use_block_x: bool = False) -> bool:
        return self._fit_on_page(lambda: self._add_fragment(block, use_block_x))

    def move_to_next_page(self) -> None:
        ctx = self.context()
        nxt = ctx.move_to_next_page()
        for rep in self.repeatables:
            if ctx.page not in rep["inserted"]:
                rep["inserted"].add(ctx.page)
                self.add_fragment(rep, True)
            else:
                ctx.move_down(rep["height"])
        self.emit_page_changed({"prevPage": nxt["prevPage"], "prevY": nxt["prevY"], "y": ctx.y})

    def begin_unbreakable_block(self) -> None:
        self.transaction_level += 1
        if self.transaction_level == 1:
            self.original_x = self.context().x
            ctx = Context()
            ctx.add_page((self.context().aw, INF), {"left": 0, "right": 0, "top": 0, "bottom": 0})
            self.context_stack.append(self._context)
            self._context = ctx

    def commit_unbreakable_block(self) -> None:
        self.transaction_level -= 1
        if self.transaction_level == 0:
            unbreakable = self._context
            self._context = self.context_stack.pop()
            if unbreakable.pages:
                fragment = {"items": unbreakable.pages[0]["items"], "height": unbreakable.y}
                self.add_fragment(fragment)

    def current_block_to_repeatable(self) -> dict:
        ctx = self.context()
        return {"items": list(ctx.pages[0]["items"]), "xOffset": self.original_x, "height": ctx.y,
                "inserted": set()}


# ── Tables (TableProcessor) ────────────────────────────────────────────────────
def _no_borders():
    return {"hLineWidth": lambda i, node: 0, "vLineWidth": lambda i, node: 0,
            "paddingLeft": lambda i, node: 4 if i else 0,
            "paddingRight": lambda i, node: 4 if i < len(node["table"]["widths"]) - 1 else 0}


def _default_layout():
    return {"hLineWidth": lambda i, node: 1, "vLineWidth": lambda i, node: 1,
            "hLineColor": lambda i, node, *_: "black", "vLineColor": lambda i, node, *_: "black",
            "paddingLeft": lambda i, node: 4, "paddingRight": lambda i, node: 4,
            "paddingTop": lambda i, node: 2, "paddingBottom": lambda i, node: 2,
            "fillColor": lambda i, node, *_: None, "defaultBorder": True}


NAMED_LAYOUTS = {"noBorders": _no_borders}


def table_layout(spec: Any) -> dict:
    layout = _default_layout()
    if isinstance(spec, str):
        spec = NAMED_LAYOUTS[spec]() if spec in NAMED_LAYOUTS else None
    if isinstance(spec, dict):
        layout.update(spec)
    return layout


def _call(value, *args):
    return value(*args) if callable(value) else value


class TableProcessor:
    def __init__(self, node: dict):
        self.node = node
        self.layout = node["_layout"]
        self.offsets = node["_offsets"]

    def L(self, name: str, *args):
        return _call(self.layout[name], *args)

    def begin_table(self, writer: Writer) -> None:
        node = self.node
        widths = node["table"]["widths"]
        self.row_span_data = [{"left": 0.0, "width": 0.0}]
        x = 0.0
        for i, w in enumerate(widths):
            paddings = self.L("paddingLeft", i, node) + self.L("paddingRight", i, node)
            last = paddings + self.L("vLineWidth", i, node) + w["_calcWidth"]
            self.row_span_data[-1]["width"] = last
            x += last
            self.row_span_data.append({"left": x, "width": 0.0})
        self.clean_up_repeatables = False
        self.header_rows = node["table"].get("headerRows") or 0
        if not (isinstance(self.header_rows, int) and self.header_rows > 0):
            self.header_rows = 0
        self.rows_without_page_break = self.header_rows
        self.header_repeatable = None
        if self.rows_without_page_break:
            writer.begin_unbreakable_block()
            self.draw_horizontal_line(0, writer)

    def on_row_break(self, writer: Writer):
        def callback(_data):
            offset = self.row_padding_top + (0 if self.header_rows else self.top_line_width)
            writer.context().ah -= self.reserved_at_bottom
            writer.context().move_down(offset)
        return callback

    def begin_row(self, row: int, writer: Writer) -> None:
        node = self.node
        self.top_line_width = self.L("hLineWidth", row, node)
        self.row_padding_top = self.L("paddingTop", row, node)
        self.bottom_line_width = self.L("hLineWidth", row + 1, node)
        self.row_padding_bottom = self.L("paddingBottom", row, node)
        self.row_callback = self.on_row_break(writer)
        writer.listeners.append(self.row_callback)
        ctx = writer.context()
        if row == 0 and not self.rows_without_page_break:
            self._table_top_border_y = ctx.y
            ctx.move_down(self.top_line_width)
        self.row_top_y = ctx.y
        self.reserved_at_bottom = self.bottom_line_width + self.row_padding_bottom
        ctx.ah -= self.reserved_at_bottom
        ctx.move_down(self.row_padding_top)

    def draw_horizontal_line(self, line_index: int, writer: Writer, override_y: float | None = None,
                             move_down: bool = True, force_page: int | None = None) -> None:
        node = self.node
        width = self.L("hLineWidth", line_index, node)
        if not width:
            return
        body = node["table"]["body"]
        current = None
        n = len(self.row_span_data)
        for i in range(n):
            data = self.row_span_data[i]
            draw = True
            color = None
            if i < n - 1:
                top = bottom = False
                if line_index > 0:
                    above = body[line_index - 1][i]
                    bottom = above["border"][3] if above.get("border") else self.layout["defaultBorder"]
                    if bottom and above.get("borderColor"):
                        color = above["borderColor"][3]
                if line_index < len(body):
                    cell = body[line_index][i]
                    top = cell["border"][1] if cell.get("border") else self.layout["defaultBorder"]
                    if top and color is None and cell.get("borderColor"):
                        color = cell["borderColor"][1]
                draw = bool(top or bottom)
            if color is None:
                color = _call(self.layout["hLineColor"], line_index, node, i)
            if current is None and draw:
                current = {"left": data["left"], "width": 0.0}
            if draw:
                current["width"] += data["width"] or 0
                y = (override_y or 0) + width / 2
                if current["width"]:
                    writer.add_vector({"type": "line", "x1": current["left"], "x2": current["left"] + current["width"],
                                       "y1": y, "y2": y, "lineWidth": width, "lineColor": color},
                                      False, override_y is not None, None, force_page)
                    current = None
        if move_down:
            writer.context().move_down(width)

    def draw_vertical_line(self, x, y0, y1, col: int, writer: Writer, row: int, before_col) -> None:
        node = self.node
        width = self.L("vLineWidth", col, node)
        if width == 0:
            return
        body = node["table"]["body"]
        color = None
        if col > 0 and before_col is not None:
            before = body[row][before_col]
            if before.get("borderColor") and (before["border"][2] if before.get("border")
                                               else self.layout["defaultBorder"]):
                color = before["borderColor"][2]
        if color is None and col < len(body):  # (sic) pdfmake compares with the row count
            cell = body[row][col] if col < len(body[row]) else None
            if cell and cell.get("borderColor") and (cell["border"][0] if cell.get("border")
                                                     else self.layout["defaultBorder"]):
                color = cell["borderColor"][0]
        if color is None:
            color = _call(self.layout["vLineColor"], col, node, row)
        writer.add_vector({"type": "line", "x1": x + width / 2, "x2": x + width / 2, "y1": y0, "y2": y1,
                           "lineWidth": width, "lineColor": color}, False, True)

    def end_table(self, writer: Writer) -> None:
        if self.clean_up_repeatables:
            writer.repeatables.pop()

    def end_row(self, row: int, writer: Writer, page_breaks: list[dict]) -> None:
        node = self.node
        body = node["table"]["body"]
        writer.listeners.remove(self.row_callback)
        ctx = writer.context()
        ctx.move_down(self.L("paddingBottom", row, node))
        ctx.ah += self.reserved_at_bottom
        ending_page, ending_y = ctx.page, ctx.y
        xs = [{"x": self.row_span_data[i]["left"], "index": i} for i in range(len(body[row]))]
        xs.append({"x": self.row_span_data[-1]["left"], "index": len(self.row_span_data) - 1})
        has_breaks = bool(page_breaks)
        ys = [{"y0": self.row_top_y, "page": page_breaks[0]["prevPage"] if has_breaks else ending_page}]
        for pb in page_breaks:
            ys[-1]["y1"] = pb["prevY"]
            ys.append({"y0": pb["y"], "page": pb["prevPage"] + 1})
        ys[-1]["y1"] = ending_y
        skip_orphan = (ys[0]["y1"] - ys[0]["y0"] == self.row_padding_top)
        if row == 0 and not skip_orphan and not self.rows_without_page_break:
            started_at = page_breaks[0]["prevPage"] if page_breaks else None
            self.draw_horizontal_line(0, writer, self._table_top_border_y, False, started_at)
        for yi in range(1 if skip_orphan else 0, len(ys)):
            will_break = yi < len(ys) - 1
            break_without_header = yi > 0 and not self.header_rows
            hz_offset = 0 if break_without_header else self.top_line_width
            y1 = ys[yi]["y0"]
            y2 = ys[yi]["y1"]
            if will_break:
                y2 += self.row_padding_bottom
            if ctx.page != ys[yi]["page"]:
                ctx.page = ys[yi]["page"]
                self.reserved_at_bottom = 0
            if will_break:
                self.draw_horizontal_line(row + 1, writer, y2)
            if break_without_header:
                self.draw_horizontal_line(row, writer, y1)
            for i, xi in enumerate(xs):
                col = xi["index"]
                left_border = right_border = False
                if col < len(body[row]):
                    cell = body[row][col]
                    left_border = cell["border"][0] if cell.get("border") else self.layout["defaultBorder"]
                    right_border = cell["border"][2] if cell.get("border") else self.layout["defaultBorder"]
                if col > 0 and not left_border:
                    prev = body[row][col - 1]
                    left_border = prev["border"][2] if prev.get("border") else self.layout["defaultBorder"]
                if col + 1 < len(body[row]) and not right_border:
                    nxt = body[row][col + 1]
                    right_border = nxt["border"][0] if nxt.get("border") else self.layout["defaultBorder"]
                if left_border:
                    self.draw_vertical_line(xi["x"], y1 - hz_offset, y2 + self.bottom_line_width, col, writer, row,
                                            xs[i - 1]["index"] if i > 0 else None)
                if i < len(xs) - 1:
                    cell = body[row][col]
                    fill = cell.get("_fillColor") or _call(self.layout["fillColor"], row, node, col)
                    if fill:
                        wl = self.L("vLineWidth", col, node) if left_border else 0
                        if (col == 0 or col + 1 == len(body[row])) and not right_border:
                            wr = self.L("vLineWidth", col + 1, node)
                        elif right_border:
                            wr = self.L("vLineWidth", col + 1, node) / 2
                        else:
                            wr = 0
                        x1f = xi["x"] + wl / 2
                        y1f = y1 - hz_offset / 2
                        x2f = xs[i + 1]["x"] + wr
                        y2f = y2 + self.bottom_line_width / 2
                        vec = {"type": "rect", "x": x1f, "y": y1f, "w": x2f - x1f, "h": y2f - y1f, "color": fill}
                        if writer.transaction_level:
                            vec["_unbreakable_fill"] = True
                        writer.add_vector(vec, False, True, writer.context().background_length[writer.context().page])
        ctx.page = ending_page
        ctx.y = ending_y
        self.draw_horizontal_line(row + 1, writer)
        if self.header_rows and row == self.header_rows - 1:
            self.header_repeatable = writer.current_block_to_repeatable()
        if self.header_repeatable and (row == self.rows_without_page_break - 1 or row == len(body) - 1):
            writer.commit_unbreakable_block()
            writer.repeatables.append(self.header_repeatable)
            self.clean_up_repeatables = True
            self.header_repeatable = None


# ── LayoutBuilder ──────────────────────────────────────────────────────────────
def _is_star(width: Any) -> bool:
    return width is None or width in ("*", "star")


def build_widths(columns: list[dict], available: float) -> None:
    """columnCalculator.buildColumnWidths for fixed and '*' columns."""
    stars = []
    for col in columns:
        if _is_star(col.get("width")):
            stars.append(col)
        else:
            col["_calcWidth"] = float(col["width"])
            available -= col["_calcWidth"]
    if stars:
        size = available / len(stars)
        for col in stars:
            col["_calcWidth"] = size


class LayoutBuilder:
    def __init__(self, doc: dict):
        self.doc = doc
        self.styles = StyleStack(doc.get("styles") or {}, doc.get("defaultStyle") or {})
        self.nested_level = 0
        size = A4 if doc.get("pageSize", "A4") == "A4" else tuple(doc["pageSize"])
        m = doc.get("pageMargins", [40, 60, 40, 60])
        ctx = Context()
        ctx.add_page(size, {"left": m[0], "top": m[1], "right": m[2], "bottom": m[3]})
        self.writer = Writer(ctx)

    @property
    def ctx(self) -> Context:
        return self.writer.context()

    def layout(self) -> list[dict]:
        content = self.doc["content"]
        self.process_node({"stack": content} if isinstance(content, list) else content)
        return self.writer.context().pages

    def process_node(self, node: Any) -> None:
        if isinstance(node, str):
            node = {"text": node}
        pushed = self.styles.push_node(node)
        margin = node_margin(node, self.styles.styles)
        try:
            if margin:
                if self.ctx.ah - margin[1] < 0:
                    self.ctx.move_down(self.ctx.ah)
                    self.writer.move_to_next_page()
                else:
                    self.ctx.move_down(margin[1])
                self.ctx.add_margin(margin[0], margin[2])
            if "stack" in node:
                for item in node["stack"]:
                    self.process_node(item)
            elif "columns" in node:
                self.process_columns(node, margin)
            elif "table" in node:
                self.process_table(node, margin)
            elif "text" in node:
                self.process_leaf(node)
            else:
                raise ValueError(f"Unsupported node: {sorted(node)}")
            if margin:
                if self.ctx.ah - margin[3] < 0:
                    self.ctx.move_down(self.ctx.ah)
                    self.writer.move_to_next_page()
                else:
                    self.ctx.move_down(margin[3])
                self.ctx.add_margin(-margin[0], -margin[2])
        finally:
            self.styles.pop(pushed)

    def process_leaf(self, node: dict) -> None:
        inlines = build_inlines(node["text"], self.styles)
        line = self._next_line(inlines)
        while line:
            ctx = self.ctx
            if line.height() > ctx.ah and ctx.y > ctx.margins["top"]:
                self.writer.move_to_next_page()
            self.writer.add_line(line)
            line = self._next_line(inlines)

    def _next_line(self, inlines: list[dict]) -> Line | None:
        if not inlines:
            return None
        line = Line(self.ctx.aw)
        force = False
        while inlines and (line.has_space_for(inlines[0], inlines[1:]) or force):
            hard = False
            inline = inlines.pop(0)
            if len(inline["text"]) > 1 and inline["width"] > line.available_width():
                avail = line.available_width()
                lo, hi, best = 1, len(inline["text"]), 1
                while lo <= hi:
                    mid = (lo + hi) // 2
                    if inline["font"].width(inline["text"][:mid], inline["fontSize"]) <= avail:
                        best, lo = mid, mid + 1
                    else:
                        hi = mid - 1
                if best < len(inline["text"]):
                    rest = dict(inline)
                    rest["text"] = inline["text"][best:]
                    inline["text"] = inline["text"][:best]
                    rest["width"] = rest["font"].width(rest["text"], rest["fontSize"])
                    inline["width"] = inline["font"].width(inline["text"], inline["fontSize"])
                    inlines.insert(0, rest)
                    hard = True
            line.add_inline(inline)
            force = bool(inline.get("noNewLine")) and not hard
        return line

    def process_columns(self, node: dict, margin) -> None:
        self.nested_level += 1
        columns = [c if isinstance(c, dict) else {"text": c} for c in node["columns"]]
        build_widths(columns, self.ctx.aw)
        self.process_row(margin_x=[margin[0], margin[2]] if margin else [0, 0], cells=columns,
                         widths=[c["_calcWidth"] for c in columns])
        self.nested_level -= 1
        if self.nested_level == 0:
            self.ctx.margin_x_top_parent = None

    def process_row(self, margin_x, cells, widths, gaps=None, table_node=None, row_index=None,
                    rows_without_page_break=0) -> list[dict]:
        page_breaks: list[dict] = []
        ctx = self.ctx
        ctx.begin_column_group(margin_x if self.nested_level == 1 else None,
                               table_node.get("_bottomByPage") if table_node else None)
        for i, cell in enumerate(cells):
            def store(data, _row=row_index):
                desc = next((p for p in page_breaks if p["prevPage"] == data["prevPage"]), None)
                if desc is None:
                    desc = dict(data)
                    page_breaks.append(desc)
                desc["prevY"] = max(desc["prevY"], data["prevY"])
                desc["y"] = min(desc["y"], data["y"])
            self.writer.listeners.append(store)
            offset = gaps[i] if gaps and len(gaps) > i else 0
            self.ctx.begin_column(widths[i], offset)
            self.process_node(cell)
            self.ctx.update_bottom_by_page()
            self.writer.listeners.remove(store)
        bottom_by_page = self.ctx.complete_column_group(None)
        if table_node is not None:
            table_node["_bottomByPage"] = bottom_by_page
            for page, bottom in bottom_by_page.items():
                pb = next((p for p in page_breaks if p["prevPage"] == page), None)
                if pb:
                    pb["prevY"] = max(pb["prevY"], bottom)
        return page_breaks

    def process_table(self, node: dict, margin) -> None:
        self.nested_level += 1
        table = node["table"]
        table["widths"] = [w if isinstance(w, dict) else {"width": w} for w in table["widths"]]
        body = table["body"]
        for r, row in enumerate(body):
            for c, cell in enumerate(row):
                if not isinstance(cell, dict):
                    cell = row[c] = {"text": "" if cell is None else cell}
                pushed = self.styles.push_node(cell)
                cell["_fillColor"] = self.styles.get("fillColor")
                self.styles.pop(pushed)
        node["_layout"] = table_layout(node.get("layout"))
        layout = node["_layout"]
        offsets, total, prev_right = [], 0.0, 0.0
        for i in range(len(table["widths"])):
            o = prev_right + _call(layout["vLineWidth"], i, node) + _call(layout["paddingLeft"], i, node)
            offsets.append(o)
            total += o
            prev_right = _call(layout["paddingRight"], i, node)
        total += prev_right + _call(layout["vLineWidth"], len(table["widths"]), node)
        node["_offsets"] = {"total": total, "offsets": offsets}

        processor = TableProcessor(node)
        build_widths(table["widths"], self.ctx.aw - total)
        processor.begin_table(self.writer)
        for i in range(len(body)):
            processor.begin_row(i, self.writer)
            breaks = self.process_row(margin_x=[margin[0], margin[2]] if margin else [0, 0], cells=body[i],
                                      widths=[w["_calcWidth"] for w in table["widths"]], gaps=offsets,
                                      table_node=node, row_index=i,
                                      rows_without_page_break=processor.rows_without_page_break)
            processor.end_row(i, self.writer, breaks)
        processor.end_table(self.writer)
        self.nested_level -= 1
        if self.nested_level == 0:
            self.ctx.margin_x_top_parent = None


# ── Rendering (Renderer) ───────────────────────────────────────────────────────
def _color(value: str) -> HexColor:
    return HexColor(_COLORS.get(value, value))


def render(pages: list[dict], info: dict | None = None) -> bytes:
    buf = io.BytesIO()
    first = pages[0]["size"]
    c = rl_canvas.Canvas(buf, pagesize=first, pageCompression=1, invariant=1)
    c.setCreator((info or {}).get("creator", "pdfmake"))
    c.setProducer((info or {}).get("producer", "pdfmake"))
    for page in pages:
        width, height = page["size"]
        c.setPageSize((width, height))
        for kind, item in page["items"]:
            if kind == "vector":
                if item["type"] == "line":
                    c.setLineCap(0)
                    c.setLineWidth(item["lineWidth"])
                    c.setStrokeColor(_color(item.get("lineColor") or "black"))
                    c.line(item["x1"], height - item["y1"], item["x2"], height - item["y2"])
                else:
                    c.setFillColor(_color(item["color"]))
                    c.rect(item["x"], height - item["y"] - item["h"], item["w"], item["h"], stroke=0, fill=1)
            else:
                asc = item.ascender_height()
                for inline in item.inlines:
                    if not inline["text"]:
                        continue
                    c.setFont(inline["font"].name, inline["fontSize"])
                    c.setFillColor(_color(inline["color"]))
                    c.drawString(item.x + inline["x"], height - (item.y + asc), inline["text"])
        c.showPage()
    c.save()
    return buf.getvalue()


def create_pdf(doc: dict) -> bytes:
    """pdfmake.createPdf(doc).getBuffer(): the document is not modified."""
    return render(LayoutBuilder(copy.deepcopy(doc)).layout())
