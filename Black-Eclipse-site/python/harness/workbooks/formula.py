"""A small, deterministic Excel-formula evaluator for workbook verification.

This is NOT a general Excel engine. It covers the formula vocabulary Eclipse's
workbook specs use: numbers, strings, cell/range references (with `$`, sheet
qualifiers and named ranges), arithmetic, comparisons, parentheses, and a closed
function set (SUM/AVERAGE/MIN/MAX/ABS/ROUND/IF/AND/OR/NOT/COUNT). Anything else is
a named `UNSUPPORTED_FORMULA`; the verifier reports it rather than guessing.

The evaluator exists so `workbook_verify` can recalculate and check a sensitivity
centre even on a machine without LibreOffice. When LibreOffice is present the
verifier prefers it; this is the deterministic fallback.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

_CELL = re.compile(r"^(?:(?P<sheet>[A-Za-z_][A-Za-z0-9_ ]*)!)?\$?(?P<col>[A-Za-z]{1,3})\$?(?P<row>\d+)$")
_RANGE = re.compile(
    r"^(?:(?P<sheet>[A-Za-z_][A-Za-z0-9_ ]*)!)?"
    r"\$?(?P<c1>[A-Za-z]{1,3})\$?(?P<r1>\d+):\$?(?P<c2>[A-Za-z]{1,3})\$?(?P<r2>\d+)$"
)
_NUMBER = re.compile(r"^\d+(?:\.\d+)?$")
_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_ ]*$")
_FUNCTIONS = {"SUM", "AVERAGE", "MIN", "MAX", "ABS", "ROUND", "IF", "AND", "OR", "NOT", "COUNT"}


class FormulaError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class WorkbookModel:
    """The evaluator's input: raw cells plus named ranges."""

    cells: dict[tuple[str, str], Any] = field(default_factory=dict)
    named_ranges: dict[str, str] = field(default_factory=dict)
    _cache: dict[tuple[str, str], Any] = field(default_factory=dict)
    _stack: set[tuple[str, str]] = field(default_factory=set)

    def set(self, sheet: str, ref: str, value: Any) -> None:
        self.cells[(str(sheet), normalize_ref(ref))] = value
        self._cache.clear()

    def value(self, sheet: str, ref: str) -> Any:
        key = (str(sheet), normalize_ref(ref))
        if key in self._cache:
            return self._cache[key]
        if key in self._stack:
            raise FormulaError("CIRCULAR_REFERENCE", f"circular reference at {sheet}!{ref}")
        raw = self.cells.get(key)
        if raw is None or raw == "":
            return 0
        if isinstance(raw, str) and raw.startswith("="):
            self._stack.add(key)
            try:
                result = FormulaParser(raw[1:], sheet=sheet, model=self).parse()
            finally:
                self._stack.discard(key)
            self._cache[key] = result
            return result
        self._cache[key] = raw
        return raw


def normalize_ref(ref: str) -> str:
    value = str(ref or "").replace("$", "").strip()
    match = _CELL.match(value)
    if not match:
        raise FormulaError("INVALID_REFERENCE", f"invalid cell reference {ref!r}")
    return f"{match.group('col').upper()}{int(match.group('row'))}"


def _col_index(column: str) -> int:
    total = 0
    for char in column.upper():
        total = total * 26 + (ord(char) - 64)
    return total


def _col_name(index: int) -> str:
    name = ""
    while index > 0:
        index, rem = divmod(index - 1, 26)
        name = chr(65 + rem) + name
    return name


def _expand_range(sheet: str, spec: str) -> list[tuple[str, str]]:
    match = _RANGE.match(spec.replace("$", ""))
    if not match:
        raise FormulaError("INVALID_RANGE", f"invalid range {spec!r}")
    sheet_name = match.group("sheet") or sheet
    c1, c2 = _col_index(match.group("c1")), _col_index(match.group("c2"))
    r1, r2 = int(match.group("r1")), int(match.group("r2"))
    out: list[tuple[str, str]] = []
    for row in range(min(r1, r2), max(r1, r2) + 1):
        for col in range(min(c1, c2), max(c1, c2) + 1):
            out.append((sheet_name, f"{_col_name(col)}{row}"))
    return out


