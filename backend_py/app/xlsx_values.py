"""Saves an openpyxl workbook with the results of its formulas filled in.

openpyxl writes formulas without results. Excel works them out on opening, but Protected View
(any downloaded file), phone previews and mail previews don't, and show zeros or blanks. This
works each formula out here and stores the result beside it; Excel still recalculates on open.

Only what app/reports_export.py writes is understood: + - * / & comparisons, references and
ranges (with sheet names) and the functions in FUNCTIONS. Anything else raises, so a formula
that can't be checked is never shipped.
"""

from __future__ import annotations

import datetime as dt
import io
import math
import re
import zipfile
from typing import Any
from xml.sax.saxutils import escape

_TOKEN = re.compile(r"""\s*(?:
    (?P<str>"(?:[^"]|"")*") |
    (?P<ref>(?:(?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_]*)!)?\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)(?![A-Za-z0-9_(]) |
    (?P<num>\d+(?:\.\d+)?) |
    (?P<name>[A-Z]+)\( |
    (?P<op><=|>=|<>|[-+*/&=<>(),])
)""", re.X)
_EPOCH = dt.datetime(1899, 12, 30)


class FormulaError(Exception):
    """An Excel error value (#DIV/0!, #VALUE!): what IFERROR catches."""


def _serial(v: Any) -> Any:
    if isinstance(v, dt.datetime):
        return (v - _EPOCH).total_seconds() / 86400
    if isinstance(v, dt.date):
        return (v - _EPOCH.date()).days
    return v


def _number(v: Any) -> float:
    if v is None:
        return 0
    if isinstance(v, (int, float)):
        return v
    raise FormulaError("#VALUE!")


def _match(value: Any, criterion: Any) -> bool:
    """A SUMIFS/COUNTIFS test: a value, or text with a leading comparison."""
    op, want = "=", criterion
    if isinstance(criterion, str):
        m = re.match(r"(<=|>=|<>|=|<|>)(.*)$", criterion, re.S)
        if m:
            op, want = m.groups()
        try:
            want = float(want)
        except ValueError:
            pass
    if isinstance(want, float) or isinstance(want, int):
        same_kind = isinstance(value, (int, float))
        if op == "<>":
            return not same_kind or value != want
        return same_kind and {"=": value == want, "<": value < want, ">": value > want,
                              "<=": value <= want, ">=": value >= want}[op]
    equal = isinstance(value, str) and value.lower() == str(want).lower()
    if op in ("=", "<>"):
        return equal if op == "=" else not equal
    raise ValueError(f"unsupported criterion {criterion!r}")


class _Evaluator:
    def __init__(self, wb):
        self.wb = wb
        self.done: dict[tuple[str, str], Any] = {}

    def cell(self, sheet: str, ref: str) -> Any:
        key = (sheet, ref)
        if key not in self.done:
            raw = self.wb[sheet][ref].value
            if isinstance(raw, str) and raw.startswith("="):
                self.done[key] = ValueError(f"circular reference at {sheet}!{ref}")
                try:
                    self.done[key] = _Parser(self, sheet, raw[1:]).run()
                except FormulaError as err:
                    self.done[key] = err
            else:
                self.done[key] = _serial(raw)
        value = self.done[key]
        if isinstance(value, Exception):
            raise value
        return value

    def area(self, sheet: str, ref: str) -> list:
        return [self.cell(sheet, c.coordinate) for row in self.wb[sheet][ref] for c in row]


