"""Concrete skill-case evaluator adapter for Prompt Lab skill instructions.

The adapter wires the existing `skills.execution_eval` tier to a candidate
procedure. The caller supplies the execution runner (which owns the model,
tools and sandbox); this module supplies the grading path, the candidate text
and the measured/unmeasured rule. A runner that cannot execute stays
UNMEASURED, never a fabricated skill score.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from ...skills.execution_eval import (
    InvocationResult,
    SkillInvoker,
    evaluate_skill_execution,
)
from .contract import PromptTarget
from .scorer import PromptScore

SkillRunner = Callable[[Any, dict[str, Any], str, str], InvocationResult]


class _InstructionInvoker(SkillInvoker):
    def __init__(self, manifest: Any, instructions: str, runner: SkillRunner) -> None:
        self.manifest = manifest
        self.instructions = instructions
        self.runner = runner

    def invoke(self, manifest: Any, case: dict[str, Any], *, run_id: str) -> InvocationResult:
        return self.runner(manifest, case, self.instructions, run_id)


def build_skill_evaluator(
    manifest: Any,
    cases: list[dict[str, Any]],
    *,
    runner: SkillRunner,
    min_cases: int = 3,
    min_pass_rate: float = 0.8,
) -> Callable[..., PromptScore]:
    """Return a scorer-compatible callable for one skill's cases."""
    def evaluate(
        *,
        target: PromptTarget,
        text: str,
        tasks: Optional[list[Any]] = None,
        session_id: str = "",
        candidate_id: str = "",
    ) -> PromptScore:
        del target, tasks, session_id
        result = evaluate_skill_execution(
            manifest, cases,
            invoker=_InstructionInvoker(manifest, text, runner),
            min_cases=max(1, int(min_cases)),
            min_pass_rate=float(min_pass_rate),
            fingerprint=f"prompt-lab:{candidate_id}",
        )
        measured = result.cases > 0
        value = (
            round(float(result.passed) / float(result.cases), 6)
            if measured else None
        )
        return PromptScore(
            value=value, measured=measured,
            run_id=result.runIds[0] if result.runIds else None,
            trials=result.cases, measured_trials=result.cases if measured else 0,
            unmeasured_reason=None if measured else result.reason,
        )

    return evaluate


__all__ = ["build_skill_evaluator", "SkillRunner"]
