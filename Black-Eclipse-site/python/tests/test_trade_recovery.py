"""A trade turn that answered without a tool call is sent back to the tools.

The observed failure: a run with the full trade surface bound replied "I can't,
`broker_quote` is not bound" after ZERO tool calls. The generic answer recovery
did not fire because no tool had run. This pins the trade-specific recovery and
its place in `maybe_recover`.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from langchain_core.messages import AIMessage

from harness.answer_guard import MAX_ANSWER_RECOVERIES
from harness.final_answer import finish_turn, maybe_recover


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    async def emit(self, name: str, data: dict) -> None:
        self.events.append((name, data))


def _request(query: str) -> SimpleNamespace:
    return SimpleNamespace(runId="run_trade_recovery", input=SimpleNamespace(query=query))


def test_maybe_recover_sends_a_toolless_trade_turn_back_to_broker_quote():
    emitter = _Emitter()
    allowed = {
        "broker_quote", "broker_bars", "order_preview", "order_submit",
        "position_close", "position_modify",
    }
    result = asyncio.run(maybe_recover(
        request=_request("Analyze XAU and place a trade"),
        emitter=emitter,
        state={},
        final_text=(
            "I can't place it: the three tools this run actually binds are "
            "order_submit, position_close and position_modify."
        ),
        allowed=allowed,
        step=1,
        max_steps=24,
    ))
    assert result is not None
    instruction, attempts = result
    assert attempts == 1
    assert "broker_quote" in instruction
    assert "order_preview" in instruction
    assert "[not evidence]" not in instruction
    assert any(name == "answer.recovery_started" for name, _ in emitter.events)


def test_maybe_recover_leaves_a_trade_turn_alone_once_a_tool_has_run():
    result = asyncio.run(maybe_recover(
        request=_request("Analyze XAU and place a trade"),
        emitter=_Emitter(),
        state={"tools_used": ["broker_quote"]},
        final_text="The quote returned 4071.91; the preview was refused.",
        allowed={"broker_quote", "broker_bars", "order_preview"},
        step=2,
        max_steps=24,
    ))
    assert result is None


def test_finish_turn_reports_a_toolless_trade_turn_as_a_named_failure():
    emitter = _Emitter()
    completed_steps: list[tuple] = []

    async def emit_step(step, **kwargs):
        completed_steps.append((step, kwargs))

    async def checkpoint(*_args, **_kwargs):
        return None

    result = asyncio.run(finish_turn(
        request=_request("Place a trade"),
        emitter=emitter,
        state={
            "answer_recoveries": MAX_ANSWER_RECOVERIES,
            "tools_used": [], "tool_calls": 0, "tool_errors": 0, "messages": [],
        },
        response=AIMessage(content="I can't place it."),
        step=3,
        final_text="I can't place it.",
        usage_state={"prompt_tokens": 10, "completion_tokens": 5},
        plan=None,
        checks=None,
        max_steps=24,
        max_tool_calls=100,
        token_budget=None,
        budget_spent=False,
        token_budget_spent=False,
        finalizing=False,
        allowed={
            "broker_quote", "broker_bars", "order_preview", "order_submit",
        },
        plan_step_id=None,
        emit_step_completed=emit_step,
        write_checkpoint=checkpoint,
    ))
    assert result["error"]["code"] == "TRADE_NOT_ATTEMPTED"
    assert "broker_quote" in result["error"]["message"]
    assert any(name == "run.failed" for name, _ in emitter.events)
    assert completed_steps and completed_steps[0][1]["status"] == "failed"


def test_maybe_recover_does_not_invent_a_tool_that_is_not_bound():
    result = asyncio.run(maybe_recover(
        request=_request("Analyze XAU and place a trade"),
        emitter=_Emitter(),
        state={},
        final_text="I can't place it.",
        allowed={"get_quote", "get_historical_prices"},
        step=1,
        max_steps=24,
    ))
    assert result is None
