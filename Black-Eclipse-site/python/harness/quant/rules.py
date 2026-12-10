"""Deterministic rule evaluation over indicator/price arrays.

`evaluate` walks a validated `RuleNode` against an array context at a single bar
index. Any operand that is `NaN` at the required index makes its condition
`False` — the engine never acts on a value that is not yet known. `cross_above`/
`cross_below` require both the previous and current bars to be defined.

`trace` is the same evaluation with bookkeeping: it reports, per node, how many
bars it could be evaluated on and how many it fired on. That is what turns
"the backtest produced no trades" into "this condition never fired on this
data" — a diagnosis, not just a zero.
"""

from __future__ import annotations

from typing import Any, Optional

import numpy as np

from .strategy import BinaryExpr, Condition, Group, LagExpr, Operand, RuleNode, UnaryExpr


def resolve_operand(operand: Operand, ctx: dict[str, np.ndarray], i: int) -> Optional[float]:
    if operand.value is not None:
        return float(operand.value)
    if operand.expr is not None:
        return _resolve_expr(operand.expr, ctx, i)
    if operand.ref is None:
        return None
    arr = ctx.get(operand.ref)
    if arr is None:
        arr = ctx.get(operand.ref.lower())
    if arr is None:
        return None
    if i < 0 or i >= len(arr):
        return None
    val = float(arr[i])
    if np.isnan(val):
        return None
    return val


def _resolve_expr(expr: Any, ctx: dict[str, np.ndarray], i: int) -> Optional[float]:
    """Evaluate a typed expression at bar `i` (causal; missing ⇒ None)."""
    if isinstance(expr, BinaryExpr):
        left = resolve_operand(expr.left, ctx, i)
        right = resolve_operand(expr.right, ctx, i)
        if left is None or right is None:
            return None
        op = expr.op
        if op == "+":
            return left + right
        if op == "-":
            return left - right
        if op == "*":
            return left * right
        if op == "/":
            return None if right == 0 else left / right
        if op == "min":
            return min(left, right)
        return max(left, right)
    if isinstance(expr, UnaryExpr):
        value = resolve_operand(expr.operand, ctx, i)
        if value is None:
            return None
        return -value if expr.op == "neg" else abs(value)
    if isinstance(expr, LagExpr):
        if i - expr.bars < 0:
            return None
        return resolve_operand(expr.operand, ctx, i - expr.bars)
    return None


def _compare(op: str, left: float, right: float) -> bool:
    if op == ">":
        return left > right
    if op == ">=":
        return left >= right
    if op == "<":
        return left < right
    if op == "<=":
        return left <= right
    if op == "==":
        return abs(left - right) < 1e-12
    if op == "!=":
        return abs(left - right) >= 1e-12
    raise ValueError(f"unsupported operator {op!r}")


def _condition_state(cond: Condition, ctx: dict[str, np.ndarray], i: int) -> tuple[bool, bool]:
    """Return ``(fired, defined)``.

    `defined` says the operands were known at this bar; `fired` is only
    meaningful when it is True. A condition that is never *defined* is a
    warm-up artefact, not a dead rule, and the two are reported separately.
    """
    left = resolve_operand(cond.left, ctx, i)
    if left is None:
        return False, False
    if cond.op in ("cross_above", "cross_below"):
        if i < 1:
            return False, False
        prev_left = resolve_operand(cond.left, ctx, i - 1)
        prev_right = resolve_operand(cond.right, ctx, i - 1)
        right = resolve_operand(cond.right, ctx, i)
        if right is None or prev_left is None or prev_right is None:
            return False, False
        if cond.op == "cross_above":
            return (prev_left <= prev_right and left > right), True
        return (prev_left >= prev_right and left < right), True
    right = resolve_operand(cond.right, ctx, i)
    if right is None:
        return False, False
    return _compare(cond.op, left, right), True


def _eval_condition(cond: Condition, ctx: dict[str, np.ndarray], i: int) -> bool:
    return _condition_state(cond, ctx, i)[0]


