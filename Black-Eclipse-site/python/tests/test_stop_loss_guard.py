"""Tests for the tighten-only stop-loss guard on open positions & working orders."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from harness.mcp.approvals import ApprovalStore
from harness.persistence import AgentMemoryStore
from harness.trade.adapter import TradingAdapter
from harness.trade.bootstrap import set_service
from harness.trade.model import BrokerKind, TradeRefused
from harness.trade.positions import classify_stop_change
from harness.trade.registry import register_kind
from harness.trade.service import BrokerService
from harness.trade.tools import position_modify


class _GuardAdapter(TradingAdapter):
    ENVIRONMENT_DISCRIMINATOR = "test-stop-guard"
    kind = "fake-stop-guard"
    POSITIONS: list[dict] = []
    ORDERS: list[dict] = []
    MODIFIED: list[tuple] = []
    ORDER_MODIFIED: list[tuple] = []

    @classmethod
    def availability(cls):
        return True, None

    def probe(self):
        return {"available": True, "connected": True, "account": self.account()}

    def account(self):
        return {"login": 42, "mode": "demo", "currency": "USD", "balance": 10_000.0, "equity": 10_000.0}

    def positions(self):
        return list(type(self).POSITIONS)

    def orders(self):
        return list(type(self).ORDERS)

    def quote(self, symbol):
        return {"symbol": symbol, "bid": 1.1, "ask": 1.1002}

    def order_preview(self, intent):
        return {"ok": True}

    def submit_order(self, intent):
        return {"ok": True}

    def cancel_order(self, ticket):
        return {"ok": True, "ticket": ticket}

    def cancel_all(self, *, magic=None):
        return {"ok": True, "cancelled": 0}

    def modify_position(self, ticket, stop_loss=None, take_profit=None):
        type(self).MODIFIED.append((ticket, stop_loss, take_profit))
        return {
            "ok": True, "ticket": ticket, "symbol": "EURUSD",
            "stopLoss": stop_loss or 0, "takeProfit": take_profit or 0,
            "retcode": 10009, "retcodeName": "DONE", "reasons": [], "verified": True,
        }

    def modify_order(self, ticket, price=None, stop_loss=None, take_profit=None):
        type(self).ORDER_MODIFIED.append((ticket, price, stop_loss, take_profit))
        return {
            "ok": True, "ticket": ticket, "price": price or 1.1,
            "stopLoss": stop_loss or 0, "takeProfit": take_profit or 0,
            "retcode": 10009, "retcodeName": "DONE", "reasons": [], "verified": True,
        }


def _make_service(tmp_path: Path) -> tuple[BrokerService, str, ApprovalStore]:
    register_kind(
        BrokerKind(
            id="fake-stop-guard", label="Fake Stop Guard", auth="attach",
            modes=("demo",), execution=True, execution_modes=("demo",),
        ),
        _GuardAdapter,
        replace=True,
    )
    mem = AgentMemoryStore(str(tmp_path / "mem.db"))
    approvals = ApprovalStore(mem)
    svc = BrokerService(mem, approvals=approvals)
    conn = svc.create_connection(kind="fake-stop-guard", label="Demo", mode="demo", config={})
    return svc, conn["id"], approvals


def test_classify_stop_change_covers_long_short_remove_add_and_unknown():
    # LONG
    assert classify_stop_change("buy", 1.09, 1.095)["riskIncreasing"] is False
    assert classify_stop_change("buy", 1.09, 1.095)["classification"] == "tightened"
    widened_long = classify_stop_change("buy", 1.09, 1.08)
    assert widened_long["riskIncreasing"] is True
    assert widened_long["code"] == "STOP_WIDEN_REQUIRES_APPROVAL"
    # SHORT
    assert classify_stop_change("sell", 1.11, 1.105)["riskIncreasing"] is False
    assert classify_stop_change("sell", 1.11, 1.105)["classification"] == "tightened"
    widened_short = classify_stop_change("sell", 1.11, 1.12)
    assert widened_short["riskIncreasing"] is True
    assert widened_short["code"] == "STOP_WIDEN_REQUIRES_APPROVAL"
    # Remove stop (0 or negative)
    removed = classify_stop_change("buy", 1.09, 0.0)
    assert removed["riskIncreasing"] is True
    assert removed["code"] == "STOP_REMOVAL_REQUIRES_APPROVAL"
    # Add stop to unprotected position
    added = classify_stop_change("buy", None, 1.09)
    assert added["riskIncreasing"] is False
    assert added["classification"] == "added"
    assert classify_stop_change("sell", 0.0, 1.11)["riskIncreasing"] is False
    # TP-only (new_stop=None) & unchanged
    assert classify_stop_change("buy", 1.09, None)["riskIncreasing"] is False
    assert classify_stop_change("buy", 1.09, 1.09)["riskIncreasing"] is False
    # Unknown side fails closed
    unknown = classify_stop_change("", 1.09, 1.095)
    assert unknown["riskIncreasing"] is True
    assert unknown["code"] == "STOP_GUARD_UNVERIFIED"


def test_modify_position_blocks_widen_and_removal_without_approval(tmp_path: Path):
    _GuardAdapter.MODIFIED = []
    _GuardAdapter.POSITIONS = [
        {"ticket": 101, "symbol": "EURUSD", "side": "buy", "stopLoss": 1.09},
        {"ticket": 102, "symbol": "EURUSD", "side": "sell", "stopLoss": 1.11},
    ]
    svc, conn_id, _ = _make_service(tmp_path)
    try:
        # Tightening long & short succeeds without approval
        assert svc.modify_position(conn_id, 101, stop_loss=1.095)["modified"] is True
        assert svc.modify_position(conn_id, 102, stop_loss=1.105)["modified"] is True
        # TP-only succeeds without approval
        assert svc.modify_position(conn_id, 101, take_profit=1.15)["modified"] is True

        # Widening long is refused
        with pytest.raises(TradeRefused) as err:
            svc.modify_position(conn_id, 101, stop_loss=1.08)
        assert err.value.code == "STOP_WIDEN_REQUIRES_APPROVAL"
        assert err.value.status_code == 403

        # Widening short is refused
        with pytest.raises(TradeRefused) as err:
            svc.modify_position(conn_id, 102, stop_loss=1.12)
        assert err.value.code == "STOP_WIDEN_REQUIRES_APPROVAL"

        # Removing stop (0) is refused
        with pytest.raises(TradeRefused) as err:
            svc.modify_position(conn_id, 101, stop_loss=0.0)
        assert err.value.code == "STOP_REMOVAL_REQUIRES_APPROVAL"

        # Missing ticket fails closed
        with pytest.raises(TradeRefused) as err:
            svc.modify_position(conn_id, 999, stop_loss=1.09)
        assert err.value.code == "POSITION_NOT_FOUND"

        # Explicit operator confirmation flag allows widening
        assert svc.modify_position(conn_id, 101, stop_loss=1.08, allow_risk_increase=True)["modified"] is True
    finally:
        _GuardAdapter.POSITIONS = []


def test_position_modify_tool_requests_and_consumes_single_use_approval(tmp_path: Path):
    _GuardAdapter.MODIFIED = []
    _GuardAdapter.POSITIONS = [
        {"ticket": 201, "symbol": "EURUSD", "side": "buy", "stopLoss": 1.09},
    ]
    svc, conn_id, approvals = _make_service(tmp_path)
    set_service(svc)
    ctx = SimpleNamespace(
        trade_service=svc, approvals=approvals,
        run_id="run_bot_1", conversation_id="bot-strat-1",
    )
    try:
        # 1. Bot tries to widen -> refused & creates pending approval
        text, data = asyncio.run(position_modify(
            {"connectionId": conn_id, "ticket": 201, "stopLoss": 1.08}, ctx,
        ))
        assert data["status"] == "APPROVAL_REQUIRED"
        approval_id = data["approval"]["id"]
        assert approval_id
        assert "approvalId=" in text
        assert _GuardAdapter.MODIFIED == []

        # 2. Passing unapproved approvalId is still refused
        _, data_unapproved = asyncio.run(position_modify(
            {"connectionId": conn_id, "ticket": 201, "stopLoss": 1.08, "approvalId": approval_id}, ctx,
        ))
        assert data_unapproved["status"] == "REFUSED"
        assert data_unapproved["error"]["code"] == "APPROVAL_NOT_APPROVED"

        # 3. Operator approves, but bot tries a DIFFERENT stop level -> mismatch
        approvals.decide(approval_id, approve=True, decided_by="operator")
        _, data_mismatch = asyncio.run(position_modify(
            {"connectionId": conn_id, "ticket": 201, "stopLoss": 1.07, "approvalId": approval_id}, ctx,
        ))
        assert data_mismatch["status"] == "REFUSED"
        assert data_mismatch["error"]["code"] == "APPROVAL_ORDER_MISMATCH"

        # 4. Exact approved stop level succeeds and consumes the approval
        _, data_ok = asyncio.run(position_modify(
            {"connectionId": conn_id, "ticket": 201, "stopLoss": 1.08, "approvalId": approval_id}, ctx,
        ))
        assert data_ok["modified"] is True
        assert _GuardAdapter.MODIFIED == [(201, 1.08, None)]

        # 5. Replaying the same approvalId a second time is refused
        _, data_replay = asyncio.run(position_modify(
            {"connectionId": conn_id, "ticket": 201, "stopLoss": 1.08, "approvalId": approval_id}, ctx,
        ))
        assert data_replay["status"] == "REFUSED"
        assert data_replay["error"]["code"] in ("APPROVAL_USED", "APPROVAL_NOT_APPROVED")
    finally:
        set_service(None)
        _GuardAdapter.POSITIONS = []


def test_modify_order_blocks_widening_stop_without_confirmation(tmp_path: Path):
    _GuardAdapter.ORDER_MODIFIED = []
    _GuardAdapter.ORDERS = [
        {"ticket": 301, "symbol": "EURUSD", "side": "buy", "stopLoss": 1.09},
    ]
    svc, conn_id, _ = _make_service(tmp_path)
    try:
        # Tightening works
        assert svc.modify_order(conn_id, 301, stop_loss=1.095)["modified"] is True
        # Widening is refused
        with pytest.raises(TradeRefused) as err:
            svc.modify_order(conn_id, 301, stop_loss=1.08)
        assert err.value.code == "STOP_WIDEN_REQUIRES_APPROVAL"
        # Removing is refused
        with pytest.raises(TradeRefused) as err:
            svc.modify_order(conn_id, 301, stop_loss=0.0)
        assert err.value.code == "STOP_REMOVAL_REQUIRES_APPROVAL"
        # Explicit confirmation succeeds
        assert svc.modify_order(conn_id, 301, stop_loss=1.08, allow_risk_increase=True)["modified"] is True
    finally:
        _GuardAdapter.ORDERS = []
