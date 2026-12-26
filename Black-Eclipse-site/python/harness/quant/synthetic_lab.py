"""Paired synthetic lab (planted effect vs. placebo) & runtime look-ahead check.

Adapted from the validation methodology in `ruuOnChain/101-Quant-Strategies`
(MIT license). Every result carries `label="SYNTHETIC_LAB"` so synthetic
verification is never mistaken for real-market evidence or a return forecast.

Two complementary checks:
  1. `check_runtime_lookahead()` — hides future bars across multiple cutoffs,
     recomputes the signal function, and fails if any past value changes.
  2. `run_synthetic_lab()` — runs a signal function across paired synthetic
     markets built from identical random shocks (one with the claimed effect
     planted, one placebo without it) and checks that `lift_t > 2`,
     `planted_sharpe > 0`, and `|placebo_t| < 3.5`.
"""

from __future__ import annotations

import math
from typing import Any, Callable, Iterable, Optional

import numpy as np
import pandas as pd

SUPPORTED_EFFECTS = ("trend", "reversal", "spread", "lead_return")

SignalFn = Callable[[pd.DataFrame], pd.DataFrame | pd.Series]


def check_runtime_lookahead(
    signal_fn: SignalFn,
    prices: pd.DataFrame,
    *,
    cutoffs: Optional[Iterable[float]] = None,
    atol: float = 1e-10,
) -> dict[str, Any]:
    """Verify causality by truncating future rows and comparing past signals.

    `signal_fn(prices)` must return a DataFrame or Series indexed by date
    representing target weights/signals computed at each bar's close.
    """
    if prices.empty or len(prices) < 40:
        return {
            "passed": True,
            "checkedCutoffs": 0,
            "violations": [],
            "note": "insufficient bars (<40) for truncation check",
        }

    full = _as_frame(signal_fn(prices))
    fracs = list(cutoffs) if cutoffs is not None else [0.5, 0.75, 0.9]
    violations: list[dict[str, Any]] = []
    checked = 0

    for frac in fracs:
        cut = int(len(prices) * float(frac))
        if cut < 20 or cut >= len(prices):
            continue
        checked += 1
        trunc_in = prices.iloc[:cut].copy()
        part = _as_frame(signal_fn(trunc_in))
        full_slice = full.iloc[:cut].reindex(columns=part.columns)
        a = full_slice.to_numpy(dtype=float)
        b = part.to_numpy(dtype=float)
        # NaN in both positions counts as equal; NaN vs finite is a look-ahead leak!
        both_nan = np.isnan(a) & np.isnan(b)
        one_nan = np.isnan(a) ^ np.isnan(b)
        diff = np.where(both_nan, 0.0, np.abs(a - b))
        bad_mask = one_nan | (~both_nan & (diff > atol))
        if np.any(bad_mask):
            bad = np.argwhere(bad_mask)
            first_row = int(bad[0][0])
            finite_diffs = diff[~both_nan & ~one_nan]
            max_diff = float(np.max(finite_diffs)) if finite_diffs.size else None
            violations.append(
                {
                    "cutoff": cut,
                    "fraction": float(frac),
                    "maxDiff": max_diff if max_diff is None or math.isfinite(max_diff) else None,
                    "nanMismatchCount": int(np.sum(one_nan)),
                    "firstViolationBar": first_row,
                }
            )

    return {
        "passed": len(violations) == 0,
        "checkedCutoffs": checked,
        "violations": violations,
    }


