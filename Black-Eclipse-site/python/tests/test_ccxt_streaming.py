"""Unit tests for optional ccxt.pro multi-exchange streaming."""

from __future__ import annotations

import asyncio
import pytest

from harness.market import ccxt_streaming
from harness.market.streaming import MarketStreamManager, manager_for, reset_stream_manager


class _FakeProClient:
    def __init__(self) -> None:
        self.closed = False
        self._sent_trade = False
        self._sent_book = False
        self._sent_ticker = False

    async def watch_trades(self, symbol: str) -> list[dict]:
        if not self._sent_trade:
            self._sent_trade = True
            return [
                {
                    "id": 42,
                    "symbol": symbol,
                    "price": 95123.5,
                    "amount": 0.2,
                    "side": "buy",
                    "timestamp": 1735000000000,
                }
            ]
        await asyncio.sleep(0.05)
        return []

    async def watch_order_book(self, symbol: str) -> dict:
        if not self._sent_book:
            self._sent_book = True
            return {
                "symbol": symbol,
                "bids": [[95100.0, 1.5]],
                "asks": [[95105.0, 2.0]],
                "nonce": 100,
                "timestamp": 1735000001000,
            }
        await asyncio.sleep(0.05)
        return {}

    async def watch_ticker(self, symbol: str) -> dict:
        if not self._sent_ticker:
            self._sent_ticker = True
            return {
                "symbol": symbol,
                "last": 95102.0,
                "bid": 95100.0,
                "ask": 95105.0,
                "open": 94000.0,
                "high": 96000.0,
                "low": 93500.0,
                "baseVolume": 1234.5,
                "percentage": 1.17,
                "change": 1102.0,
                "timestamp": 1735000002000,
            }
        await asyncio.sleep(0.05)
        return {}

    async def close(self) -> None:
        self.closed = True


def test_parse_ccxt_provider() -> None:
    assert ccxt_streaming.parse_ccxt_provider("ccxt:bybit") == "bybit"
    assert ccxt_streaming.parse_ccxt_provider("CCXT:Hyperliquid") == "hyperliquid"
    assert ccxt_streaming.parse_ccxt_provider("ccxt:") is None
    assert ccxt_streaming.parse_ccxt_provider("binance") is None


def test_ccxt_pro_available_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ccxt_streaming.importlib.util, "find_spec", lambda name: None)
    ok, reason = ccxt_streaming.ccxt_pro_available()
    assert ok is False
    assert reason and "ccxt" in reason


def test_normalizers() -> None:
    tr = ccxt_streaming.normalize_ccxt_trade(
        "bybit", "BTC/USDT",
        {"id": 7, "price": 100.0, "amount": 2.0, "side": "sell", "timestamp": 1735000000000},
    )
    assert tr is not None
    assert tr.event_type == "market.trade"
    assert tr.meta.provider == "ccxt:bybit"
    assert tr.payload["price"] == 100.0
    assert tr.payload["side"] == "sell"

    ob = ccxt_streaming.normalize_ccxt_orderbook(
        "okx", "ETH/USDT",
        {"bids": [[3000.0, 5.0]], "asks": [[3002.0, 4.0]], "nonce": 12, "timestamp": 1735000001000},
    )
    assert ob is not None
    assert ob.event_type == "market.orderbook"
    assert ob.payload["spread"] == 2.0
    assert ob.sequence == 12

    tk = ccxt_streaming.normalize_ccxt_ticker(
        "kraken", "BTC/USD",
        {"last": 95000.0, "bid": 94990.0, "ask": 95010.0, "baseVolume": 50.0, "timestamp": 1735000002000},
    )
    assert tk is not None
    assert tk.event_type == "market.quote"
    assert tk.payload["price"] == 95000.0
    assert tk.payload["bid"] == 94990.0


@pytest.mark.asyncio
async def test_stream_manager_runs_ccxt_pro_provider() -> None:
    reset_stream_manager()
    client = _FakeProClient()
    mgr = MarketStreamManager(provider="ccxt:bybit")
    mgr._ccxt_client_factory = lambda exchange_id: client

    sub_id = await mgr.subscribe(["BTC/USDT"], ("trade", "orderbook", "quote"))
    received = {}
    for _ in range(3):
        ev = await mgr.next_event(sub_id, timeout=2.0)
        assert ev is not None
        received[ev.event_type] = ev

    assert "market.trade" in received
    assert "market.orderbook" in received
    assert "market.quote" in received
    assert received["market.trade"].meta.provider == "ccxt:bybit"
    assert mgr.metrics["events"] == 3

    await mgr.stop()
    assert client.closed is True
    assert mgr.state == "closed"


@pytest.mark.asyncio
async def test_stream_manager_marks_unavailable_when_ccxt_missing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _boom():
        raise ImportError("missing ccxt.pro")

    monkeypatch.setattr(ccxt_streaming, "load_ccxt_pro", _boom)
    mgr = MarketStreamManager(provider="ccxt:hyperliquid")
    await mgr.subscribe(["BTC/USDT"], ("trade",))
    await asyncio.sleep(0.1)
    assert mgr.state == "unavailable"
    await mgr.stop()


def test_manager_for_ccxt_exchange() -> None:
    reset_stream_manager()
    m1 = manager_for("ccxt:bybit")
    m2 = manager_for("ccxt:okx")
    assert m1 is not m2
    assert m1.provider == "ccxt:bybit"
    assert m2.provider == "ccxt:okx"
