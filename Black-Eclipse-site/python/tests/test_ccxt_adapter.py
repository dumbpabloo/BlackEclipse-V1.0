"""Unit tests for the optional CCXT broker adapter (reads + approval-gated execution)."""

from __future__ import annotations

import types
import pytest

from harness.trade.adapter import AdapterUnavailable
from harness.trade.adapters import ccxt_adapter
from harness.trade.adapters.ccxt_adapter import (
    CcxtAdapter,
    list_supported_exchanges,
    parse_ccxt_credentials,
)
from harness.trade.model import ALLOWED_CONFIG_KEYS, KIND_CCXT
from harness.trade.registry import get_kind, make_adapter


class RateLimitExceeded(Exception):
    pass


class AuthenticationError(Exception):
    pass


class _FakeExchange:
    def __init__(self, params: dict) -> None:
        self.params = params
        self.sandbox = False
        self.closed = False
        self.has = {
            "fetchBalance": True,
            "fetchPositions": True,
            "fetchOpenOrders": True,
            "fetchTicker": True,
            "fetchMyTrades": True,
        }

    def set_sandbox_mode(self, enabled: bool) -> None:
        self.sandbox = enabled

    def load_markets(self) -> dict:
        return {
            "BTC/USDT": {
                "symbol": "BTC/USDT",
                "base": "BTC",
                "quote": "USDT",
                "active": True,
                "type": "spot",
                "limits": {"amount": {"min": 0.0001}},
                "precision": {"price": 2, "amount": 6},
            }
        }

    def fetch_balance(self) -> dict:
        return {
            "total": {"USDT": 1500.5, "BTC": 0.25, "ETH": 0.0},
            "free": {"USDT": 1200.0, "BTC": 0.25},
        }

    def fetch_positions(self) -> list:
        return [
            {
                "id": "pos-1",
                "symbol": "BTC/USDT:USDT",
                "side": "long",
                "contracts": 0.5,
                "entryPrice": 90000.0,
                "markPrice": 91200.0,
                "unrealizedPnl": 600.0,
            },
            {"symbol": "ETH/USDT:USDT", "contracts": 0},
        ]

    def fetch_open_orders(self) -> list:
        return [
            {
                "id": "ord-1",
                "symbol": "BTC/USDT",
                "side": "buy",
                "type": "limit",
                "amount": 0.1,
                "filled": 0.0,
                "price": 88000.0,
                "status": "open",
                "timestamp": 1735000000000,
            }
        ]

    def fetch_ticker(self, symbol: str) -> dict:
        return {
            "symbol": symbol,
            "bid": 91000.0,
            "ask": 91010.0,
            "last": 91005.0,
            "timestamp": 1735000001000,
        }

    def fetch_my_trades(self, since=None) -> list:
        return [
            {
                "id": "tr-1",
                "order": "ord-0",
                "symbol": "BTC/USDT",
                "side": "buy",
                "amount": 0.05,
                "price": 90000.0,
                "cost": 4500.0,
                "fee": {"cost": 4.5, "currency": "USDT"},
                "timestamp": 1734999999000,
            }
        ]

    def close(self) -> None:
        self.closed = True


class _FakeSpotOnlyExchange(_FakeExchange):
    def __init__(self, params: dict) -> None:
        super().__init__(params)
        self.has["fetchPositions"] = False
        self.has["fetchMyTrades"] = False


def _fake_ccxt_module(cls=_FakeExchange):
    mod = types.SimpleNamespace(
        exchanges=["hyperliquid", "phemex"],
        hyperliquid=cls,
        phemex=cls,
    )
    return mod


def test_registry_and_config_keys() -> None:
    assert "exchangeId" in ALLOWED_CONFIG_KEYS
    assert "sandbox" in ALLOWED_CONFIG_KEYS
    assert "defaultType" in ALLOWED_CONFIG_KEYS
    kind = get_kind(KIND_CCXT)
    assert kind.id == "ccxt"
    assert kind.execution is True
    assert isinstance(make_adapter("ccxt", {"exchangeId": "hyperliquid"}), CcxtAdapter)


