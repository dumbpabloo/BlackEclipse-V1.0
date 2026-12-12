"""Crowding / correlation check against already-deployed bots.

A candidate with a good standalone Sharpe can still be a bad addition if it is the
same trade as three bots already running: the book's true concentration is higher
than the position weights suggest. This module measures how correlated a
candidate's returns are with each deployed bot and reports the worst and average
absolute correlation, flagging crowding above a threshold.

Correlation is Pearson on the aligned tails. It is a descriptive statistic on the
returns supplied — it says nothing about causality, and a high correlation is not
by itself a veto. The verdict is deliberately a flag, not an automatic rejection.
"""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

__all__ = ["crowding_report", "DEFAULT_CROWDING_THRESHOLD"]

DEFAULT_CROWDING_THRESHOLD = 0.70


def _tail(a: Sequence[float], b: Sequence[float]) -> tuple[list[float], list[float]]:
    n = min(len(a), len(b))
    if n < 3:
        return [], []
    return [float(x) for x in a[-n:]], [float(x) for x in b[-n:]]


def _pearson(a: Sequence[float], b: Sequence[float]) -> float | None:
    n = len(a)
    if n < 3:
        return None
    ma = sum(a) / n
    mb = sum(b) / n
    cov = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    va = sum((x - ma) ** 2 for x in a)
    vb = sum((y - mb) ** 2 for y in b)
    denom = math.sqrt(va * vb)
    if denom <= 0:
        return None
    return max(-1.0, min(1.0, cov / denom))


def crowding_report(
    candidate_returns: Sequence[float],
    deployed: Mapping[str, Sequence[float]],
    *,
    threshold: float = DEFAULT_CROWDING_THRESHOLD,
) -> dict[str, Any]:
    """Correlation of a candidate against each deployed bot's returns.

    ``deployed`` maps bot id -> returns. Pairs with fewer than 3 overlapping
    observations are reported with ``correlation: null`` and a reason, never a
    fabricated number. ``crowded`` is True when any correlation reaches
    ``threshold`` or the mean absolute correlation does.
    """
    pairs: list[dict[str, Any]] = []
    usable: list[float] = []
    for bot_id, series in deployed.items():
        a, b = _tail(candidate_returns, series)
        rho = _pearson(a, b) if a else None
        row: dict[str, Any] = {"botId": bot_id, "n": len(a), "correlation": rho}
        if rho is None:
            row["reason"] = "need >= 3 aligned return observations"
        else:
            usable.append(abs(rho))
        pairs.append(row)

    max_rho = max((abs(r) for r in (p["correlation"] for p in pairs) if r is not None),
                  default=None)
    mean_abs = (sum(usable) / len(usable)) if usable else None
    crowded = bool(
        (max_rho is not None and max_rho >= threshold)
        or (mean_abs is not None and mean_abs >= threshold)
    )
    most_correlated = None
    if pairs:
        ranked = [p for p in pairs if p.get("correlation") is not None]
        if ranked:
            most_correlated = max(ranked, key=lambda p: abs(p["correlation"]))["botId"]
    return {
        "available": bool(usable),
        "nDeployed": len(deployed),
        "threshold": threshold,
        "maxAbsCorrelation": max_rho,
        "meanAbsCorrelation": mean_abs,
        "mostCorrelatedBot": most_correlated,
        "crowded": crowded,
        "pairs": pairs,
        "interpretation": (
            "A correlation at or above the threshold means the candidate duplicates "
            "an existing bot's exposure more than its standalone metrics reveal; "
            "size it as part of that cluster, not as a new independent sleeve."
        ),
    }
