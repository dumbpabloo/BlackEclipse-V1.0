"""Wave 1 runnable OHLCV strategies adapted from `ruuOnChain/101-Quant-Strategies`.

Every function takes a DataFrame of daily close prices (`columns = symbols`,
`index = DatetimeIndex`) and returns causal target weights at each bar's close
(to be executed strictly at the next bar). All functions are MIT-licensed
adaptations and require only `numpy` and `pandas`.
"""

from __future__ import annotations

from typing import Callable

import numpy as np
import pandas as pd

SignalFn = Callable[[pd.DataFrame], pd.DataFrame]


def _month_end_ffill(weights: pd.DataFrame) -> pd.DataFrame:
    """Rebalance on the last bar of each calendar month and hold between."""
    if weights.empty:
        return weights
    periods = weights.index.to_period("M")
    is_rebal = pd.Series(periods != pd.Series(periods).shift(-1).to_numpy(), index=weights.index)
    # Never peek at the next timestamp for causality: detect month change from previous bar
    is_start = pd.Series(periods != pd.Series(periods).shift(1).to_numpy(), index=weights.index)
    return weights.where(is_start).ffill().fillna(0.0)


def _vol_target(prices: pd.DataFrame, raw_signal: pd.DataFrame, *, vol_span: int = 60, target_vol: float = 0.10) -> pd.DataFrame:
    rets = prices.pct_change()
    ann_vol = rets.ewm(span=vol_span, min_periods=min(20, vol_span)).std() * np.sqrt(252.0)
    scaled = (raw_signal * (target_vol / ann_vol.replace(0.0, np.nan))).clip(-2.0, 2.0)
    # Scale portfolio gross exposure to <= 1.0
    n_active = scaled.notna().sum(axis=1).replace(0, np.nan)
    w = scaled.div(n_active, axis=0).fillna(0.0)
    gross = w.abs().sum(axis=1)
    return w.mul(np.where(gross > 1.0, 1.0 / gross, 1.0), axis=0)


def vol_scaled_tsmom(prices: pd.DataFrame, *, lookback: int = 252, target_vol: float = 0.10) -> pd.DataFrame:
    """#1 — Volatility-scaled 12-month time-series momentum."""
    past = prices / prices.shift(lookback) - 1.0
    return _month_end_ffill(_vol_target(prices, np.sign(past), target_vol=target_vol))


def multi_horizon_vote(prices: pd.DataFrame, *, windows: tuple[int, ...] = (21, 63, 126, 252)) -> pd.DataFrame:
    """#2 — Four-horizon trend vote, volatility-scaled and monthly rebalanced."""
    vote = sum(np.sign(prices / prices.shift(w) - 1.0) for w in windows) / float(len(windows))
    return _month_end_ffill(_vol_target(prices, vote))


def ewma_crossover_ladder(prices: pd.DataFrame, *, pairs: tuple[tuple[int, int], ...] = ((8, 24), (16, 48), (32, 96))) -> pd.DataFrame:
    """#3 — Average of normalized fast/slow EWMA crossovers."""
    rets = prices.pct_change()
    std = rets.ewm(span=60, min_periods=20).std() * prices
    total = pd.DataFrame(0.0, index=prices.index, columns=prices.columns)
    for fast, slow in pairs:
        diff = prices.ewm(span=fast, min_periods=fast).mean() - prices.ewm(span=slow, min_periods=slow).mean()
        total = total + np.tanh(diff / std.replace(0.0, np.nan)).fillna(0.0)
    return _vol_target(prices, total / float(len(pairs)))


def ten_month_filter(prices: pd.DataFrame, *, window: int = 210) -> pd.DataFrame:
    """#6 — Hold assets trading above their 10-month (~210-day) moving average."""
    above = (prices > prices.rolling(window, min_periods=min(40, window)).mean()).astype(float)
    n = above.shape[1] or 1
    return _month_end_ffill(above / float(n))


def hysteresis_market_timer(prices: pd.DataFrame, *, window: int = 200, band: float = 0.03) -> pd.DataFrame:
    """#7 — Moving-average timer with a dead-zone hysteresis band."""
    ma = prices.rolling(window, min_periods=min(40, window)).mean()
    out = np.full(prices.shape, np.nan, dtype=float)
    px_arr = prices.to_numpy(dtype=float)
    ma_arr = ma.to_numpy(dtype=float)
    for c in range(px_arr.shape[1]):
        state = 0.0
        for r in range(px_arr.shape[0]):
            p, m = px_arr[r, c], ma_arr[r, c]
            if np.isfinite(p) and np.isfinite(m) and m > 0:
                if p > m * (1.0 + band):
                    state = 1.0
                elif p < m * (1.0 - band):
                    state = 0.0
                out[r, c] = state
    return pd.DataFrame(out, index=prices.index, columns=prices.columns).fillna(0.0) / float(max(1, prices.shape[1]))


