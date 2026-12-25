"""End-to-end closed-loop regression tests for the RSL & Prompt Lab fixes.

Covers the six previously broken seams without monkeypatching core modules:
1. `surface_lab.stage_winner` preserves the full `HarnessSnapshot` (toolGuidance,
   skillManifest, guardrails).
2. `observer.observe_run` honors `RuntimeSettingsStore` even when env
   `HARNESS_RSL_MODE=off`.
3. `prompt_lab.stage_prompt_winner` persists `promptLabMeta` so activation can
   sync `PromptVariantBinding` and `apply_runtime_prompt_binding` changes live
   prompts (and rollback restores the base prompt).
4. `verifier.verify_surface_candidate` refuses prompt-only Prompt Lab candidates
   on tier-0 scripted trials (`SURFACE_LIVE_REQUIRED`).
5. `proposer_model.model_settings_from_env(injected=...)` prefers server-injected
   settings over env fallbacks.
6. `opportunities_from_feedback` maps recurring thumbs-down feedback into inert
   `PromptLabOpportunity` records.
"""

from __future__ import annotations

import pytest

from harness.feedback import FeedbackStore
from harness.persistence import AgentMemoryStore
from harness.self_improvement.config import RSLConfig
from harness.self_improvement.models import HarnessSnapshot
from harness.self_improvement.observer import observe_run
from harness.self_improvement.prompt_lab import (
    PromptCandidate,
    PromptLabStore,
    PromptOptimizationConfig,
    PromptSession,
    PromptTarget,
    PromptTrajectory,
    PromptVariantBinding,
    apply_runtime_prompt_binding,
    default_triggers,
    opportunities_from_feedback,
    stage_prompt_winner,
)
from harness.self_improvement.proposer_model import model_settings_from_env
from harness.self_improvement.runtime_settings import RuntimeSettingsStore
from harness.self_improvement.surface_lab import compare_variants, stage_winner
from harness.self_improvement.verifier import SurfaceConfigError, verify_surface_candidate


