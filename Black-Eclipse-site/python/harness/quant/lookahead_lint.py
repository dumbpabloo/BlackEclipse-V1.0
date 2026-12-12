"""Static look-ahead linter for Python strategy source.

The engine already guarantees *bar-ordering* correctness (fills happen on the next
bar, indicators are causal). But a user-authored strategy can still leak the future
*inside its own code* — the classic research accidents:

  * a **negative shift / roll** (``series.shift(-1)``, ``np.roll(x, -1)``) reads a
    row that has not happened yet at decision time;
  * **centered** rolling windows (``rolling(20, center=True)``) average future bars
    into the current value;
  * **back-filling** missing values (``.bfill()`` / ``fillna(method="bfill")``)
    copies a future observation backwards;
  * **full-sample** preprocessing — a scaler / PCA fitted on the whole panel before
    any split (``StandardScaler``, ``PCA().fit_transform``) — leaks the test set's
    moments into the training transform.

This module is a *source* check, complementary to
`quant.point_in_time.detect_lookahead_leak`, which validates *data rows* at run
time. It is deliberately not exhaustive: a strategy can hide a leak behind enough
indirection that no AST rule sees it. Each finding names the exact pattern so the
author can fix it, and the runtime decides whether to warn or block.

The rules are conservative on purpose. A finding is emitted only for a construct
whose *usual* meaning is a future read; anything ambiguous is left alone rather
than producing noise that trains authors to ignore the linter.
"""

from __future__ import annotations

import ast
from dataclasses import dataclass, field
from typing import Any, Iterable

__all__ = ["LookaheadFinding", "lint_strategy_source", "LINT_CODES"]

#: Severity vocabulary. ``block`` means the pattern is almost always a leak;
#: ``warn`` means it is suspicious in a backtest context.
BLOCK = "block"
WARN = "warn"

#: Full-sample transforms whose ``fit`` learns moments from every row it is shown.
#: Constructing or fitting one before a split is the classic leakage path.
_SCALERS = frozenset({
    "StandardScaler", "MinMaxScaler", "RobustScaler", "MaxAbsScaler",
    "Normalizer", "QuantileTransformer", "PowerTransformer", "PCA",
    "TruncatedSVD", "KernelPCA", "FactorAnalysis", "GaussianMixture",
})

#: Method calls that read a later row into the current one.
_NEGATIVE_SHIFT_METHODS = frozenset({"shift", "roll"})


@dataclass(frozen=True)
class LookaheadFinding:
    """One source-level leak, located at a line and named by a stable code."""

    code: str
    severity: str
    line: int
    message: str
    snippet: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "severity": self.severity,
            "line": self.line,
            "message": self.message,
            "snippet": self.snippet,
        }


#: Stable rule identifiers, so callers and tests can assert on codes.
LINT_CODES = {
    "LA001": "negative shift/roll reads a future row",
    "LA002": "centered rolling window mixes future bars into the current value",
    "LA003": "back-fill copies a future observation backwards",
    "LA004": "full-sample scaler/PCA fit leaks test-set moments",
}


def _call_name(func: ast.AST) -> str:
    """The bare name of a call target: ``obj.shift`` -> ``shift``, ``f`` -> ``f``."""
    if isinstance(func, ast.Attribute):
        return func.attr
    if isinstance(func, ast.Name):
        return func.id
    return ""


def _is_negative(node: ast.AST) -> bool:
    """True for ``-1`` or ``-(expr)`` numeric literals."""
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        operand = node.operand
        return isinstance(operand, ast.Constant) and isinstance(operand.value, (int, float))
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value < 0
    return False


def _truthy_constant(node: ast.AST) -> bool:
    return isinstance(node, ast.Constant) and bool(node.value)


_LA003_METHODS = frozenset({"bfill", "backfill"})
_LA003_FILLNA_MODES = frozenset({"bfill", "backfill", "pad"})


