"""Schwab + tastytrade: OAuth token shape, order body, stop refusal, ownership.

No network. The HTTP layer is replaced so the tests prove the exact payload and
the Schwab `Location` header handling without claiming connectivity.
"""

from __future__ import annotations

from harness.trade.adapters.schwab import SchwabAdapter
from harness.trade.adapters.tastytrade import TastytradeAdapter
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


# ── Schwab ──────────────────────────────────────────────────────────────────
def test_schwab_kind_and_order_body(monkeypatch):
    monkeypatch.setenv("SCHWAB_TOKEN", "tok")
    kind = get_kind("schwab")
    assert kind.auth == "oauth"
    assert kind.modes == ("live",)
    adapter = SchwabAdapter({
        "credentialRef": "SCHWAB_TOKEN", "accountId": "HASH123", "assetType": "EQUITY",
    })
    _stub(adapter)
    captured: dict = {}

    def fake_http(url, *, method="GET", body=None, accept="application/json"):
        captured.update({"url": url, "method": method, "body": body})
        return 201, {"Location": "https://api.schwabapi.com/trader/v1/accounts/HASH123/orders/999"}, ""

    adapter._http = fake_http  # type: ignore[assignment]
    result = adapter.submit_order(_intent("AAPL"))
    assert result["ok"] is True
    assert result["ticket"] == "999"
    body = captured["body"]
    assert body["orderType"] == "MARKET"
    assert body["orderStrategyType"] == "SINGLE"
    leg = body["orderLegCollection"][0]
    assert leg["instruction"] == "BUY"
    assert leg["instrument"] == {"symbol": "AAPL", "assetType": "EQUITY"}
    assert body["tag"].startswith("eclipse-7-")


def test_schwab_limit_price_is_a_string_and_stop_uses_stop_price():
    adapter = SchwabAdapter({"accountId": "H"})
    limit = adapter._order_body(_intent("AAPL", order_type="limit", price=175.5), 2.0, 175.5)
    assert limit["orderType"] == "LIMIT"
    assert limit["price"] == "175.50"
    stop = adapter._order_body(_intent("AAPL", order_type="stop", price=170.0), 2.0, 170.0)
    assert stop["orderType"] == "STOP"
    assert stop["stopPrice"] == "170.00"


def test_schwab_requires_account_hash():
    adapter = SchwabAdapter({})
    try:
        adapter._hash()
    except Exception as exc:  # AdapterUnavailable
        assert "account HASH" in str(exc)
    else:
        raise AssertionError("expected an account-hash refusal")


def test_schwab_attached_stop_is_refused():
    adapter = SchwabAdapter({"accountId": "H"})
    _stub(adapter)
    preview = adapter.order_preview(_intent("AAPL", stop_loss=90.0))
    assert preview["ok"] is False
    assert preview["retcodeName"] == "STOP_UNSUPPORTED"


# ── tastytrade ──────────────────────────────────────────────────────────────
def test_tastytrade_kind_and_order_body(monkeypatch):
    monkeypatch.setenv("TASTY_TOKEN", "tok")
    kind = get_kind("tastytrade")
    assert kind.auth == "oauth"
    adapter = TastytradeAdapter({
        "credentialRef": "TASTY_TOKEN", "accountId": "5WX12345", "assetType": "Equity",
    })
    _stub(adapter)
    captured: dict = {}

    def fake_request(path, *, method="GET", query=None, body=None):
        captured.update({"path": path, "method": method, "body": body})
        return {"data": {"order": {"id": "t1", "status": "Routed"}}}

    adapter._request = fake_request  # type: ignore[assignment]
    result = adapter.submit_order(_intent("AAPL"))
    assert result["ok"] is True
    assert result["ticket"] == "t1"
    body = captured["body"]
    assert captured["path"] == "/accounts/5WX12345/orders"
    assert body["order-type"] == "Market"
    assert body["price-effect"] == "Debit"
    assert body["legs"][0]["action"] == "Buy to Open"
    assert body["legs"][0]["instrument-type"] == "Equity"
    assert body["external-identifier"].startswith("eclipse-7-")


def test_tastytrade_kill_switch_is_magic_scoped(monkeypatch):
    monkeypatch.setenv("TASTY_TOKEN", "tok")
    adapter = TastytradeAdapter({"credentialRef": "TASTY_TOKEN", "accountId": "A"})
    adapter.orders = lambda: [  # type: ignore[assignment]
        {"ticket": "a", "clientOrderId": "eclipse-7-x"},
        {"ticket": "b", "clientOrderId": "other"},
    ]
    cancelled: list[str] = []
    adapter.cancel_order = lambda ticket: (  # type: ignore[assignment]
        cancelled.append(str(ticket)) or {"ok": True, "ticket": ticket}
    )
    result = adapter.cancel_all(7)
    assert cancelled == ["a"]
    assert result["cancelled"] == 1


def test_tastytrade_attached_stop_is_refused(monkeypatch):
    monkeypatch.setenv("TASTY_TOKEN", "tok")
    adapter = TastytradeAdapter({"credentialRef": "TASTY_TOKEN", "accountId": "A"})
    _stub(adapter)
    preview = adapter.order_preview(_intent("AAPL", stop_loss=90.0))
    assert preview["ok"] is False
    assert preview["retcodeName"] == "STOP_UNSUPPORTED"