def evaluate(node: RuleNode, ctx: dict[str, np.ndarray], i: int) -> bool:
    """Evaluate a rule node. Empty group with combine=all is vacuously True."""
    if isinstance(node, Condition):
        return _eval_condition(node, ctx, i)
    if not node.conditions:
        return True
    if node.combine == "any":
        return any(evaluate(child, ctx, i) for child in node.conditions)
    return all(evaluate(child, ctx, i) for child in node.conditions)


# ── Activation tracing ───────────────────────────────────────────────────────
#
# One tree walk per bar that both decides the signal and records what the
# decision was made of. The engine calls `trace` where it used to call
# `evaluate`, so a diagnosis costs a dict update, not a second pass over the
# data.

def _operand_label(operand: Operand) -> str:
    if operand.value is not None:
        value = float(operand.value)
        return f"{value:g}"
    if operand.ref is not None:
        return operand.ref
    return _expr_label(operand.expr)


def _expr_label(expr: Any) -> str:
    if isinstance(expr, BinaryExpr):
        return f"({_operand_label(expr.left)} {expr.op} {_operand_label(expr.right)})"
    if isinstance(expr, UnaryExpr):
        inner = _operand_label(expr.operand)
        return f"(-{inner})" if expr.op == "neg" else f"abs({inner})"
    if isinstance(expr, LagExpr):
        return f"lag({_operand_label(expr.operand)}, {expr.bars})"
    return "?"


def describe(node: RuleNode) -> str:
    """A short human label for a rule node (used in diagnostics only)."""
    if isinstance(node, Condition):
        return f"{_operand_label(node.left)} {node.op} {_operand_label(node.right)}"
    count = len(node.conditions)
    if not count:
        return "empty rule"
    joiner = " or " if node.combine == "any" else " and "
    labels = [describe(child) for child in node.conditions]
    if count == 1:
        return labels[0]
    return "(" + joiner.join(labels) + ")"


def _trace_node(
    node: RuleNode,
    ctx: dict[str, np.ndarray],
    i: int,
    path: str,
    stats: dict[str, dict[str, Any]],
) -> bool:
    entry = stats.setdefault(
        path, {"path": path, "kind": "group", "label": describe(node), "evaluated": 0, "fired": 0}
    )
    if isinstance(node, Condition):
        entry["kind"] = "condition"
        fired, defined = _condition_state(node, ctx, i)
        if defined:
            entry["evaluated"] += 1
            if fired:
                entry["fired"] += 1
        return fired
    if not node.conditions:
        entry["evaluated"] += 1
        entry["fired"] += 1
        return True
    results = [
        _trace_node(child, ctx, i, f"{path}.conditions[{index}]", stats)
        for index, child in enumerate(node.conditions)
    ]
    result = any(results) if node.combine == "any" else all(results)
    entry["evaluated"] += 1
    if result:
        entry["fired"] += 1
    return result


def trace(
    node: RuleNode,
    ctx: dict[str, np.ndarray],
    i: int,
    stats: dict[str, dict[str, Any]],
    *,
    path: str,
) -> bool:
    """Evaluate `node` at bar `i` and accumulate per-node activation counts."""
    return _trace_node(node, ctx, i, path, stats)


def summarize_activation(stats: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Fold raw counters into the shape the result surfaces carry.

    A node is `dead` when it was evaluated on at least one bar and never fired.
    Nodes that were never evaluable (pure warm-up) are excluded, so a short
    history is not reported as a broken rule.
    """
    nodes = sorted(stats.values(), key=lambda item: item["path"])
    dead = [n for n in nodes if n["kind"] == "condition" and n["evaluated"] > 0 and n["fired"] == 0]
    return {
        "nodes": [
            {
                "path": n["path"],
                "kind": n["kind"],
                "label": n["label"],
                "evaluated": n["evaluated"],
                "fired": n["fired"],
                "firedPct": round(n["fired"] / n["evaluated"], 6) if n["evaluated"] else None,
            }
            for n in nodes
        ],
        "deadConditions": [
            {"path": n["path"], "label": n["label"], "evaluated": n["evaluated"]} for n in dead
        ],
    }


__all__ = [
    "evaluate",
    "resolve_operand",
    "trace",
    "describe",
    "summarize_activation",
]