class _Linter(ast.NodeVisitor):
    def __init__(self, source: str) -> None:
        self._lines = source.splitlines()
        self.findings: list[LookaheadFinding] = []

    def _snippet(self, line: int) -> str:
        if 1 <= line <= len(self._lines):
            return self._lines[line - 1].strip()[:200]
        return ""

    def _add(self, code: str, severity: str, node: ast.AST, message: str) -> None:
        line = getattr(node, "lineno", 0) or 0
        self.findings.append(LookaheadFinding(
            code=code, severity=severity, line=line,
            message=message, snippet=self._snippet(line),
        ))

    # ── Rules ────────────────────────────────────────────────────────────────
    def visit_Call(self, node: ast.Call) -> None:  # noqa: N802 - ast API
        name = _call_name(node.func)

        # LA001 — negative shift / roll (positional or `periods=`/`shift=`).
        if name in _NEGATIVE_SHIFT_METHODS:
            candidates: list[ast.AST] = list(node.args)
            for kw in node.keywords:
                if kw.arg in ("periods", "shift", "shifts", "n"):
                    candidates.append(kw.value)
            if any(_is_negative(arg) for arg in candidates):
                self._add("LA001", BLOCK, node,
                          f"`{name}` is called with a negative offset — that reads a "
                          "future row at decision time. Use a positive lag.")

        # LA002 — centered rolling window.
        for kw in node.keywords:
            if kw.arg == "center" and _truthy_constant(kw.value):
                self._add("LA002", BLOCK, node,
                          "rolling/expanding window uses `center=True`, so future bars "
                          "enter the current value. Center only for display, never for signals.")

        # LA003 — back-fill.
        if name in _LA003_METHODS:
            self._add("LA003", WARN, node,
                      f"`.{name}()` copies a later observation backwards. Forward-fill "
                      "(`ffill`) or drop the row instead.")
        if name == "fillna":
            for kw in node.keywords:
                if kw.arg == "method" and isinstance(kw.value, ast.Constant) \
                        and str(kw.value.value).lower() in _LA003_FILLNA_MODES:
                    self._add("LA003", WARN, node,
                              f"`fillna(method={kw.value.value!r})` back-fills from the "
                              "future. Use forward-fill or drop.")

        # LA004 — full-sample scaler / PCA construction or fit.
        if name in _SCALERS:
            self._add("LA004", WARN, node,
                      f"`{name}` fits on every row it is shown. Fit it on the training "
                      "window only, then transform the test window with those parameters.")
        if name in ("fit", "fit_transform"):
            self._add("LA004", WARN, node,
                      f"`.{name}()` may learn from the full sample. In a backtest, fit "
                      "inside the training split and re-use the fitted object out of sample.")

        self.generic_visit(node)


def lint_strategy_source(source: str) -> dict[str, Any]:
    """Lint a strategy's source for the documented look-ahead patterns.

    Returns ``{"ok": bool, "findings": [...], "blocking": int, "warning": int}``.
    ``ok`` is False when any finding is ``block`` severity. A syntax error is
    raised (the runtime already rejects un-parseable source before it runs).
    """
    if not str(source or "").strip():
        return {"ok": True, "findings": [], "blocking": 0, "warning": 0}
    tree = ast.parse(source)
    linter = _Linter(source)
    linter.visit(tree)
    findings = sorted(linter.findings, key=lambda f: (f.line, f.code))
    blocking = sum(1 for f in findings if f.severity == BLOCK)
    warning = sum(1 for f in findings if f.severity == WARN)
    return {
        "ok": blocking == 0,
        "findings": [f.to_dict() for f in findings],
        "blocking": blocking,
        "warning": warning,
    }


def render_findings(findings: Iterable[dict[str, Any]]) -> list[str]:
    """A compact warning-line per finding, for ``BacktestResult.warnings``."""
    out: list[str] = []
    for f in findings:
        out.append(
            f"lookahead-lint {f['code']} (line {f['line']}, {f['severity']}): {f['message']}"
        )
    return out
