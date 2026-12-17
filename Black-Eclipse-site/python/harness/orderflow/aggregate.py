"""Orderflow aggregation helpers: price-step derivation and time buckets."""

from __future__ import annotations

import math
from typing import Iterable, Sequence

from .footprint import Trade


def nice_step(raw: float) -> float:
    """A readable price step near ``raw`` (mirrors the TS niceStep helper)."""
    if not math.isfinite(raw) or raw <= 0:
        return 0.01
    exponent = math.floor(math.log10(raw))
    fraction = raw / (10 ** exponent)
    nice = 1 if fraction <= 1 else 2 if fraction <= 2 else 5 if fraction <= 5 else 10
    return nice * (10 ** exponent)


def derive_price_step(trades: Sequence[Trade]) -> float:
    """Observed smallest positive gap between print prices, else a nice step."""
    if not trades:
        return 0.01
    prices = sorted({trade.price for trade in trades if math.isfinite(trade.price)})
    if len(prices) == 1:
        return 0.01
    gaps = [prices[i] - prices[i - 1] for i in range(1, len(prices)) if prices[i] > prices[i - 1]]
    if not gaps:
        return 0.01
    gap = min(gaps)
    if gap > 0 and math.isfinite(gap):
        return gap
    return nice_step(max((prices[-1] - prices[0]) / 60.0, 1e-8))


def bucket_start(time_ms: int, bucket_ms: int) -> int:
    if bucket_ms <= 0:
        raise ValueError(f"invalid bucket size: {bucket_ms}")
    return (time_ms // bucket_ms) * bucket_ms


def filter_trades(
    trades: Iterable[Trade], *, start: int | None = None, end: int | None = None,
) -> list[Trade]:
    out: list[Trade] = []
    for trade in trades:
        if start is not None and trade.time < start:
            continue
        if end is not None and trade.time > end:
            continue
        if not trade.qty or trade.qty <= 0 or not math.isfinite(trade.price):
            continue
        out.append(trade)
    return out