class _Parser:
    """Recursive descent; every node is a function, so IF and IFERROR stay lazy."""

    def __init__(self, ev: _Evaluator, sheet: str, source: str):
        self.ev, self.sheet, self.source = ev, sheet, source
        self.tokens, pos = [], 0
        while pos < len(source):
            m = _TOKEN.match(source, pos)
            if not m:
                raise ValueError(f"can't read formula {source!r} at {source[pos:]!r}")
            self.tokens.append((m.lastgroup, m.group(m.lastgroup)))
            pos = m.end()
        self.i = 0

    def run(self) -> Any:
        node = self.comparison()
        if self.i != len(self.tokens):
            raise ValueError(f"can't read formula {self.source!r}")
        return node()

    def op(self, *ops: str) -> str | None:
        if self.i < len(self.tokens) and self.tokens[self.i][0] == "op" and self.tokens[self.i][1] in ops:
            self.i += 1
            return self.tokens[self.i - 1][1]
        return None

    def expect(self, op: str) -> None:
        if not self.op(op):
            raise ValueError(f"expected {op!r} in {self.source!r}")

    def comparison(self):
        left = self.text()
        op = self.op("=", "<>", "<=", ">=", "<", ">")
        if not op:
            return left
        right = self.text()

        def compare():
            a, b = left(), right()
            if op in ("=", "<>"):
                if a is None or b is None:  # an empty cell equals "" and 0
                    other = b if a is None else a
                    same = other in (None, "", 0)
                elif isinstance(a, str) and isinstance(b, str):
                    same = a.lower() == b.lower()
                else:
                    same = a == b
                return same if op == "=" else not same
            a, b = _number(a), _number(b)
            return {"<": a < b, ">": a > b, "<=": a <= b, ">=": a >= b}[op]
        return compare

    def text(self):
        left = self.sum()
        while self.op("&"):
            left = (lambda a, b: lambda: _text(a()) + _text(b()))(left, self.sum())
        return left

    def sum(self):
        left = self.product()
        while op := self.op("+", "-"):
            sign = 1 if op == "+" else -1
            left = (lambda a, b, s: lambda: _number(a()) + s * _number(b()))(left, self.product(), sign)
        return left

    def product(self):
        left = self.atom()
        while op := self.op("*", "/"):
            left = (lambda a, b, o: lambda: _number(a()) * _number(b()) if o == "*" else _divide(a(), b()))(
                left, self.atom(), op)
        return left

    def atom(self):
        if self.op("-"):
            inner = self.atom()
            return lambda: -_number(inner())
        if self.op("("):
            inner = self.comparison()
            self.expect(")")
            return inner
        kind, value = self.tokens[self.i]
        self.i += 1
        if kind == "num":
            return lambda: float(value)
        if kind == "str":
            return lambda: value[1:-1].replace('""', '"')
        if kind == "ref":
            sheet, ref = self.sheet, value
            if "!" in value:
                sheet, ref = value.rsplit("!", 1)
                sheet = sheet[1:-1].replace("''", "'") if sheet.startswith("'") else sheet
            ref = ref.replace("$", "")
            return (lambda: self.ev.area(sheet, ref)) if ":" in ref else (lambda: self.ev.cell(sheet, ref))
        if kind == "name":
            args = []
            if not self.op(")"):
                args.append(self.comparison())
                while self.op(","):
                    args.append(self.comparison())
                self.expect(")")
            fn = FUNCTIONS[value]
            return lambda: fn(*args)
        raise ValueError(f"can't read formula {self.source!r}")


def _text(v: Any) -> str:
    return "" if v is None else f"{v:.15g}" if isinstance(v, (int, float)) else v


def _divide(a: Any, b: Any) -> float:
    a, b = _number(a), _number(b)
    if b == 0:
        raise FormulaError("#DIV/0!")
    return a / b


def _sum(*args) -> float:
    values: list = []
    for a in args:
        v = a()
        values += [x for x in v if isinstance(x, (int, float))] if isinstance(v, list) else [_number(v)]
    return round(math.fsum(values), 6)


def _rows(tests) -> list[bool]:
    pairs = [(tests[i](), tests[i + 1]()) for i in range(0, len(tests), 2)]
    return [all(_match(area[r], want) for area, want in pairs) for r in range(len(pairs[0][0]))]


def _sumifs(area, *tests) -> float:
    return round(math.fsum(v for v, ok in zip(area(), _rows(tests), strict=True)
                           if ok and isinstance(v, (int, float))), 6)


def _iferror(value, other) -> Any:
    try:
        return value()
    except FormulaError:
        return other()


FUNCTIONS = {
    "SUM": _sum,
    "SUMIFS": _sumifs,
    "COUNTIFS": lambda *tests: sum(_rows(tests)),
    "IF": lambda test, yes, no: yes() if test() else no(),
    "IFERROR": _iferror,
    "ABS": lambda v: abs(_number(v())),
    "ROUND": lambda v, n: round(_number(v()) + 0.0, int(n())),
}

_CELL = re.compile(r'<c r="([A-Z]+\d+)"((?: s="\d+")?)(?: t="\w+")?><f>(.*?)</f><v ?(?:/>|></v>)</c>', re.S)


def formula_values(wb) -> dict[tuple[str, str], Any]:
    """{(sheet, cell): result} of every formula. Raises when one is an error or can't be read."""
    ev = _Evaluator(wb)
    return {(ws.title, c.coordinate): ev.cell(ws.title, c.coordinate) for ws in wb for row in ws.iter_rows()
            for c in row if isinstance(c.value, str) and c.data_type == "f"}


def save_with_values(wb, values: dict[tuple[str, str], Any]) -> bytes:
    wb.calculation.fullCalcOnLoad = True
    plain = io.BytesIO()
    wb.save(plain)
    out = io.BytesIO()
    filled = 0
    with zipfile.ZipFile(plain) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        parts = {f"xl/worksheets/sheet{n}.xml": ws.title for n, ws in enumerate(wb.worksheets, start=1)}
        for info in src.infolist():
            body = src.read(info.filename)
            sheet = parts.get(info.filename)
            if sheet:
                def fill(m: re.Match) -> str:
                    v = values[(sheet, m.group(1))]
                    kind = ' t="str"' if isinstance(v, str) else ""
                    shown = escape(v) if isinstance(v, str) else repr(float(v)) if v is not None else "0"
                    return f'<c r="{m.group(1)}"{m.group(2)}{kind}><f>{m.group(3)}</f><v>{shown}</v></c>'

                xml, n = _CELL.subn(fill, body.decode("utf-8"))
                filled += n
                body = xml.encode("utf-8")
            dst.writestr(info, body)
    if filled != len(values):
        raise RuntimeError(f"{len(values) - filled} formula result(s) were not stored")
    return out.getvalue()
