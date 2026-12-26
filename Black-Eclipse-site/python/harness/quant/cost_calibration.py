"""Calibrate execution assumptions from real fills.

A backtest that guesses 1 bp of slippage is not evidence. This module computes
the observed spread/slippage/commission from a fill set and returns explicit
assumptions a backtest can use.
"""

from __future__ import annotations

import math
import statistics
from typing import Any, Iterable


def _num(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
        return number if math.isfinite(number) else default
    except (TypeError, ValueError):
        return default


def calibrate(fills: Iterable[dict[str, Any]]) -> dict[str, Any]:
    rows = [f for f in fills or [] if isinstance(f, dict)]
    slips: list[float] = []
    commissions: list[float] = []
    per_lot: list[float] = []
    adverse = 0
    for fill in rows:
        side = str(fill.get("side") or "").lower()
        price = _num(fill.get("price") or fill.get("avgPrice"))
        arrival = _num(fill.get("arrivalPrice") or fill.get("openPrice"))
        if price > 0 and arrival > 0:
            slip = (price - arrival) if side == "buy" else (arrival - price)
            bps = slip / arrival * 10_000.0
            slips.append(bps)
            if bps > 0:
                adverse += 1
        commission = _num(fill.get("commission"))
        volume = abs(_num(fill.get("volume")))
        if commission:
            commissions.append(commission)
            if volume > 0:
                per_lot.append(commission / volume)

    def pct(values: list[float], q: float) -> float | None:
        if not values:
            return None
        ordered = sorted(values)
        idx = min(len(ordered) - 1, max(0, int(round(q * (len(ordered) - 1)))))
        return ordered[idx]

    mean_slip = statistics.fmean(slips) if slips else 0.0
    mean_commission = statistics.fmean(per_lot) if per_lot else 0.0
    return {
        "status": "OK" if rows else "UNAVAILABLE",
        "fills": len(rows),
        "pricedFills": len(slips),
        "slippageBps": {
            "mean": round(mean_slip, 4),
            "median": round(statistics.median(slips), 4) if slips else None,
            "p95": round(pct(slips, 0.95), 4) if slips else None,
            "worst": round(max(slips), 4) if slips else None,
            "adverseRate": round(adverse / len(slips), 4) if slips else 0.0,
        },
        "commission": {
            "meanPerLot": round(mean_commission, 4),
            "total": round(sum(commissions), 4),
        },
        "assumptions": {
            "slippage": {"type": "percentage", "value": round(abs(mean_slip) / 100.0, 6)},
            "commission": {"type": "percentage", "value": 0.0},
            "note": "Commission is broker-specific; use the observed per-lot value "
                    "when the engine supports a per-lot model.",
        },
        "note": "A fill set with no arrival price cannot measure slippage.",
    }


def market_impact_bps(
    trade_size_usd: float,
    average_daily_volume_usd: float,
    *,
    coefficient: float = 10.0,
) -> float:
    """Square-root Almgren-Chriss style impact estimate in basis points.

    `coefficient` is the impact in bps at 100% ADV participation.
    """
    if average_daily_volume_usd <= 0:
        raise ValueError("average_daily_volume_usd must be positive.")
    participation = max(float(trade_size_usd), 0.0) / float(average_daily_volume_usd)
    return float(coefficient * math.sqrt(participation))


def calibrate_slippage_coefficient(
    fills: Iterable[dict[str, Any]],
    average_daily_volume: dict[str, float] | None = None,
    *,
    min_sqrt_samples: int = 5,
) -> dict[str, Any]:
    """Fit `slippage_bps ≈ k * sqrt(participation)` from realized fills.

    When `average_daily_volume` is omitted or fewer than `min_sqrt_samples`
    fills have matching positive ADV and quantity, falls back to constant mean
    `|arrival_shortfall_bps|` and reports `mode="constant"`. Missing or
    unpriced fills return `status="UNAVAILABLE"`.
    """
    rows = [f for f in (fills or []) if isinstance(f, dict)]
    if not rows:
        return {
            "status": "UNAVAILABLE",
            "mode": None,
            "coefficientK": None,
            "sampleCount": 0,
            "note": "No fills supplied for impact calibration.",
        }

    abs_shortfalls: list[float] = []
    sqrt_parts: list[float] = []
    adv_shortfalls: list[float] = []

    for fill in rows:
        price = _num(fill.get("price") or fill.get("avgPrice") or fill.get("fill_price"))
        arrival = _num(fill.get("arrivalPrice") or fill.get("openPrice") or fill.get("arrival_price"))
        if price <= 0 or arrival <= 0:
            continue
        shortfall_bps = abs(price - arrival) / arrival * 10_000.0
        abs_shortfalls.append(shortfall_bps)

        if average_daily_volume:
            sym = str(fill.get("symbol") or "").upper()
            adv = _num(
                average_daily_volume.get(sym)
                or average_daily_volume.get(str(fill.get("symbol") or ""))
            )
            qty = abs(_num(fill.get("quantity") or fill.get("volume")))
            if adv > 0 and qty > 0:
                sqrt_parts.append(math.sqrt(qty / adv))
                adv_shortfalls.append(shortfall_bps)

    if not abs_shortfalls:
        return {
            "status": "UNAVAILABLE",
            "mode": None,
            "coefficientK": None,
            "sampleCount": 0,
            "note": "No fills contained valid fill and arrival prices.",
        }

    if average_daily_volume and len(adv_shortfalls) >= max(1, int(min_sqrt_samples)):
        denom = sum(x * x for x in sqrt_parts)
        if denom > 0:
            k = sum(x * y for x, y in zip(sqrt_parts, adv_shortfalls)) / denom
            return {
                "status": "OK",
                "mode": "sqrt_impact",
                "coefficientK": round(float(k), 6),
                "sampleCount": len(adv_shortfalls),
                "note": "OLS through the origin: slippage_bps = k * sqrt(quantity / ADV).",
            }

    mean_k = statistics.fmean(abs_shortfalls)
    return {
        "status": "OK",
        "mode": "constant",
        "coefficientK": round(float(mean_k), 6),
        "sampleCount": len(abs_shortfalls),
        "note": "Constant |arrival shortfall| bps fallback (ADV unavailable or too few matched fills).",
    }


__all__ = ["calibrate", "calibrate_slippage_coefficient", "market_impact_bps"]
