"""Cross-Sectional Panel Operations for Multi-Asset Quant Factor Research.

Provides dependency-free cross-sectional factor hygiene across equity/crypto
universes:
  - `winsorize_cross_section`: clips extreme tails at [lower_q, upper_q]
  - `zscore_cross_section`: cross-sectional standardization (mean 0, std 1)
  - `sector_neutralize`: demeans factor scores within each sector/industry group
  - `rank_ic`: Spearman rank Information Coefficient between signal and forward returns
"""

from __future__ import annotations

import math
from typing import Mapping


def winsorize_cross_section(
    scores: Mapping[str, float],
    *,
    lower_q: float = 0.05,
    upper_q: float = 0.95,
) -> dict[str, float]:
    """Clip cross-sectional outliers to the given quantile bounds."""
    valid = sorted(v for v in scores.values() if math.isfinite(v))
    if not valid:
        return {}
    n = len(valid)
    lo = valid[max(0, min(n - 1, int(lower_q * (n - 1))))]
    hi = valid[max(0, min(n - 1, int(upper_q * (n - 1))))]
    return {
        k: max(lo, min(hi, v))
        for k, v in scores.items()
        if math.isfinite(v)
    }


def zscore_cross_section(scores: Mapping[str, float]) -> dict[str, float]:
    """Standardize cross-sectional scores to zero mean and unit standard deviation."""
    clean = {k: v for k, v in scores.items() if math.isfinite(v)}
    n = len(clean)
    if n == 0:
        return {}
    mean = sum(clean.values()) / n
    var = sum((v - mean) ** 2 for v in clean.values()) / n
    std = math.sqrt(var)
    if std == 0.0:
        return {k: 0.0 for k in clean}
    return {k: (v - mean) / std for k, v in clean.items()}


def sector_neutralize(
    scores: Mapping[str, float],
    sectors: Mapping[str, str],
) -> dict[str, float]:
    """Demean factor scores within each sector group."""
    buckets: dict[str, list[tuple[str, float]]] = {}
    for sym, val in scores.items():
        if not math.isfinite(val):
            continue
        sec = sectors.get(sym, "UNKNOWN")
        buckets.setdefault(sec, []).append((sym, val))

    out: dict[str, float] = {}
    for items in buckets.values():
        mean = sum(v for _, v in items) / len(items)
        for sym, val in items:
            out[sym] = val - mean
    return out


def _average_ranks(values: list[float]) -> list[float]:
    order = sorted(range(len(values)), key=lambda i: values[i])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        avg_rank = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            ranks[order[k]] = avg_rank
        i = j + 1
    return ranks


def rank_ic(
    signal: Mapping[str, float],
    forward_returns: Mapping[str, float],
) -> float | None:
    """Compute Spearman Rank Information Coefficient across overlapping symbols."""
    syms = [
        s for s in signal
        if s in forward_returns and math.isfinite(signal[s]) and math.isfinite(forward_returns[s])
    ]
    n = len(syms)
    if n < 3:
        return None
    rx = _average_ranks([signal[s] for s in syms])
    ry = _average_ranks([forward_returns[s] for s in syms])
    mx = sum(rx) / n
    my = sum(ry) / n
    num = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    den_x = math.sqrt(sum((a - mx) ** 2 for a in rx))
    den_y = math.sqrt(sum((b - my) ** 2 for b in ry))
    if den_x == 0.0 or den_y == 0.0:
        return None
    return num / (den_x * den_y)


__all__ = [
    "rank_ic",
    "sector_neutralize",
    "winsorize_cross_section",
    "zscore_cross_section",
]
