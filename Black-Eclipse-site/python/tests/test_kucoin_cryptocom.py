"""KuCoin and Crypto.com spot adapters: signing + local refusal + close routing.

No network. These prove the documented signing/parameter shapes, the stop
refusal, magic-scoped kill switch, and the `BASE-QUOTE` / `BASE_QUOTE` close
instrument the venue expects.
"""

from __future__ import annotations

import hashlib
import hmac

from harness.trade.adapters.cryptocom import CryptocomAdapter, param_string, sign_request
from harness.trade.adapters.kucoin import KucoinAdapter, sign_message
from harness.trade.model import OrderIntent
from harness.trade.registry import get_kind


def _intent(symbol: str, **overrides) -> OrderIntent:
    base = dict(
        connection_id="c1", symbol=symbol, side="buy",
        order_type="market", volume=1.0, magic=7,
    )
    base.update(overrides)
    return OrderIntent(**base)


def _stub(adapter, price: float = 100.0) -> None:
    adapter.account = lambda: {"marginFree": 1_000.0, "tradeAllowed": True}  # type: ignore[assignment]
    adapter.quote = lambda symbol: {  # type: ignore[assignment]
        "symbol": symbol, "bid": price - 1, "ask": price + 1, "last": price, "point": 0.01,
    }
    adapter.symbol_info = lambda symbol: {  # type: ignore[assignment]
        "symbol": symbol, "volumeStep": 0.0, "volumeMin": 0.0, "volumeMax": 0.0,
        "digits": 8, "tradeMode": "full",
    }
    adapter.positions = lambda: []  # type: ignore[assignment]


# ── KuCoin ──────────────────────────────────────────────────────────────────
def test_kucoin_kind_and_signature_shape():
    kind = get_kind("kucoin")
    assert kind.modes == ("live",)
    assert kind.execution_modes == ("live",)

    signature = sign_message("secret", "123GET/api/v1/accounts")
    expected = hmac.new(b"secret", b"123GET/api/v1/accounts", hashlib.sha256).digest()
    import base64
    assert signature == base64.b64encode(expected).decode()


def test_kucoin_credential_is_key_secret_passphrase(monkeypatch):
    monkeypatch.setenv("KUCOIN_TEST_KEYS", "key:secret:pass")
    adapter = KucoinAdapter({"credentialRef": "KUCOIN_TEST_KEYS"})
    assert adapter._credentials() == ("key", "secret", "pass")


def test_kucoin_stop_entry_is_refused_locally():
    adapter = KucoinAdapter({"mode": "live"})
    _stub(adapter)
    preview = adapter.order_preview(_intent("BTC-USDT", order_type="stop", price=99.0))
    assert preview["ok"] is False
    assert preview["retcodeName"] == "STOP_UNSUPPORTED"


def test_kucoin_kill_switch_is_magic_scoped():
    adapter = KucoinAdapter({"mode": "live"})
    adapter.orders = lambda: [  # type: ignore[assignment]
        {"ticket": "a", "clientOrderId": "eclipse-7-x"},
        {"ticket": "b", "clientOrderId": "manual"},
    ]
    cancelled: list[str] = []
    adapter.cancel_order = lambda ticket: (  # type: ignore[assignment]
        cancelled.append(str(ticket)) or {"ok": True, "ticket": ticket}
    )
    result = adapter.cancel_all(7)
    assert cancelled == ["a"]
    assert result["cancelled"] == 1


def test_kucoin_close_uses_dash_pair_and_base_size():
    adapter = KucoinAdapter({"mode": "live", "magic": 7})
    adapter._accounts = lambda: [{"currency": "BTC", "balance": "1", "available": "0.5"}]  # type: ignore[assignment]
    captured: dict = {}

    def fake_request(path, *, method="GET", params=None, body=None, signed=True):
        captured.update({"path": path, "body": body})
        return {"orderId": "close1"}

    adapter._request = fake_request  # type: ignore[assignment]
    result = adapter.close_position("BTC")
    assert result["ok"] is True
    assert captured["body"]["symbol"] == "BTC-USDT"
    assert captured["body"]["size"] == "0.5"


# ── Crypto.com ──────────────────────────────────────────────────────────────
def test_cryptocom_kind_and_param_string():
    kind = get_kind("cryptocom")
    assert kind.modes == ("live",)
    assert param_string({"b": 2, "a": 1}) == "a1b2"
    assert param_string({"x": {"b": 2, "a": 1}}) == "xa1b2"
    assert param_string({"a": ["1", "2"]}) == "a12"


def test_cryptocom_signature_matches_hmac_recipe():
    params = {"instrument_name": "BTC_USDT", "side": "BUY"}
    signature = sign_request("secret", "private/create-order", 14, "key", params, 1000)
    payload = "private/create-order14key" + param_string(params) + "1000"
    expected = hmac.new(b"secret", payload.encode(), hashlib.sha256).hexdigest()
    assert signature == expected


def test_cryptocom_stop_entry_is_refused_locally():
    adapter = CryptocomAdapter({"mode": "live"})
    _stub(adapter)
    preview = adapter.order_preview(_intent("BTC_USDT", stop_loss=90.0))
    assert preview["ok"] is False
    assert preview["retcodeName"] == "STOP_UNSUPPORTED"


def test_cryptocom_close_uses_underscore_instrument():
    adapter = CryptocomAdapter({"mode": "live", "magic": 7})
    adapter._accounts = lambda: [{"currency": "BTC", "balance": "1", "available": "0.5"}]  # type: ignore[assignment]
    captured: dict = {}

    def fake_request(method, params=None, *, private=True):
        captured.update({"method": method, "params": params})
        return {"order_id": "close1"}

    adapter._request = fake_request  # type: ignore[assignment]
    result = adapter.close_position("BTC")
    assert result["ok"] is True
    assert captured["params"]["instrument_name"] == "BTC_USDT"
    assert captured["params"]["quantity"] == "0.5"


def test_cryptocom_kill_switch_is_magic_scoped():
    adapter = CryptocomAdapter({"mode": "live"})
    adapter.orders = lambda: [  # type: ignore[assignment]
        {"ticket": "a", "symbol": "BTC_USDT", "clientOrderId": "eclipse-7-x"},
        {"ticket": "b", "symbol": "ETH_USDT", "clientOrderId": "other"},
    ]
    cancelled: list[str] = []
    adapter.cancel_order = lambda ticket: (  # type: ignore[assignment]
        cancelled.append(str(ticket)) or {"ok": True, "ticket": ticket}
    )
    result = adapter.cancel_all(7)
    assert cancelled == ["a"]
    assert result["cancelled"] == 1
