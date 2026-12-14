"""Deterministic aggregation of a provider history series to a coarser bar.

The gateway uses this when a requested interval has no provider-native route
(currently `4h`: fetch `1h` and aggregate). The result is explicitly labelled
Eclipse-aggregated and every bar is marked aggregated; a provider-native series
is never passed off as this.
"""

from __future__ import annotations

from typing import Any

from .models import HistoricalPriceSeries, OHLCVBar


def aggregate_history(
    base: HistoricalPriceSeries,
    *,
    target: str = "4h",
    source: str = "1h",
) -> HistoricalPriceSeries | None:
    from ..quant.transform import resample_rows  # noqa: PLC0415

    rows = [
        {"timestamp": bar.timestamp, "open": bar.open, "high": bar.high,
         "low": bar.low, "close": bar.close, "volume": bar.volume}
        for bar in (getattr(base, "bars", None) or [])
    ]
    resampled = resample_rows(rows, target, source_interval=source)["rows"]
    bars = [
        OHLCVBar(
            timestamp=row["timestamp"], open=row["open"], high=row["high"],
            low=row["low"], close=row["close"], volume=row["volume"],
            aggregated=True,
        )
        for row in resampled
    ]
    if not bars:
        return None
    return HistoricalPriceSeries(
        meta=base.meta,
        interval=target,
        adjusted=base.adjusted,
        bars=bars,
        start=bars[0].timestamp,
        end=bars[-1].timestamp,
        aggregation=(
            f"Eclipse aggregated {source}\u2192{target} "
            "(open=first, high=max, low=min, close=last, volume=sum)"
        ),
        raw=base.raw,
    )


__all__ = ["aggregate_history"]
