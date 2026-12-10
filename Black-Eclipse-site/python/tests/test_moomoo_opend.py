"""moomoo OpenD live adapter: wiring against a fake `futu` SDK.

The real SDK needs the OpenD daemon and a logged-in account, so these tests
inject a fake `futu` module and prove the adapter maps OpenD rows to Eclipse's
contract, applies the demo/real gate, refuses attached stops, and scopes the
kill switch to Eclipse-owned remarks. They are NOT a live connectivity test.
"""

from __future__ import annotations

import sys
import types

import pytest

from harness.trade.adapter import AdapterUnavailable
from harness.trade.model import OrderIntent
from harness.trade.registry import get_kind, list_kinds, make_adapter

_ORDERS = [
    {
        "order_id": "o1", "code": "US.AAPL", "order_type": "NORMAL",
        "order_status": "SUBMITTED", "qty": 10.0, "price": 150.0,
        "dealt_qty": 0.0, "dealt_avg_price": 0.0,
        "remark": "eclipse-7-abc", "create_time": "2026-01-02 09:30:00",
    },
    {
        "order_id": "o2", "code": "US.MSFT", "order_type": "NORMAL",
        "order_status": "SUBMITTED", "qty": 5.0, "price": 400.0,
        "dealt_qty": 0.0, "dealt_avg_price": 0.0,
        "remark": "manual-order", "create_time": "2026-01-02 09:31:00",
    },
]

_POSITIONS = [{
    "code": "US.AAPL", "stock_name": "Apple", "qty": 10.0, "can_sell_qty": 10.0,
    "average_cost": 150.0, "cost_price": 150.0, "nominal_price": 160.0,
    "pl_val": 100.0, "position_side": "LONG", "position_id": 42, "currency": "USD",
}]

_ACCOUNT = [{
    "total_assets": 10_000.0, "cash": 5_000.0, "power": 9_000.0,
    "market_val": 5_000.0, "unrealized_pl": 100.0, "currency": "USD",
}]


class _FakeTradeCtx:
    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.cancelled: list[str] = []
        self.placed: list[dict] = []
        self.unlocked = False

    def accinfo_query(self, **kwargs):
        return 0, list(_ACCOUNT)

    def position_list_query(self, **kwargs):
        return 0, list(_POSITIONS)

    def order_list_query(self, **kwargs):
        return 0, [dict(row) for row in _ORDERS]

    def deal_list_query(self, **kwargs):
        return 0, [{
            "deal_id": "d1", "order_id": "o1", "code": "US.AAPL",
            "trd_side": "BUY", "qty": 10.0, "price": 150.0,
            "create_time": "2026-01-02 09:30:00",
        }]

    def place_order(self, **kwargs):
        self.placed.append(kwargs)
        return 0, [{
            "order_id": "new1", "code": kwargs["code"], "order_status": "SUBMITTED",
            "qty": kwargs["qty"], "dealt_qty": 0.0, "dealt_avg_price": 0.0,
            "remark": kwargs.get("remark"),
        }]

    def modify_order(self, **kwargs):
        if kwargs.get("modify_order_op") == _FakeFutu.ModifyOrderOp.CANCEL:
            self.cancelled.append(kwargs.get("order_id"))
        return 0, [{}]

    def unlock_trade(self, password):
        self.unlocked = True
        return 0, []

    def close(self):
        return None


class _FakeQuoteCtx:
    def __init__(self, **kwargs):
        self.kwargs = kwargs

    def get_market_snapshot(self, codes):
        return 0, [{
            "code": codes[0], "last_price": 160.0,
            "bid_price": 159.5, "ask_price": 160.5,
        }]

    def close(self):
        return None


class _FakeFutu(types.ModuleType):
    RET_OK = 0
    TrdMarket = types.SimpleNamespace(US=1, HK=2, CN=3, SG=4, JP=5, AU=6, CA=7)
    SecurityFirm = types.SimpleNamespace(
        FUTUINC=1, FUTUSECURITIES=2, MOOMOO=3, FUTUSG=4, FUTUAU=5, FUTUCA=6,
        FUTUJP=7, MOOMOOJP=8,
    )
    TrdEnv = types.SimpleNamespace(REAL=0, SIMULATE=1)
    TrdSide = types.SimpleNamespace(BUY=1, SELL=2)
    OrderType = types.SimpleNamespace(MARKET=1, NORMAL=2, STOP=3)
    ModifyOrderOp = types.SimpleNamespace(CANCEL=1, NORMAL=2)
    TimeInForce = types.SimpleNamespace(DAY=1, GTC=2)

    def __init__(self):
        super().__init__("futu")
        self.OpenSecTradeContext = _FakeTradeCtx
        self.OpenQuoteContext = _FakeQuoteCtx


