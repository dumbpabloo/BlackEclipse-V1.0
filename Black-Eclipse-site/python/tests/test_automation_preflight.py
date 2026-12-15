"""Explicit runtime blockers in bot runs + room-reference validation."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from harness.automation.dispatcher import Dispatcher
from harness.automation.model import AutomationDefinition
from harness.automation.preflight import collect_bot_findings
from harness.automation.validation import validate_automation


class _Brokers:
    def __init__(self, *, connections, mandates):
        self._connections = connections
        self._mandates = mandates

    def list_connections(self):
        return list(self._connections)

    def list_mandates(self, connection_id=None, *, active_only=False):
        return list(self._mandates)


class _Service:
    def __init__(self, brokers):
        self.brokers = brokers
        self.tasks = None
        self.trade = None

    async def run(self, request):
        return SimpleNamespace(model_dump=lambda: {
            "status": "completed", "runId": "run_1", "output": "[[no-update]]",
            "totalTokens": 1,
        })


def _definition(*, action_type="run_agent", tier="l0", tags=("bot",), config=None):
    return AutomationDefinition(
        id="auto_test", name="Test bot", state="active", tags=list(tags),
        trigger={"type": "interval", "interval_seconds": 300, "timezone": "UTC"},
        action={"type": action_type, "objective": "check gold",
                "config": config or {}},
        execution_authority={"tier": tier, "maxMarginPerOrder": 0, "autoMode": False},
        created_at="2026-01-01T00:00:00Z", updated_at="2026-01-01T00:00:00Z",
    )


def test_collects_signal_tier_terminal_and_mandate_blockers():
    brokers = _Brokers(
        connections=[{
            "id": "brk_1", "label": "MT5 demo", "status": "unavailable",
            "statusReason": "the MetaTrader 5 terminal is not running",
        }],
        mandates=[],
    )
    findings = collect_bot_findings(
        SimpleNamespace(brokers=brokers), _definition(tags=("bot", "trading"))
    )
    codes = {f["code"] for f in findings}
    assert {"SIGNAL_ONLY_AGENT", "EXECUTION_TIER_L0",
            "NO_ACTIVE_MANDATE", "TERMINAL_NOT_RUNNING"} <= codes
    assert all(f["severity"] == "blocker" for f in findings)


def test_a_ready_strategy_bot_has_no_blockers():
    brokers = _Brokers(
        connections=[{"id": "brk_1", "label": "MT5 demo", "status": "connected"}],
        mandates=[{"id": "mnd_1"}],
    )
    findings = collect_bot_findings(
        SimpleNamespace(brokers=brokers),
        _definition(action_type="run_strategy", tier="l1",
                    config={"connectionId": "brk_1"}),
    )
    assert findings == []


@pytest.mark.asyncio
async def test_dispatcher_surfaces_findings_in_output_and_breaks_quiet():
    brokers = _Brokers(
        connections=[{"id": "brk_1", "label": "MT5 demo", "status": "unavailable",
                      "statusReason": "the MetaTrader 5 terminal is not running"}],
        mandates=[],
    )
    result = await Dispatcher(_Service(brokers))._run_agent(
        _definition(tags=("bot", "trading")), "run_1", "exec_1"
    )
    assert "Runtime preflight findings" in result.output
    assert "NO_ACTIVE_MANDATE" in result.output
    assert "EXECUTION_TIER_L0" in result.output
    assert "TERMINAL_NOT_RUNNING" in result.output
    assert result.detail["findings"]
    assert "quiet" not in result.detail


def test_room_reference_missing_warns_and_explicit_room_fails():
    class Store:
        def list_conversations(self):
            return [{"id": "conv_1", "name": "Existing-Room"}]

    text = _definition()
    text.action.objective = "Post one line to Eclipse-Gold-Room: NO_SETUP"
    issues = validate_automation(text, conversation_store=Store())
    room_issue = next(i for i in issues if i.code == "ROOM_NOT_FOUND")
    assert room_issue.severity == "warning"

    explicit = _definition(config={"roomId": "conv_missing"})
    explicit.action.objective = "do work"
    issues = validate_automation(explicit, conversation_store=Store())
    room_issue = next(i for i in issues if i.code == "ROOM_NOT_FOUND")
    assert room_issue.severity == "error"

    existing = _definition(config={"roomId": "conv_1"})
    existing.action.objective = "do work"
    assert "ROOM_NOT_FOUND" not in {
        i.code for i in validate_automation(existing, conversation_store=Store())
    }


def test_non_trading_bot_gets_no_trading_preflight_blockers():
    brokers = _Brokers(connections=[], mandates=[])
    findings = collect_bot_findings(SimpleNamespace(brokers=brokers), _definition())
    assert findings == []
