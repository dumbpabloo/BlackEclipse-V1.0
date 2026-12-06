"""Phase 7: optimizer/scorer matrix over the SAME target and task set.

Each arm is one (optimizer, scorer) pair. The arms run the same bounded session
configuration, so a difference is attributable to the model pair, not to a
different task set or budget. A missing/unmeasured arm is never a win.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from .config import PromptOptimizationConfig
from .contract import PromptTarget
from .loop import PromptSession, run_prompt_optimization


@dataclass(frozen=True)
class PromptMatrixArm:
    name: str
    optimizerModel: str
    scorerModel: str
    invoke: Any
    scorer: Any


@dataclass
class PromptMatrixRow:
    arm: str
    optimizerModel: str
    scorerModel: str
    sessionId: str
    status: str
    bestScore: Optional[float]
    baselineScore: Optional[float]
    delta: Optional[float]
    costUsd: Optional[float]
    stopReason: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "arm": self.arm,
            "optimizerModel": self.optimizerModel,
            "scorerModel": self.scorerModel,
            "sessionId": self.sessionId,
            "status": self.status,
            "bestScore": self.bestScore,
            "baselineScore": self.baselineScore,
            "delta": self.delta,
            "costUsd": self.costUsd,
            "stopReason": self.stopReason,
        }


@dataclass
class PromptMatrixResult:
    targetId: str
    rows: list[PromptMatrixRow] = field(default_factory=list)
    winner: Optional[str] = None
    winnerScore: Optional[float] = None
    note: str = (
        "A measured lift is evidence, not activation. An unmeasured arm is never "
        "a winner; activation stays on the surface-candidate path."
    )

    def to_dict(self) -> dict[str, Any]:
        return {
            "targetId": self.targetId,
            "rows": [row.to_dict() for row in self.rows],
            "winner": self.winner,
            "winnerScore": self.winnerScore,
            "note": self.note,
        }


async def run_prompt_matrix(
    target: PromptTarget,
    tasks: list[Any],
    config: PromptOptimizationConfig,
    arms: list[PromptMatrixArm],
    *,
    exemplars: Optional[list[dict[str, Any]]] = None,
    session_id_prefix: str = "promptlab-matrix",
    store: Any = None,
    persist: bool = False,
    base_snapshot: Optional[dict[str, Any]] = None,
    runner: Callable[..., Any] = run_prompt_optimization,
) -> PromptMatrixResult:
    """Run one bounded session per arm, with the SAME tasks and config."""
    result = PromptMatrixResult(targetId=target.id)
    for index, arm in enumerate(arms or ()):
        session: PromptSession = await runner(
            target,
            tasks,
            config,
            scorer=arm.scorer,
            invoke=arm.invoke,
            exemplars=exemplars,
            session_id=f"{session_id_prefix}-{index}-{arm.name}",
            store=store,
            persist=persist,
            base_snapshot=base_snapshot,
        )
        best = session.best_score()
        baseline = session.baselineScore
        delta = (
            round(float(best) - float(baseline), 6)
            if best is not None and baseline is not None else None
        )
        result.rows.append(PromptMatrixRow(
            arm=arm.name,
            optimizerModel=arm.optimizerModel,
            scorerModel=arm.scorerModel,
            sessionId=session.id,
            status=session.status,
            bestScore=best,
            baselineScore=baseline,
            delta=delta,
            costUsd=session.cost_usd(),
            stopReason=session.stopReason,
        ))
    measured = [row for row in result.rows if row.bestScore is not None]
    if measured:
        winner = max(
            measured,
            key=lambda row: (float(row.bestScore or 0.0), row.arm),
        )
        result.winner = winner.arm
        result.winnerScore = winner.bestScore
    return result


def render_matrix_markdown(result: PromptMatrixResult) -> str:
    lines = [
        "# Prompt Lab model matrix",
        "",
        f"- target: `{result.targetId}`",
        f"- winner: `{result.winner or 'none measured'}`",
        "",
        "| arm | optimizer | scorer | best | baseline | delta | status |",
        "|---|---|---|---|---|---|---|",
    ]
    for row in result.rows:
        lines.append(
            f"| {row.arm} | {row.optimizerModel} | {row.scorerModel} | "
            f"{row.bestScore if row.bestScore is not None else 'UNKNOWN'} | "
            f"{row.baselineScore if row.baselineScore is not None else 'UNKNOWN'} | "
            f"{row.delta if row.delta is not None else 'UNKNOWN'} | {row.status} |"
        )
    lines += ["", f"> {result.note}"]
    return "\n".join(lines)


__all__ = [
    "PromptMatrixArm",
    "PromptMatrixResult",
    "PromptMatrixRow",
    "render_matrix_markdown",
    "run_prompt_matrix",
]
