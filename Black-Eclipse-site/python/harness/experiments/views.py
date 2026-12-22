"""Bounded deterministic experiment views (data-only, never model-authored)."""

from __future__ import annotations

import math
from typing import Any, Optional

VIEW_KINDS = frozenset({"table", "stats", "signal", "diff"})
_MAX_ROWS = 200
_MAX_METRICS = 200


class ViewError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def validate_view_spec(kind: str, spec: Any) -> dict[str, Any]:
    kind = str(kind or "table").strip().lower()
    if kind not in VIEW_KINDS:
        raise ViewError("VIEW_KIND_INVALID", f"view kind must be one of {sorted(VIEW_KINDS)}")
    if spec is None:
        spec = {}
    if not isinstance(spec, dict):
        raise ViewError("VIEW_SPEC_INVALID", "view spec must be a JSON object")
    allowed = {
        "table": {"metrics", "limit", "columns", "title"},
        "stats": {"metrics", "title"},
        "signal": {"metrics", "higherIsBetter", "title"},
        "diff": {"metrics", "limit", "title"},
    }[kind]
    unknown = sorted(set(spec) - allowed)
    if unknown:
        raise ViewError("VIEW_SPEC_INVALID", f"unknown key(s) for {kind}: {unknown}")
    clean: dict[str, Any] = {"title": str(spec.get("title") or "")[:120]}
    names = spec.get("metrics")
    if names is not None:
        if not isinstance(names, list) or not all(isinstance(n, str) and n.strip() for n in names):
            raise ViewError("VIEW_SPEC_INVALID", "metrics must be a list of metric names")
        clean["metrics"] = [n.strip()[:80] for n in names][:30]
    if kind == "table":
        try:
            clean["limit"] = max(1, min(int(spec.get("limit") or 50), _MAX_ROWS))
        except (TypeError, ValueError) as exc:
            raise ViewError("VIEW_SPEC_INVALID", "limit must be an integer") from exc
        cols = spec.get("columns")
        if cols is not None:
            if not isinstance(cols, list) or not all(isinstance(c, str) for c in cols):
                raise ViewError("VIEW_SPEC_INVALID", "columns must be a list of strings")
            clean["columns"] = [c.strip()[:60] for c in cols][:20]
    elif kind == "diff":
        try:
            clean["limit"] = max(1, min(int(spec.get("limit") or 50), _MAX_ROWS))
        except (TypeError, ValueError) as exc:
            raise ViewError("VIEW_SPEC_INVALID", "limit must be an integer") from exc
    elif kind == "signal":
        hib = spec.get("higherIsBetter")
        if hib is not None:
            if not isinstance(hib, dict):
                raise ViewError("VIEW_SPEC_INVALID", "higherIsBetter must be an object of metric->bool")
            clean["higherIsBetter"] = {str(k)[:80]: bool(v) for k, v in hib.items()}
    return clean


def _latest_by_name(metrics: list[dict[str, Any]], names: Optional[list[str]], limit: int = _MAX_METRICS) -> list[dict[str, Any]]:
    wanted = set(names or [])
    latest: dict[str, dict[str, Any]] = {}
    for metric in metrics or []:
        if metric.get("status") != "OK":
            continue
        name = str(metric.get("name") or "")
        if not name or (wanted and name not in wanted):
            continue
        if name not in latest:
            latest[name] = metric
        if len(latest) >= limit:
            break
    return sorted(latest.values(), key=lambda m: str(m.get("name") or ""))


def compile_view(spec: dict[str, Any], metrics: list[dict[str, Any]]) -> dict[str, Any]:
    """Compile a stored view spec over current OK metrics. Bounded and pure."""
    kind = str(spec.get("kind") or "table")
    config = spec.get("spec") if isinstance(spec.get("spec"), dict) else {}
    names = config.get("metrics")
    ok_metrics = [m for m in (metrics or []) if m.get("status") == "OK"]
    selected = _latest_by_name(ok_metrics, names)
    base = {"kind": kind, "title": config.get("title") or spec.get("name") or "", "metricsCount": len(selected)}
    if kind == "table":
        rows = []
        for m in selected[: int(config.get("limit") or 50)]:
            rows.append({
                "experimentId": m.get("experimentId"),
                "runId": m.get("runId"),
                "metric": m.get("name"),
                "value": m.get("value"),
                "unit": m.get("unit"),
                "step": m.get("step"),
                "epoch": m.get("epoch"),
                "comparison": m.get("comparison") or {},
                "locator": m.get("locator") or {},
            })
        return {**base, "rows": rows}
    if kind == "stats":
        stats = []
        for m in selected:
            history = [
                float(x["value"]) for x in ok_metrics
                if x.get("name") == m.get("name") and isinstance(x.get("value"), (int, float))
                and math.isfinite(float(x["value"]))
            ]
            stats.append({
                "metric": m.get("name"),
                "latest": m.get("value"),
                "unit": m.get("unit"),
                "count": len(history),
                "min": min(history) if history else None,
                "max": max(history) if history else None,
                "mean": round(sum(history) / len(history), 6) if history else None,
            })
        return {**base, "stats": stats}
    if kind == "signal":
        hib = config.get("higherIsBetter") or {}
        signals = []
        for m in selected:
            comp = m.get("comparison") or {}
            outcome = comp.get("outcome") if comp.get("status") == "OK" else "UNAVAILABLE"
            direction = "higher" if hib.get(m.get("name"), True) else "lower"
            signals.append({
                "metric": m.get("name"),
                "value": m.get("value"),
                "unit": m.get("unit"),
                "direction": direction,
                "outcome": outcome,
                "regression": bool(comp.get("regression")) if comp.get("status") == "OK" else None,
                "comparison": comp,
            })
        return {**base, "signals": signals}
    # diff
    rows = []
    for m in selected[: int(config.get("limit") or 50)]:
        comp = m.get("comparison") or {}
        if comp.get("status") != "OK":
            rows.append({
                "metric": m.get("name"), "value": m.get("value"), "unit": m.get("unit"),
                "status": "UNAVAILABLE", "reason": comp.get("reason") or "no verified parent comparison",
            })
            continue
        rows.append({
            "metric": m.get("name"), "value": m.get("value"), "parentValue": comp.get("parentValue"),
            "delta": comp.get("delta"), "deltaPct": comp.get("deltaPct"), "unit": m.get("unit"),
            "outcome": comp.get("outcome"), "regression": bool(comp.get("regression")),
            "status": "OK",
        })
    return {**base, "rows": rows}


__all__ = ["VIEW_KINDS", "ViewError", "compile_view", "validate_view_spec"]
