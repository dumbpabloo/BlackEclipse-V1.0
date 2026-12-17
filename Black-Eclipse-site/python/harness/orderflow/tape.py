"""Tape, ladder, big prints, value area and flow summary.

Mirrors ``src/lib/orderflow/tape.ts``. Returns dicts with camelCase keys so the
payload can be compared directly with the browser twin.
"""

from __future__ import annotations

from typing import Any, Sequence

from .aggregate import derive_price_step
from .tpo import build_tpo

__all__ = [
    "big_prints", "build_ladder", "build_tape", "build_tpo", "summarize_flow", "value_area",
]


def _ts(t: Any) -> float:
    value = getattr(t, "ts", None)
    if value is None:
        value = getattr(t, "time", 0)
    return float(value)


def build_tape(trades: Sequence[Any], limit: int = 80) -> list[dict[str, Any]]:
    rows = [
        t for t in trades
        if _ts(t) == _ts(t) and getattr(t, "price", 0) == getattr(t, "price", 0)
        and getattr(t, "qty", 0) > 0
    ]
    rows.sort(key=lambda t: -_ts(t))
    out = []
    for t in rows[: max(1, limit)]:
        out.append({
            "ts": int(_ts(t)), "price": float(t.price), "qty": float(t.qty),
            "side": t.side, "notional": float(t.price) * float(t.qty),
        })
    return out


def _bin(price: float, step: float) -> float:
    return float(round(round(price / step) * step, 10))


def build_ladder(
    trades: Sequence[Any],
    *,
    step: float | None = None,
    max_levels: int | None = None,
) -> dict[str, Any]:
    valid = [t for t in trades if getattr(t, "qty", 0) > 0 and getattr(t, "price", 0) == getattr(t, "price", 0)]
    if not step or step <= 0:
        step = derive_price_step(valid)
    rows: dict[float, list[float]] = {}
    buy_volume = sell_volume = 0.0
    for trade in valid:
        price = _bin(float(trade.price), step)
        row = rows.setdefault(price, [0.0, 0.0, 0.0])
        if trade.side == "sell":
            row[1] += float(trade.qty)
            sell_volume += float(trade.qty)
        else:
            row[0] += float(trade.qty)
            buy_volume += float(trade.qty)
        row[2] += 1
    levels = [
        {
            "price": price, "buy": row[0], "sell": row[1], "total": row[0] + row[1],
            "delta": row[0] - row[1], "count": int(row[2]),
        }
        for price, row in rows.items()
    ]
    levels.sort(key=lambda level: -level["price"])
    if max_levels and len(levels) > max_levels:
        best = 0
        for i, level in enumerate(levels):
            if level["total"] > levels[best]["total"]:
                best = i
        half = max_levels // 2
        start = max(0, min(len(levels) - max_levels, best - half))
        levels = levels[start:start + max_levels]
    poc = None
    if levels:
        best = levels[0]
        for level in levels[1:]:
            if level["total"] > best["total"]:
                best = level
        poc = best["price"]
    return {
        "levels": levels,
        "step": step,
        "buyVolume": buy_volume,
        "sellVolume": sell_volume,
        "delta": buy_volume - sell_volume,
        "poc": poc,
        "maxTotal": max((level["total"] for level in levels), default=0.0),
        "trades": len(valid),
    }


def big_prints(trades: Sequence[Any], threshold: float = 100_000, limit: int = 50) -> list[dict[str, Any]]:
    rows = []
    for t in trades:
        price = float(getattr(t, "price", 0))
        qty = float(getattr(t, "qty", 0))
        if price != price or qty <= 0:
            continue
        notional = price * qty
        if notional >= threshold:
            rows.append({
                "ts": int(_ts(t)), "price": price, "qty": qty, "side": t.side,
                "notional": notional, "big": True,
            })
    rows.sort(key=lambda row: -row["notional"])
    return rows[: max(1, limit)]


def value_area(ladder: dict[str, Any], percent: float = 0.7) -> dict[str, Any]:
    levels = ladder.get("levels") or []
    if not levels:
        return {"poc": None, "vah": None, "val": None, "total": 0.0, "levels": [], "hvn": [], "lvn": []}
    total = sum(level["total"] for level in levels)
    poc_price = ladder.get("poc")
    poc_index = next((i for i, level in enumerate(levels) if level["price"] == poc_price), 0)
    low = max(0, poc_index)
    high = low
    covered = levels[low]["total"]
    target = total * min(1.0, max(0.1, percent))
    while covered < target and (low > 0 or high < len(levels) - 1):
        below = levels[low - 1]["total"] if low > 0 else -1
        above = levels[high + 1]["total"] if high < len(levels) - 1 else -1
        if above >= below:
            high += 1
            covered += levels[high]["total"]
        else:
            low -= 1
            covered += levels[low]["total"]
    traded = [level for level in levels if level["total"] > 0]
    hvn = sorted(traded, key=lambda level: -level["total"])[:5]
    lvn = sorted(traded, key=lambda level: level["total"])[:5]
    return {
        "poc": poc_price,
        "vah": levels[low]["price"],
        "val": levels[high]["price"],
        "total": total,
        "levels": levels,
        "hvn": hvn,
        "lvn": lvn,
    }


def summarize_flow(trades: Sequence[Any]) -> dict[str, Any]:
    valid = [t for t in trades if getattr(t, "price", 0) == getattr(t, "price", 0) and getattr(t, "qty", 0) > 0]
    valid.sort(key=lambda t: int(_ts(t)))
    buy_volume = sell_volume = cvd = 0.0
    for trade in valid:
        qty = float(trade.qty)
        if trade.side == "sell":
            sell_volume += qty
            cvd -= qty
        else:
            buy_volume += qty
            cvd += qty
    total = buy_volume + sell_volume
    return {
        "buyVolume": buy_volume,
        "sellVolume": sell_volume,
        "delta": buy_volume - sell_volume,
        "buyShare": buy_volume / total if total > 0 else 0.0,
        "prints": len(valid),
        "cvd": cvd,
    }
