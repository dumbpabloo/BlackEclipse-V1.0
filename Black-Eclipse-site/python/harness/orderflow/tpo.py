"""Time-price-opportunity (TPO) profile.

Mirrors ``buildTpo`` in ``src/lib/orderflow/tape.ts``: each period marks the
price bins it touched once; a level's count is the number of periods that
touched it, and the 70% value area expands outward from the POC.
"""

from __future__ import annotations

from typing import Any, Sequence

from .aggregate import derive_price_step
from .units import round_to_step_nearest


def build_tpo(
    trades: Sequence[Any],
    *,
    bucket_ms: int = 30 * 60_000,
    step: float | None = None,
    max_levels: int | None = None,
) -> dict[str, Any]:
    if bucket_ms <= 0:
        raise ValueError(f"invalid bucket size: {bucket_ms}")
    valid = [t for t in trades if getattr(t, "qty", 0) > 0 and getattr(t, "price", 0) == getattr(t, "price", 0)]
    step = step if step and step > 0 else derive_price_step(valid)
    if not valid:
        return {
            "levels": [], "step": step, "bucketMs": bucket_ms, "periods": 0,
            "poc": None, "valueLow": None, "valueHigh": None, "total": 0,
        }

    periods: dict[int, set[float]] = {}
    volume: dict[float, list[float]] = {}
    for trade in valid:
        stamp = getattr(trade, "ts", None)
        if stamp is None:
            stamp = getattr(trade, "time", 0)
        period = (int(stamp) // bucket_ms) * bucket_ms
        price = float(round_to_step_nearest(float(trade.price), step))
        touched = periods.setdefault(period, set())
        touched.add(price)
        row = volume.setdefault(price, [0.0, 0.0])
        if trade.side == "sell":
            row[1] += float(trade.qty)
        else:
            row[0] += float(trade.qty)

    counts: dict[float, int] = {}
    for touched in periods.values():
        for price in touched:
            counts[price] = counts.get(price, 0) + 1

    levels = [
        {
            "price": price,
            "count": count,
            "buy": volume.get(price, [0.0, 0.0])[0],
            "sell": volume.get(price, [0.0, 0.0])[1],
        }
        for price, count in sorted(counts.items(), key=lambda item: -item[0])
    ]
    total = sum(level["count"] for level in levels)
    poc_level = None
    for level in levels:
        if poc_level is None or level["count"] > poc_level["count"]:
            poc_level = level
    poc = poc_level["price"] if poc_level else None

    value_low: float | None = None
    value_high: float | None = None
    if poc is not None:
        poc_index = next(i for i, level in enumerate(levels) if level["price"] == poc)
        low = high = poc_index
        covered = levels[poc_index]["count"]
        target = total * 0.7
        while covered < target and (low > 0 or high < len(levels) - 1):
            next_low = levels[low - 1]["count"] if low > 0 else -1
            next_high = levels[high + 1]["count"] if high < len(levels) - 1 else -1
            if next_high >= next_low:
                high += 1
                covered += levels[high]["count"]
            else:
                low -= 1
                covered += levels[low]["count"]
        # Mirror tape.ts exactly (its valueHigh is the lower-index/lower price).
        value_high = levels[low]["price"]
        value_low = levels[high]["price"]

    if max_levels and len(levels) > max_levels:
        poc_index = next((i for i, level in enumerate(levels) if level["price"] == poc), 0)
        half = max_levels // 2
        start = max(0, min(len(levels) - max_levels, poc_index - half))
        levels = levels[start:start + max_levels]

    return {
        "levels": levels,
        "step": step,
        "bucketMs": bucket_ms,
        "periods": len(periods),
        "poc": poc,
        "valueLow": value_low,
        "valueHigh": value_high,
        "total": total,
    }