def test_availability_missing_package(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ccxt_adapter.importlib.util, "find_spec", lambda name: None)
    ok, reason = CcxtAdapter.availability()
    assert ok is False
    assert reason and "ccxt" in reason


def test_list_supported_exchanges_when_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    def _boom():
        raise AdapterUnavailable("CCXT_NOT_INSTALLED", "missing")

    monkeypatch.setattr(ccxt_adapter, "_load_ccxt", _boom)
    assert list_supported_exchanges() == []


def test_parse_ccxt_credentials() -> None:
    assert parse_ccxt_credentials("k:s") == {"apiKey": "k", "secret": "s"}
    assert parse_ccxt_credentials("k:s:pass:word") == {
        "apiKey": "k",
        "secret": "s",
        "password": "pass:word",
    }
    assert parse_ccxt_credentials('{"apiKey":"k","secret":"s","passphrase":"p","uid":"u"}') == {
        "apiKey": "k",
        "secret": "s",
        "password": "p",
        "uid": "u",
    }
    with pytest.raises(AdapterUnavailable) as exc:
        parse_ccxt_credentials("only-one-part")
    assert exc.value.code == "CCXT_CREDENTIAL"


def test_keyless_public_reads_and_private_refusal(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ccxt_adapter, "_load_ccxt", lambda: _fake_ccxt_module())
    adapter = CcxtAdapter({"exchangeId": "hyperliquid"})

    probe = adapter.probe()
    assert probe["ok"] is True
    assert probe["authenticated"] is False
    assert probe["marketsCount"] == 1

    quote = adapter.quote("BTC/USDT")
    assert quote["bid"] == 91000.0
    assert quote["ask"] == 91010.0

    info = adapter.symbol_info("BTC/USDT")
    assert info["base"] == "BTC"
    assert info["minAmount"] == 0.0001

    with pytest.raises(AdapterUnavailable) as exc:
        adapter.account()
    assert exc.value.code == "CCXT_AUTH_REQUIRED"
    adapter.close()


def test_authenticated_reads_and_sandbox(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ccxt_adapter, "_load_ccxt", lambda: _fake_ccxt_module())
    monkeypatch.setenv("TEST_CCXT_KEY", "mykey:mysecret:mypass")
    adapter = CcxtAdapter(
        {
            "exchangeId": "phemex",
            "credentialRef": "TEST_CCXT_KEY",
            "sandbox": True,
            "defaultType": "swap",
        }
    )

    acc = adapter.account()
    assert acc["mode"] == "demo"
    assert acc["balance"] == 1500.5
    assert acc["balances"] == {"USDT": 1500.5, "BTC": 0.25}

    pos = adapter.positions()
    assert len(pos) == 1
    assert pos[0]["symbol"] == "BTC/USDT:USDT"
    assert pos[0]["profit"] == 600.0

    orders = adapter.orders()
    assert len(orders) == 1
    assert orders[0]["ticket"] == "ord-1"

    deals = adapter.deals_since(1000)
    assert len(deals) == 1
    assert deals[0]["fee"] == 4.5

    assert adapter._client.sandbox is True
    assert adapter._client.params["enableRateLimit"] is True
    assert adapter._client.params["options"] == {"defaultType": "swap"}
    adapter.close()
    assert adapter._client is None


def test_spot_only_fallback_and_no_trades(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ccxt_adapter, "_load_ccxt", lambda: _fake_ccxt_module(_FakeSpotOnlyExchange))
    monkeypatch.setenv("TEST_CCXT_SPOT", "k:s")
    adapter = CcxtAdapter({"exchangeId": "hyperliquid", "credentialRef": "TEST_CCXT_SPOT"})
    pos = adapter.positions()
    assert [p["symbol"] for p in pos] == ["USDT", "BTC"]
    assert adapter.deals_since(0) == []


