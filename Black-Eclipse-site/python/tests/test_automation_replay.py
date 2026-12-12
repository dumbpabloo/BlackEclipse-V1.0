"""Bar replay drives the live trading runner; the clock is deterministic."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from harness.automation import trading_runner
from harness.automation.replay import bars_from_series, replay_bars


class _Store:
    def get_strategy(self, strategy_id, version):
        return {"id": strategy_id, "version": version}


class _Live:
    def __init__(self):
        self.calls = 0

    def get(self, trial_id):
        return {"botId": "bot1", "botVersion": 1, "status": "running"}

    async def signal(self, trial_id, *, gateway=None, symbol=None):
        self.calls += 1
        # Emit the "current" bar from the runner clock, so freshness passes.
        bar = trading_runner._now().isoformat()
        return {"signal": "long_entry", "bar": bar, "reason": "replay",
                "indicators": {}, "action": "none"}


class _Service:
    def __init__(self):
        self.quant_store = _Store()
        self.live_strategy = _Live()

    def server_market_gateway(self):
        return None


def _definition():
    return SimpleNamespace(
        id="bot1", version=1,
        action=SimpleNamespace(config={
            "strategyId": "s1", "strategyVersion": "v1", "mode": "shadow",
            "symbols": ["BTC"], "trialId": "t1", "timeframe": "H1",
        }),
        execution_authority=SimpleNamespace(
            tier="l1", max_margin_per_order=0, max_open_positions=1),
    )


def test_replay_runs_every_bar_through_the_runner():
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    bars = [start + timedelta(hours=i) for i in range(4)]
    service = _Service()
    out = asyncio.run(replay_bars(service, _definition(), bars))
    assert out["nBars"] == 4
    assert out["counts"].get("completed") == 4
    assert service.live_strategy.calls == 4
    assert all(s.decision and s.decision["symbol"] == "BTC" for s in out["steps"])
    assert out["orders"] == []  # shadow mode never touches the broker


def test_replay_pins_the_clock_per_bar():
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    bars = [start, start + timedelta(hours=1)]
    out = asyncio.run(replay_bars(_Service(), _definition(), bars))
    # Each step's decision timestamp equals the injected bar timestamp.
    for step, bar in zip(out["steps"], bars):
        assert step.timestamp == bar
        assert step.decision["barTs"] == bar.isoformat()


def test_clock_restored_after_replay():
    before = trading_runner._now()
    start = datetime(2020, 1, 1, tzinfo=timezone.utc)
    asyncio.run(replay_bars(_Service(), _definition(), [start]))
    after = trading_runner._now()
    assert after >= before  # back on the wall clock, not pinned to 2020


def test_replay_rejects_unsorted_bars():
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    bars = [start + timedelta(hours=1), start]
    try:
        asyncio.run(replay_bars(_Service(), _definition(), bars))
    except ValueError:
        return
    raise AssertionError("expected ValueError for out-of-order bars")


def test_bars_from_series_reads_timestamps():
    rows = [{"timestamp": "2024-01-01T00:00:00Z"}, {"timestamp": "2024-01-01T01:00:00Z"}]
    moments = bars_from_series(rows)
    assert moments[0] == datetime(2024, 1, 1, tzinfo=timezone.utc)
    assert len(moments) == 2
