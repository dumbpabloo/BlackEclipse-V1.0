"""Tests for Workstream 4: 1d US market holiday closures vs true trading-day gaps."""

from __future__ import annotations

from harness.quant.data_quality import inspect_bars


def _bar(ts: str, close: float = 100.0) -> dict:
    return {"timestamp": ts, "open": close, "high": close + 1.0, "low": close - 1.0, "close": close, "volume": 1000}


def test_us_equity_1d_holiday_classified_as_market_holiday_not_provider_gap():
    # Thanksgiving 2025 is Thu 2025-11-27 -> Wed 26 to Fri 28 is a market holiday, not a provider gap.
    # Also Mon 2025-12-01 after Fri 2025-11-28 is a normal weekend.
    bars = [
        _bar("2025-11-24T00:00:00Z", 100.0),
        _bar("2025-11-25T00:00:00Z", 101.0),
        _bar("2025-11-26T00:00:00Z", 102.0),
        _bar("2025-11-28T00:00:00Z", 103.0),  # Thu Nov 27 = Thanksgiving
        _bar("2025-12-01T00:00:00Z", 104.0),  # Sat/Sun weekend
        _bar("2025-12-02T00:00:00Z", 105.0),
    ]
    report = inspect_bars(bars, interval="1d", asset_class="equity")
    gap_classes = {g["classification"] for g in report["gaps"]}
    assert "market_holiday" in gap_classes
    assert "market_or_provider_gap" not in gap_classes
    assert report["gapRatio"] == 0.0


def test_us_equity_1d_missing_midweek_trading_day_still_flagged():
    # Tue 2025-11-18 is a regular trading day -> Mon 17 to Wed 19 must be flagged as market_or_provider_gap.
    bars = [
        _bar("2025-11-17T00:00:00Z", 100.0),
        _bar("2025-11-19T00:00:00Z", 102.0),
        _bar("2025-11-20T00:00:00Z", 103.0),
        _bar("2025-11-21T00:00:00Z", 104.0),
    ]
    report = inspect_bars(bars, interval="1d", asset_class="equity")
    gap_classes = {g["classification"] for g in report["gaps"]}
    assert "market_or_provider_gap" in gap_classes
    assert report["gapRatio"] > 0.0
