"""Implementation-shortfall replay: live/paper fills vs simulated backtest fills.

Decomposes the P&L gap between a backtest and live/paper execution into:
* ``latencyBps`` — arrival price vs simulated signal/decision price (signed by side)
* ``slippageBps`` — actual fill price vs arrival price (signed by side)
* ``feeBps`` — observed commission minus simulated commission, in bps of notional
* ``missedFills`` — simulated orders that never received a live/paper fill
* ``calibratedAssumptions`` — updated cost assumptions from ``cost_calibration.calibrate``
"""

from __future__ import annotations

import math
import statistics
from typing import Any, Mapping, Sequence

from .cost_calibration import calibrate


def _num(value: Any, default: float = 0.0) -> float:
    try:
        v = float(value)
        return v if math.isfinite(v) else default
    except (TypeError, ValueError):
        return default


def _signed_bps(actual: float, reference: float, side: str) -> float:
    if actual <= 0 or reference <= 0:
        return 0.0
    diff = (actual - reference) if side == "buy" else (reference - actual)
    return (diff / reference) * 10_000.0


def decompose_shortfall(
    actual_fills: Sequence[Mapping[str, Any]],
    simulated_fills: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Match actual live/paper fills against simulated fills and decompose shortfall."""
    actual_by_key: dict[tuple[str, str, str], dict[str, Any]] = {}
    for f in actual_fills or ():
        key = (
            str(f.get("symbol") or "").upper(),
            str(f.get("timestamp") or ""),
            str(f.get("side") or "").lower(),
        )
        actual_by_key[key] = dict(f)

    latency_bps: list[float] = []
    slippage_bps: list[float] = []
    fee_bps: list[float] = []
    total_bps: list[float] = []
    matched = 0
    missed_fills: list[dict[str, Any]] = []
    missed_notional = 0.0

    for sim in simulated_fills or ():
        sym = str(sim.get("symbol") or "").upper()
        ts = str(sim.get("timestamp") or "")
        side = str(sim.get("side") or "").lower()
        sim_price = _num(sim.get("price") or sim.get("signalPrice"))
        sim_qty = abs(_num(sim.get("quantity") or sim.get("volume"), 1.0))
        sim_comm = _num(sim.get("commission"))

        act = actual_by_key.get((sym, ts, side))
        if act is None:
            missed_fills.append({"symbol": sym, "timestamp": ts, "side": side})
            missed_notional += sim_price * sim_qty
            continue

        matched += 1
        act_price = _num(act.get("price") or act.get("avgPrice"))
        arrival_price = _num(act.get("arrivalPrice") or act.get("openPrice") or sim_price)
        act_comm = _num(act.get("commission"))
        notional = max(sim_price * sim_qty, 1e-9)

        lat = _signed_bps(arrival_price, sim_price, side)
        slip = _signed_bps(act_price, arrival_price, side)
        fee = ((act_comm - sim_comm) / notional) * 10_000.0

        latency_bps.append(lat)
        slippage_bps.append(slip)
        fee_bps.append(fee)
        total_bps.append(lat + slip + fee)

    mean_lat = statistics.fmean(latency_bps) if latency_bps else 0.0
    mean_slip = statistics.fmean(slippage_bps) if slippage_bps else 0.0
    mean_fee = statistics.fmean(fee_bps) if fee_bps else 0.0
    mean_total = statistics.fmean(total_bps) if total_bps else 0.0

    cal = calibrate([dict(f) for f in (actual_fills or ())])
    return {
        "status": "OK" if matched > 0 else "UNAVAILABLE",
        "matchedFills": matched,
        "missedFillCount": len(missed_fills),
        "missedNotional": round(missed_notional, 4),
        "missedFills": missed_fills,
        "decompositionBps": {
            "latencyMean": round(mean_lat, 4),
            "slippageMean": round(mean_slip, 4),
            "feeMean": round(mean_fee, 4),
            "totalShortfallMean": round(mean_total, 4),
        },
        "calibratedAssumptions": cal.get("assumptions", {}),
        "calibration": cal,
    }


__all__ = ["decompose_shortfall"]
