"""Phase 7: skill targets, model matrix and transfer."""

from __future__ import annotations

import pytest

from harness.self_improvement.models import HarnessSnapshot
from harness.self_improvement.prompt_lab import (
    PromptCandidate,
    PromptMatrixArm,
    PromptOptimizationConfig,
    PromptSession,
    PromptTrajectory,
    PromptTarget,
    evaluate_transfer,
    run_prompt_matrix,
    skill_instruction_target,
    subagent_prompt_target,
    tool_guidance_target,
)
from harness.self_improvement.prompt_lab.scorer import PromptScore, PromptScorer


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
