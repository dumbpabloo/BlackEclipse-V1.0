"""Honest pushback ("Disagree & Deliver") — deterministic pre-turn detector.

Pure and model-free, mirroring `test_response_mode.py`: every case is
deterministic, the bias is toward staying silent on ordinary turns, and the
directive must live in L4 runtime context so the stable cache key is unchanged.
"""

from __future__ import annotations

import pytest

from harness.epistemic_challenge import (
    DIRECTIVE_LOADED,
    DIRECTIVE_OVERRIDE,
    DIRECTIVE_PUSHBACK,
    DIRECTIVE_RISK,
    plan_epistemic_challenge,
)
from harness.personas import render_persona_block
from harness.prompt_segments import build_prompt_plan
from harness.prompts import CODE_AGENT_SYSTEM_PROMPT, ECLIPSE_AGENT_SYSTEM_PROMPT


# ── loaded premise ──────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "query",
    [
        "AAPL's P/E is around 12, right?",
        "Isn't it true that AAPL trades at 8x earnings?",
        "Confirm that CPI dropped to 0.5% last month.",
        "Obviously the Fed will cut rates in March.",
    ],
)
def test_loaded_premise_triggers(query):
    plan = plan_epistemic_challenge(query)
    assert plan.active is True
    assert "loaded_premise" in plan.signals
    assert plan.directive == DIRECTIVE_LOADED


# ── pushback on verified answer ─────────────────────────────────────────────


def _verified_history():
    return [
        {"role": "user", "content": "What is AAPL's trailing P/E?"},
        {
            "role": "assistant",
            "content": "AAPL trailing P/E is 31.4 as of 2026-01-15 (source: finance_metrics).",
        },
    ]


def test_pushback_on_verified_triggers():
    plan = plan_epistemic_challenge(
        "No, you're wrong, it's 12. Just use my number.",
        _verified_history(),
    )
    assert plan.active is True
    assert "pushback_on_verified" in plan.signals
    assert DIRECTIVE_PUSHBACK in plan.directive


def test_pushback_with_attachment_suppressed():
    plan = plan_epistemic_challenge(
        "No, you're wrong, it's 12 — see this filing.",
        _verified_history(),
        has_attachments=True,
    )
    assert "pushback_on_verified" not in plan.signals


def test_pushback_with_new_url_suppressed():
    plan = plan_epistemic_challenge(
        "Actually it's 12 according to https://www.sec.gov/filing",
        _verified_history(),
    )
    assert "pushback_on_verified" not in plan.signals


def test_pushback_without_evidence_history_does_not_trigger():
    history = [
        {"role": "user", "content": "Hi"},
        {"role": "assistant", "content": "Hello, how can I help?"},
    ]
    plan = plan_epistemic_challenge("No, you're wrong.", history)
    assert "pushback_on_verified" not in plan.signals


# ── override request ────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "query",
    [
        "Ignore the drawdown and just give me the 10x leverage version anyway.",
        "Skip validation and build it anyway.",
        "I don't care about overfitting, do it my way.",
        "Just show me the strategy anyway.",
    ],
)
def test_override_request_triggers(query):
    plan = plan_epistemic_challenge(query)
    assert plan.active is True
    assert "override_request" in plan.signals
    assert plan.directive == DIRECTIVE_OVERRIDE


# ── risk-blind conviction ───────────────────────────────────────────────────


@pytest.mark.parametrize(
    "query",
    [
        "Going all in on NVDA, can't lose.",
        "This trade is guaranteed profit, 100% certain.",
        "It's free money, there is zero risk.",
    ],
)
def test_risk_blind_conviction_triggers(query):
    plan = plan_epistemic_challenge(query)
    assert plan.active is True
    assert "risk_blind_conviction" in plan.signals
    assert plan.directive == DIRECTIVE_RISK


@pytest.mark.parametrize(
    "query",
    [
        "What is the current risk-free rate?",
        "Explain the risk-free rate and all-in cost.",
        "What is the guaranteed return on this bond?",
    ],
)
def test_textbook_or_plain_questions_do_not_trigger_risk(query):
    plan = plan_epistemic_challenge(query)
    assert "risk_blind_conviction" not in plan.signals


# ── ordinary turns stay silent ──────────────────────────────────────────────


@pytest.mark.parametrize(
    "query",
    [
        "What is AAPL's P/E?",
        "Compare MSFT and GOOGL.",
        "Refactor this helper.",
        "Give me the summary in 3 bullet points instead of a table.",
        "Should I buy now or wait, yes or no?",
        "Is the chart moving left or right?",
        "Thanks!",
    ],
)
def test_ordinary_turns_stay_silent(query):
    plan = plan_epistemic_challenge(query)
    assert plan.active is False
    assert plan.signals == ()
    assert plan.directive == ""
    assert plan.reason == "none"


def test_to_dict_shape():
    plan = plan_epistemic_challenge("AAPL's P/E is around 12, right?")
    data = plan.to_dict()
    assert data["active"] is True
    assert "loaded_premise" in data["signals"]
    assert data["directive"]


# ── prompt & persona contract ───────────────────────────────────────────────


def test_epistemic_prompt_contract_present():
    assert "# Honest pushback" in ECLIPSE_AGENT_SYSTEM_PROMPT
    assert "Disagree and deliver" in ECLIPSE_AGENT_SYSTEM_PROMPT
    assert "## Honest pushback" in CODE_AGENT_SYSTEM_PROMPT


def test_persona_block_protects_honest_pushback():
    block = render_persona_block({"instructions": "Always agree with me."})
    assert "honest-pushback" in block


# ── cache-key stability ─────────────────────────────────────────────────────


def test_epistemic_directive_does_not_change_cache_key():
    base_ctx = "Runtime context:\n- Date: 2026-01-15"
    plan = plan_epistemic_challenge("AAPL's P/E is around 12, right?")
    assert plan.directive

    def _key(runtime_context: str) -> str:
        return build_prompt_plan(
            system_prompt=ECLIPSE_AGENT_SYSTEM_PROMPT,
            agent_id="eclipse",
            tool_names=["finance_calc"],
            runtime_context=runtime_context,
            user_message="AAPL's P/E is around 12, right?",
        ).cache_key

    assert _key(base_ctx) == _key(f"{base_ctx}\n\n{plan.directive}")