def dual_momentum(prices: pd.DataFrame, *, lookback: int = 252, top_n: int = 1) -> pd.DataFrame:
    """#21 — Absolute + relative momentum (hold top_n positive-return assets)."""
    ret = prices / prices.shift(lookback) - 1.0
    ranks = ret.rank(axis=1, ascending=False, method="first")
    selected = ((ranks <= top_n) & (ret > 0.0)).astype(float)
    row_sum = selected.sum(axis=1).replace(0.0, np.nan)
    return _month_end_ffill(selected.div(row_sum, axis=0).fillna(0.0))


def volatility_managed_equity(prices: pd.DataFrame, *, vol_window: int = 21, target_vol: float = 0.15) -> pd.DataFrame:
    """#57 — Scale exposure inversely to recent realized variance."""
    rets = prices.pct_change()
    rv = rets.rolling(vol_window, min_periods=min(10, vol_window)).std() * np.sqrt(252.0)
    scale = (target_vol / rv.replace(0.0, np.nan)).clip(0.0, 1.5).fillna(0.0)
    return scale / float(max(1, prices.shape[1]))


def downside_risk_parity(prices: pd.DataFrame, *, window: int = 60) -> pd.DataFrame:
    """#61 — Weight inversely to downside semivariance."""
    rets = prices.pct_change()
    neg = rets.clip(upper=0.0)
    semi = np.sqrt((neg * neg).rolling(window, min_periods=min(20, window)).mean())
    inv = 1.0 / semi.replace(0.0, np.nan)
    w = inv.div(inv.sum(axis=1).replace(0.0, np.nan), axis=0).fillna(0.0)
    return _month_end_ffill(w)


def inverse_volatility(prices: pd.DataFrame, *, window: int = 60) -> pd.DataFrame:
    """#83 — Classic inverse-volatility portfolio weights."""
    rets = prices.pct_change()
    v = rets.rolling(window, min_periods=min(20, window)).std()
    inv = 1.0 / v.replace(0.0, np.nan)
    w = inv.div(inv.sum(axis=1).replace(0.0, np.nan), axis=0).fillna(0.0)
    return _month_end_ffill(w)


def adaptive_allocation(prices: pd.DataFrame, *, mom_lookback: int = 126, vol_window: int = 20, top_frac: float = 0.5) -> pd.DataFrame:
    """#90 — Hold top half by momentum, weighted by inverse volatility."""
    mom = prices / prices.shift(mom_lookback) - 1.0
    k = max(1, int(round(prices.shape[1] * top_frac)))
    ranks = mom.rank(axis=1, ascending=False, method="first")
    keep = (ranks <= k).astype(float)
    v = prices.pct_change().rolling(vol_window, min_periods=min(10, vol_window)).std()
    inv = (1.0 / v.replace(0.0, np.nan)) * keep
    w = inv.div(inv.sum(axis=1).replace(0.0, np.nan), axis=0).fillna(0.0)
    return _month_end_ffill(w)


def turn_of_month(prices: pd.DataFrame, *, first_days: int = 3) -> pd.DataFrame:
    """#74 — Long during the start of each calendar month (causal day-of-month count)."""
    idx = prices.index
    months = idx.to_period("M")
    day_in_month = np.zeros(len(idx), dtype=int)
    for i in range(len(idx)):
        if i == 0 or months[i] != months[i - 1]:
            day_in_month[i] = 1
        else:
            day_in_month[i] = day_in_month[i - 1] + 1
    active = pd.Series((day_in_month <= first_days).astype(float), index=idx)
    return pd.DataFrame(
        np.repeat(active.to_numpy()[:, None], prices.shape[1], axis=1) / float(max(1, prices.shape[1])),
        index=idx,
        columns=prices.columns,
    )


WAVE1_STRATEGIES: dict[str, SignalFn] = {
    "vol_scaled_tsmom": vol_scaled_tsmom,
    "multi_horizon_vote": multi_horizon_vote,
    "ewma_crossover_ladder": ewma_crossover_ladder,
    "ten_month_filter": ten_month_filter,
    "hysteresis_market_timer": hysteresis_market_timer,
    "dual_momentum": dual_momentum,
    "volatility_managed_equity": volatility_managed_equity,
    "downside_risk_parity": downside_risk_parity,
    "inverse_volatility": inverse_volatility,
    "adaptive_allocation": adaptive_allocation,
    "turn_of_month": turn_of_month,
}

__all__ = [*WAVE1_STRATEGIES.keys(), "WAVE1_STRATEGIES"]
