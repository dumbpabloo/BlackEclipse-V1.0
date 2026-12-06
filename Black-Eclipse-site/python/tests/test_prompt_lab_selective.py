"""Phase 8: selective OPRO gate and scoped prompt binding."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from harness.persistence import AgentMemoryStore
from harness.self_improvement.prompt_lab import (
    OpportunityRegistry,
    OptimizationSignals,
    PromptLabStore,
    PromptTarget,
    PromptVariantBinding,
    apply_runtime_prompt_binding,
    evaluate_opportunity,
    resolve_prompt_binding,
    should_defer_optimization,
    system_block_target,
)


def _target(target_id: str = "agent.eclipse.reasoning"):
    return system_block_target(
        target_id, "You are Eclipse. Do the task.", "Do the task.",
        description="A bounded reasoning block.",
    )


def _signals(**overrides):
    values = {
        "volumePerWeek": 12.0,
        "headroom": 0.12,
        "measurability": 0.9,
        "risk": 0.2,
        "confidence": 0.8,
        "estimatedCostUsd": 1.0,
    }
    values.update(overrides)
    return OptimizationSignals(**values)


def test_a_high_value_target_is_eligible():
    opportunity = evaluate_opportunity(
        _target(), "measured_regression", "sig-1", _signals(),
    )
    assert opportunity.eligible is True
    assert opportunity.tier >= 1
    assert opportunity.shouldRun is True
    assert opportunity.reasons == ()


def test_protected_or_low_value_targets_are_refused_with_reasons():
    protected = evaluate_opportunity(
        _target("safety.preamble"), "measured_regression", "sig-2", _signals(),
    )
    assert protected.eligible is False
    assert "target_protected" in protected.reasons
    assert protected.tier == 0

    low = evaluate_opportunity(
        _target(), "scheduled_review", "sig-3",
        _signals(volumePerWeek=1.0, headroom=0.001, measurability=0.1),
    )
    assert low.eligible is False
    assert "low_volume" in low.reasons
    assert "no_headroom" in low.reasons
    assert "not_measurable" in low.reasons


def test_a_single_failure_is_not_evidence():
    opportunity = evaluate_opportunity(
        _target(), "single_failure_ignored", "one-run", _signals(),
    )
    assert opportunity.eligible is False
    assert "single_failure_is_not_evidence" in opportunity.reasons


def test_the_registry_deduplicates_and_enforces_the_window_budget():
    registry = OpportunityRegistry(max_per_window=1)
    first = registry.add(evaluate_opportunity(
        _target("agent.one"), "scheduled_review", "same", _signals(), window="2026-W1",
    ))
    duplicate = registry.add(evaluate_opportunity(
        _target("agent.one"), "scheduled_review", "same", _signals(), window="2026-W1",
    ))
    second = registry.add(evaluate_opportunity(
        _target("agent.two"), "scheduled_review", "other", _signals(), window="2026-W1",
    ))
    assert first.id == duplicate.id
    assert second.status == "refused"
    assert "window_budget_exhausted" in second.reasons


def test_the_registry_honours_the_target_cooldown():
    registry = OpportunityRegistry(max_per_window=5, cooldown_hours=24)
    now = datetime.now(timezone.utc)
    opportunity = registry.add(evaluate_opportunity(
        _target(), "scheduled_review", "sig", _signals(), window="2026-W1",
    ))
    registry.mark_run(opportunity, now=now)
    assert registry.due(now=now + timedelta(hours=1)) == []
    assert registry.due(now=now + timedelta(hours=25)) == [opportunity]


def test_binding_resolution_is_specific_and_falls_back_to_base():
    bindings = [
        PromptVariantBinding("agent.eclipse.reasoning", "global", "v-global"),
        PromptVariantBinding("agent.eclipse.reasoning", "agent:code-agent", "v-agent"),
        PromptVariantBinding("agent.eclipse.reasoning", "task_family:finance", "v-finance"),
        PromptVariantBinding("agent.eclipse.reasoning", "skill:dcf", "v-skill"),
    ]
    exact = resolve_prompt_binding(
        bindings, targetId="agent.eclipse.reasoning",
        context={"agent": "code-agent", "task_family": "finance", "skill": "dcf"},
    )
    assert exact is not None and exact.variantId == "v-skill"
    agent = resolve_prompt_binding(
        bindings, targetId="agent.eclipse.reasoning",
        context={"agent": "code-agent"},
    )
    assert agent is not None and agent.variantId == "v-agent"
    none = resolve_prompt_binding(
        bindings, targetId="agent.eclipse.reasoning",
        context={"agent": "other"},
    )
    assert none is not None and none.variantId == "v-global"
    assert resolve_prompt_binding(
        [], targetId="agent.eclipse.reasoning", context={"agent": "code-agent"},
    ) is None


def test_a_canary_is_only_visible_when_explicitly_allowed():
    binding = PromptVariantBinding(
        "agent.eclipse.reasoning", "task_family:finance", "v-canary",
        activationState="canary",
    )
    context = {"task_family": "finance"}
    assert resolve_prompt_binding(
        [binding], targetId="agent.eclipse.reasoning", context=context,
    ) is None
    assert resolve_prompt_binding(
        [binding], targetId="agent.eclipse.reasoning", context=context,
        allow_canary=True,
    ) == binding


def test_finance_critical_targets_defer_while_the_market_is_open():
    assert should_defer_optimization("finance.reasoning", market_open=True) is True
    assert should_defer_optimization("finance.reasoning", market_open=False) is False
    assert should_defer_optimization("agent.reasoning", market_open=True) is False


def test_the_store_roundtrips_opportunities_and_bindings(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    try:
        store = PromptLabStore(memory)
        opportunity = evaluate_opportunity(
            _target(), "scheduled_review", "sig", _signals(), window="2026-W49",
        )
        store.save_opportunity(opportunity)
        assert store.list_opportunities()[0]["targetId"] == "agent.eclipse.reasoning"

        binding = PromptVariantBinding(
            "agent.eclipse.reasoning", "agent:code-agent", "v-1",
            evidenceRunIds=("run-1",),
        )
        store.save_binding(binding)
        loaded = store.list_bindings(targetId="agent.eclipse.reasoning")
        assert len(loaded) == 1
        assert loaded[0].variantId == "v-1"
        assert loaded[0].evidenceRunIds == ("run-1",)
    finally:
        memory.close()


def test_the_runtime_applies_the_most_specific_active_binding(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    try:
        target = system_block_target(
            "agent.one", "You are Eclipse. Try.", "Try.",
        )
        store = PromptLabStore(memory)
        store.save_binding(PromptVariantBinding(
            "agent.one", "agent:eclipse-agent", "v-1",
            target=target.to_dict(), variantText="Be careful.",
        ))
        applied = apply_runtime_prompt_binding(
            "You are Eclipse. Try.", store=memory, agent_id="eclipse-agent",
            env={"HARNESS_PROMPT_BINDINGS": "on"},
        )
        assert applied == "You are Eclipse. Be careful."
        assert apply_runtime_prompt_binding(
            "You are Eclipse. Try.", store=memory, agent_id="eclipse-agent",
            env={"HARNESS_PROMPT_BINDINGS": "off"},
        ) == "You are Eclipse. Try."
        assert apply_runtime_prompt_binding(
            "You are Eclipse. Try.", store=memory, agent_id="other-agent",
            env={"HARNESS_PROMPT_BINDINGS": "on"},
        ) == "You are Eclipse. Try."
    finally:
        memory.close()
