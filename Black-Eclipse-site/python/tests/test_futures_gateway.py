"""CQG/Rithmic futures gateway kinds reuse the MT4-bridge JSON contract.

No network: the HTTP methods are replaced. These prove the kinds are declared as
bridges, the provider is not mislabelled as MT4, a missing bridgeUrl is a named
refusal, and an order is written to the documented `/orders` endpoint.
"""

from __future__ import annotations

import pytest

from harness.trade.adapter import AdapterUnavailable
from harness.trade.model import OrderIntent
from harness.trade.registry import get_kind, make_adapter


def _account(futu: str) -> dict:
    return {
        "/account": {
            "balance": 25_000.0, "equity": 25_000.0, "leverage": 1.0,
            "currency": "USD", "tradeAllowed": True,
        },
        "/quote": {
            "symbol": "ES", "bid": 5_000.0, "ask": 5_000.25, "last": 5_000.1,
            "digits": 2, "point": 0.25, "contractSize": 50.0,
        },
        "/positions": [],
    }.get(futu, {})


def test_cqg_and_rithmic_are_declared_bridge_kinds():
    for broker in ("cqg", "rithmic"):
        kind = get_kind(broker)
        assert kind.auth == "bridge"
        assert kind.modes == ("demo", "live")
        assert kind.execution_modes == ("demo", "live")
        assert "bridge" in kind.notes.lower()


def test_missing_bridge_url_is_a_named_refusal():
    adapter = make_adapter("cqg", {})
    with pytest.raises(AdapterUnavailable) as caught:
        adapter.account()
    assert caught.value.code == "BRIDGE_CONFIG"
    assert "bridgeUrl" in caught.value.reason


def test_quote_provider_is_the_broker_not_mt4():
    for broker in ("cqg", "rithmic"):
        adapter = make_adapter(broker, {"bridgeUrl": "http://127.0.0.1:8099"})
        adapter._get = lambda path, params=None, _b=broker: _account(path)  # type: ignore[assignment]
        assert adapter.quote("ES")["provider"] == broker


def test_submit_reuses_the_bridge_order_contract():
    adapter = make_adapter("rithmic", {
        "bridgeUrl": "http://127.0.0.1:8099", "magic": 7,
    })
    adapter._get = lambda path, params=None: _account(path)  # type: ignore[assignment]
    writes: list[tuple[str, dict]] = []

    def fake_write(path, body=None):
        writes.append((path, body or {}))
        return {"ok": True, "ticket": 42, "retcode": 10009, "price": 5_000.25, "volume": 1}

    adapter._write = fake_write  # type: ignore[assignment]
    intent = OrderIntent(
        connection_id="c1", symbol="ES", side="buy", order_type="market",
        volume=1.0, magic=7,
    )
    result = adapter.submit_order(intent)
    assert result["ok"] is True
    assert result["ticket"] == 42
    assert writes and writes[0][0] == "/orders"
    assert writes[0][1]["symbol"] == "ES"
    assert writes[0][1]["magic"] == 7


def test_kill_switch_is_magic_scoped_on_the_bridge():
    adapter = make_adapter("cqg", {"bridgeUrl": "http://127.0.0.1:8099"})
    adapter._get = lambda path, params=None: {  # type: ignore[assignment]
        "/orders": [
            {"ticket": 1, "magic": 7},
            {"ticket": 2, "magic": 8},
        ],
    }.get(path, {})
    cancelled: list[object] = []
    adapter.cancel_order = lambda ticket: (  # type: ignore[assignment]
        cancelled.append(ticket) or {"ok": True, "ticket": ticket}
    )
    result = adapter.cancel_all(7)
    assert cancelled == [1]
    assert result["cancelled"] == 1
