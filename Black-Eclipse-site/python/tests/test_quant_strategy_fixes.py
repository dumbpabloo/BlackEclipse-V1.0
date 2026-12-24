"""Tests for the strategy discovery/research unblocking fixes."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from harness.persistence import AgentMemoryStore
from harness.market.errors import MarketError
from harness.quant import custom_source as CS
from harness.quant import datasets as DS
from harness.quant import diagnostics as DG
from harness.quant import local_datasets as LD
from harness.quant.errors import StaleData
from harness.quant.store import QuantStore
from harness.quant_intent import classify_quant_intent, quant_intent_block


def _make_bars(start: datetime, count: int) -> list[dict]:
    out = []
    for i in range(count):
        ts = (start + timedelta(days=i)).isoformat().replace("+00:00", "Z")
        c = 100.0 + i
        out.append({"timestamp": ts, "open": c, "high": c + 1, "low": c - 1, "close": c, "volume": 1000})
    return out


class _FakeCache:
    available = True

    def __init__(self, rows):
        self._rows = rows
        self.stored = []

    def lookup(self, symbol, interval, *, adjusted=True, start=None, end=None):
        return self._rows

    def store(self, symbol, interval, provider, adjusted, bars):
        self.stored.append((symbol, interval, len(bars)))


class _FakeGateway:
    def __init__(self, cache_rows, live_result):
        self.history_cache = _FakeCache(cache_rows)
        self._live_result = live_result
        self.live_calls = 0

    async def get_historical_prices(self, symbol, market, **kw):
        self.live_calls += 1
        return self._live_result


def test_stale_cache_falls_through_to_live_gateway():
    stale_rows = _make_bars(datetime(2023, 1, 1, tzinfo=timezone.utc), 20)
    fresh_bars = _make_bars(datetime(2026, 12, 1, tzinfo=timezone.utc), 20)
    fresh_result = SimpleNamespace(
        symbol="SPY",
        interval="1d",
        provider="yahoo",
        bars=fresh_bars,
        adjusted=True,
        currency="USD",
        source="yahoo",
    )
    gw = _FakeGateway(stale_rows, fresh_result)
    series = asyncio.run(DS.fetch_series(gw, "SPY", interval="1d", end="2026-12-20"))
    assert gw.live_calls == 1
    assert series.length == 20
    assert gw.history_cache.stored == [("SPY", "1d", 20)]


def test_stale_cache_raises_when_gateway_unavailable():
    stale_rows = _make_bars(datetime(2023, 1, 1, tzinfo=timezone.utc), 20)
    gw = _FakeGateway(stale_rows, MarketError(code="DATA_NOT_AVAILABLE", message="offline", provider="yahoo"))
    with pytest.raises(StaleData):
        asyncio.run(DS.fetch_series(gw, "SPY", interval="1d", end="2026-12-20"))
    assert gw.live_calls == 1


def test_local_csv_register_and_load_round_trip(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(LD, "datasets_root", lambda: tmp_path)
    csv_path = tmp_path / "xau_15m.csv"
    lines = ["timestamp,open,high,low,close,volume"]
    for i in range(10):
        c = 2000.0 + i
        lines.append(f"2026-12-01T{i:02d}:00:00Z,{c},{c+2},{c-1},{c+1},500")
    csv_path.write_text("\n".join(lines), encoding="utf-8")

    mem = AgentMemoryStore(str(tmp_path / "mem.db"))
    try:
        reg = LD.register_local_dataset(mem, symbol="XAUUSD", interval="15m", path="xau_15m.csv")
        assert reg["barCount"] == 10
        assert reg["provenance"] == "local_file"
        assert reg["verified"] is False
        assert CS.normalize_data_source(f"local:{reg['datasetId']}") == {
            "kind": "local",
            "dataset": reg["datasetId"],
            "values": {},
        }
        series = LD.load_local_series(
            reg["dataSource"], "XAUUSD", "15m", agent_memory_store=mem
        )
        assert series.length == 10
    finally:
        mem.close()


def test_python_strategy_persists_in_quant_store(tmp_path: Path):
    mem = AgentMemoryStore(str(tmp_path / "mem.db"))
    try:
        qs = QuantStore(mem, artifact_root=str(tmp_path / "exp"))
        code = "class Demo(Strategy):\n    def on_data(self, ctx, bar):\n        pass\n"
        saved = qs.save_python_strategy(
            strategy_id="demo_orb",
            name="Demo ORB",
            source_code=code,
            symbols=["SPY"],
            interval="15m",
            params={"window": 15},
        )
        assert saved["runtimeKind"] == "python"
        assert saved["sourceCode"] == code
        loaded = qs.get_strategy("demo_orb")
        assert loaded["runtimeKind"] == "python"
        assert loaded["sourceCode"] == code
    finally:
        mem.close()


def test_diagnose_experiment_identifies_failure_modes():
    exp = {"id": "exp_1", "strategyId": "s1", "strategyVersion": "1.0.0", "metrics": {"max_drawdown": -0.32, "sharpe": 0.2}}
    artifact = {
        "trades": [
            {"side": "long", "entry_ts": "2026-12-01T10:00:00Z", "gross_pnl": 50.0, "commission": 30.0, "net_pnl": 20.0},
            {"side": "short", "entry_ts": "2026-12-01T14:00:00Z", "gross_pnl": 10.0, "commission": 30.0, "net_pnl": -20.0},
            {"side": "short", "entry_ts": "2026-12-02T14:00:00Z", "gross_pnl": -10.0, "commission": 10.0, "net_pnl": -20.0},
        ]
    }
    report = DG.diagnose_experiment_data(exp, artifact)
    kinds = {i["kind"] for i in report["issues"]}
    assert "low_sample_size" in kinds
    assert "cost_drag_kills_edge" in kinds
    assert "short_side_drag" in kinds
    assert "deep_drawdown" in kinds
    assert report["nextIterationSuggestions"]


def test_quant_intent_routes_python_sdk_and_diagnostics():
    intent = classify_quant_intent("build me a trading strategy for SPY")
    block = quant_intent_block(
        intent,
        available={"create_strategy", "run_backtest", "run_python_strategy", "save_python_strategy", "diagnose_experiment"},
        query="build me a trading strategy for SPY",
        has_attachments=True,
    )
    assert "register_local_dataset" in block
    assert "save_python_strategy" in block
    assert "diagnose_experiment" in block


def test_diagnose_experiment_reads_camelcase_trade_keys():
    exp = {"id": "exp_cc", "strategyId": "s1", "strategyVersion": "1.0.0", "metrics": {}}
    artifact = {
        "trades": [
            {
                "symbol": "XAUUSD",
                "direction": "long",
                "entryTs": "2026-12-01T08:00:00Z",
                "exitTs": "2026-12-01T12:00:00Z",
                "grossPnl": 120.0,
                "commission": 20.0,
                "netPnl": 100.0,
                "exitReason": "target",
            },
            {
                "symbol": "XAUUSD",
                "direction": "short",
                "entryTs": "2026-12-02T14:00:00Z",
                "exitTs": "2026-12-02T15:00:00Z",
                "grossPnl": -40.0,
                "commission": 10.0,
                "netPnl": -50.0,
                "exitReason": "stop",
            },
        ]
    }
    report = DG.diagnose_experiment_data(exp, artifact)
    assert report["longSummary"] == {"trades": 1, "netPnl": 100.0}
    assert report["shortSummary"] == {"trades": 1, "netPnl": -50.0}
    assert "Tue" in report["byDayOfWeek"]
    assert "Wed" in report["byDayOfWeek"]
    assert "08:00" in report["byHourUtc"]
    assert "14:00" in report["byHourUtc"]
    assert report["worstTrades"][0]["reason"] == "stop"


def test_run_backtest_routes_saved_python_strategy(tmp_path: Path):
    from harness.quant import tools as QT

    mem = AgentMemoryStore(str(tmp_path / "mem.db"))
    try:
        qs = QuantStore(mem, artifact_root=str(tmp_path / "exp"))
        code = (
            "from harness.quant.sdk import Strategy\n"
            "class OneBar(Strategy):\n"
            "    def initialize(self, ctx):\n"
            "        pass\n"
            "    def on_data(self, ctx, bar):\n"
            "        if bar.index == 1 and ctx.position().is_flat:\n"
            "            ctx.buy(weight=0.5, reason='entry')\n"
            "        elif bar.index == 5 and not ctx.position().is_flat:\n"
            "            ctx.close(reason='exit')\n"
        )
        qs.save_python_strategy(
            strategy_id="py_one_bar",
            name="One Bar",
            source_code=code,
            symbols=["SPY"],
            interval="1d",
        )
        bars = _make_bars(datetime(2026, 12, 1, tzinfo=timezone.utc), 12)
        gw_result = SimpleNamespace(
            symbol="SPY", interval="1d", provider="yahoo", bars=bars,
            adjusted=True, currency="USD", source="yahoo",
        )
        gw = _FakeGateway([], gw_result)
        ctx = SimpleNamespace(quant_store=qs, market_gateway=gw, data_bridge=None, session_id=None)
        text, data = asyncio.run(QT.run_backtest_tool({"strategyId": "py_one_bar", "end": "2026-12-12", "save": True}, ctx))
        assert data.get("status") == "OK", text
        assert data.get("experimentId")
    finally:
        mem.close()


def test_datasource_body_accepts_local_fields():
    from harness.routers.quant import DataSourceBody

    local_ds = DataSourceBody(kind="local", dataset="ds_123", version="v1")
    assert local_ds.model_dump(exclude_none=True) == {
        "kind": "local",
        "dataset": "ds_123",
        "version": "v1",
    }
    att_ds = DataSourceBody(kind="local", attachment="bars.csv")
    assert att_ds.model_dump(exclude_none=True) == {
        "kind": "local",
        "attachment": "bars.csv",
    }
