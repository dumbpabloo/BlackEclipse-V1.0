"""Deterministic metric verification and comparison.

A metric is only recorded when its value is present on the cited log/signal line.
Missing files, out-of-range lines, unparseable values, non-finite numbers or
mismatches are refused (never guessed). Comparison to a parent metric is pure.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path
from typing import Any, Optional

_NUM_RE = re.compile(r"[-+]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?")


class MetricError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _resolve_locator(locator: Any, *, root: Optional[str] = None) -> tuple[Path, int, Optional[int]]:
    if isinstance(locator, str) and ":" in locator:
        path_text, _, line_text = locator.rpartition(":")
        try:
            line = int(line_text)
        except ValueError as exc:
            raise MetricError("METRIC_LOCATOR_INVALID", "locator line must be an integer") from exc
        column = None
    elif isinstance(locator, dict):
        path_text = str(locator.get("path") or "")
        try:
            line = int(locator.get("line") or 0)
        except (TypeError, ValueError) as exc:
            raise MetricError("METRIC_LOCATOR_INVALID", "locator line must be an integer") from exc
        column = locator.get("column")
    else:
        raise MetricError("METRIC_LOCATOR_REQUIRED", "a log/signal locator {path,line} is required")
    if not path_text.strip() or line < 1:
        raise MetricError("METRIC_LOCATOR_INVALID", "locator needs a path and 1-based line")
    path = Path(path_text)
    try:
        resolved = path.resolve()
    except OSError as exc:
        raise MetricError("METRIC_LOCATOR_INVALID", f"cannot resolve path: {exc}") from exc
    if root:
        base = Path(root).resolve()
        try:
            resolved.relative_to(base)
        except ValueError as exc:
            raise MetricError("METRIC_LOCATOR_OUTSIDE_ROOT", "locator path is outside the run root") from exc
    return resolved, line, (int(column) if column is not None else None)


def verify_metric_line(
    *,
    locator: Any,
    name: str,
    value: Optional[float] = None,
    root: Optional[str] = None,
    max_file_bytes: int = 2_000_000,
) -> dict[str, Any]:
    """Read the exact cited line and return the verified value + hash."""
    metric_name = str(name or "").strip()
    if not metric_name:
        raise MetricError("METRIC_NAME_REQUIRED", "metric name is required")
    path, line_no, column = _resolve_locator(locator, root=root)
    try:
        size = path.stat().st_size
        if size > max_file_bytes:
            raise MetricError("METRIC_LOG_TOO_LARGE", f"log is {size} bytes (limit {max_file_bytes})")
        raw = path.read_text(encoding="utf-8", errors="replace")
    except MetricError:
        raise
    except OSError as exc:
        raise MetricError("METRIC_LOG_UNREADABLE", f"cannot read cited log: {exc}") from exc
    lines = raw.splitlines()
    if line_no > len(lines):
        raise MetricError("METRIC_LINE_OUT_OF_RANGE", f"line {line_no} beyond {len(lines)} lines")
    raw_line = lines[line_no - 1].strip()
    if not raw_line:
        raise MetricError("METRIC_LINE_EMPTY", "cited line is empty")
    parsed = _parse_metric_from_line(raw_line, metric_name)
    if parsed is None:
        raise MetricError("METRIC_NOT_IN_LOG", f"no value for {metric_name!r} on the cited line")
    if value is not None:
        try:
            supplied = float(value)
        except (TypeError, ValueError) as exc:
            raise MetricError("METRIC_VALUE_INVALID", "metric value must be numeric") from exc
        if not math.isfinite(supplied):
            raise MetricError("METRIC_VALUE_NON_FINITE", "metric value must be finite")
        if abs(supplied - parsed) > max(1e-9, abs(parsed) * 1e-9):
            raise MetricError(
                "METRIC_VALUE_MISMATCH",
                f"supplied value {supplied} does not match cited log value {parsed}",
            )
    if not math.isfinite(parsed):
        raise MetricError("METRIC_VALUE_NON_FINITE", "metric value must be finite")
    return {
        "value": parsed,
        "rawLine": raw_line,
        "sourceHash": hashlib.sha256(raw_line.encode("utf-8")).hexdigest(),
        "locator": {"path": str(path), "line": line_no, **({"column": column} if column else {})},
    }


def _parse_metric_from_line(raw_line: str, name: str) -> Optional[float]:
    """Parse JSON-lines or `name=value` tokens. Deterministic, never guesses."""
    try:
        parsed = json.loads(raw_line)
        if isinstance(parsed, dict):
            keyed = parsed.get(name)
            if isinstance(keyed, bool):
                return None
            if isinstance(keyed, (int, float)):
                return float(keyed)
            if isinstance(keyed, str):
                try:
                    return float(keyed)
                except ValueError:
                    return None
            metrics = parsed.get("metrics")
            if isinstance(metrics, dict):
                v = metrics.get(name)
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    return float(v)
        return None
    except ValueError:
        pass
    # key=value form (name may contain dots/dashes).
    token = re.search(rf"(?<![\w.-]){re.escape(name)}=({_NUM_RE.pattern})", raw_line)
    if token:
        try:
            return float(token.group(1))
        except ValueError:
            return None
    # `name value` form, e.g. `loss 0.25`.
    token = re.search(rf"(?<!\w){re.escape(name)}\s+({_NUM_RE.pattern})", raw_line)
    if token and "=" not in raw_line:
        try:
            return float(token.group(1))
        except ValueError:
            return None
    return None


def compare_metric_values(
    child: dict[str, Any],
    parent: Optional[dict[str, Any]],
    *,
    direction: str = "higher",
    threshold_pct: float = 0.0,
) -> dict[str, Any]:
    """Pure parent comparison; units mismatch or missing parent => UNAVAILABLE."""
    if not parent:
        return {"status": "UNAVAILABLE", "reason": "no parent metric", "direction": direction}
    try:
        cv = float(child.get("value"))
        pv = float(parent.get("value"))
    except (TypeError, ValueError):
        return {"status": "UNAVAILABLE", "reason": "non-numeric metric"}
    if not (math.isfinite(cv) and math.isfinite(pv)):
        return {"status": "UNAVAILABLE", "reason": "non-finite metric"}
    cu, pu = child.get("unit"), parent.get("unit")
    if (cu or None) != (pu or None):
        return {"status": "UNAVAILABLE", "reason": f"unit mismatch ({cu!r} vs {pu!r})"}
    delta = cv - pv
    delta_pct = (delta / abs(pv)) if pv != 0 else None
    better = delta > 0 if direction == "higher" else delta < 0
    if abs(delta) <= abs(pv) * max(0.0, float(threshold_pct)) / 100.0 or delta == 0:
        outcome = "neutral"
    else:
        outcome = "improved" if better else "regressed"
    return {
        "status": "OK",
        "parentValue": pv,
        "childValue": cv,
        "delta": delta,
        "deltaPct": round(delta_pct * 100.0, 6) if delta_pct is not None else None,
        "direction": direction,
        "outcome": outcome,
        "regression": outcome == "regressed",
        "unit": cu,
    }


__all__ = ["MetricError", "compare_metric_values", "verify_metric_line"]