def test_error_mapping_and_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    class _FailingExchange(_FakeExchange):
        def fetch_ticker(self, symbol: str) -> dict:
            raise RateLimitExceeded("slow down")

        def fetch_balance(self) -> dict:
            raise AuthenticationError("bad key")

    monkeypatch.setattr(ccxt_adapter, "_load_ccxt", lambda: _fake_ccxt_module(_FailingExchange))
    monkeypatch.setenv("TEST_CCXT_BAD", "k:s")
    adapter = CcxtAdapter({"exchangeId": "hyperliquid", "credentialRef": "TEST_CCXT_BAD"})

    with pytest.raises(AdapterUnavailable) as exc1:
        adapter.quote("BTC/USDT")
    assert exc1.value.code == "CCXT_RATE_LIMIT"

    with pytest.raises(AdapterUnavailable) as exc2:
        adapter.account()
    assert exc2.value.code == "CCXT_AUTH_FAILED"

    with pytest.raises(AdapterUnavailable) as exc3:
        CcxtAdapter({}).probe()
    assert exc3.value.code == "CCXT_EXCHANGE_REQUIRED"

    with pytest.raises(AdapterUnavailable) as exc4:
        CcxtAdapter({"exchangeId": "nonexistent_venue"}).probe()
    assert exc4.value.code == "CCXT_EXCHANGE_UNKNOWN"


def test_execution_guardrails_allowlist_and_stop_refusal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _ExecExchange(_FakeExchange):
        def __init__(self, params: dict) -> None:
            super().__init__(params)
            self.urls = {"api": "https://testnet.example.com"}
            self.created: list[tuple] = []

        def create_order(self, symbol, order_type, side, amount, price=None, params=None):
            self.created.append((symbol, order_type, side, amount, price, params))
            return {"id": "ccxt-ord-99", "price": price or 91005.0}

        def cancel_order(self, order_id, symbol=None):
            return {"id": order_id}

    monkeypatch.setattr(ccxt_adapter, "_load_ccxt", lambda: _fake_ccxt_module(_ExecExchange))
    monkeypatch.setenv("TEST_CCXT_EXEC", "k:s")
    adapter = CcxtAdapter({"exchangeId": "phemex", "credentialRef": "TEST_CCXT_EXEC", "magic": 7})

    intent = types.SimpleNamespace(
        symbol="BTC/USDT", side="buy", order_type="market", volume=0.01,
        price=0.0, stop_loss=None, take_profit=None,
    )

    # Not allowlisted by default -> hard refusal.
    with pytest.raises(AdapterUnavailable) as exc:
        adapter.order_preview(intent)
    assert exc.value.code == "CCXT_EXECUTION_NOT_ALLOWLISTED"

    # Allowlist with verified demo/live hosts.
    monkeypatch.setitem(
        ccxt_adapter.EXECUTION_ALLOWLIST,
        "phemex",
        {"demo": ("testnet.example.com",), "live": ("api.phemex.com",)},
    )
    env = adapter.execution_environment()
    assert env["observed"] is True
    assert env["environment"] == "demo"

    # Attached stop loss must be refused, never dropped silently.
    stop_intent = types.SimpleNamespace(
        symbol="BTC/USDT", side="buy", order_type="market", volume=0.01,
        price=0.0, stop_loss=85000.0, take_profit=None,
    )
    stop_preview = adapter.order_preview(stop_intent)
    assert stop_preview["ok"] is False
    assert stop_preview["retcodeName"] == "STOP_UNSUPPORTED"

    # Valid order submits with Eclipse clientOrderId ownership tag.
    res = adapter.submit_order(intent)
    assert res["ok"] is True
    assert res["ticket"] == "ccxt-ord-99"
    assert adapter._client.created[0][5]["clientOrderId"].startswith("eclipse-7-")
    assert adapter.cancel_order("ccxt-ord-99", "BTC/USDT")["ok"] is True
    cancelled = adapter.cancel_all(7)
    assert cancelled["ok"] is True
    assert cancelled["skipped"] == 1  # fake open order has no Eclipse ownership tag


def test_ccxt_provider_descriptor_and_upstream() -> None:
    import importlib.util
    import sys
    from pathlib import Path

    spec = importlib.util.spec_from_file_location(
        "ccxt_providers_check",
        Path(__file__).resolve().parents[1] / "harness" / "market" / "providers.py",
    )
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)

    assert mod.ccxt_upstream("ccxt:binance") == "binance"
    assert mod.ccxt_upstream("CCXT:Bybit") == "bybit"
    assert mod.ccxt_upstream("binance") is None
    ids = [p.id for p in mod.default_providers()]
    assert "ccxt" in ids

