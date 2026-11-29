"""Answer-shape recovery: a generic preamble is rewritten once, then accepted."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from langchain_core.messages import HumanMessage

from harness.answer_shape import (
    MIN_ANSWER_CHARS,
    build_shape_instruction,
    needs_shape_fix,
    should_fix,
)
from harness.final_answer import finish_turn

_DIRECT = (
    "AAPL closed at 211.20 USD on 2026-11-27, up 1.2% on the prior close "
    "(split-adjusted; source: exchange, as of 2026-11-27). "
)


def test_a_generic_preamble_needs_a_fix():
    for opener in (
        "Great question. ",
        "That's a broad question. ",
        "Let me walk you through the main considerations. ",
        "To answer this, we need to look at several things. ",
        "There are several factors to consider here. ",
    ):
        text = (opener + _DIRECT) * 3
        assert needs_shape_fix(text), opener


def test_a_direct_answer_is_left_alone():
    assert not needs_shape_fix(_DIRECT * 3)
    assert not needs_shape_fix("It depends on the horizon. " + _DIRECT * 3)


def test_a_short_reply_is_never_rewritten():
    assert len("Great question. It rose.") < MIN_ANSWER_CHARS
    assert not needs_shape_fix("Great question. It rose.")


def test_the_fix_is_bounded_and_skipped_on_the_final_turn():
    text = "Great question. " + _DIRECT * 3
    assert should_fix(text=text, fixes=0, finalizing=False, step=1, max_steps=24)
    assert not should_fix(text=text, fixes=1, finalizing=False, step=1, max_steps=24)
    assert not should_fix(text=text, fixes=0, finalizing=True, step=1, max_steps=24)
    assert not should_fix(text=text, fixes=0, finalizing=False, step=24, max_steps=24)


def test_the_instruction_names_the_shape_and_grants_nothing():
    instruction = build_shape_instruction()
    assert "first sentence" in instruction
    assert "Do not call tools" in instruction
    assert "Answer the question directly" in instruction


def _finish(emitted, state, text):
    async def emit_step_completed(*_args, **_kwargs):
        return None

    async def write_checkpoint(*_args, **_kwargs):
        return None

    return asyncio.run(
        finish_turn(
            request=SimpleNamespace(input=SimpleNamespace(query="what is AAPL's P/E")),
            emitter=SimpleNamespace(emit=emitted),
            state=state,
            response=SimpleNamespace(content=text),
            step=1,
            final_text=text,
            usage_state={},
            plan=None,
            checks=None,
            max_steps=24,
            max_tool_calls=48,
            token_budget=None,
            budget_spent=False,
            token_budget_spent=False,
            finalizing=False,
            allowed=set(),
            plan_step_id=None,
            emit_step_completed=emit_step_completed,
            write_checkpoint=write_checkpoint,
        )
    )


def test_finish_turn_rewrites_a_preamble_once():
    events: list[tuple[str, dict]] = []

    async def emit(name, payload):
        events.append((name, payload))

    text = "Great question. " + _DIRECT * 3
    state = {"messages": [], "tool_calls": 0, "tool_errors": 0}
    result = _finish(emit, state, text)

    assert result["answer_shape_fixes"] == 1
    assert result["recovery_pending"] is True
    assert result["final"] is None
    assert isinstance(result["messages"][-1], HumanMessage)
    assert "Answer the question directly" in result["messages"][-1].content
    assert any(name == "answer.shape_fix_started" for name, _ in events)


def test_finish_turn_accepts_a_direct_answer():
    async def emit(_name, _payload):
        return None

    text = _DIRECT * 3
    state = {"messages": [], "tool_calls": 0, "tool_errors": 0}
    result = _finish(emit, state, text)

    assert result["final"] == text
    assert "answer_shape_fixes" not in result
