"""India brokers (Dhan, Upstox, FYERS): auth shape, order body, stop refusal.

No network. Each adapter's `_request` is replaced with a recorder so the tests
prove the exact payload/headers the venue expects without claiming connectivity.
"""

from __future__ import annotations

from harness.trade.adapters.dhan import DhanAdapter
from harness.trade.adapters.fyers import FyersAdapter
from harness.trade.adapters.upstox import UpstoxAdapter
from harness.trade.model import OrderIntent
from harness.trade.registry import get_kind


def _intent(symbol: str, **overrides) -> OrderIntent:
    base = dict(
        connection_id="c1", symbol=symbol, side="buy",
        order_type="market", volume=2.0, magic=7,
    )
    base.update(overrides)
    return OrderIntent(**base)


def _stub(adapter, price: float = 100.0) -> None:
    adapter.account = lambda: {"marginFree": 1_000.0, "tradeAllowed": True}  # type: ignore[assignment]
    adapter.quote = lambda symbol: {  # type: ignore[assignment]
        "symbol": symbol, "bid": price - 1, "ask": price + 1, "last": price, "point": 0.01,
    }
    adapter.symbol_info = lambda symbol: {  # type: ignore[assignment]
        "symbol": symbol, "volumeStep": 1.0, "volumeMin": 1.0, "volumeMax": 0.0,
        "digits": 2, "tradeMode": "full",
    }
    adapter.positions = lambda: []  # type: ignore[assignment]


# ── Dhan ────────────────────────────────────────────────────────────────────
def test_dhan_kind_and_order_body(monkeypatch):
    monkeypatch.setenv("DHAN_TOKEN", "tok")
    assert get_kind("dhan").modes == ("live",)
    adapter = DhanAdapter({
        "credentialRef": "DHAN_TOKEN", "clientId": "DS1234",
        "exchangeSegment": "NSE_EQ", "productType": "CNC", "magic": 7,
    })
    _stub(adapter)
    captured: dict = {}

    def fake_request(path, *, method="GET", body=None, data_api=False):
        captured.update({"path": path, "method": method, "body": body})
        return {"orderId": "d1", "orderStatus": "TRANSIT"}

    adapter._request = fake_request  # type: ignore[assignment]
    result = adapter.submit_order(_intent("1333"))
    assert result["ok"] is True
    body = captured["body"]
    assert body["dhanClientId"] == "DS1234"
    assert body["securityId"] == "1333"
    assert body["transactionType"] == "BUY"
    assert body["orderType"] == "MARKET"
    assert body["quantity"] == 2
    assert body["correlationId"].startswith("eclipse-7-")


def test_dhan_attached_stop_is_refused():
    adapter = DhanAdapter({"mode": "live"})
    _stub(adapter)
    preview = adapter.order_preview(_intent("1333", stop_loss=90.0))
    assert preview["ok"] is False
    assert preview["retcodeName"] == "STOP_UNSUPPORTED"


# ── Upstox ──────────────────────────────────────────────────────────────────
def test_upstox_kind_and_order_body(monkeypatch):
    monkeypatch.setenv("UPSTOX_TOKEN", "tok")
    assert get_kind("upstox").modes == ("live",)
    adapter = UpstoxAdapter({
        "credentialRef": "UPSTOX_TOKEN", "productType": "D", "magic": 7,
    })
    _stub(adapter)
    captured: dict = {}

    def fake_request(path, *, method="GET", query=None, body=None):
        captured.update({"path": path, "method": method, "body": body})
        return {"order_id": "u1"}

    adapter._request = fake_request  # type: ignore[assignment]
    result = adapter.submit_order(_intent("NSE_EQ|INE669E01016"))
    assert result["ok"] is True
    body = captured["body"]
    assert body["instrument_token"] == "NSE_EQ|INE669E01016"
    assert body["order_type"] == "MARKET"
    assert body["transaction_type"] == "BUY"
    assert body["tag"].startswith("eclipse-7-")
    assert len(body["tag"]) <= 20


def test_upstox_cancel_uses_query():
    adapter = UpstoxAdapter({"mode": "live"})
    captured: dict = {}

    def fake_request(path, *, method="GET", query=None, body=None):
        captured.update({"path": path, "method": method, "query": query})
        return {}

    adapter._request = fake_request  # type: ignore[assignment]
    assert adapter.cancel_order("abc")["ok"] is True
    assert captured["method"] == "DELETE"
    assert captured["query"] == {"order_id": "abc"}


# ── FYERS ───────────────────────────────────────────────────────────────────
def test_fyers_auth_uses_app_id_and_token(monkeypatch):
    monkeypatch.setenv("FYERS_TOKEN", "token-1")
    assert get_kind("fyers").modes == ("live",)
    with_client = FyersAdapter({"credentialRef": "FYERS_TOKEN", "clientId": "APP-1"})
    assert with_client._credentials() == ("APP-1", "token-1")

    monkeypatch.setenv("FYERS_PAIR", "APP-2:token-2")
    pair = FyersAdapter({"credentialRef": "FYERS_PAIR"})
    assert pair._credentials() == ("APP-2", "token-2")


def test_fyers_order_body_and_ownership(monkeypatch):
    monkeypatch.setenv("FYERS_TOKEN", "token-1")
    adapter = FyersAdapter({
        "credentialRef": "FYERS_TOKEN", "clientId": "APP-1",
        "productType": "CNC", "magic": 7,
    })
    _stub(adapter)
    captured: dict = {}

    def fake_request(path, *, method="GET", query=None, body=None):
        captured.update({"path": path, "method": method, "body": body})
        return {"s": "ok", "code": 1101, "id": "f1"}

    adapter._request = fake_request  # type: ignore[assignment]
    result = adapter.submit_order(_intent("NSE:SBIN-EQ"))
    assert result["ok"] is True
    body = captured["body"]
    assert captured["path"] == "/orders/sync"
    assert body["symbol"] == "NSE:SBIN-EQ"
    assert body["type"] == 2
    assert body["side"] == 1
    assert body["orderTag"].startswith("eclipse-7-")
    assert len(body["orderTag"]) <= 30


def test_fyers_stop_entry_maps_to_sl_m():
    adapter = FyersAdapter({"mode": "live"})
    _stub(adapter)
    preview = adapter.order_preview(_intent("NSE:SBIN-EQ", order_type="stop", price=95.0))
    assert preview["ok"] is True  # a stop entry is allowed; only attached stops are refused
    captured: dict = {}

    def fake_request(path, *, method="GET", query=None, body=None):
        captured.update({"body": body})
        return {"s": "ok", "code": 1101, "id": "f2"}

    adapter._request = fake_request  # type: ignore[assignment]
    adapter.submit_order(_intent("NSE:SBIN-EQ", order_type="stop", price=95.0))
    assert captured["body"]["type"] == 3
    assert captured["body"]["stopPrice"] == 95.0
