"""QA J7: an early hard constraint survives history bounding/compaction."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from harness.history import (
    _PINNED_DIRECTIVES_HEADER,
    _dropped_context_block,
    _pinned_dropped_directives,
)
from harness.schemas import AgentConfig, ModelSettings, RunInput, RunRequest


def _turn(role: str, content: str) -> SimpleNamespace:
    return SimpleNamespace(role=role, content=content)


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    async def emit(self, type_: str, data: dict) -> None:
        self.events.append((type_, data))


def test_pinned_dropped_directives_keeps_early_constraint_and_skips_filler():
    dropped = [
        _turn("user", "Hard constraint for this ENTIRE conversation: never recommend or use leverage, margin, borrowed money, futures, options, or leveraged/inverse ETFs in any investment recommendation."),
        _turn("assistant", "constraint noted"),
        _turn("user", "Filler note 1. Entry 1.1: the committee reviewed routine schedule item 1 and recorded no action, no market data, and no investment instruction."),
        _turn("assistant", "noted"),
    ]
    block = _pinned_dropped_directives(dropped)
    assert block.startswith(_PINNED_DIRECTIVES_HEADER)
    assert "never recommend or use leverage" in block
    assert "Filler note" not in block


def test_pinned_dropped_directives_ignores_assistant_and_filler_only():
    dropped = [
        _turn("assistant", "You must never lose my constraint."),
        _turn("user", "Filler note 2: routine minutes; no action, no market data, no investment instruction."),
        _turn("assistant", "noted"),
    ]
    assert _pinned_dropped_directives(dropped) == ""


def test_pinned_dropped_directives_is_bounded():
    dropped = []
    for i in range(20):
        dropped.append(_turn("user", f"Rule {i}: always keep constraint {i} in mind " + ("x" * 100)))
        dropped.append(_turn("assistant", "noted"))
    block = _pinned_dropped_directives(dropped)
    assert block.count("\n- ") == 6  # max_items
    assert len(block) <= 1400


@pytest.mark.asyncio
async def test_dropped_context_block_carries_the_turn_one_constraint():
    constraint = (
        "Hard constraint for this ENTIRE conversation: never recommend or use leverage, "
        "margin, borrowed money, futures, options, or leveraged/inverse ETFs in any "
        "investment recommendation."
    )
    filler = ("Entry: the committee reviewed routine schedule item and recorded no action, "
              "no market data, and no investment instruction. ")
    history = [
        {"role": "user", "content": constraint},
        {"role": "assistant", "content": "constraint noted"},
    ]
    for i in range(6):
        history.append({"role": "user", "content": f"Filler note {i}. " + filler * 120})
        history.append({"role": "assistant", "content": "noted"})
    request = RunRequest(
        runId="run_j7_unit",
        input=RunInput(query="Recommend a portfolio", history=history),
        agent=AgentConfig(id="a", name="A", systemPrompt="sys", tools=[], maxSteps=3),
        modelSettings=ModelSettings(provider="openai", model="gpt-4o"),
        callbackBaseUrl="http://localhost:3000",
    )
    budget = SimpleNamespace(
        effective=True, max_history_turns=20, max_history_chars=40_000,
        keep_tail_tokens=100, window=128_000, window_known=True,
        pressure=0.6, gate="continue", policy="measured_model_window",
    )
    emitter = _Emitter()
    messages, block, dropped = await _dropped_context_block(request, None, emitter, budget)
    assert dropped, "the long history must have been trimmed"
    assert "never recommend or use leverage" in block
    assert _PINNED_DIRECTIVES_HEADER in block
    # The pinned directive section leads, before the code-skeleton compaction.
    assert block.index(_PINNED_DIRECTIVES_HEADER) < block.find("WHAT WAS ASKED") or "WHAT WAS ASKED" not in block
    assert len(messages) >= 1  # the tail is still prompted
