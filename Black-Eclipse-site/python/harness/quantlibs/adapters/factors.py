"""Factor research through Alphalens-Reloaded.

Alphalens operates on a *panel*: a factor value per (date, asset) and a price
panel for forward returns. The bridge validates rectangular T×N matrices and
constructs the panel explicitly, then reports the periods, assets and quantile
count it actually used. It is a cross-check to Eclipse's native Factor Lab, not
a replacement for its registry/validation gate.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from ..errors import QuantLibraryError, computation, invalid, unavailable
from ..validation import choice, integer, matrix, positive_series
from ..catalog import installed


def run(args: dict[str, Any]) -> dict[str, Any]:
    module, spec, error = installed("alphalens")
    if module is None:
        raise unavailable("alphalens", capability="factor analysis",
                          group="research", package="alphalens-reloaded",
                          reason=error or "")
    import pandas as pd  # noqa: PLC0415
    from alphalens import performance, utils  # noqa: PLC0415

    prices_raw = args.get("prices")
    if prices_raw is None:
        raise invalid("`prices` is required (a T×N price panel)")
    prices = matrix(prices_raw, "prices")
    factor = matrix(args.get("factor"), "factor", rows=prices.shape[0],
                    cols=prices.shape[1])
    if prices.shape[0] < 20 or prices.shape[1] < 2:
        raise invalid("`prices` needs at least 20 rows and 2 assets",
                      rows=int(prices.shape[0]), assets=int(prices.shape[1]))
    if np.any(prices <= 0):
        raise invalid("`prices` must be strictly positive")
    names = args.get("assets")
    if names is None:
        names = [f"asset_{i + 1}" for i in range(prices.shape[1])]
    if not isinstance(names, list) or len(names) != prices.shape[1]:
        raise invalid("`assets` must have one name per price column",
                      expected=int(prices.shape[1]))
    quantiles = integer(args.get("quantiles"), "quantiles", minimum=2, maximum=10,
                        default=5)
    periods_raw = args.get("periods") or [1, 5]
    if not isinstance(periods_raw, list) or not periods_raw:
        raise invalid("`periods` must be a non-empty array of forward-return horizons")
    periods = tuple(sorted({integer(p, "periods[]", minimum=1, maximum=250)
                            for p in periods_raw}))
    max_period = max(periods)
    if prices.shape[0] <= max_period + 2:
        raise invalid("`prices` is too short for the longest forward period",
                      rows=int(prices.shape[0]), longestPeriod=max_period)

    dates = pd.date_range("2000-01-03", periods=prices.shape[0], freq="B")
    price_df = pd.DataFrame(prices, index=dates, columns=[str(n) for n in names])
    factor_df = pd.DataFrame(factor, index=dates, columns=[str(n) for n in names])
    factor_series = factor_df.stack()
    factor_series.index.names = ["date", "asset"]

    try:
        clean = utils.get_clean_factor_and_forward_returns(
            factor_series, price_df, periods=periods, quantiles=quantiles,
            max_loss=0.5,
        )
    except Exception as exc:  # noqa: BLE001
        raise computation(f"Alphalens could not clean the factor panel: {exc}",
                          rows=int(prices.shape[0]), assets=int(prices.shape[1])) from None

    ic = performance.factor_information_coefficient(clean)
    ic_mean = ic.mean()
    ic_std = ic.std()

    def _col(period: int) -> str:
        # Alphalens labels horizons by pandas period suffix (1 -> '1D'); accept
        # both that and a plain integer label so a future release cannot silently
        # turn every IC into a KeyError.
        candidates = [str(column) for column in ic.columns]
        for wanted in (f"{period}D", str(period)):
            if wanted in candidates:
                return wanted
        for column in candidates:
            head = "".join(ch for ch in column if ch.isdigit())
            if head and int(head) == int(period):
                return column
        raise computation(f"Alphalens did not report the {period}-period horizon",
                          available=candidates)

    ic_summary = {
        str(period): {
            "label": _col(period),
            "mean": float(ic_mean[_col(period)]),
            "std": float(ic_std[_col(period)]),
            "tStat": (float(ic_mean[_col(period)] / (ic_std[_col(period)] / np.sqrt(len(ic)))
                            ) if ic_std[_col(period)] > 0 else None),
            "observations": int(ic[_col(period)].count()),
        }
        for period in periods
    }
    quantile_returns = performance.mean_return_by_quantile(
        clean, by_date=True, demeaned=False
    )[0]
    q_by_quantile = quantile_returns.groupby(level="factor_quantile").mean()
    q_summary = {
        str(period): [float(v) for v in q_by_quantile[_col(period)].values]
        for period in periods
    }
    factor_returns = performance.factor_returns(clean, equal_weight=True)
    turnover = performance.factor_rank_autocorrelation(clean)

    def _per_period(obj: Any) -> dict[str, float]:
        if hasattr(obj, "columns"):
            return {str(p): float(obj[p].mean()) for p in obj.columns}
        if hasattr(obj, "index"):
            import pandas as pd  # noqa: PLC0415
            if isinstance(obj.index, pd.DatetimeIndex):
                return {"mean": float(np.nanmean(np.asarray(obj, dtype=float)))}
            if not isinstance(obj.index, pd.MultiIndex):
                return {str(k): float(v) for k, v in obj.items()}
            return {str(k): float(v) for k, v in obj.groupby(level=0).mean().items()}
        return {}

    return {
        "operation": "factor_analysis",
        "library": f"alphalens {getattr(module, '__version__', 'unknown')}",
        "panel": {
            "observations": int(clean.shape[0]),
            "assets": [str(n) for n in names],
            "periods": list(periods),
            "quantiles": quantiles,
            "dates": int(prices.shape[0]),
        },
        "informationCoefficient": ic_summary,
        "quantileMeanReturns": q_summary,
        "factorReturnMean": _per_period(factor_returns),
        "rankAutocorrelationMean": _per_period(turnover),
        "assumptions": [
            "Forward returns are computed on the supplied price panel with a "
            "synthetic business-day index; the real calendar belongs to the caller.",
            "Factor values must be point-in-time; using a restated factor creates "
            "look-ahead bias that Alphalens cannot detect.",
            "IC is a sample correlation, not a trading edge; costs and turnover are "
            "not applied here.",
            "The native Factor & Alpha Research Lab remains the persistent registry "
            "and validation gate for factors.",
        ],
    }


__all__ = ["run"]