@pytest.fixture()
def store(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield memory
    memory.close()


def test_surface_lab_stage_winner_preserves_full_snapshot(store):
    base = HarnessSnapshot(
        systemPrompt="You are Eclipse.",
        toolNames=("market_quote",),
        maxSteps=8,
        maxToolCalls=8,
    )
    variant = HarnessSnapshot(
        systemPrompt="You are Eclipse.",
        toolNames=("market_quote",),
        toolGuidance="- Verify provenance before answering.",
        guardrails=("require_citation",),
        maxSteps=8,
        maxToolCalls=8,
    )
    comparison = compare_variants(
        0.5,
        [{
            "name": "lesson-1",
            "kind": "toolGuidance",
            "derivedFrom": ["lesson-a"],
            "runId": "run-1",
            "toolGuidance": variant.toolGuidance,
            "snapshot": variant.to_dict(),
            "decisionRecord": {
                "measured": True,
                "targetBefore": 0.5,
                "targetAfter": 0.9,
                "regressions": [],
            },
        }],
    )
    assert comparison["winner"] == "lesson-1"
    staged = stage_winner(
        store,
        comparison,
        base=base,
        task_ids=["core.echo.001"],
        dataset="benchmark_v1",
        split="validation",
    )
    assert staged["staged"] is True
    surface_cfg = staged["candidate"]["surfaceConfig"]
    assert surface_cfg["snapshot"]["toolGuidance"] == variant.toolGuidance
    assert surface_cfg["snapshot"]["guardrails"] == ["require_citation"]


def test_observer_honors_persisted_runtime_settings_when_env_is_off(store, monkeypatch):
    monkeypatch.setenv("HARNESS_RSL_MODE", "off")
    RuntimeSettingsStore(store).save_rsl_config(RSLConfig(mode="observe"))
    store.create_run("run-obs-1", "eclipse-agent", {"query": "test"})

    result = observe_run("run-obs-1", "failed", run_store=store)
    assert result["mode"] == "observe"
    assert result["mined"] is not None


def test_prompt_lab_stage_includes_meta_and_binding_applies_live(store):
    target = PromptTarget(
        id="agent.eclipse.honesty",
        kind="system_block",
        slot="system_block",
        baseText="Be accurate.",
        immutablePrefix="SYSTEM:\n",
        immutableSuffix="\nEND.",
    )
    base_prompt = target.render(target.baseText)
    base = HarnessSnapshot(
        systemPrompt=base_prompt,
        toolNames=(),
        maxSteps=8,
        maxToolCalls=8,
    )
    winner_text = "Report missing data as UNAVAILABLE and cite every source."
    trajectory = PromptTrajectory(
        targetId=target.id,
        candidates=[
            PromptCandidate(
                id="pc-0", sessionId="pl-sess-1", targetId=target.id,
                text=target.baseText, step=0, score=0.5, measured=True,
            ),
            PromptCandidate(
                id="pc-1", sessionId="pl-sess-1", targetId=target.id,
                text=winner_text, step=1, score=1.0, measured=True,
            ),
        ],
    )
    session = PromptSession(
        id="pl-sess-1",
        target=target,
        config=PromptOptimizationConfig(maxSteps=1, candidatesPerStep=1),
        trajectory=trajectory,
        baselineScore=0.5,
        status="completed",
        stopReason="max_steps",
    )
    staged = stage_prompt_winner(
        store, session, base=base, task_ids=["core.echo.001"],
        dataset="benchmark_v1", split="validation",
        scope="prompt-lab:agent.eclipse.honesty",
    )
    assert staged["staged"] is True
    meta = staged["candidate"]["surfaceConfig"]["promptLabMeta"]
    assert meta["targetId"] == target.id
    assert meta["variantText"] == winner_text
    assert meta["bindingScope"] == "agent:eclipse-agent"

    pl_store = PromptLabStore(store)
    pl_store.save_binding(PromptVariantBinding(
        targetId=meta["targetId"],
        scope=meta["bindingScope"],
        variantId=meta["variantId"],
        activationState="active",
        rollbackTo="act-1",
        target=meta["target"],
        variantText=meta["variantText"],
    ))
    live_prompt = apply_runtime_prompt_binding(
        base_prompt, store=store, agent_id="eclipse-agent",
    )
    assert winner_text in live_prompt

    # Rollback returns byte-identical base prompt.
    pl_store.save_binding(PromptVariantBinding(
        targetId=meta["targetId"],
        scope=meta["bindingScope"],
        variantId=meta["variantId"],
        activationState="rolled_back",
        rollbackTo="act-1",
        target=meta["target"],
        variantText=meta["variantText"],
    ))
    rolled_back_prompt = apply_runtime_prompt_binding(
        base_prompt, store=store, agent_id="eclipse-agent",
    )
    assert rolled_back_prompt == base_prompt


@pytest.mark.asyncio
async def test_verifier_refuses_scripted_tier_for_prompt_lab_prompt_only_candidate(store):
    base = HarnessSnapshot(
        systemPrompt="Base prompt.", toolNames=(), maxSteps=8, maxToolCalls=8,
    )
    candidate = HarnessSnapshot(
        systemPrompt="Better prompt.", toolNames=(), maxSteps=8, maxToolCalls=8,
    )
    row = {
        "id": "cand-pl-1",
        "sourceCategory": "prompt-lab",
        "subjectType": "surface",
        "surfaceConfig": {
            "base": base.to_dict(),
            "snapshot": candidate.to_dict(),
            "dataset": "benchmark_v1",
            "split": "validation",
            "taskIds": ["core.echo.001"],
            "trials": 1,
        },
    }
    with pytest.raises(SurfaceConfigError) as exc_info:
        await verify_surface_candidate(
            store, row, config=RSLConfig(mode="verify"), live=False,
        )
    assert exc_info.value.code == "SURFACE_LIVE_REQUIRED"


def test_proposer_prefers_injected_model_settings():
    settings = model_settings_from_env(
        environ={"HARNESS_RSL_PROVIDER": "ollama", "HARNESS_RSL_MODEL": "llama3.1"},
        injected={
            "provider": "openai",
            "model": "gpt-4o-mini",
            "baseUrl": "https://api.openai.com/v1",
            "apiKey": "sk-test-injected",
        },
    )
    assert settings.provider == "openai"
    assert settings.model == "gpt-4o-mini"
    assert settings.base_url == "https://api.openai.com/v1"
    assert settings.api_key == "sk-test-injected"


def test_feedback_triggers_create_opportunities_from_thumbs_down(store):
    fb = FeedbackStore(store)
    for idx in range(3):
        fb.record(
            message_id=f"msg-{idx}",
            rating="down",
            reason="wrong data",
            run_id=f"run-{idx}",
        )
    _, feedback_triggers = default_triggers()
    result = opportunities_from_feedback(fb, feedback_triggers)
    matched = [opp for opp in result.opportunities if opp.targetId == "agent.eclipse.honesty"]
    assert len(matched) == 1
    assert matched[0].triggerKind == "user_feedback"
