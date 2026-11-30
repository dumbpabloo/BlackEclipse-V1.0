"""Footprint aggregation: one bucket, many readers.

Mirrors ``src/lib/chart/orderflow/footprint.ts``. A footprint is a bucket of
prints binned by price and split by taker side; POC, delta, imbalance and the
profiles all read these cells, so there is exactly one place where a print
becomes a number (docs/charting-and-orderflow.md §2.4, §4.3).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable, Literal

from .units import price_to_ticks, round_to_step_nearest, round_to_step_side, ticks_to_price

Side = Literal["buy", "sell"]
ClusterKind = Literal["bid_ask", "volume_profile", "delta_profile"]


@dataclass(frozen=True)
class Trade:
    time: int  # epoch ms
    price: float
    qty: float
    side: Side


@dataclass(frozen=True)
class FootprintLevel:
    price: float
    buy: float
    sell: float
    buy_count: int
    sell_count: int


@dataclass
class FootprintColumn:
    start: int
    end: int
    levels: list[FootprintLevel] = field(default_factory=list)
    buy: float = 0.0
    sell: float = 0.0
    delta: float = 0.0
    poc: float | None = None
    high: float = 0.0
    low: float = 0.0
    max_cluster: dict[str, float] = field(default_factory=dict)


def build_footprint(
    trades: Iterable[Trade],
    *,
    bucket_ms: int,
    step: float,
    side_rounding: bool = False,
) -> list[FootprintColumn]:
    """Bucket prints into footprint columns, ascending by bucket start.

    Empty buckets are not synthesised: a gap stays a gap.
    """
    if not bucket_ms or bucket_ms <= 0:
        raise ValueError(f"invalid bucket size: {bucket_ms}")
    grid: dict[int, dict[int, list[float | int]]] = {}

    for trade in trades:
        if not trade.qty or trade.qty <= 0:
            continue
        start = (trade.time // bucket_ms) * bucket_ms
        price = (
            round_to_step_side(trade.price, trade.side, step)
            if side_rounding
            else round_to_step_nearest(trade.price, step)
        )
        ticks = price_to_ticks(price, step)
        row = grid.setdefault(start, {}).setdefault(ticks, [0.0, 0.0, 0, 0])
        if trade.side == "sell":
            row[1] += trade.qty
            row[3] += 1
        else:
            row[0] += trade.qty
            row[2] += 1

    columns: list[FootprintColumn] = []
    for start in sorted(grid):
        column = FootprintColumn(start=start, end=start + bucket_ms)
        for ticks, (buy, sell, buy_count, sell_count) in sorted(grid[start].items()):
            column.levels.append(
                FootprintLevel(
                    price=ticks_to_price(ticks, step),
                    buy=float(buy),
                    sell=float(sell),
                    buy_count=int(buy_count),
                    sell_count=int(sell_count),
                )
            )
            column.buy += float(buy)
            column.sell += float(sell)
        column.delta = column.buy - column.sell
        columns.append(_finalize(column))
    return columns


def _finalize(column: FootprintColumn) -> FootprintColumn:
    column.levels.sort(key=lambda level: level.price)
    poc: float | None = None
    poc_volume = -1.0
    max_bid_ask = 0.0
    max_volume_profile = 0.0
    max_delta_profile = 0.0
    for level in column.levels:
        total = level.buy + level.sell
        # Highest total wins; equal totals go to the higher price, hence `>=`
        # over ascending levels.
        if total > 0 and total >= poc_volume:
            poc_volume = total
            poc = level.price
        max_bid_ask = max(max_bid_ask, level.buy, level.sell)
        max_volume_profile = max(max_volume_profile, total)
        max_delta_profile = max(max_delta_profile, abs(level.buy - level.sell))
    column.poc = poc
    column.max_cluster = {
        "bid_ask": max_bid_ask,
        "volume_profile": max_volume_profile,
        "delta_profile": max_delta_profile,
    }
    if column.levels:
        column.low = column.levels[0].price
        column.high = column.levels[-1].price
    return column


@dataclass(frozen=True)
class ImbalanceMark:
    price: float
    side: Side
    ratio_percent: float


def footprint_imbalances(
    column: FootprintColumn,
    *,
    threshold_percent: float,
    ignore_zeros: bool = True,
) -> list[ImbalanceMark]:
    """Diagonal imbalance: sell vs the buy cell one tick above, buy vs below."""
    by_price = {level.price: level for level in column.levels}
    prices = sorted(by_price)
    marks: list[ImbalanceMark] = []

    def neighbour(price: float, direction: int) -> float | None:
        best: float | None = None
        for candidate in prices:
            closer = candidate > price if direction > 0 else candidate < price
            if not closer:
                continue
            if best is None or abs(candidate - price) < abs(best - price):
                best = candidate
        return best

    for level in column.levels:
        if level.sell > 0:
            above = neighbour(level.price, 1)
            buy_above = by_price[above].buy if above is not None else 0.0
            if buy_above <= 0:
                if not ignore_zeros:
                    marks.append(ImbalanceMark(level.price, "sell", float("inf")))
            else:
                ratio = level.sell / buy_above * 100
                if ratio > threshold_percent:
                    marks.append(ImbalanceMark(level.price, "sell", ratio))
        if level.buy > 0:
            below = neighbour(level.price, -1)
            sell_below = by_price[below].sell if below is not None else 0.0
            if sell_below <= 0:
                if not ignore_zeros:
                    marks.append(ImbalanceMark(level.price, "buy", float("inf")))
            else:
                ratio = level.buy / sell_below * 100
                if ratio > threshold_percent:
                    marks.append(ImbalanceMark(level.price, "buy", ratio))
    return marks
