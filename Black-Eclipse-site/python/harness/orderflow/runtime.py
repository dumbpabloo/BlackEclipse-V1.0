"""Capability descriptors and honest refusals for the orderflow engine."""

from __future__ import annotations

from typing import Any


def capability_report(
    *,
    trades: int = 0,
    depth: int = 0,
    depth_history: int = 0,
    liquidations: int = 0,
    derived: bool = False,
    venue: str | None = None,
    symbol: str | None = None,
) -> dict[str, Any]:
    reasons = []
    if trades <= 0:
        reasons.append("no stored prints for this symbol")
    if depth <= 0:
        reasons.append("no stored depth snapshots for this symbol")
    if depth_history <= 0:
        reasons.append("no depth history in this window")
    return {
        "symbol": symbol,
        "venue": venue,
        "trades": trades > 0,
        "depth": depth > 0,
        "depthHistory": depth_history > 0,
        "liquidations": liquidations > 0,
        "derived": derived,
        "counts": {"trades": trades, "depth": depth, "depthHistory": depth_history, "liquidations": liquidations},
        "reason": None if trades > 0 or depth > 0 else "; ".join(reasons) or None,
    }


def refusal(reason: str) -> dict[str, Any]:
    return {"unavailable": True, "reason": reason}
