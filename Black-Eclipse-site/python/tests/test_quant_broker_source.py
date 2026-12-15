"""Broker-history fallback for quant backtests (spot XAUUSD etc.)."""

from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

import pytest

import harness.quant.datasets as datasets_module
from harness.quant.data import MarketDataset
from harness.quant.datasets import broker_dataset_for_ctx, dataset_with_broker_fallback
from harness.quant.errors import InvalidSymbol, MissingData
from harness.quant.strategy import parse_strategy

# Anchor the fixture to the current 5m boundary so the broker-clock sanity
# window (within 12 h of wall-clock now) never expires as the calendar moves.
_BASE = (int(time.time()) // 300 - 120) * 300
_LAST = _BASE + 300 * 119


class FakeBroker:
    def __init__(self, server_time_ms: int = (int(time.time()) // 300 * 300) * 1000):
        self.bars_calls = []
        self._server_time_ms = server_time_ms

    def list_connections(self):
        return [{
            "id": "brk_test", "label": "Fake MT5", "kind": "mt5",
            "mode": "demo", "status": "connected",
        }]

    def quote(self, connection_id, symbol):
        return {"available": True, "data": {"serverTimeMs": self._server_time_ms}}

    def bars(self, connection_id, symbol, *, timeframe="M5", count=500):
        self.bars_calls.append((connection_id, symbol, timeframe, count))
        rows = []
        for i in range(120):
            ts = _BASE + i * 300
            price = 3600.0 + i * 0.1
            rows.append({
                "time": ts, "open": price, "high": price + 0.5,
                "low": price - 0.5, "close": price + 0.05,
                "tickVolume": 100,
            })
        return {"available": True, "kind": "mt5", "data": {
            "symbol": symbol, "timeframe": timeframe, "bars": rows,
        }}


def _strategy():
    return parse_strategy({
        "strategy": {"id": "xau_test", "name": "XAU test", "version": "1.0.0"},
        "universe": {"symbols": ["XAUUSD"]},
        "timeframes": {"primary": "5m"},
        "indicators": [{"id": "fast", "type": "ema", "params": {"period": 9}}],
        "rules": {
            "entry": {"long": {"type": "group", "combine": "all", "conditions": [
                {"type": "condition", "left": {"ref": "fast"}, "op": ">",
                 "right": {"value": 0}},
            ]}},
            "exit": {"long": {"type": "group", "combine": "all", "conditions": [
                {"type": "condition", "left": {"ref": "fast"}, "op": "<",
                 "right": {"value": 0}},
            ]}},
        },
        "position_sizing": {"type": "percent_equity", "value": 1},
    })


def _store(tmp_path):
    from harness.persistence import AgentMemoryStore
    from harness.quant.store import QuantStore

    ams = AgentMemoryStore(str(tmp_path / "quant.db"))
    return ams, QuantStore(ams, artifact_root=str(tmp_path / "art"))


def test_broker_dataset_uses_real_broker_bars_and_drops_forming_bar(tmp_path):
    # Server clock is 100 s into the last bar: that bar is still forming.
    broker = FakeBroker(server_time_ms=(_LAST + 100) * 1000)
    ctx = SimpleNamespace(brokers=broker)
    ams, store = _store(tmp_path)
    try:
        dataset = broker_dataset_for_ctx(
            ctx, store=store, strategy=_strategy(), symbols=["XAUUSD"],
        )
    finally:
        ams.close()
    series = dataset.series["XAUUSD"]
    assert series.source == "broker:mt5"
    assert series.length == 119  # forming bar dropped
    assert broker.bars_calls == [("brk_test", "XAUUSD", "M5", 500)]


def test_dataset_with_broker_fallback_falls_back_on_missing_provider_data(tmp_path, monkeypatch):
    broker = FakeBroker()
    ctx = SimpleNamespace(brokers=broker)
    ams, store = _store(tmp_path)

    async def fail(*_args, **_kwargs):
        raise InvalidSymbol("no 5m data for XAUUSD")

    monkeypatch.setattr(datasets_module, "dataset_from_strategy", fail)
    try:
        dataset, used = asyncio.run(dataset_with_broker_fallback(
            ctx, SimpleNamespace(), store, _strategy(), {}, None,
        ))
    finally:
        ams.close()
    assert used is True
    assert isinstance(dataset, MarketDataset)
    assert dataset.series["XAUUSD"].source == "broker:mt5"


def test_dataset_with_broker_fallback_does_not_replace_explicit_source(tmp_path, monkeypatch):
    ctx = SimpleNamespace(brokers=FakeBroker())
    ams, store = _store(tmp_path)

    async def fail(*_args, **_kwargs):
        raise MissingData("custom source empty")

    monkeypatch.setattr(datasets_module, "dataset_from_strategy", fail)
    try:
        with pytest.raises(MissingData):
            asyncio.run(dataset_with_broker_fallback(
                ctx, SimpleNamespace(), store, _strategy(), {},
                {"dataset": "gold-custom", "values": {}},
            ))
    finally:
        ams.close()
