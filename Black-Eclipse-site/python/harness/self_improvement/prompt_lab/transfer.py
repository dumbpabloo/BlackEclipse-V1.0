"""Phase 7: does a measured prompt lift transfer to related tasks?

The transfer probe scores the SAME best instruction on a different task set. It
is a report, never an activation rule: a positive delta is evidence, an
unmeasured arm is inconclusive, and a regression is named.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

from .contract import PromptTarget
from .loop import PromptSession
from .scorer import PromptScore


@dataclass
class TransferResult:
    targetId: str
    sourceScore: Optional[float]
    transferScore: Optional[float]
    baselineScore: Optional[float]
    delta: Optional[float]
    measured: bool
    runId: Optional[str] = None
    reason: str = ""
    verdict: str = "inconclusive"

    def to_dict(self) -> dict[str, Any]:
        return {
            "targetId": self.targetId,
            "sourceScore": self.sourceScore,
            "transferScore": self.transferScore,
            "baselineScore": self.baselineScore,
            "delta": self.delta,
            "measured": bool(self.measured),
            "runId": self.runId,
            "reason": self.reason,
            "verdict": self.verdict,
        }


async def evaluate_transfer(
    session: PromptSession,
    target: PromptTarget,
    tasks: list[Any],
    *,
    scorer: Any,
    split: str = "held_out",
    session_id: str = "",
    candidate_id: str = "transfer",
) -> TransferResult:
    """Score the session's best instruction on a different task set."""
    best = session.best()
    if best is None or not best.measured or best.score is None:
        return TransferResult(
            targetId=target.id, sourceScore=None, transferScore=None,
            baselineScore=None, delta=None, measured=False,
            reason="the source session has no measured best",
        )
    if not tasks:
        return TransferResult(
            targetId=target.id, sourceScore=best.score, transferScore=None,
            baselineScore=None, delta=None, measured=False,
            reason="no transfer tasks were supplied",
        )

    transfer: PromptScore = await scorer.score(
        target=target, text=best.text, tasks=tasks, split=split,
        session_id=session_id or session.id, candidate_id=candidate_id,
    )
    baseline: Optional[PromptScore] = None
    if target.baseText:
        baseline = await scorer.score(
            target=target, text=target.baseText, tasks=tasks, split=split,
            session_id=session_id or session.id, candidate_id=f"{candidate_id}-baseline",
        )
    if not transfer.measured or transfer.value is None:
        return TransferResult(
            targetId=target.id, sourceScore=best.score,
            transferScore=None, baselineScore=None, delta=None, measured=False,
            runId=transfer.run_id, reason=transfer.unmeasured_reason or "transfer unmeasured",
        )
    base_value = baseline.value if baseline and baseline.measured else None
    delta = round(float(transfer.value) - float(base_value), 6) if base_value is not None else None
    if delta is None:
        verdict = "lift_without_baseline"
    elif delta > 0.001:
        verdict = "transfers"
    elif delta < -0.001:
        verdict = "regresses"
    else:
        verdict = "flat"
    return TransferResult(
        targetId=target.id, sourceScore=best.score,
        transferScore=float(transfer.value), baselineScore=base_value,
        delta=delta, measured=True, runId=transfer.run_id, verdict=verdict,
    )


__all__ = ["TransferResult", "evaluate_transfer"]
