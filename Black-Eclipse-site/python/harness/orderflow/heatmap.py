"""Visible-window normalisation helpers for the depth heatmap."""

from __future__ import annotations

import math
from typing import Any

SHADE_STOPS_DARK = [
    (0.0, 8, 20, 44), (0.12, 13, 40, 84), (0.3, 22, 78, 140), (0.5, 52, 128, 196),
    (0.68, 130, 186, 232), (0.82, 236, 244, 252), (0.92, 255, 226, 96), (1.0, 255, 158, 44),
]


def shade(shares: float, reference: float) -> int:
    if shares <= 0 or not math.isfinite(shares):
        return 0
    return 1 + round(math.sqrt(min(1.0, shares / max(1.0, reference))) * 254)


def colour(shade_value: int, stops: list[tuple[float, ...]] = SHADE_STOPS_DARK) -> tuple[int, int, int]:
    t = min(255, max(0, shade_value)) / 255.0
    index = 0
    while index < len(stops) - 2 and t > stops[index + 1][0]:
        index += 1
    t0, r0, g0, b0 = stops[index][:4]
    t1, r1, g1, b1 = stops[index + 1][:4]
    f = min(1.0, max(0.0, (t - t0) / (t1 - t0))) if t1 > t0 else 0.0
    return (
        round(r0 + (r1 - r0) * f),
        round(g0 + (g1 - g0) * f),
        round(b0 + (b1 - b0) * f),
    )


def normalize_grid(grid: dict[str, Any]) -> dict[str, Any]:
    reference = float(grid.get("reference") or 1.0)
    shares = grid.get("shares") or []
    for row in shares:
        for value in row:
            if value is not None:
                value = float(value)
    return {**grid, "reference": max(1.0, reference)}