def generate_paired_markets(
    effect: str,
    *,
    seed: int = 0,
    n_bars: int = 1260,
    n_assets: int = 4,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Generate `(planted_prices, placebo_prices)` from identical random shocks.

    Both DataFrames have columns `A0..A{n_assets-1}` and a business-day index.
    The placebo has zero planted predictability; the planted series adds a
    controlled anomaly corresponding to `effect`.
    """
    eff = str(effect or "").strip().lower()
    if eff not in SUPPORTED_EFFECTS:
        raise ValueError(f"unsupported synthetic effect {effect!r}; choose from {SUPPORTED_EFFECTS}")

    rng = np.random.default_rng(seed)
    idx = pd.bdate_range("2010-01-04", periods=n_bars)
    cols = [f"A{i}" for i in range(max(2, n_assets))]
    shocks = rng.normal(0.0, 0.012, size=(n_bars, len(cols)))

    # Placebo: pure driftless geometric random walk
    placebo_rets = shocks.copy()
    planted_rets = shocks.copy()

    if eff == "trend":
        # Persistent AR(1) latent drift shared across assets independently
        drift = np.zeros_like(shocks)
        for t in range(1, n_bars):
            drift[t] = 0.985 * drift[t - 1] + rng.normal(0.0, 0.00055, size=len(cols))
        planted_rets = shocks + drift
    elif eff == "reversal":
        # Negative short-lag autocorrelation (1-day / 3-day overshoot fade)
        for t in range(1, n_bars):
            planted_rets[t] = shocks[t] - 0.18 * shocks[t - 1]
    elif eff == "spread":
        # First two assets share a mean-reverting spread
        spread = np.zeros(n_bars)
        for t in range(1, n_bars):
            spread[t] = 0.92 * spread[t - 1] + rng.normal(0.0, 0.008)
        factor = shocks[:, 0]
        planted_rets[:, 0] = factor + np.diff(spread, prepend=0.0)
        planted_rets[:, 1] = factor - np.diff(spread, prepend=0.0)
        placebo_rets[:, 0] = factor
        placebo_rets[:, 1] = factor + rng.normal(0.0, 0.008, size=n_bars)
    elif eff == "lead_return":
        # Cross-sectional factor with persistent asset alpha rank
        alpha = np.linspace(-0.0012, 0.0012, len(cols))
        rng.shuffle(alpha)
        planted_rets = shocks + alpha[None, :]

    planted_px = pd.DataFrame(100.0 * np.exp(np.cumsum(planted_rets, axis=0)), index=idx, columns=cols)
    placebo_px = pd.DataFrame(100.0 * np.exp(np.cumsum(placebo_rets, axis=0)), index=idx, columns=cols)
    return planted_px, placebo_px


def run_synthetic_lab(
    signal_fn: SignalFn,
    *,
    effect: str,
    seeds: int = 12,
    n_bars: int = 1000,
    n_assets: int = 4,
    cost_bps: float = 2.0,
    check_lookahead: bool = True,
) -> dict[str, Any]:
    """Evaluate `signal_fn` across paired planted-effect and placebo markets.

    Uses causal next-bar execution: `weights.shift(1) * returns - cost`.
    Pass criteria (matching `101-Quant-Strategies`):
      * `lift_t > 2.0`
      * `planted_sharpe > 0.0`
      * `abs(placebo_t) < 3.5`
      * `lookahead_passed == True`
    """
    planted_sharpes: list[float] = []
    placebo_sharpes: list[float] = []
    lookahead_violations: list[dict[str, Any]] = []

    for s in range(max(1, int(seeds))):
        planted_px, placebo_px = generate_paired_markets(
            effect, seed=1000 + s, n_bars=n_bars, n_assets=n_assets
        )
        if check_lookahead and s == 0:
            la = check_runtime_lookahead(signal_fn, planted_px)
            lookahead_violations = la["violations"]

        planted_sharpes.append(_causal_sharpe(signal_fn, planted_px, cost_bps=cost_bps))
        placebo_sharpes.append(_causal_sharpe(signal_fn, placebo_px, cost_bps=cost_bps))

    ps = np.asarray(planted_sharpes, dtype=float)
    pl = np.asarray(placebo_sharpes, dtype=float)
    lift = ps - pl

    planted_mean = float(np.nanmean(ps))
    placebo_mean = float(np.nanmean(pl))
    placebo_t = _t_stat(pl)
    lift_t = _t_stat(lift)
    la_passed = len(lookahead_violations) == 0

    passed = (
        math.isfinite(planted_mean)
        and planted_mean > 0.0
        and math.isfinite(lift_t)
        and lift_t > 2.0
        and math.isfinite(placebo_t)
        and abs(placebo_t) < 3.5
        and la_passed
    )

    return {
        "label": "SYNTHETIC_LAB",
        "effect": effect,
        "seeds": int(seeds),
        "plantedSharpe": round(planted_mean, 4) if math.isfinite(planted_mean) else None,
        "placeboSharpe": round(placebo_mean, 4) if math.isfinite(placebo_mean) else None,
        "placeboT": round(placebo_t, 4) if math.isfinite(placebo_t) else None,
        "liftT": round(lift_t, 4) if math.isfinite(lift_t) else None,
        "lookaheadPassed": la_passed,
        "lookaheadViolations": lookahead_violations,
        "passed": bool(passed),
    }


def _as_frame(out: pd.DataFrame | pd.Series) -> pd.DataFrame:
    if isinstance(out, pd.Series):
        return out.to_frame(name=out.name or "signal")
    return out


def _causal_sharpe(signal_fn: SignalFn, prices: pd.DataFrame, *, cost_bps: float) -> float:
    w = _as_frame(signal_fn(prices)).reindex(index=prices.index, columns=prices.columns).fillna(0.0)
    # Normalize gross leverage <= 1.0 if row sum exceeds 1.0
    gross = w.abs().sum(axis=1)
    scale = np.where(gross > 1.0, 1.0 / gross, 1.0)
    w = w.mul(scale, axis=0)
    # Strict causal lag: signal at close t earns return from t to t+1
    held = w.shift(1).fillna(0.0)
    rets = prices.pct_change().fillna(0.0)
    turnover = held.diff().abs().sum(axis=1).fillna(0.0)
    net = (held * rets).sum(axis=1) - turnover * (float(cost_bps) / 10_000.0)
    std = float(net.std(ddof=1))
    if not math.isfinite(std) or std <= 1e-12:
        return 0.0
    return float((net.mean() / std) * math.sqrt(252.0))


def _t_stat(arr: np.ndarray) -> float:
    valid = arr[np.isfinite(arr)]
    if len(valid) < 2:
        return 0.0
    sd = float(np.std(valid, ddof=1))
    if sd <= 1e-12:
        mean = float(np.mean(valid))
        return 0.0 if abs(mean) <= 1e-12 else math.copysign(math.inf, mean)
    return float(np.mean(valid) / (sd / math.sqrt(len(valid))))


__all__ = [
    "SUPPORTED_EFFECTS",
    "check_runtime_lookahead",
    "generate_paired_markets",
    "run_synthetic_lab",
]
