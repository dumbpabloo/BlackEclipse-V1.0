"""Policy-compliant visual quant R&D chart helpers (Workstream 5A).

Each helper obeys `charts/policy.py`:
  * `plot_experiment_leaderboard_plotly` -> Plotly (interactive hover/zoom comparison)
  * `plot_factor_diagnostics_static`     -> Matplotlib/Seaborn (statistical diagnostics)
  * `plot_backtest_tearsheet_static`     -> Matplotlib (readable/printable equity + drawdown)

Hard honesty rule: never draw a chart for empty or non-finite data; return
`{"status": "UNAVAILABLE", "reason": ...}` instead.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Optional, Sequence

import numpy as np

from ..charts.policy import recommend_chart_library


def _finite_list(values: Sequence[Any]) -> list[float]:
    out: list[float] = []
    for v in values:
        if v is None or isinstance(v, bool):
            continue
        try:
            fv = float(v)
        except (TypeError, ValueError):
            continue
        if math.isfinite(fv):
            out.append(fv)
    return out


def plot_experiment_leaderboard_plotly(
    rows: Sequence[Mapping[str, Any]],
    *,
    title: str = "Experiment Sharpe Leaderboard",
) -> dict[str, Any]:
    """Interactive Plotly bar chart comparing strategy Sharpe ratios (with hover metadata)."""
    valid = []
    for r in rows:
        try:
            s = float(r.get("sharpe"))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if math.isfinite(s):
            valid.append((str(r.get("name") or r.get("id") or "unnamed"), s, str(r.get("provenance") or "unknown")))
    if not valid:
        return {"status": "UNAVAILABLE", "reason": "no finite Sharpe values to plot"}

    import plotly.graph_objects as go  # noqa: PLC0415

    rec = recommend_chart_library("leaderboard", interactive=True)
    names = [v[0] for v in valid]
    sharpes = [v[1] for v in valid]
    colors = ["#b4ff42" if s >= 0 else "#ff3e3e" for s in sharpes]
    hover = [f"{n}<br>Sharpe: {s:.3f}<br>Provenance: {p}" for n, s, p in valid]

    fig = go.Figure(data=[go.Bar(x=names, y=sharpes, marker_color=colors, text=hover, hoverinfo="text")])
    fig.update_layout(title=title, xaxis_title="Strategy", yaxis_title="Sharpe", template="plotly_dark")
    return {"status": "OK", "library": rec.library, "mode": rec.mode, "rationale": rec.rationale, "figure": fig}


def plot_factor_diagnostics_static(
    ic_series: Sequence[Any],
    *,
    title: str = "Factor IC Diagnostics",
) -> dict[str, Any]:
    """Static Matplotlib diagnostic panel (IC distribution + rolling mean) for statistical validation."""
    vals = _finite_list(ic_series)
    if len(vals) < 3:
        return {"status": "UNAVAILABLE", "reason": "need >= 3 finite IC observations for diagnostics"}

    import matplotlib.pyplot as plt  # noqa: PLC0415

    rec = recommend_chart_library("diagnostics")
    arr = np.asarray(vals, dtype=float)
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(9.5, 3.6))
    ax1.hist(arr, bins=min(20, max(5, len(arr) // 3)), color="#b4ff42", alpha=0.75, edgecolor="#111")
    ax1.axvline(float(np.mean(arr)), color="#ffffff", linestyle="--", linewidth=1.2, label=f"Mean {np.mean(arr):.3f}")
    ax1.set_title("IC Distribution")
    ax1.legend(frameon=False)

    ax2.plot(arr, color="#b4ff42", linewidth=1.1, alpha=0.85, label="Period IC")
    ax2.axhline(0.0, color="#888888", linestyle=":", linewidth=1.0)
    ax2.set_title("IC Over Time")
    fig.suptitle(title)
    fig.tight_layout()
    return {"status": "OK", "library": rec.library, "mode": rec.mode, "rationale": rec.rationale, "figure": fig}


def plot_backtest_tearsheet_static(
    equity_curve: Sequence[Any],
    *,
    title: str = "Backtest Tearsheet (Equity & Drawdown)",
) -> dict[str, Any]:
    """Static Matplotlib readable/printable equity + underwater drawdown tearsheet."""
    vals = _finite_list(equity_curve)
    if len(vals) < 2:
        return {"status": "UNAVAILABLE", "reason": "need >= 2 finite equity points for tearsheet"}

    import matplotlib.pyplot as plt  # noqa: PLC0415

    rec = recommend_chart_library("backtest_tearsheet")
    eq = np.asarray(vals, dtype=float)
    peaks = np.maximum.accumulate(eq)
    dd = np.where(peaks > 0, (eq - peaks) / peaks, 0.0)

    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(9.5, 5.0), sharex=True, gridspec_kw={"height_ratios": [2, 1]})
    ax1.plot(eq, color="#b4ff42", linewidth=1.4)
    ax1.set_ylabel("Equity")
    ax1.set_title(title)

    ax2.fill_between(range(len(dd)), dd * 100.0, 0.0, color="#ff3e3e", alpha=0.45)
    ax2.set_ylabel("Drawdown (%)")
    ax2.set_xlabel("Period")
    fig.tight_layout()
    return {"status": "OK", "library": rec.library, "mode": rec.mode, "rationale": rec.rationale, "figure": fig}


__all__ = [
    "plot_backtest_tearsheet_static",
    "plot_experiment_leaderboard_plotly",
    "plot_factor_diagnostics_static",
]
