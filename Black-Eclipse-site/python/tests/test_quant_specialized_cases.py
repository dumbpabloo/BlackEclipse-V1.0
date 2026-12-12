"""Tests for specialized quant strategy improvements (SDK, options, futures, data freshness, protocol)."""

from __future__ import annotations

import numpy as np
import pytest

from harness.quant.data import BarSeries, MarketDataset
from harness.quant.datasets import _assert_fresh
from harness.quant.engine import BacktestConfig
from harness.quant.errors import StaleData
from harness.quant.futures import splice_continuous
from harness.quant.options_backtest import backtest_option_chain
from harness.quant.sdk import Strategy, run_user_strategy
from harness.quant_intent import classify_quant_intent, quant_intent_block


def _make_series(symbol: str = "AAPL", n: int = 30, start_year: int = 2026) -> BarSeries:
    closes = np.linspace(100.0, 130.0, n)
    if n >= 12:
        # Dip then rise to trigger a crossover
        closes[:10] = np.linspace(110.0, 95.0, 10)
        closes[10:] = np.linspace(96.0, 135.0, n - 10)
    timestamps = [f"{start_year}-01-{i + 1:02d}T00:00:00" for i in range(n)]
    return BarSeries(
        symbol=symbol,
        interval="1d",
        timestamps=timestamps,
        open=closes.copy(),
        high=closes + 1.0,
        low=closes - 1.0,
        close=closes.copy(),
        volume=np.full(n, 1_000_000.0),
        source="test",
    )


def test_sdk_crossover_and_return_helpers():
    seen_cross = []
    seen_returns = []

    class CrossStrategy(Strategy):
        name = "cross_helper_test"

        def initialize(self, ctx):
            ctx.declare_indicator("fast", "ema", {"period": 3})
            ctx.declare_indicator("slow", "ema", {"period": 8})

        def on_data(self, ctx, bar):
            r = ctx.returns(1)
            if r is not None:
                seen_returns.append(r)
            if ctx.crossed_above("fast", "slow") and ctx.position().is_flat:
                seen_cross.append(ctx.bar_count())
                ctx.buy(weight=0.9, reason="ema cross up")
            elif ctx.crossed_below("fast", "slow") and not ctx.position().is_flat:
                ctx.close(reason="ema cross down")

    ds = MarketDataset(series={"AAPL": _make_series("AAPL", 30)})
    result = run_user_strategy(CrossStrategy(), ds, BacktestConfig(initial_capital=10_000.0))
    assert result.status == "OK"
    assert len(seen_returns) >= 20
    assert len(seen_cross) >= 1


def test_options_backtest_early_exit_dte():
    snapshots = [
        {
            "date": "2026-01-01",
            "spot": 100.0,
            "expiry": "2026-01-31",
            "legs": [{"type": "call", "strike": 100.0, "quantity": 1, "iv": 0.25}],
        },
        {
            "date": "2026-01-15",
            "spot": 105.0,
            "expiry": "2026-01-31",
            "legs": [{"type": "call", "strike": 100.0, "quantity": 1, "iv": 0.25}],
        },
        {
            "date": "2026-01-25",
            "spot": 108.0,
            "expiry": "2026-01-31",
            "legs": [{"type": "call", "strike": 100.0, "quantity": 1, "iv": 0.25}],
        },
        {
            "date": "2026-01-31",
            "spot": 110.0,
            "expiry": "2026-01-31",
            "legs": [{"type": "call", "strike": 100.0, "quantity": 1, "iv": 0.25}],
        },
    ]
    res = backtest_option_chain(snapshots, exit_dte=7, commission_per_contract=1.0)
    assert res["status"] == "OK"
    assert res["exitReason"] == "exit_dte"
    assert res["exitDate"] == "2026-01-25"
    assert res["settledAtExpiry"] is False
    assert res["metrics"]["exitCommission"] == 1.0


def test_futures_splice_continuous_auto_roll():
    c1 = {
        "symbol": "ESH26",
        "rows": [
            {"timestamp": "2026-01-01", "open": 100, "high": 101, "low": 99, "close": 100},
            {"timestamp": "2026-01-02", "open": 100, "high": 102, "low": 100, "close": 102},
        ],
    }
    c2 = {
        "symbol": "ESM26",
        "rows": [
            {"timestamp": "2026-01-02", "open": 104, "high": 105, "low": 103, "close": 104},
            {"timestamp": "2026-01-03", "open": 104, "high": 106, "low": 104, "close": 106},
        ],
    }
    res = splice_continuous([c1, c2], roll_dates=None, adjustment="difference")
    assert len(res["rolls"]) == 1
    assert "2026-01-02" in res["rolls"][0].values()
    assert len(res["bars"]) == 3


def test_datasets_allow_stale_labels_warning_instead_of_raising():
    series = _make_series("AAPL", 5, start_year=2023)
    with pytest.raises(StaleData):
        _assert_fresh(series, symbol="AAPL", interval="1d", end="2026-12-01", data_source=None)

    _assert_fresh(
        series,
        symbol="AAPL",
        interval="1d",
        end="2026-12-01",
        data_source=None,
        allow_stale=True,
    )
    assert any(f.kind == "stale" and f.severity == "warning" for f in series.findings)


def test_quant_intent_specialized_protocol_guidance():
    q_opt = "Create an iron condor options trading strategy on SPY"
    intent = classify_quant_intent(q_opt)
    block = quant_intent_block(intent, query=q_opt)
    assert "backtest_option_chain" in block

    q_fut = "Build a futures trading strategy with continuous contract roll yield"
    block_fut = quant_intent_block(classify_quant_intent(q_fut), query=q_fut)
    assert "splice_continuous" in block_fut

    q_py = "Create a custom python strategy for AAPL"
    block_py = quant_intent_block(classify_quant_intent(q_py), query=q_py)
    assert "run_python_strategy" in block_py

    q_bot = "Build a momentum trading strategy and automate it as a trading bot"
    block_bot = quant_intent_block(classify_quant_intent(q_bot), query=q_bot)
    assert "Strategy-to-Bot handoff" in block_bot
