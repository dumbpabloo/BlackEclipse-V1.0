"""Regression tests for the strategy-finder pipeline.

These lock the four failures reproduced on 2026-12-03:

1. the documented `StrategySpec` example must validate verbatim;
2. the older flat entry/exit shorthand must still load (and normalise);
3. commission/slippage floats must be accepted as fixed-cost shorthand;
4. a backtest must refuse a series that does not reach the requested window.

No network and no database: the gateway is a deterministic in-memory fake.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from harness.market.models import HistoricalPriceSeries, MarketMeta, OHLCVBar
from harness.quant import strategy as S
from harness.quant.datasets import fetch_series
from harness.quant.errors import StaleData
from harness.quant.strategy_schema import MINIMAL_STRATEGY_EXAMPLE, STRATEGY_SCHEMA


def _bars(start: datetime, n: int) -> list[OHLCVBar]:
    return [
        OHLCVBar(
            timestamp=(start + timedelta(days=i)).strftime("%Y-%m-%dT%H:%M:%S"),
            open=100.0 + i,
            high=101.0 + i,
            low=99.0 + i,
            close=100.5 + i,
            volume=1_000,
        )
        for i in range(n)
    ]


class FakeGateway:
    def __init__(self, bars: list[OHLCVBar], provider: str = "yfinance") -> None:
        self.bars = bars
        self.provider = provider

    async def get_historical_prices(self, symbol, market=None, **kwargs):
        return HistoricalPriceSeries(
            meta=MarketMeta(symbol=symbol, provider=self.provider, asset_type="equity"),
            interval=kwargs.get("interval") or "1d",
            bars=self.bars,
        )


def test_documented_minimal_spec_validates_verbatim():
    """The example in the tool schema is executed, not just described."""
    assert "rules" in STRATEGY_SCHEMA["properties"]
    spec = S.parse_strategy(MINIMAL_STRATEGY_EXAMPLE)
    assert S.errors_only(S.validate_strategy(spec)) == []
    assert spec.rules.entry.long is not None
    assert spec.rules.exit.long is not None


def test_flat_entry_and_exit_shorthand_normalises_to_long():
    spec = S.parse_strategy({
        "id": "flat", "name": "Flat",
        "universe": {"symbols": ["SPY"]},
        "indicators": [{"id": "f", "type": "sma", "params": {"period": 50}}],
        "rules": {
            "entry": {"indicator": "f", "comparison": "gt", "value": 0},
            "exit": {"indicator": "f", "comparison": "lt", "value": 0},
        },
    })
    assert S.errors_only(S.validate_strategy(spec)) == []
    entry = spec.rules.entry.long
    assert entry is not None
    condition = entry.conditions[0]
    assert condition.left.ref == "f"
    assert condition.op == ">"
    assert condition.right.value == 0


def test_flat_entry_missing_is_self_correcting():
    spec = S.parse_strategy({
        "id": "x", "name": "x", "universe": {"symbols": ["SPY"]},
        "rules": {"exit": {}},
    })
    issue = next(i for i in S.validate_strategy(spec) if i.code == "NO_ENTRY_RULES")
    assert "rules.entry.long" in issue.message


def test_commission_and_slippage_accept_float_shorthand():
    spec = S.parse_strategy({
        "id": "cost", "name": "Cost", "universe": {"symbols": ["SPY"]},
        "execution": {"commission": 0.0005, "slippage": 0.0005},
    })
    assert spec.execution.commission.type == "fixed"
    assert spec.execution.commission.value == pytest.approx(0.0005)
    assert spec.execution.slippage.type == "fixed"
    assert spec.execution.slippage.value == pytest.approx(0.0005)


def test_object_cost_models_still_work():
    spec = S.parse_strategy({
        "id": "cost2", "name": "Cost", "universe": {"symbols": ["SPY"]},
        "execution": {
            "commission": {"type": "percentage", "value": 0.05},
            "slippage": {"type": "percentage", "value": 0.1},
        },
    })
    assert spec.execution.commission.type == "percentage"
    assert spec.execution.slippage.type == "percentage"


def test_backtest_refuses_a_stale_series():
    stale = FakeGateway(_bars(datetime(2023, 1, 1, tzinfo=timezone.utc), 30))
    with pytest.raises(StaleData) as excinfo:
        asyncio.run(fetch_series(stale, "SPY", interval="1d", end="2026-12-01"))
    message = str(excinfo.value)
    assert "SPY" in message
    assert "2023" in message
    assert "Refusing to backtest stale data" in message


def test_backtest_accepts_a_current_series():
    now = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    fresh = FakeGateway(_bars(now - timedelta(days=29), 30))
    series = asyncio.run(fetch_series(fresh, "SPY", interval="1d", end=now.date().isoformat()))
    assert series.length == 30


def test_synthetic_fixtures_remain_usable_for_historical_windows():
    old = FakeGateway(_bars(datetime(2023, 1, 1, tzinfo=timezone.utc), 30), provider="synthetic")
    series = asyncio.run(fetch_series(old, "TESTUSDT", interval="1d"))
    assert series.length == 30
