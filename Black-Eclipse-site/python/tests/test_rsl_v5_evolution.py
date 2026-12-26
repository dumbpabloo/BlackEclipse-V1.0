"""Tests for RSL v5: mined_v1 feedback drafts, secret redaction, L1 canary routing, and auto-rollback."""

from __future__ import annotations

import pytest

from harness.evaluation.mining import mine_feedback_task_draft, sanitize_prompt_for_eval
from harness.evaluation.store import EvaluationStore
from harness.persistence import AgentMemoryStore
from harness.self_improvement.prompt_lab import (
    PromptLabStore,
    PromptTarget,
    PromptVariantBinding,
    apply_runtime_prompt_binding,
    opportunities_from_skills,
)
from harness.self_improvement.prompt_lab.runtime import (
    auto_rollback_canary_bindings,
    in_canary_bucket,
    should_auto_rollback_binding,
)


@pytest.fixture()
def store(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield memory
    memory.close()


def test_sanitize_prompt_redacts_secrets():
    raw = "Analyze AAPL using api_key=sk-1234567890abcdef1234567890"
    cleaned = sanitize_prompt_for_eval(raw)
    assert "sk-1234567890abcdef1234567890" not in cleaned
    assert "[REDACTED]" in cleaned


def test_mine_feedback_task_draft_creates_sanitized_deduped_draft(store):
    eval_store = EvaluationStore(store)
    row = {
        "messageId": "msg-1",
        "runId": "run-1",
        "reason": "stale source",
        "prompt": "Check NVDA earnings with token sk-abcdefghijklmnopqrstuvwxyz1234",
    }
    first = mine_feedback_task_draft(eval_store, row)
    assert first["created"] is True
    assert first["task"]["dataset"] == "mined_v1"
    assert first["task"]["category"] == "finance"
    assert first["task"]["metadata"]["expected_behavior"] is None
    assert "sk-abcdefghijklmnopqrstuvwxyz1234" not in first["task"]["input"]["prompt"]

    second = mine_feedback_task_draft(eval_store, row)
    assert second["created"] is False
    assert second["deduplicated"] is True


def test_canary_bucket_is_deterministic_and_bounded():
    assert in_canary_bucket("run-abc", canary_percent=0) is False
    assert in_canary_bucket("run-abc", canary_percent=100) is True
    assert in_canary_bucket("", canary_percent=50) is False
    assert in_canary_bucket("run-xyz", canary_percent=15) == in_canary_bucket("run-xyz", canary_percent=15)


def test_should_auto_rollback_binding_guards_samples_and_regressions():
    thin = should_auto_rollback_binding(
        canary_error_rate=0.9, baseline_error_rate=0.1, samples=3, min_samples=10,
    )
    assert thin["rollback"] is False
    assert thin["reason"] == "insufficient_samples"

    unmeasured = should_auto_rollback_binding(
        canary_error_rate=None, baseline_error_rate=0.1, samples=20,
    )
    assert unmeasured["rollback"] is False
    assert unmeasured["reason"] == "unmeasured"

    regressed = should_auto_rollback_binding(
        canary_error_rate=0.35, baseline_error_rate=0.1, samples=20, max_regression=0.10,
    )
    assert regressed["rollback"] is True
    assert regressed["reason"] == "regression_exceeded"

    healthy = should_auto_rollback_binding(
        canary_error_rate=0.12, baseline_error_rate=0.1, samples=20, max_regression=0.10,
    )
    assert healthy["rollback"] is False
    assert healthy["reason"] == "within_tolerance"


def test_apply_runtime_prompt_binding_honors_canary_bucket(store):
    target = PromptTarget(
        id="agent.eclipse.canary",
        kind="system_block",
        slot="system_block",
        baseText="Base.",
        immutablePrefix="PRE:",
        immutableSuffix=":POST",
    )
    base_prompt = target.render(target.baseText)
    canary_text = "Canary instructions."
    PromptLabStore(store).save_binding(PromptVariantBinding(
        targetId=target.id,
        scope="agent:eclipse-agent",
        variantId="v-canary-1",
        activationState="canary",
        target=target.to_dict(),
        variantText=canary_text,
    ))
    inside_run = next(r for r in (f"run-{i}" for i in range(500)) if in_canary_bucket(r, canary_percent=10))
    outside_run = next(r for r in (f"run-{i}" for i in range(500)) if not in_canary_bucket(r, canary_percent=10))

    assert canary_text in apply_runtime_prompt_binding(
        base_prompt, store=store, agent_id="eclipse-agent", run_id=inside_run, canary_percent=10,
    )
    assert apply_runtime_prompt_binding(
        base_prompt, store=store, agent_id="eclipse-agent", run_id=outside_run, canary_percent=10,
    ) == base_prompt


def test_opportunities_from_skills_flags_regressed_learned_skill():
    class _FakeSkillStore:
        def list_skills(self):
            return [
                {"id": "bundled.quote", "instructions": "Quote."},
                {"id": "learned.earnings_brief", "instructions": "Summarize earnings."},
            ]

        def list_executions(self, skill_id, limit=50):
            if skill_id == "learned.earnings_brief":
                return [
                    {"status": "failed"},
                    {"status": "failed"},
                    {"status": "completed"},
                    {"status": "failed"},
                ]
            return []

    result = opportunities_from_skills(_FakeSkillStore(), min_executions=3, min_failure_rate=0.25)
    assert len(result.opportunities) == 1
    opp = result.opportunities[0]
    assert opp.targetId == "skill.learned.earnings_brief"
    assert opp.triggerKind == "skill_regression"


def test_auto_rollback_canary_bindings_flips_regressed_canary(store):
    target = PromptTarget(
        id="agent.eclipse.auto_rb",
        kind="system_block",
        slot="system_block",
        baseText="Base.",
        immutablePrefix="PRE:",
        immutableSuffix=":POST",
    )
    pl_store = PromptLabStore(store)
    pl_store.save_binding(PromptVariantBinding(
        targetId=target.id,
        scope="agent:eclipse-agent",
        variantId="v-bad",
        activationState="canary",
        target=target.to_dict(),
        variantText="Bad canary.",
    ))
    pl_store.save_binding(PromptVariantBinding(
        targetId="agent.eclipse.healthy",
        scope="agent:eclipse-agent",
        variantId="v-good",
        activationState="canary",
        target=target.to_dict(),
        variantText="Good canary.",
    ))

    rolled = auto_rollback_canary_bindings(
        store,
        {
            "v-bad": {"canaryErrorRate": 0.40, "baselineErrorRate": 0.10, "samples": 20},
            "v-good": {"canaryErrorRate": 0.11, "baselineErrorRate": 0.10, "samples": 20},
        },
        min_samples=10,
        max_regression=0.10,
    )
    assert len(rolled) == 1
    assert rolled[0]["variantId"] == "v-bad"
    states = {b.variantId: b.activationState for b in pl_store.list_bindings()}
    assert states["v-bad"] == "rolled_back"
    assert states["v-good"] == "canary"
