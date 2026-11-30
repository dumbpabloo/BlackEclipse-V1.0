"""W20: paper-first Webull/moomoo adapters (preview, fills, kill switch)."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-paper-"), "agent-memory.db"),
)

import pytest  # noqa: E402

from harness.trade.model import OrderIntent  # noqa: E402
from harness.trade.registry import get_kind, list_kinds, make_adapter  # noqa: E402


@pytest.fixture(autouse=True)
def _paper_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("HARNESS_PAPER_DIR", str(tmp_path / "paper"))
    yield


def _adapter(kind="webull", **config):
    return make_adapter(kind, {"accountId": "acct1", "prices": {"AAPL": 200.0}, **config})


def _intent(**overrides):
    base = dict(
        connection_id="conn1", symbol="AAPL", side="buy", order_type="market",
        volume=2.0, magic=7,
    )
    base.update(overrides)
    return OrderIntent(**base)


def test_both_kinds_are_declared_paper_only_with_execution():
    kinds = {kind["id"]: kind for kind in list_kinds()}
    for broker in ("webull", "moomoo"):
        kind = kinds[broker]
        assert kind["modes"] == ["demo"]
        assert kind["execution"] is True
        assert kind["executionModes"] == ["demo"]
        assert "paper" in kind["notes"].lower()
    assert get_kind("webull").label.startswith("Webull")


def test_preview_is_side_effect_free_and_paper_labelled():
    adapter = _adapter()
    preview = adapter.order_preview(_intent())
    assert preview["ok"] is True
    assert preview["paper"] is True
    assert preview["venue"] == "webull"
    assert preview["price"] == 200.0
    assert preview["margin"] == 400.0
    assert adapter.positions() == []
    assert adapter.account()["mode"] == "demo"


def test_market_order_fills_and_persists_across_instances():
    adapter = _adapter()
    result = adapter.submit_order(_intent(volume=2.0))
    assert result["ok"] is True and result["status"] == "FILLED"
    assert result["ticket"].startswith("fill_")
    account = adapter.account()
    assert account["paper"] is True and account["balance"] == 99600.0
    positions = adapter.positions()
    assert positions[0]["symbol"] == "AAPL" and positions[0]["volume"] == 2.0

    reopened = _adapter()
    assert reopened.positions()[0]["volume"] == 2.0
    assert reopened.account()["equity"] == 100000.0  # bought at the same mark: no P&L yet
    assert len(reopened.deals_since(0)) == 1


def test_a_resting_limit_can_be_cancelled_and_kill_switch_is_magic_scoped():
    adapter = _adapter()
    mine = adapter.submit_order(_intent(order_type="limit", price=150.0, magic=7))
    other = adapter.submit_order(_intent(order_type="limit", price=140.0, magic=8))
    assert mine["status"] == "placed" and other["status"] == "placed"
    assert len(adapter.orders()) == 2

    killed = adapter.cancel_all(7)
    assert killed["cancelled"] == 1
    assert [order["ticket"] for order in adapter.orders()] == [other["ticket"]]

    cancelled = adapter.cancel_order(other["ticket"])
    assert cancelled["ok"] is True
    assert adapter.orders() == []
    missing = adapter.cancel_order("paper_missing")
    assert missing["retcodeName"] == "ORDER_NOT_FOUND"


def test_close_position_flattens_the_paper_book():
    adapter = _adapter()
    adapter.submit_order(_intent(volume=3.0))
    closed = adapter.close_position("AAPL")
    assert closed["ok"] is True and closed["volume"] == 3.0
    assert adapter.positions() == []
    assert adapter.account()["equity"] == 100000.0
    again = adapter.close_position("AAPL")
    assert again["ok"] is False and again["retcodeName"] == "POSITION_NOT_FOUND"


def test_order_status_reports_a_fill_or_a_missing_ticket():
    adapter = _adapter()
    result = adapter.submit_order(_intent())
    found = adapter.order_status(result["ticket"])
    assert found["found"] is True and found["status"] == "filled"
    assert adapter.order_status("nope") == {"found": False}


def test_the_paper_book_is_a_real_file(tmp_path):
    _adapter().submit_order(_intent(volume=1.0))
    book = Path(os.environ["HARNESS_PAPER_DIR"]) / "webull-acct1.json"
    assert book.is_file()
    text = book.read_text(encoding="utf-8")
    assert "AAPL" in text and "fills" in text