@pytest.fixture(autouse=True)
def _fake_sdk(monkeypatch):
    monkeypatch.setitem(sys.modules, "futu", _FakeFutu())


def _adapter(mode="demo", **config):
    return make_adapter("moomoo_live", {
        "host": "127.0.0.1", "port": 11111, "market": "US",
        "accountId": "123", "mode": mode, **config,
    })


def _intent(**overrides):
    base = dict(
        connection_id="conn1", symbol="US.AAPL", side="buy",
        order_type="market", volume=10.0, magic=7,
    )
    base.update(overrides)
    return OrderIntent(**base)


def test_kind_is_registered_live_with_execution():
    kind = get_kind("moomoo_live")
    assert "moomoo" in kind.label.lower()
    assert kind.modes == ("demo", "live")
    assert kind.execution_modes == ("demo", "live")
    assert "opend" in kind.notes.lower()
    # The paper kind remains separate and demo-only.
    assert get_kind("moomoo").modes == ("demo",)


def test_availability_is_true_when_the_sdk_imports():
    adapter = _adapter()
    assert adapter.availability() == (True, None)


def test_availability_is_false_without_the_sdk(monkeypatch):
    monkeypatch.setitem(sys.modules, "futu", None)
    from harness.trade.adapters.moomoo_opend import MoomooLiveAdapter
    available, reason = MoomooLiveAdapter.availability()
    assert available is False
    assert "futu" in (reason or "").lower()


def test_account_reports_the_connection_mode_and_funds():
    demo = _adapter("demo").account()
    assert demo["mode"] == "demo"
    assert demo["equity"] == 10_000.0
    assert demo["balance"] == 5_000.0
    assert demo["currency"] == "USD"
    assert _adapter("live").account()["mode"] == "real"


def test_positions_and_quote_map_to_the_contract():
    adapter = _adapter()
    positions = adapter.positions()
    assert positions[0]["symbol"] == "US.AAPL"
    assert positions[0]["type"] == "buy"
    assert positions[0]["volume"] == 10.0
    assert positions[0]["priceOpen"] == 150.0
    assert positions[0]["priceCurrent"] == 160.0

    quote = adapter.quote("US.AAPL")
    assert quote["bid"] == 159.5 and quote["ask"] == 160.5
    assert quote["last"] == 160.0


def test_preview_refuses_an_attached_stop():
    preview = _adapter().order_preview(_intent(stop_loss=140.0))
    assert preview["ok"] is False
    assert preview["retcodeName"] == "STOP_UNSUPPORTED"
    assert any("separate stop order" in reason for reason in preview["reasons"])


def test_market_order_places_once_and_tags_ownership():
    adapter = _adapter()
    result = adapter.submit_order(_intent())
    assert result["ok"] is True
    assert result["ticket"] == "new1"
    assert result["clientOrderId"].startswith("eclipse-7-")


def test_kill_switch_only_cancels_eclipse_owned_orders():
    adapter = _adapter()
    killed = adapter.cancel_all(7)
    assert killed["cancelled"] == 1
    assert killed["failed"] == 0
    # o2's remark is not Eclipse-owned, so it is never touched.
    assert "o2" not in [row["ticket"] for row in killed["results"]]


def test_close_position_sends_the_opposite_market_side():
    adapter = _adapter()
    closed = adapter.close_position("US.AAPL")
    assert closed["ok"] is True
    assert closed["side"] == "sell"
    assert closed["requestedVolume"] == 10.0


def test_base_url_supplies_the_opend_endpoint_when_host_port_are_blank():
    adapter = make_adapter(
        "moomoo_live", {"baseUrl": "http://127.0.0.1:12345", "mode": "demo"}
    )
    assert adapter._host() == "127.0.0.1"
    assert adapter._port() == 12345


def test_missing_sdk_raises_a_named_refusal(monkeypatch):
    monkeypatch.setitem(sys.modules, "futu", None)
    with pytest.raises(AdapterUnavailable) as caught:
        _adapter().account()
    assert caught.value.code == "MOOMOO_SDK_MISSING"
