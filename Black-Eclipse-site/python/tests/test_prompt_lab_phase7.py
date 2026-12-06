"""Phase 7: skill targets, model matrix and transfer."""

from __future__ import annotations

import pytest

from harness.self_improvement.models import HarnessSnapshot
from harness.self_improvement.prompt_lab import (
    FailureTrigger,
    build_skill_evaluator,
    PromptCandidate,
    PromptMatrixArm,
    PromptOptimizationConfig,
    PromptSession,
    PromptTrajectory,
    PromptTarget,
    evaluate_transfer,
    opportunities_from_failures,
    run_prompt_matrix,
    skill_instruction_target,
    subagent_prompt_target,
    tool_guidance_target,
)
from harness.self_improvement.prompt_lab.scorer import PromptScore, PromptScorer
from harness.skills.execution_eval import InvocationResult
from harness.skills.manifest import SkillManifest


def _base() -> HarnessSnapshot:
    return HarnessSnapshot(
        systemPrompt="You are Eclipse.",
        toolNames=(),
        maxSteps=8,
        maxToolCalls=4,
    )


class _ScoreByText:
    def __init__(self, values: dict[str, float]) -> None:
        self.values = values
        self.seen: list[str] = []

    async def score(self, **kwargs) -> PromptScore:
        text = str(kwargs["text"])
        self.seen.append(text)
        value = self.values.get(text, 0.0)
        return PromptScore(
            value=value, measured=True, run_id=f"run-{len(self.seen)}",
            trials=1, measured_trials=1,
        )


def test_skill_target_requires_a_skill_evaluator():
    target = skill_instruction_target("skill.dcf", "Do the DCF.")

    class _Evaluator:
        def __call__(self, **kwargs) -> PromptScore:
            return PromptScore(
                value=0.75, measured=True, run_id="skill-run",
                trials=1, measured_trials=1,
            )

    scorer = PromptScorer(
        None, base=_base(), eval_store=object(), skill_evaluator=_Evaluator(),
    )
    import asyncio

    scored = asyncio.run(scorer.score(
        target=target, text="Do the DCF carefully.", tasks=[object()],
        session_id="s", candidate_id="c",
    ))
    assert scored.measured is True
    assert scored.value == 0.75
    assert scored.run_id == "skill-run"

    unmeasured = asyncio.run(PromptScorer(
        None, base=_base(), eval_store=object(),
    ).score(
        target=target, text="Do the DCF carefully.", tasks=[object()],
        session_id="s", candidate_id="c2",
    ))
    assert unmeasured.measured is False
    assert "skill evaluator" in (unmeasured.unmeasured_reason or "")


def test_skill_instruction_evaluator_wraps_the_execution_tier():
    manifest = SkillManifest(
        id="skill.demo", name="Demo", version="1.0.0",
        description="A demo skill.", category="quality",
    )

    cases = [
        {
            "id": f"case-{index}", "kind": "tool_trace",
            "expected": {"output": "ok"},
            "graders": [{"name": "exact"}],
        }
        for index in range(3)
    ]

    def runner(manifest, case, instructions, run_id):
        assert "check the number" in instructions
        return InvocationResult(
            ok=True, runId=f"{run_id}-{case['id']}", status="completed", output="ok",
        )

    evaluator = build_skill_evaluator(manifest, cases, runner=runner)
    score = evaluator(
        target=skill_instruction_target("skill.demo", "old"),
        text="check the number carefully",
        candidate_id="c1",
    )
    assert score.measured is True
    assert score.value == 1.0
    assert score.measured_trials == 3


def test_subagent_and_tool_guidance_targets_change_only_their_field():
    base = _base()
    tool = tool_guidance_target("tool.guidance", base)
    tool_snapshot = tool.snapshot_for(base, "- check the result")
    assert tool_snapshot.toolGuidance == "- check the result"
    assert tool_snapshot.systemPrompt == base.systemPrompt

    subagent = subagent_prompt_target("subagent.prompt", base)
    sub_snapshot = subagent.snapshot_for(base, "Be terse.")
    assert sub_snapshot.subagentPrompt == "Be terse."
    assert sub_snapshot.toolNames == base.toolNames


