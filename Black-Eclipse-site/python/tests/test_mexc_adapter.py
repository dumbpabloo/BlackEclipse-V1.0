"""MEXC: a Binance-compatible venue reuses the signing/execution adapter.

These are structural tests (no network): the kind is registered, the header/base
are MEXC's, and a stop entry is refused locally instead of being sent as a
`STOP_LOSS_LIMIT` the venue does not support.
"""

from __future__ import annotations

from harness.trade.adapters.binance import sign_query
from harness.trade.adapters.mexc import MexcAdapter
from harness.trade.model import OrderIntent
from harness.trade.registry import get_kind, make_adapter


def test_mexc_kind_is_registered_with_execution():
    kind = get_kind("mexc")
    assert kind.label.startswith("MEXC")
    assert kind.modes == ("live",)
    assert kind.execution_modes == ("live",)
    assert "stop" in kind.notes.lower()


def test_adapter_uses_mexc_endpoint_and_header():
    adapter = make_adapter("mexc", {"mode": "live"})
    assert isinstance(adapter, MexcAdapter)
    assert adapter.kind == "mexc"
    assert adapter.api_key_header == "X-MEXC-APIKEY"
    assert adapter._base() == "https://api.mexc.com"
    # The signature is the shared query-string HMAC the base adapter owns.
    signature = sign_query("secret", "symbol=BTCUSDT&side=BUY")
    assert len(signature) == 64
    assert signature == signature.lower()


def test_stop_entry_is_refused_without_sending():
    adapter = MexcAdapter({"mode": "live"})
    adapter.account = lambda: {"marginFree": 1_000.0, "tradeAllowed": True}  # type: ignore[assignment]
    adapter.quote = lambda symbol: {  # type: ignore[assignment]
        "symbol": symbol, "bid": 100.0, "ask": 101.0, "last": 100.0, "point": 0.01,
    }
    adapter.symbol_info = lambda symbol: {  # type: ignore[assignment]
        "symbol": symbol, "volumeStep": 0.0, "volumeMin": 0.0, "volumeMax": 0.0,
        "digits": 8, "tradeMode": "full",
    }
    adapter.positions = lambda: []  # type: ignore[assignment]
    intent = OrderIntent(
        connection_id="c1", symbol="BTCUSDT", side="buy",
        order_type="stop", volume=1.0, price=99.0, magic=7,
    )
    preview = adapter.order_preview(intent)
    assert preview["ok"] is False
    assert preview["retcodeName"] == "STOP_UNSUPPORTED"
    assert any("MEXC spot" in reason for reason in preview["reasons"])
