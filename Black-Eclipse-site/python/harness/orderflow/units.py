"""Tick-safe price arithmetic for orderflow.

The browser twin is ``src/lib/chart/orderflow/units.ts``; the two MUST produce
identical numbers for the same inputs (docs/charting-and-orderflow.md §4.3).
Prices are converted to an integer tick index once and every derived value stays
in tick space, so a footprint bin, a POC and a profile row can never disagree by
one tick.

Rounding is half-up (the browser's ``Math.round`` for positive prices), not
Python's banker's rounding.
"""

from __future__ import annotations

import math
from typing import Literal

Side = Literal["buy", "sell"]


def _round_half_up(value: float) -> int:
    if value >= 0:
        return math.floor(value + 0.5)
    return math.ceil(value - 0.5)


def step_decimals(step: float) -> int:
    """Decimal places of a price step (``0.01`` -> 2, ``1e-8`` -> 8, ``1`` -> 0)."""
    if not math.isfinite(step) or step <= 0:
        raise ValueError(f"invalid price step: {step}")
    text = repr(float(step))
    if "e-" in text:
        return int(text.split("e-")[1])
    if "." not in text:
        return 0
    return len(text.split(".")[1])


def _round_decimals(value: float, decimals: int) -> float:
    factor = 10**decimals
    return _round_half_up(value * factor) / factor


def price_to_ticks(price: float, step: float) -> int:
    return _round_half_up(price / step)


def ticks_to_price(ticks: int, step: float) -> float:
    return _round_decimals(ticks * step, step_decimals(step))


def round_to_step_nearest(price: float, step: float) -> float:
    """Nearest step multiple; a tie rounds up (footprint/OHLC binning)."""
    return ticks_to_price(price_to_ticks(price, step), step)


def round_to_step_side(price: float, side: Side, step: float) -> float:
    """Side-aware step multiple (ladder binning): sells floor, buys ceil.

    This introduces side bias at bin edges on purpose and must not be used for
    footprints/OHLC.
    """
    raw = price / step
    ticks = math.floor(raw) if side == "sell" else math.ceil(raw)
    return ticks_to_price(ticks, step)
