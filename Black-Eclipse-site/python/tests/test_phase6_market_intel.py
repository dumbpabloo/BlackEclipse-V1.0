"""Phase 6 tests: Read-only Market-Intel snapshots, partial-staleness overview,
estimated labelling, age-exempt stock history, and optional Adanos sentiment.
"""

from __future__ import annotations

import datetime as dt

import pytest

from harness.market.intel_snapshots import (
    MarketIntelStore,
    fetch_adanos_sentiment,
    register_market_intel_tools,
)


def test_market_intel_snapshots_freshness_partial_staleness_and_history(tmp_path):
    store = MarketIntelStore(str(tmp_path / "intel.db"))
    now = dt.datetime(2026, 12, 25, 18, 0, 0, tzinfo=dt.timezone.utc)

    # Fresh macro + estimated ETF flows, stale crypto news, fresh equities news
    store.save_snapshot(
        "macro_signals",
        {"verdict": "risk_on", "bullish_count": 4, "total_count": 5},
        created_at="2026-12-25T17:00:00Z",
    )
    store.save_snapshot(
        "etf_flows",
        {"summary": {"netFlowUsd": 320_000_000}},
        is_estimated=True,
        created_at="2026-12-25T17:30:00Z",
    )
    store.save_snapshot(
        "news_grouped",
        {"items": [{"title": "S&P hits high"}]},
        scope_key="equities",
        created_at="2026-12-25T17:45:00Z",
    )
    store.save_snapshot(
        "news_grouped",
        {"items": [{"title": "Old BTC note"}]},
        scope_key="crypto",
        created_at="2026-12-20T00:00:00Z",
    )
    # Old stock analysis snapshot
    store.save_snapshot(
        "stock_analysis",
        {"rating": "overweight", "summary": "strong margins"},
        scope_key="aapl",
        created_at="2026-12-10T00:00:00Z",
    )

    etf = store.get_latest("etf_flows", max_age_seconds=3600, now=now)
    assert etf["available"] is True
    assert etf["stale"] is False
    assert etf["is_estimated"] is True

    # News aggregate propagates partial staleness (equities fresh, crypto stale)
    news = store.get_news(max_age_seconds=3600, now=now)
    assert news["available"] is True
    assert news["stale"] is True
    by_cat = {c["category"]: c for c in news["categories"]}
    assert by_cat["equities"]["available"] is True
    assert by_cat["crypto"]["available"] is False
    assert by_cat["crypto"]["stale"] is True

    # Overview propagates partial staleness from old stock_analysis
    overview = store.get_overview(max_age_seconds=3600, now=now)
    assert overview["available"] is True
    assert overview["stale"] is True
    assert overview["components"]["macro_signals"]["stale"] is False
    assert overview["components"]["stock_analysis"]["stale"] is True

    # Live stock latest marks old snapshot unavailable, while history stays accessible
    latest_aapl = store.get_latest("stock_analysis", scope_key="AAPL", max_age_seconds=3600, now=now)
    assert latest_aapl["available"] is False
    assert latest_aapl["stale"] is True
    assert latest_aapl["rating"] == "overweight"  # preserved for diagnosis

    hist = store.get_history("stock_analysis", scope_key="AAPL")
    assert hist["count"] == 1
    assert hist["items"][0]["rating"] == "overweight"


@pytest.mark.asyncio
async def test_adanos_sentiment_unconfigured_and_mocked_success(monkeypatch):
    monkeypatch.delenv("ADANOS_API_KEY", raising=False)
    missing = await fetch_adanos_sentiment("NVDA")
    assert missing["available"] is False
    assert missing["reason"] == "ADANOS_API_KEY_UNCONFIGURED"

    async def fake_get(url: str, params: dict, headers: dict):
        assert url.endswith("/NVDA")
        assert headers["Authorization"] == "Bearer test_key"
        return {"reddit": 0.72, "x": 0.65, "news": 0.80, "polymarket": 0.61, "overall": "bullish"}

    ok = await fetch_adanos_sentiment("nvda", api_key="test_key", http_get=fake_get)
    assert ok["available"] is True
    assert ok["symbol"] == "NVDA"
    assert ok["reddit"] == 0.72
    assert ok["x_fintwit"] == 0.65
    assert ok["overall"] == "bullish"


def test_register_market_intel_tools():
    class _Reg:
        def __init__(self):
            self.names = []

        def register(self, tool):
            self.names.append(tool.name)

    reg = _Reg()
    register_market_intel_tools(reg)
    assert reg.names == ["market_intel_snapshot"]