def _number(value: Any) -> float:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value.strip())
        except ValueError:
            raise FormulaError("NON_NUMERIC", f"{value!r} is not numeric") from None
    raise FormulaError("NON_NUMERIC", f"{value!r} is not numeric")


class FormulaParser:
    def __init__(self, text: str, *, sheet: str, model: WorkbookModel) -> None:
        self.text = str(text or "")
        self.sheet = sheet
        self.model = model
        self.tokens = self._tokenize(self.text)
        self.pos = 0

    @staticmethod
    def _tokenize(text: str) -> list[str]:
        tokens: list[str] = []
        index = 0
        while index < len(text):
            char = text[index]
            if char.isspace():
                index += 1
                continue
            if char in "+-*/^(),:%=<>":
                if text[index:index + 2] in (">=", "<=", "<>", "=="):
                    tokens.append(text[index:index + 2])
                    index += 2
                else:
                    tokens.append(char)
                    index += 1
                continue
            if char == '"':
                end = index + 1
                while end < len(text) and text[end] != '"':
                    end += 1
                tokens.append(text[index:end + 1])
                index = end + 1
                continue
            start = index
            while index < len(text) and (text[index].isalnum() or text[index] in "._$!"):
                index += 1
            if start == index:
                raise FormulaError("UNSUPPORTED_FORMULA", f"unexpected character {char!r}")
            tokens.append(text[start:index])
        return tokens

    def _peek(self) -> Optional[str]:
        return self.tokens[self.pos] if self.pos < len(self.tokens) else None

    def _next(self) -> str:
        token = self._peek()
        if token is None:
            raise FormulaError("INVALID_FORMULA", "unexpected end of formula")
        self.pos += 1
        return token

    def parse(self) -> Any:
        value = self._comparison()
        if self._peek() is not None:
            raise FormulaError("INVALID_FORMULA", f"unexpected token {self._peek()!r}")
        return value

    def _comparison(self) -> Any:
        left = self._additive()
        token = self._peek()
        if token in (">", "<", ">=", "<=", "=", "==", "<>"):
            self._next()
            right = self._additive()
            if token == ">":
                return _number(left) > _number(right)
            if token == "<":
                return _number(left) < _number(right)
            if token == ">=":
                return _number(left) >= _number(right)
            if token == "<=":
                return _number(left) <= _number(right)
            if token in ("=", "=="):
                return left == right
            return left != right
        return left

    def _additive(self) -> Any:
        value = self._multiplicative()
        while self._peek() in ("+", "-"):
            op = self._next()
            right = self._multiplicative()
            value = _number(value) + _number(right) if op == "+" else _number(value) - _number(right)
        return value

    def _multiplicative(self) -> Any:
        value = self._power()
        while self._peek() in ("*", "/"):
            op = self._next()
            right = self._power()
            if op == "*":
                value = _number(value) * _number(right)
            else:
                divisor = _number(right)
                if divisor == 0:
                    raise FormulaError("DIVIDE_BY_ZERO", "division by zero")
                value = _number(value) / divisor
        return value

    def _power(self) -> Any:
        value = self._unary()
        while self._peek() == "^":
            self._next()
            value = _number(value) ** _number(self._unary())
        return value

    def _unary(self) -> Any:
        if self._peek() in ("+", "-"):
            op = self._next()
            value = _number(self._unary())
            return value if op == "+" else -value
        return self._primary()

    def _primary(self) -> Any:
        token = self._next()
        if token == "(":
            value = self._comparison()
            if self._next() != ")":
                raise FormulaError("INVALID_FORMULA", "missing closing parenthesis")
            return value
        if token.startswith('"') and token.endswith('"'):
            return token[1:-1]
        if _NUMBER.match(token):
            return float(token) if "." in token else int(token)
        if token.startswith("$") or re.match(r"^[A-Za-z]{1,3}\d+$", token) or ("!" in token and _CELL.match(token)):
            if self._peek() == ":":
                self._next()
                end = self._next()
                match = _CELL.match(token.replace("$", ""))
                end_match = _CELL.match(end.replace("$", ""))
                if not match or not end_match:
                    raise FormulaError("INVALID_RANGE", f"invalid range {token}:{end}")
                sheet = match.group("sheet") or end_match.group("sheet") or self.sheet
                spec = (
                    f"{match.group('col')}{match.group('row')}:"
                    f"{end_match.group('col')}{end_match.group('row')}"
                )
                return [self.model.value(sheet_name, ref) for sheet_name, ref in _expand_range(sheet, spec)]
            return self._cell(token)
        if _RANGE.match(token.replace("$", "")):
            return [self.model.value(sheet_name, ref) for sheet_name, ref in _expand_range(self.sheet, token)]
        name = token.upper()
        if name == "IF" and self._peek() == "(":
            self._next()
            return self._if()
        if name in _FUNCTIONS and self._peek() == "(":
            self._next()
            args = self._args()
            return self._call(name, args)
        if token in self.model.named_ranges:
            return self._cell(self.model.named_ranges[token])
        raise FormulaError("UNKNOWN_NAME", f"unknown name {token!r}")

    def _args(self) -> list[Any]:
        args: list[Any] = []
        if self._peek() == ")":
            self._next()
            return args
        while True:
            # A range argument is a colon expression the parser returns as a list.
            args.append(self._comparison())
            token = self._next()
            if token == ")":
                return args
            if token != ",":
                raise FormulaError("INVALID_FORMULA", f"expected ',' or ')', got {token!r}")

    def _if(self) -> Any:
        """Excel semantics: only the selected branch is evaluated.

        A guarded divide-by-zero (`IF(flag=0, 0, a/b)`) must not fail when the
        guard is true, so the untaken branch is skipped, never parsed.
        """
        condition = self._comparison()
        token = self._next()
        if token != ",":
            raise FormulaError("INVALID_FORMULA", f"expected ',' in IF, got {token!r}")
        truthy = bool(_number(condition)) if isinstance(condition, (int, float, bool)) else bool(condition)
        if truthy:
            value = self._comparison()
            token = self._next()
            if token == ")":
                return value
            if token != ",":
                raise FormulaError("INVALID_FORMULA", f"expected ',' in IF, got {token!r}")
            self._skip_arg()  # the untaken false branch
            if self._next() != ")":
                raise FormulaError("INVALID_FORMULA", "missing closing parenthesis in IF")
            return value
        self._skip_arg()  # the untaken true branch (skips through its comma)
        if self._peek() is None:
            raise FormulaError("INVALID_FORMULA", "unexpected end of IF")
        if self._peek() == ")":
            self._next()
            return 0
        value = self._comparison()
        if self._next() != ")":
            raise FormulaError("INVALID_FORMULA", "missing closing parenthesis in IF")
        return value

    def _skip_arg(self) -> None:
        depth = 0
        while True:
            token = self._next()
            if token == "(":
                depth += 1
            elif token == ")":
                if depth == 0:
                    self.pos -= 1  # let the caller consume it
                    return
                depth -= 1
            elif token == "," and depth == 0:
                return

    def _cell(self, token: str) -> Any:
        match = _CELL.match(token.replace("$", ""))
        if not match:
            raise FormulaError("INVALID_REFERENCE", f"invalid cell reference {token!r}")
        sheet = match.group("sheet") or self.sheet
        ref = f"{match.group('col')}{match.group('row')}"
        return self.model.value(sheet, ref)

    def _call(self, name: str, args: list[Any]) -> Any:
        flat: list[Any] = []
        for arg in args:
            flat.extend(arg if isinstance(arg, list) else [arg])
        numeric = [_number(value) for value in flat]
        if name == "SUM":
            return sum(numeric)
        if name == "AVERAGE":
            return sum(numeric) / len(numeric) if numeric else 0
        if name == "MIN":
            return min(numeric) if numeric else 0
        if name == "MAX":
            return max(numeric) if numeric else 0
        if name == "ABS":
            return abs(_number(args[0] if args else 0))
        if name == "ROUND":
            digits = int(_number(args[1])) if len(args) > 1 else 0
            return round(_number(args[0] if args else 0), digits)
        if name == "AND":
            return all(bool(value) for value in args)
        if name == "OR":
            return any(bool(value) for value in args)
        if name == "NOT":
            return not bool(args[0]) if args else True
        if name == "COUNT":
            return sum(1 for value in flat if isinstance(value, (int, float)) and not isinstance(value, bool))
        raise FormulaError("UNSUPPORTED_FORMULA", f"unsupported function {name}")


__all__ = [
    "FormulaError",
    "FormulaParser",
    "WorkbookModel",
    "normalize_ref",
]
