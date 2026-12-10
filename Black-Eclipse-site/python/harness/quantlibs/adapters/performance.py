"""Performance and risk metrics through QuantStats and Empyrical.

The native quant engine already computes a metric set for persisted experiments.
This adapter exists for research on an arbitrary return series: it reports the
externally-maintained metric definitions alongside Empyrical's independent
implementation, so an agent can see when two libraries define "Sharpe" or
"Calmar" differently instead of assuming one number is universal.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

import numpy as np

from ..errors import invalid
from ..validation import choice, finite_float, integer, number, series
from ..catalog import installed

#: Metric → (quantstats attribute, empyrical attribute). Either may be absent.
_METRICS: dict[str, tuple[Optional[str], Optional[str]]] = {
    "sharpe": ("sharpe", "sharpe_ratio"),
    "sortino": ("sortino", "sortino_ratio"),
    "calmar": ("calmar", "calmar_ratio"),
    "maxDrawdown": ("max_drawdown", "max_drawdown"),
    "cagr": ("cagr", "annual_return"),
    "volatility": ("volatility", "annual_volatility"),
    "valueAtRisk95": ("var", None),
    "conditionalValueAtRisk95": ("cvar", None),
    "tailRatio": ("tail_ratio", None),
    "winRate": ("win_rate", None),
    "profitFactor": ("profit_factor", None),
    "omega": ("omega", "omega_ratio"),
}


def _call(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Optional[float]:
    try:
        return finite_float(fn(*args, **kwargs))
    except Exception:  # noqa: BLE001 - a metric a library cannot compute is None
        return None


def _quantstats(returns: np.ndarray, benchmark: Optional[np.ndarray],
                risk_free: float, periods: int) -> tuple[dict[str, Any], list[str]]:
    module, _spec, _error = installed("quantstats")
    if module is None:
        return {}, ["quantstats is not installed"]
    import pandas as pd  # noqa: PLC0415

    stats = module.stats
    index = pd.date_range("2000-01-03", periods=returns.size, freq="B")
    series = pd.Series(np.asarray(returns, dtype=float), index=index)
    prices = (1.0 + series).cumprod()
    values: dict[str, Optional[float]] = {}
    for name, (qs_name, _) in _METRICS.items():
        if not qs_name:
            continue
        fn = getattr(stats, qs_name, None)
        if fn is None:
            continue
        kwargs: dict[str, Any] = {}
        target = series
        if name in ("sharpe", "sortino", "omega"):
            kwargs["rf"] = risk_free
        if name in ("sharpe", "sortino", "calmar", "cagr", "volatility", "omega"):
            kwargs["periods"] = periods
        if name in ("valueAtRisk95", "conditionalValueAtRisk95"):
            kwargs["confidence"] = 0.95
        if name == "maxDrawdown":
            target = prices
        values[name] = _call(fn, target, **kwargs)
    return {"metrics": values}, []


def _empyrical(returns: np.ndarray, risk_free: float, periods: int) -> tuple[dict[str, Any], list[str]]:
    module, _spec, _error = installed("empyrical")
    if module is None:
        return {}, ["empyrical is not installed"]
    rf_period = (1.0 + risk_free) ** (1.0 / max(1, periods)) - 1.0
    values: dict[str, Optional[float]] = {}
    for name, (_, ep_name) in _METRICS.items():
        if not ep_name:
            continue
        fn = getattr(module, ep_name, None)
        if fn is None:
            continue
        kwargs: dict[str, Any] = {}
        if name in ("sharpe", "sortino", "omega"):
            kwargs["risk_free"] = rf_period
        if name != "maxDrawdown":
            kwargs["annualization"] = periods
        values[name] = _call(fn, returns, **kwargs)
    return {"metrics": values}, []


def analyse(args: dict[str, Any]) -> dict[str, Any]:
    returns = series(args.get("returns"), "returns", minimum=5)
    if np.any(returns <= -1.0):
        raise invalid("`returns` contains a value <= -100%; returns must be periodic "
                      "decimal fractions (e.g. 0.01 = 1%)")
    periods = integer(args.get("periodsPerYear"), "periodsPerYear", minimum=1,
                      maximum=525_600, default=252)
    risk_free = number(args.get("riskFreeRate"), "riskFreeRate", default=0.0)
    benchmark_raw = args.get("benchmark")
    benchmark = None
    if benchmark_raw is not None:
        benchmark = series(benchmark_raw, "benchmark", minimum=returns.size)
        if benchmark.size != returns.size:
            raise invalid("`benchmark` must have the same length as `returns`",
                          expected=int(returns.size), got=int(benchmark.size))

    quantstats, qs_notes = _quantstats(returns, benchmark, risk_free, periods)
    empyrical, ep_notes = _empyrical(returns, risk_free, periods)
    if not quantstats.get("metrics") and not empyrical.get("metrics"):
        from ..errors import unavailable  # noqa: PLC0415
        raise unavailable("quantstats/empyrical", capability="performance analytics",
                          group="performance", package="quantstats")

    qs_metrics = quantstats.get("metrics", {})
    ep_metrics = empyrical.get("metrics", {})
    disagreements = []
    for name in sorted(set(qs_metrics) & set(ep_metrics)):
        a, b = qs_metrics.get(name), ep_metrics.get(name)
        if a is None or b is None:
            continue
        if abs(a - b) > 1e-6 * max(1.0, abs(a), abs(b)):
            disagreements.append({"metric": name, "quantstats": a, "empyrical": b})

    return {
        "operation": "performance",
        "observations": int(returns.size),
        "periodsPerYear": periods,
        "riskFreeRate": risk_free,
        "quantstats": quantstats or None,
        "empyrical": empyrical or None,
        "disagreements": disagreements,
        "notes": [*qs_notes, *ep_notes],
        "assumptions": [
            "Metrics are sample statistics of the supplied periodic returns; the "
            "periodsPerYear must match the return frequency.",
            "Sharpe/Sortino are annualised using the declared periods, not inferred.",
            "VaR/CVaR are historical-sample estimates at 95% confidence.",
            "A benchmark comparison is only reported when a benchmark was supplied.",
        ],
    }


__all__ = ["analyse"]
