"""Depth snapshot normalization and time x price heatmap grid.

Mirrors ``src/lib/orderflow/depth-map.ts``: columns are time buckets, rows are
price steps, cells carry resting shares (bids + asks). Columns before the first
snapshot are unknown (``None``), never zero; zero means a known empty book.
"""

from __future__ import annotations

import math
from typing import Any, Iterable, Sequence

from .aggregate import nice_step

__all__ = ["build_depth_grid", "normalize_levels"]


def _levels(raw: Any) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    if not isinstance(raw, (list, tuple)):
        return out
    for entry in raw:
        if isinstance(entry, (list, tuple)) and len(entry) >= 2:
            price, qty = float(entry[0]), float(entry[1])
        elif isinstance(entry, dict):
            price, qty = float(entry.get("price", 0)), float(entry.get("qty", entry.get("size", 0)))
        else:
            continue
        if math.isfinite(price) and math.isfinite(qty) and qty > 0:
            out.append((price, qty))
    return out


def normalize_levels(raw: Any) -> list[dict[str, float]]:
    return [{"price": price, "qty": qty} for price, qty in _levels(raw)]


def _snapshot_parts(row: Any) -> tuple[int, list[tuple[float, float]], list[tuple[float, float]]]:
    if isinstance(row, dict):
        ts = row.get("ts")
        bids = _levels(row.get("bids"))
        asks = _levels(row.get("asks"))
    else:
        ts = getattr(row, "ts", None)
        bids = _levels(getattr(row, "bids", []))
        asks = _levels(getattr(row, "asks", []))
    if hasattr(ts, "timestamp"):
        ts = int(ts.timestamp() * 1000)
    return int(ts or 0), bids, asks


def _derive_step(prices: Iterable[float]) -> float:
    ordered = sorted({round(p, 12) for p in prices if math.isfinite(p)})
    gaps = [ordered[i] - ordered[i - 1] for i in range(1, len(ordered)) if ordered[i] > ordered[i - 1]]
    if gaps:
        return min(gaps)
    if len(ordered) >= 2:
        return nice_step(max((ordered[-1] - ordered[0]) / 60.0, 1e-8))
    return 0.01


def build_depth_grid(
    snapshots: Sequence[Any],
    *,
    from_ms: int,
    to_ms: int,
    res_ms: int = 10_000,
    price_step: float | None = None,
    max_rows: int = 120,
    max_cells: int = 120_000,
) -> dict[str, Any]:
    if res_ms <= 0:
        raise ValueError(f"invalid resolution: {res_ms}")
    if to_ms <= from_ms:
        raise ValueError("to must be after from")
    parsed = []
    for row in snapshots:
        ts, bids, asks = _snapshot_parts(row)
        parsed.append((ts, bids, asks))
    parsed = [entry for entry in parsed if entry[0] > 0]
    parsed.sort(key=lambda entry: entry[0])
    columns = max(1, int((to_ms - from_ms) // res_ms) + 1)
    # Cap columns by widening the resolution (keeps the whole window known).
    if columns > 2000:
        res_ms = int(math.ceil((to_ms - from_ms) / 1999))
        columns = max(1, int((to_ms - from_ms) // res_ms) + 1)
    if not parsed:
        return {
            "from": from_ms, "to": to_ms, "res": res_ms, "columns": columns,
            "rows": 0, "lo": 0, "hi": 0, "stepsPerRow": 1, "tickSteps": 1,
            "priceScale": 1.0, "knownUntil": None, "reference": 1, "known": [False] * columns,
            "shares": [], "reason": "no depth snapshots in this window",
        }
    all_prices: list[float] = []
    for _, bids, asks in parsed:
        all_prices.extend(p for p, _ in bids)
        all_prices.extend(p for p, _ in asks)
    if not all_prices:
        return {
            "from": from_ms, "to": to_ms, "res": res_ms, "columns": columns,
            "rows": 0, "lo": 0, "hi": 0, "stepsPerRow": 1, "tickSteps": 1,
            "priceScale": 1.0, "knownUntil": parsed[-1][0], "reference": 1,
            "known": [False] * columns, "shares": [], "reason": "depth snapshots have no levels",
        }
    step = price_step if price_step and price_step > 0 else _derive_step(all_prices)
    tick_steps = 1
    lo_raw = min(all_prices)
    hi_raw = max(all_prices)
    span_steps = int(math.ceil((hi_raw - lo_raw) / step)) + 1
    steps_per_row = max(1, int(math.ceil(span_steps / max(1, max_rows))))
    rows = max(1, int(math.ceil(span_steps / steps_per_row)))
    # Keep cells bounded: coarsen rows until rows * columns fits max_cells.
    while rows * columns > max_cells and steps_per_row < span_steps:
        steps_per_row *= 2
        rows = max(1, int(math.ceil(span_steps / steps_per_row)))
    lo = math.floor(lo_raw / (step * steps_per_row)) * (step * steps_per_row)

    shares: list[list[float | None]] = [[None] * columns for _ in range(rows)]
    known = [False] * columns
    cursor = 0
    latest: tuple[int, list[tuple[float, float]], list[tuple[float, float]]] | None = None
    for col in range(columns):
        col_end = from_ms + (col + 1) * res_ms
        while cursor < len(parsed) and parsed[cursor][0] < col_end:
            if parsed[cursor][0] >= from_ms:
                latest = parsed[cursor]
            cursor += 1
        if latest is None:
            continue
        known[col] = True
        ts, bids, asks = latest
        acc = [0.0] * rows
        for price, qty in bids + asks:
            idx = int(math.floor((price - lo) / (step * steps_per_row)))
            if 0 <= idx < rows:
                acc[idx] += qty
        for r in range(rows):
            shares[r][col] = acc[r]

    positives = sorted(v for row in shares for v in row if v is not None and v > 0)
    reference = positives[min(len(positives) - 1, int(len(positives) * 0.995))] if positives else 1.0
    return {
        "from": from_ms,
        "to": to_ms,
        "res": res_ms,
        "columns": columns,
        "rows": rows,
        "lo": lo,
        "hi": lo + rows * steps_per_row * step,
        "stepsPerRow": steps_per_row,
        "tickSteps": tick_steps,
        "priceScale": step,
        "knownUntil": parsed[-1][0],
        "reference": max(1.0, float(reference)),
        "known": known,
        "shares": shares,
    }
