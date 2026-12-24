"""A final answer cut off mid-sentence is never accepted as `completed`."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from langchain_core.messages import HumanMessage

from harness.answer_truncation import (
    MAX_TRUNCATION_CONTINUATIONS,
    assess_truncation,
    looks_truncated_text,
    merge_continuation,
    truncated_by_finish_reason,
)
from harness.final_answer import finish_turn

_CUT = "...45 candidate strategies tested, on"
_FULL = (
    "Verdict: btc_r35_g200 is the only candidate worth keeping. "
    "It returned 18.4% with a 1.21 Sharpe over the full sample, after costs. "
    "The other 44 candidates were rejected (negative net return or worse "
    "drawdown than buy-and-hold). Source: the recorded backtest artifacts."
)


async def _noop(*_args, **_kwargs):
    return None


def _finish(text, *, metadata=None, finalizing=False, state=None, step=1, max_steps=24):
    events: list[tuple[str, dict]] = []

    async def emit(name, payload):
        events.append((name, payload))

    response = SimpleNamespace(content=text, response_metadata=metadata or {})
    result = asyncio.run(
        finish_turn(
            request=SimpleNamespace(input=SimpleNamespace(query="report the findings")),
            emitter=SimpleNamespace(emit=emit),
            state=state or {"messages": [], "tool_calls": 0, "tool_errors": 0},
            response=response,
            step=step,
            final_text=text,
            usage_state={},
            plan=None,
            checks=None,
            max_steps=max_steps,
            max_tool_calls=48,
            token_budget=None,
            budget_spent=False,
            token_budget_spent=False,
            finalizing=finalizing,
            allowed=set(),
            plan_step_id=None,
            emit_step_completed=_noop,
            write_checkpoint=_noop,
        )
    )
    return result, events


def test_a_provider_length_finish_reason_is_truncation():
    response = SimpleNamespace(response_metadata={"finish_reason": "length"})
    assert truncated_by_finish_reason(response) is True
    assert truncated_by_finish_reason(
        SimpleNamespace(response_metadata={"stop_reason": "max_tokens"})
    ) is True
    assert truncated_by_finish_reason(
        SimpleNamespace(response_metadata={"finish_reason": "stop"})
    ) is False


def test_a_sentence_that_stops_on_a_dangling_word_is_truncated():
    assert looks_truncated_text(_CUT) is True
    assert assess_truncation(SimpleNamespace(response_metadata={}), _CUT)[0] is True
    assert looks_truncated_text(_FULL) is False


def test_a_closed_code_block_is_not_treated_as_prose_truncation():
    text = "Here is the report.\n\n```markdown\n# Verdict\nKeep it.\n```"
    assert looks_truncated_text(text) is False


def test_a_continuation_is_merged_at_the_cut_point():
    assert merge_continuation("...tested, on", " the full sample.") == \
        "...tested, on the full sample."
    # A model that re-answers the whole thing replaces the prefix.
    assert merge_continuation("Verdict:", "Verdict: keep it.") == "Verdict: keep it."


def test_finish_turn_asks_for_one_continuation_instead_of_completing():
    result, events = _finish(_CUT)
    assert result["answer_truncation_continuations"] == 1
    assert result["answer_prefix_pending"] is True
    assert result["answer_prefix"] == _CUT
    assert result["recovery_pending"] is True
    assert result["final"] is None
    assert isinstance(result["messages"][-1], HumanMessage)
    assert any(name == "answer.truncated" for name, _ in events)
    assert any(name == "answer.truncated" for name, _ in events)
    assert "cut off" in result["messages"][-1].content


def test_a_forced_final_turn_cannot_complete_a_truncated_answer():
    result, events = _finish(_CUT, finalizing=True)
    assert result["error"]["code"] == "TRUNCATED"
    assert "final" not in result
    assert any(name == "run.failed" for name, _ in events)


def test_a_forced_final_turn_at_the_step_budget_may_continue_a_cut_answer():
    result, events = _finish(_CUT, finalizing=True, step=36, max_steps=36)
    assert result.get("error") is None
    assert result["answer_truncation_continuations"] == 1
    assert result["recovery_pending"] is True
    assert result["final"] is None
    assert any(name == "answer.truncated" for name, _ in events)


def test_the_continuation_budget_is_bounded_and_then_fails_honestly():
    state = {
        "messages": [], "tool_calls": 0, "tool_errors": 0,
        "answer_truncation_continuations": MAX_TRUNCATION_CONTINUATIONS,
    }
    result, _events = _finish(_CUT, state=state)
    assert result["error"]["code"] == "TRUNCATED"


def test_a_complete_answer_is_accepted():
    result, _events = _finish(_FULL)
    assert result["final"] == _FULL
    assert "error" not in result


def test_continuation_state_survives_the_graph_loop():
    """LangGraph drops keys missing from GraphState, which reset this counter."""
    from harness.graph import GraphState

    result, _events = _finish(_CUT)
    for key in ("answer_prefix", "answer_prefix_pending", "answer_truncation_continuations"):
        assert key in GraphState.__annotations__, key
        assert key in result


def test_terminal_failure_codes_validate_on_the_wire():
    """Reporting a truncated/budget/guardrail failure must not fail validation.

    Live GX-4 QA: a truncated answer returned `HarnessError(code='TRUNCATED')`,
    which was absent from the schema enum, so the run history stored a pydantic
    validation error instead of the real failure.
    """
    from harness.schemas import HarnessError

    for code in (
        "TRUNCATED", "TOKEN_BUDGET_EXCEEDED", "TRADE_NOT_ATTEMPTED",
        "GUARDRAIL_FABRICATED_URL", "GUARDRAIL_NUMBER_WITHOUT_SOURCE",
    ):
        err = HarnessError(code=code, message="terminal failure")
        assert err.code == code


def test_long_structured_strategy_endings_are_not_false_truncations():
    body = "Strategy evaluation complete. " * 20
    # Quant contract closing line (explicitly has no trailing period).
    assert looks_truncated_text(body + "\n\nArtifacts: py_orb_v1, exp_abc123") is False
    assert looks_truncated_text(body + "\n\n**Artifacts:** none — no edge found") is False
    # Closing bullet / bold / percentage / horizontal rule.
    assert looks_truncated_text(body + "\n\n- Sharpe: 0.72") is False
    assert looks_truncated_text(body + "\n\n**Return:** +12.4%") is False
    assert looks_truncated_text(body + "\n\n---") is False
    # Provider explicitly reported normal stop.
    stopped = SimpleNamespace(response_metadata={"finish_reason": "stop"})
    assert assess_truncation(stopped, body + "\n\nNext check: run walk-forward") == (False, "")
    # A real dangling word is still flagged even if finish_reason is stop.
    assert assess_truncation(stopped, body + " tested on") == (True, "unterminated_answer")
