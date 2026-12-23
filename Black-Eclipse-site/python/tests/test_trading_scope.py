"""Regression: trading execution scope, order_preview card, and mandate vs scope.

A chat run's execution scope is derived from its resolved tool allowlist.
The default Eclipse Agent is order-capable (manual order_preview raises the
approval card); a close-only run gets a named scope refusal that says which gate
and how the operator changes it; a demo run with no mandate gets the mandate
error, not a scope error.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from harness.agents import ECLIPSE_AGENT
from harness.trade.bootstrap import set_service
from harness.trade.readiness import demo_trade_readiness
from harness.trade.tools import order_preview, order_submit, register_broker_tools
from harness.trading_intent import (
    SCOPE_CLOSE_ONLY,
    SCOPE_ORDER_CAPABLE,
    TRADING_SCOPE_CLOSE_ONLY_CODE,
    execution_scope_context,
    trading_execution_scope,
    trading_intent_block,
    trading_scope_refusal,
)
from harness.tools import ToolContext, ToolRegistry


class _FakeConn:
    def __init__(self, id):
        self.id = id


class _FakeBrokerService:
    def __init__(self, *, status="connected", reason="", account=None, mandates=None):
        self.status = status
        self.reason = reason
        self.account = account
        self.mandates = list(mandates or [])
        self.preview_calls = []
        self.connections = SimpleNamespace(list=lambda: [_FakeConn("brk_demo")])

    def list_connections(self):
        return [{
            "id": "brk_demo",
            "kind": "mt5",
            "label": "MT5 demo",
            "mode": "demo",
            "status": self.status,
            "statusReason": self.reason,
            "account": self.account,
        }]

    def get_connection(self, connection_id):
        return self.list_connections()[0]

    def test_connection(self, connection_id):
        return {"available": self.status == "connected"}

    def list_mandates(self, connection_id=None, *, active_only=False):
        return list(self.mandates)

    def preview_order(self, connection_id, intent, *, run_id="", automation_id=""):
        self.preview_calls.append((connection_id, intent, run_id))
        return {
            "allowed": True,
            "approval": {
                "id": "appr_test123",
                "status": "pending",
                "actionSummary": "BUY 0.01 XAUUSD at market",
            },
        }


def _ctx(allowed):
    return ToolContext(run_id="run_scope_test", allowed=allowed, log=lambda *_: None)


def test_default_eclipse_agent_is_order_capable():
    allowed = set(ECLIPSE_AGENT.tools or ())
    assert "order_preview" in allowed
    assert trading_execution_scope(allowed) == SCOPE_ORDER_CAPABLE
    assert execution_scope_context(allowed) == ""


def test_place_then_close_turn_still_raises_the_order_preview_card():
    """A combined entry+close request must not become a close-only directive."""
    block = trading_intent_block("Place a trade on XAUUSD, then close it")
    assert block.startswith("# Trading request")
    assert "order_preview" in block
    assert "close-only" in block.lower()
    assert not block.startswith("# Close request")


def test_order_capable_run_gets_an_approval_card():
    service = _FakeBrokerService()
    allowed = {"order_preview", "position_close", "broker_quote"}
    ctx = _ctx(allowed)
    set_service(service)
    try:
        text, data = asyncio.run(order_preview(
            {"intent": {"symbol": "XAUUSD", "side": "buy", "type": "market", "volume": 0.01}},
            ctx,
        ))
    finally:
        set_service(None)
    assert "appr_test123" in text
    assert "approval card" in text.lower()
    assert service.preview_calls and service.preview_calls[0][1]["symbol"] == "XAUUSD"


def test_close_only_run_refusal_names_gate_setting_and_remediation():
    allowed = {"broker_quote", "position_close", "position_modify"}
    assert trading_execution_scope(allowed) == SCOPE_CLOSE_ONLY
    assert "close-only" in execution_scope_context(allowed).lower()

    registry = ToolRegistry()
    register_broker_tools(registry)
    ctx = _ctx(allowed)
    result = asyncio.run(registry.execute(
        "order_preview", "call_1",
        {"intent": {"symbol": "XAUUSD", "side": "buy", "type": "market", "volume": 0.01}},
        ctx, allowed=allowed,
    ))
    assert result.ok is False
    assert result.error.code == TRADING_SCOPE_CLOSE_ONLY_CODE
    text = result.text.lower()
    assert "close-only" in text
    assert "execution scope" in text
    assert "allowedtools" in text and "settings" in text
    assert "order_preview" in text and "approval card" in text
    assert "not by the broker" in text
    assert result.data["gate"] == "execution_scope"

    # The handler itself also refuses (defence in depth).
    direct_text, direct_data = asyncio.run(order_preview(
        {"intent": {"symbol": "XAUUSD", "side": "buy", "type": "market", "volume": 0.01}},
        ctx,
    ))
    assert TRADING_SCOPE_CLOSE_ONLY_CODE in direct_text
    assert direct_data["gate"] == "execution_scope"
    # And the shared refusal helper is None for every other scope.
    assert trading_scope_refusal("order_preview", {"order_preview", "position_close"}) is None


def test_demo_account_without_mandate_returns_mandate_error_not_scope_error():
    service = _FakeBrokerService()
    allowed = {"order_preview", "order_submit", "broker_quote", "position_close"}
    ctx = _ctx(allowed)
    set_service(service)
    try:
        text, data = asyncio.run(order_submit(
            {"intent": {"symbol": "XAUUSD", "side": "buy", "type": "market", "volume": 0.01}},
            ctx,
        ))
    finally:
        set_service(None)
    assert data["status"] == "MANDATE_REQUIRED"
    assert "MANDATE_REQUIRED" in text
    assert "XAUUSD" in text
    assert TRADING_SCOPE_CLOSE_ONLY_CODE not in text
    assert "close-only" not in text.lower()
    assert "Autopilot mandates" in text


def test_readiness_checks_are_ordered_and_plain_language():
    service = _FakeBrokerService(
        status="unavailable",
        reason="the MetaTrader 5 terminal is not running",
    )
    report = demo_trade_readiness(
        service,
        symbol="XAUUSD",
        allowed={"order_preview", "order_submit", "position_close"},
    )
    assert [item["id"] for item in report["checks"]] == [
        "terminal_running", "connection_reachable", "execution_scope", "demo_mandate",
    ]
    assert report["ready"] is False
    terminal = report["checks"][0]
    assert terminal["ok"] is False
    assert "not running" in terminal["plain"].lower()
    assert "MetaTrader 5" in terminal["fix"]
    assert report["checks"][2]["ok"] is True
    assert report["checks"][3]["ok"] is False
    assert "demo mandate" in report["checks"][3]["plain"].lower()


def test_readiness_names_close_only_scope_separately_from_mandate():
    service = _FakeBrokerService(account={"login": 114826727, "company": "MetaQuotes-Demo", "mode": "demo"})
    report = demo_trade_readiness(
        service,
        symbol="XAUUSD",
        allowed={"position_close", "position_modify", "broker_quote"},
    )
    scope_check = next(item for item in report["checks"] if item["id"] == "execution_scope")
    mandate_check = next(item for item in report["checks"] if item["id"] == "demo_mandate")
    assert scope_check["ok"] is False
    assert "close-only" in scope_check["plain"].lower()
    assert "order_preview" in scope_check["fix"]
    assert mandate_check["ok"] is False
    assert "no active demo mandate" in mandate_check["plain"].lower()


def test_readiness_ready_when_all_four_prerequisites_hold():
    service = _FakeBrokerService(
        account={"login": 114826727, "company": "MetaQuotes-Demo", "mode": "demo"},
        mandates=[{
            "id": "mnd_demo1",
            "mode": "demo",
            "symbols": ["XAUUSD"],
            "remainingOrders": 2,
            "maxOrders": 2,
        }],
    )
    report = demo_trade_readiness(
        service,
        symbol="XAUUSD",
        allowed={"order_preview", "order_submit", "position_close"},
    )
    assert report["ready"] is True
    assert all(item["ok"] for item in report["checks"])
