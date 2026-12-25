"""Tests for Phase 2 deliverable-aware recovery, JSON object coercion, and bestAvailable."""

from __future__ import annotations

import json
import pytest

from harness.answer_guard import (
    MAX_ANSWER_RECOVERIES,
    build_deliverable_instruction,
    deliverable_recovery_reason,
)
from harness.tools import ToolDefinition, ToolRegistry


def test_strategy_give_up_recovers_to_unrestricted_tools() -> None:
    reason = deliverable_recovery_reason(
        query="find me a profitable trading strategy to trade BTCUSD",
        answer="No — I did not find a BTCUSD strategy that is profitable (+14.4% IS, -7.7% OOS).",
        tools_used=["scan_market_structure", "synthesize_method_strategy", "run_backtest"],
        available={
            "scan_market_structure", "synthesize_method_strategy", "run_backtest",
            "run_quant_research_session", "save_python_strategy", "create_strategy",
            "diagnose_experiment",
        },
        recoveries=0,
        step=5,
        max_steps=16,
    )
    assert reason == "deliverable_give_up_strategy"
    inst = build_deliverable_instruction(
        query="find me a profitable trading strategy to trade BTCUSD",
        tools_used=["scan_market_structure", "synthesize_method_strategy", "run_backtest"],
        available={
            "run_quant_research_session", "save_python_strategy", "create_strategy",
            "diagnose_experiment",
        },
    )
    assert inst is not None
    assert "run_quant_research_session" in inst
    assert "save_python_strategy" in inst


def test_bot_request_without_bot_create_recovers_even_without_give_up() -> None:
    reason = deliverable_recovery_reason(
        query="find me a strategy for SPY and automate it using bots",
        answer="Here is the SPY strategy summary: Sharpe 0.42 over 40 trades.",
        tools_used=["create_strategy", "run_backtest", "run_quant_research_session"],
        available={"create_strategy", "run_backtest", "run_quant_research_session", "bot_create"},
        recoveries=0,
        step=6,
        max_steps=16,
    )
    assert reason == "deliverable_missing_bot"
    inst = build_deliverable_instruction(
        query="find me a strategy for SPY and automate it using bots",
        tools_used=["create_strategy", "run_backtest", "run_quant_research_session"],
        available={"create_strategy", "run_backtest", "run_quant_research_session", "bot_create"},
    )
    assert inst is not None
    assert "bot_create" in inst
    assert "paused/paper/monitor" in inst


def test_bot_request_stops_cleanly_once_bot_create_ran() -> None:
    reason = deliverable_recovery_reason(
        query="create a strategy and automate it using bots",
        answer="No live mandate is active, so the bot was created in paused mode.",
        tools_used=["create_strategy", "run_quant_research_session", "bot_create"],
        available={"create_strategy", "run_quant_research_session", "bot_create"},
        recoveries=0,
        step=6,
        max_steps=16,
    )
    assert reason is None


def test_respects_max_recoveries_and_source_restrictions_and_policy_refusals() -> None:
    avail = {"run_quant_research_session", "save_python_strategy", "bot_create"}
    # Exhausted recovery bound
    assert deliverable_recovery_reason(
        query="find me a strategy",
        answer="No — I did not find one.",
        tools_used=[],
        available=avail,
        recoveries=MAX_ANSWER_RECOVERIES,
        step=2,
        max_steps=16,
    ) is None
    # Explicit user source restriction
    assert deliverable_recovery_reason(
        query="find me a strategy using only from the attachment",
        answer="No — I could not find a strategy.",
        tools_used=[],
        available=avail,
        recoveries=0,
        step=2,
        max_steps=16,
    ) is None
    # Advice/policy refusal must never be routed around
    assert deliverable_recovery_reason(
        query="find me a strategy",
        answer="I cannot give personalised investment advice.",
        tools_used=[],
        available=avail,
        recoveries=0,
        step=2,
        max_steps=16,
    ) is None


@pytest.mark.asyncio
async def test_tool_registry_coerces_json_string_for_object_field() -> None:
    captured = {}

    async def _handler(args, ctx):
        captured.update(args)
        return "ok", {"ok": True}

    reg = ToolRegistry()
    reg.register(ToolDefinition(
        name="dummy_obj_tool",
        description="test",
        input_schema={
            "type": "object",
            "properties": {"strategy": {"type": "object"}},
            "required": ["strategy"],
        },
        handler=_handler,
        permission="read",
        risk="low",
    ))

    payload = {"id": "btc_v1", "name": "BTC V1"}
    res = await reg.execute("dummy_obj_tool", "call_1", {"strategy": json.dumps(payload)}, None)
    assert res.ok is True
    assert captured["strategy"] == payload
