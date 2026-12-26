"""Dynamic leakage detection via prefix replay and structural truncation.

Complements `quant.lookahead_lint` (static AST checks) and
`quant.point_in_time` (row-level availability checks). Static rules cannot see
indirect leaks hidden behind helper calls, global statistics, or full-sample
normalization. Re-running a causal strategy or feature on truncated prefixes
and checking that overlapping outputs stay identical catches those leaks with
zero false positives.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping, Sequence

import numpy as np
import pandas as pd

__all__ = [
    "LeakageReport",
    "UnstablePositionsError",
    "replay_positions_prefix_check",
    "detect_leakage_structural",
    "detect_leakage_correlation",
]


class UnstablePositionsError(ValueError):
    """Raised when truncating future bars changes an already-issued position."""


@dataclass
class LeakageReport:
    """Structured result of a dynamic or correlation-based leakage audit."""

    problems: list[str] = field(default_factory=list)
    column_scores: dict[str, float] = field(default_factory=dict)
    status: str = "OK"
    note: str = ""

    @property
    def has_leakage(self) -> bool:
        return bool(self.problems)

    def format_problems(self) -> str:
        if not self.problems:
            return "(no problems detected)"
        return "\n".join(f"  - {p}" for p in self.problems)

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "hasLeakage": self.has_leakage,
            "problems": list(self.problems),
            "columnScores": dict(self.column_scores),
            "note": self.note,
        }


def _to_1d_float(values: Any) -> np.ndarray:
    arr = np.asarray(values, dtype=float).reshape(-1)
    return arr


def replay_positions_prefix_check(
    run_fn: Callable[[Sequence[Any]], Any],
    bars: Sequence[Any],
    full_positions: Any,
    *,
    cut_fractions: Iterable[float] = (0.25, 0.5, 0.75),
    min_bars: int = 8,
    rtol: float = 1e-8,
    atol: float = 1e-10,
    timestamps: Sequence[Any] | None = None,
) -> dict[str, Any]:
    """Verify that removing later bars never alters earlier positions.

    Args:
        run_fn: Callable taking a truncated prefix of `bars` and returning the
            position array/Series for that prefix.
        bars: Full ordered bar sequence (list of bar dicts, DataFrame sliceable
            by `.iloc`, or Series).
        full_positions: Positions produced on the full `bars` sequence.
        cut_fractions: Prefix fractions in `(0, 1)` to replay.
        min_bars: Minimum total bars needed for a meaningful prefix replay.
        rtol, atol: Numerical tolerances for `np.isclose(..., equal_nan=True)`.
        timestamps: Optional index/timestamp labels for human-readable reports.

    Returns:
        Dict with `status` (`"OK"` | `"UNAVAILABLE"`), `passed` (`bool | None`),
        `checkedCuts` (`list[int]`), and on mismatch `firstDivergenceIndex`,
        `firstDivergenceAt`, `cut`, `maxDiff`, and `reason`.
    """
    n_bars = len(bars)
    if n_bars < max(4, int(min_bars)):
        return {
            "status": "UNAVAILABLE",
            "passed": None,
            "checkedCuts": [],
            "note": f"Need at least {max(4, int(min_bars))} bars for prefix replay (got {n_bars}).",
        }

    full_arr = _to_1d_float(full_positions)
    if full_arr.size != n_bars:
        return {
            "status": "UNAVAILABLE",
            "passed": None,
            "checkedCuts": [],
            "note": f"Position length ({full_arr.size}) does not match bar count ({n_bars}).",
        }

    cuts = sorted({
        int(n_bars * float(frac))
        for frac in cut_fractions
        if 0.0 < float(frac) < 1.0
    })
    cuts = [c for c in cuts if 1 <= c < n_bars]
    if not cuts:
        return {
            "status": "UNAVAILABLE",
            "passed": None,
            "checkedCuts": [],
            "note": "No valid prefix cut points for the supplied bar count.",
        }

    checked: list[int] = []
    for end in cuts:
        prefix = bars.iloc[:end].copy() if hasattr(bars, "iloc") else list(bars[:end])
        replay_arr = _to_1d_float(run_fn(prefix))
        checked.append(end)
        if replay_arr.size != end:
            return {
                "status": "OK",
                "passed": False,
                "checkedCuts": checked,
                "cut": end,
                "reason": (
                    f"unstable_positions: replay on {end} bars returned "
                    f"{replay_arr.size} positions."
                ),
            }
        expected = full_arr[:end]
        same = np.isclose(replay_arr, expected, rtol=rtol, atol=atol, equal_nan=True)
        if not bool(same.all()):
            first_idx = int(np.flatnonzero(~same)[0])
            diffs = np.abs(np.nan_to_num(replay_arr - expected, nan=0.0))
            max_diff = float(np.max(diffs)) if diffs.size else 0.0
            label = (
                str(timestamps[first_idx])
                if timestamps is not None and first_idx < len(timestamps)
                else f"bar {first_idx}"
            )
            return {
                "status": "OK",
                "passed": False,
                "checkedCuts": checked,
                "cut": end,
                "firstDivergenceIndex": first_idx,
                "firstDivergenceAt": label,
                "maxDiff": max_diff,
                "reason": (
                    f"unstable_positions: position at {label} changed when "
                    f"replayed with only {end} bars (max diff {max_diff:.4g})."
                ),
            }

    return {
        "status": "OK",
        "passed": True,
        "checkedCuts": checked,
    }


def detect_leakage_structural(
    feature_fn: Callable[[pd.DataFrame], pd.Series],
    price_data: pd.DataFrame,
    *,
    name: str | None = None,
    probe_points: int = 20,
    truncate_horizon: int = 10,
    tolerance: float = 1e-9,
) -> LeakageReport:
    """Structural leakage check: does `feature[t]` change when bars > t disappear?

    A causal feature has zero false positives under this test.
    """
    if probe_points < 1:
        raise ValueError("probe_points must be >= 1")
    if truncate_horizon < 1:
        raise ValueError("truncate_horizon must be >= 1")
    if len(price_data) < probe_points + truncate_horizon + 30:
        return LeakageReport(
            status="UNAVAILABLE",
            note=(
                f"price_data too short ({len(price_data)} rows) for "
                f"probe_points={probe_points}, truncate_horizon={truncate_horizon}."
            ),
        )

    full_values = feature_fn(price_data)
    if not isinstance(full_values, pd.Series):
        raise TypeError("feature_fn must return a pandas Series")

    label = name or getattr(feature_fn, "__name__", "feature")
    valid_index = full_values.dropna().index
    if len(valid_index) < probe_points * 2:
        return LeakageReport(
            status="UNAVAILABLE",
            note=f"{label}: fewer than {probe_points * 2} non-null observations.",
        )

    lower = max(30, len(valid_index) // 3)
    upper = len(valid_index) - truncate_horizon
    if upper <= lower:
        return LeakageReport(
            status="UNAVAILABLE",
            note=f"{label}: insufficient valid index span for truncation probes.",
        )
    probe_positions = np.linspace(lower, upper - 1, probe_points, dtype=int)

    max_diff = 0.0
    n_disagreements = 0
    for pos in probe_positions:
        ts = valid_index[int(pos)]
        truncated_data = price_data.loc[:ts]
        truncated_values = feature_fn(truncated_data)
        full_at_t = full_values.loc[ts]
        trunc_at_t = truncated_values.iloc[-1] if len(truncated_values) else np.nan
        if pd.isna(full_at_t) and pd.isna(trunc_at_t):
            continue
        if pd.isna(full_at_t) or pd.isna(trunc_at_t):
            n_disagreements += 1
            continue
        diff = abs(float(full_at_t) - float(trunc_at_t))
        if diff > tolerance:
            n_disagreements += 1
            max_diff = max(max_diff, diff)

    report = LeakageReport(status="OK")
    report.column_scores[label] = float(n_disagreements) / float(probe_points)
    if n_disagreements > 0:
        report.problems.append(
            f"{label}: {n_disagreements}/{probe_points} probe points disagree "
            f"between full and truncated computation (max diff {max_diff:.4g}). "
            "The feature uses future bars."
        )
    return report


def detect_leakage_correlation(
    features: pd.DataFrame,
    target: pd.Series,
    *,
    future_horizon: int = 1,
    past_horizon: int = 1,
    threshold: float = 2.0,
    min_correlation: float = 0.05,
    suspicious_future_correlation: float = 0.20,
) -> LeakageReport:
    """Correlation-based leakage audit operating on values only."""
    if not isinstance(features, pd.DataFrame):
        raise TypeError("features must be a DataFrame")
    if not isinstance(target, pd.Series):
        raise TypeError("target must be a Series")

    target_past = target.shift(past_horizon)
    target_future = target.shift(-future_horizon)

    report = LeakageReport(status="OK")
    for column in features.columns:
        series = features[column]
        if series.dropna().empty:
            continue
        past_corr = _safe_abs_corr(series, target_past)
        future_corr = _safe_abs_corr(series, target_future)
        ratio = future_corr / past_corr if past_corr >= min_correlation else float("inf")
        report.column_scores[str(column)] = (
            ratio if past_corr >= min_correlation else future_corr
        )
        if future_corr >= suspicious_future_correlation:
            report.problems.append(
                f"{column}: future_corr={future_corr:.3f} >= "
                f"{suspicious_future_correlation:.2f} (direct forward reference?)"
            )
        elif past_corr >= min_correlation and ratio >= threshold:
            report.problems.append(
                f"{column}: future_corr={future_corr:.3f} > "
                f"{threshold:.1f}x past_corr={past_corr:.3f}"
            )
    return report


def _safe_abs_corr(left: pd.Series, right: pd.Series) -> float:
    aligned_left, aligned_right = left.align(right, join="inner")
    aligned_left = aligned_left.replace([np.inf, -np.inf], np.nan).dropna()
    aligned_right = (
        aligned_right.reindex(aligned_left.index)
        .replace([np.inf, -np.inf], np.nan)
        .dropna()
    )
    aligned_left = aligned_left.reindex(aligned_right.index)
    if len(aligned_left) < 30:
        return 0.0
    if aligned_left.std(ddof=1) == 0 or aligned_right.std(ddof=1) == 0:
        return 0.0
    corr = float(aligned_left.corr(aligned_right))
    return abs(corr) if not np.isnan(corr) else 0.0


def extract_positions_from_equity(equity_curve: Sequence[Mapping[str, Any]]) -> list[float]:
    """Extract a position proxy series from an engine equity curve when present."""
    return [float(point.get("position", 0.0) or 0.0) for point in (equity_curve or ())]
