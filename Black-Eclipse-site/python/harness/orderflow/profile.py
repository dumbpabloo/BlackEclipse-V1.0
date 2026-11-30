"""Volume profile, value area and the naked-POC lifecycle.

Mirrors ``src/lib/chart/orderflow/profile.ts``. A profile is a derived view over
prints, never stored data: the same prints make a visible-range, session or
anchored profile. POC ties go to the higher price; the value area expands from
the POC to the larger adjacent pair, as in flowsurface
(docs/charting-and-orderflow.md §2.4, §2.8).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable

from .footprint import Trade
from .units import price_to_ticks, round_to_step_nearest, round_to_step_side, ticks_to_price

DEFAULT_VALUE_AREA_PERCENT = 70.0


@dataclass(frozen=True)
class ProfileLevel:
    price: float
    buy: float
    sell: float
    total: float


@dataclass(frozen=True)
class ValueArea:
    val: float
    vah: float
    volume: float
    target_percent: float


@dataclass
class VolumeProfile:
    levels: list[ProfileLevel] = field(default_factory=list)
    buy: float = 0.0
    sell: float = 0.0
    total: float = 0.0
    poc: float | None = None
    value_area: ValueArea | None = None


def volume_profile(
    trades: Iterable[Trade],
    *,
    step: float,
    start: int | None = None,
    end: int | None = None,
    value_area_percent: float = DEFAULT_VALUE_AREA_PERCENT,
    side_rounding: bool = False,
) -> VolumeProfile:
    target_percent = min(100.0, max(0.0, value_area_percent))
    rows: dict[int, list[float]] = {}

    for trade in trades:
        if not trade.qty or trade.qty <= 0:
            continue
        if start is not None and trade.time < start:
            continue
        if end is not None and trade.time > end:
            continue
        price = (
            round_to_step_side(trade.price, trade.side, step)
            if side_rounding
            else round_to_step_nearest(trade.price, step)
        )
        row = rows.setdefault(price_to_ticks(price, step), [0.0, 0.0])
        if trade.side == "sell":
            row[1] += trade.qty
        else:
            row[0] += trade.qty

    levels = [
        ProfileLevel(
            price=ticks_to_price(ticks, step),
            buy=buy,
            sell=sell,
            total=buy + sell,
        )
        for ticks, (buy, sell) in sorted(rows.items())
    ]

    buy_total = sum(level.buy for level in levels)
    sell_total = sum(level.sell for level in levels)
    poc: float | None = None
    poc_index = -1
    poc_volume = -1.0
    for index, level in enumerate(levels):
        if level.total > 0 and level.total >= poc_volume:
            poc_volume = level.total
            poc = level.price
            poc_index = index

    total = buy_total + sell_total
    return VolumeProfile(
        levels=levels,
        buy=buy_total,
        sell=sell_total,
        total=total,
        poc=poc,
        value_area=_value_area(levels, poc_index, total, target_percent),
    )


def _pair_above(levels: list[ProfileLevel], high: int) -> float:
    total = 0.0
    if high + 1 < len(levels):
        total += levels[high + 1].total
    if high + 2 < len(levels):
        total += levels[high + 2].total
    return total


def _pair_below(levels: list[ProfileLevel], low: int) -> float:
    total = 0.0
    if low - 1 >= 0:
        total += levels[low - 1].total
    if low - 2 >= 0:
        total += levels[low - 2].total
    return total


def _value_area(
    levels: list[ProfileLevel],
    poc_index: int,
    total: float,
    target_percent: float,
) -> ValueArea | None:
    if poc_index < 0 or total <= 0:
        return None
    target = total * target_percent / 100
    low = high = poc_index
    covered = levels[poc_index].total

    while covered < target and (low > 0 or high < len(levels) - 1):
        above = _pair_above(levels, high)
        below = _pair_below(levels, low)
        if above == 0 and below == 0:
            break
        # Ties go to the upper pair so the result is deterministic.
        if above >= below:
            high = min(len(levels) - 1, high + 2)
            covered += above
        else:
            low = max(0, low - 2)
            covered += below

    return ValueArea(
        val=levels[low].price,
        vah=levels[high].price,
        volume=covered,
        target_percent=target_percent,
    )


@dataclass(frozen=True)
class ProfileRange:
    start: int
    high: float
    low: float
    poc: float | None


@dataclass
class PocLine:
    price: float
    start: int
    end: int | None = None
    status: str = "naked"


def track_naked_pocs(profiles: Iterable[ProfileRange]) -> list[PocLine]:
    """Fill a POC when a LATER profile's range covers it; keep the rest naked."""
    lines: list[PocLine] = []
    for profile in sorted(profiles, key=lambda item: item.start):
        if profile.poc is None:
            continue
        for line in lines:
            if line.status != "naked" or line.start >= profile.start:
                continue
            if profile.low <= line.price <= profile.high:
                line.status = "filled"
                line.end = profile.start
        lines.append(PocLine(price=profile.poc, start=profile.start))
    return lines