@pytest.mark.asyncio
async def test_the_matrix_runs_each_arm_on_the_same_target_and_reports_a_winner():
    target = PromptTarget(
        id="agent.reasoning", kind="system_block", baseText="Try.",
        immutablePrefix="You are Eclipse. ", immutableSuffix="",
    )

    async def invoke(_prompt: str) -> str:
        return "[Do the task.]"

    scorer_a = _ScoreByText({"Try.": 0.4, "Do the task.": 0.8})
    scorer_b = _ScoreByText({"Try.": 0.4, "Do the task.": 0.5})
    result = await run_prompt_matrix(
        target, [object()],
        PromptOptimizationConfig(maxSteps=1, candidatesPerStep=1),
        [
            PromptMatrixArm("a", "optimizer-a", "scorer-a", invoke, scorer_a),
            PromptMatrixArm("b", "optimizer-b", "scorer-b", invoke, scorer_b),
        ],
    )
    assert len(result.rows) == 2
    assert result.winner == "a"
    assert result.winnerScore == 0.8
    assert result.rows[0].delta == pytest.approx(0.4)
    assert result.rows[1].delta == pytest.approx(0.1)


def test_session_usage_includes_the_optimizer_not_only_the_scorer():
    target = PromptTarget(
        id="agent.usage", kind="system_block", baseText="Try.",
        immutablePrefix="You are Eclipse. ", immutableSuffix="",
    )
    best = PromptCandidate(
        id="best", sessionId="s", step=1, targetId=target.id,
        text="Do it.", score=1.0, measured=True, status="scored",
        costUsd=0.02, totalTokens=10,
    )
    session = PromptSession(
        id="s", target=target, config=PromptOptimizationConfig(),
        bestId="best", optimizerTokens=100, optimizerCostUsd=0.01,
        optimizerRequests=2,
    )
    session.trajectory = PromptTrajectory(target.id, [best])
    assert session.total_tokens() == 110
    assert session.cost_usd() == pytest.approx(0.03)


def test_recorded_failures_create_an_opportunity_automatically():
    class _Failures:
        def list_failures(self, limit=500):
            return [
                {"category": "finance"} for _ in range(5)
            ] + [{"category": "coding"}]

    target = PromptTarget(
        id="agent.finance.reasoning", kind="system_block", baseText="Try.",
        immutablePrefix="You are Eclipse. ", immutableSuffix="",
    )
    result = opportunities_from_failures(
        _Failures(),
        [FailureTrigger(target, categories=("finance",), minFailures=3)],
        window="2026-W49",
    )
    assert len(result.opportunities) == 1
    assert result.opportunities[0].eligible is True
    assert result.opportunities[0].triggerKind == "failure_recurrence"
    assert result.opportunities[0].targetId == target.id


@pytest.mark.asyncio
async def test_transfer_scores_the_best_instruction_on_another_set():
    target = PromptTarget(
        id="agent.reasoning", kind="system_block", baseText="Try.",
        immutablePrefix="You are Eclipse. ", immutableSuffix="",
    )
    best = PromptCandidate(
        id="best", sessionId="s", step=1, targetId=target.id,
        text="Do the task.", score=0.8, measured=True, status="scored",
    )
    session = PromptSession(
        id="s", target=target, config=PromptOptimizationConfig(),
        baselineScore=0.4, bestId="best",
    )
    session.trajectory = PromptTrajectory(target.id, [best])
    scorer = _ScoreByText({"Do the task.": 0.7, "Try.": 0.5})
    transfer = await evaluate_transfer(
        session, target, [object()], scorer=scorer, split="held_out",
    )
    assert transfer.measured is True
    assert transfer.transferScore == 0.7
    assert transfer.delta == pytest.approx(0.2)
    assert transfer.verdict == "transfers"
