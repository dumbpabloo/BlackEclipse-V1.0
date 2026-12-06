"""The Prompt Lab session loop.

One session = one bounded target + a fixed task set + a trajectory of scored
prompt candidates. Each step renders the trajectory into the OPRO meta-prompt,
generates N independent candidates, validates them, scores them through the
existing evaluator, and appends the results. The loop never activates anything.
"""

from __future__ import annotations

import hashlib
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional, Protocol

from .config import PromptOptimizationConfig
from .contract import PromptCandidate, PromptTarget, PromptTrajectory
from .generator import InvokeFn, generate_candidates
from .meta_prompt import render_meta_prompt
from .scorer import PromptScore
from .validator import validate_candidate_text


class ScorerLike(Protocol):
    async def score(self, **kwargs: Any) -> PromptScore:
        ...


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize(text: str) -> str:
    return " ".join(str(text or "").split())


def _sum_known(values: list[Optional[float]]) -> Optional[float]:
    if not values or any(value is None for value in values):
        return None
    return round(sum(float(value) for value in values if value is not None), 6)


def _usage_snapshot(invoke: Any) -> dict[str, Any]:
    return dict(getattr(invoke, "usage", {}) or {})


def _accumulate_optimizer_usage(
    session: PromptSession, before: dict[str, Any], after: dict[str, Any],
) -> None:
    requests = max(0, int(after.get("modelRequests") or 0) - int(before.get("modelRequests") or 0))
    tokens = max(0, int(after.get("totalTokens") or 0) - int(before.get("totalTokens") or 0))
    if requests:
        session.optimizerRequests += requests
    if tokens:
        session.optimizerTokens = int(session.optimizerTokens or 0) + tokens
    after_cost = after.get("costUsd")
    before_cost = before.get("costUsd")
    if after_cost is not None:
        delta = float(after_cost) - float(before_cost or 0.0)
        if delta > 0:
            session.optimizerCostUsd = round(
                float(session.optimizerCostUsd or 0.0) + delta, 6,
            )


@dataclass
class PromptSession:
    id: str
    target: PromptTarget
    config: PromptOptimizationConfig
    status: str = "running"
    step: int = 0
    trajectory: PromptTrajectory = field(default_factory=lambda: PromptTrajectory(""))
    baselineScore: Optional[float] = None
    bestId: Optional[str] = None
    taskIds: tuple[str, ...] = ()
    baseSnapshot: dict[str, Any] = field(default_factory=dict)
    optimizerTokens: Optional[int] = None
    optimizerCostUsd: Optional[float] = None
    optimizerRequests: int = 0
    stopReason: str = ""
    stepRecords: list[dict[str, Any]] = field(default_factory=list)
    createdAt: str = field(default_factory=_now)
    updatedAt: str = field(default_factory=_now)

    def __post_init__(self) -> None:
        if not self.trajectory.targetId:
            self.trajectory.targetId = self.target.id
        self.trajectory.scoreBuckets = int(self.config.scoreBuckets)

    def best(self) -> Optional[PromptCandidate]:
        if self.bestId:
            for candidate in self.trajectory.candidates:
                if candidate.id == self.bestId:
                    return candidate
        return self.trajectory.best()

    def best_score(self) -> Optional[float]:
        best = self.best()
        return None if best is None else best.score

    def cost_usd(self) -> Optional[float]:
        measured = _sum_known([candidate.costUsd for candidate in self.trajectory.candidates
                               if candidate.measured])
        if self.optimizerCostUsd is None:
            return measured
        return round(float(measured or 0.0) + float(self.optimizerCostUsd), 6)

    def total_tokens(self) -> Optional[int]:
        values = [candidate.totalTokens for candidate in self.trajectory.candidates
                  if candidate.measured]
        measured = (
            sum(int(value) for value in values if value is not None)
            if values and all(value is not None for value in values) else None
        )
        if self.optimizerTokens is None:
            return measured
        return int(measured or 0) + int(self.optimizerTokens)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "status": self.status,
            "step": int(self.step),
            "target": self.target.to_dict(),
            "config": self.config.to_dict(),
            "baselineScore": self.baselineScore,
            "bestId": self.bestId,
            "taskIds": list(self.taskIds),
            "baseSnapshot": dict(self.baseSnapshot),
            "bestScore": self.best_score(),
            "stopReason": self.stopReason,
            "costUsd": self.cost_usd(),
            "totalTokens": self.total_tokens(),
            "optimizerTokens": self.optimizerTokens,
            "optimizerCostUsd": self.optimizerCostUsd,
            "optimizerRequests": int(self.optimizerRequests),
            "stepRecords": list(self.stepRecords),
            "trajectory": self.trajectory.to_dict(),
            "createdAt": self.createdAt,
            "updatedAt": self.updatedAt,
        }


def session_from_dict(payload: dict[str, Any]) -> PromptSession:
    """Rebuild a persisted session for inspection or staging."""
    target_payload = dict(payload.get("target") or {})
    config_payload = dict(payload.get("config") or {})
    target = PromptTarget(**target_payload)
    config = PromptOptimizationConfig(**{
        key: value for key, value in config_payload.items()
        if key in PromptOptimizationConfig.__dataclass_fields__
    })
    trajectory_payload = dict(payload.get("trajectory") or {})
    candidates = [
        PromptCandidate.from_dict(dict(item))
        for item in (trajectory_payload.get("candidates") or [])
        if isinstance(item, dict)
    ]
    session = PromptSession(
        id=str(payload.get("id") or ""),
        target=target,
        config=config,
        status=str(payload.get("status") or "completed"),
        step=int(payload.get("step") or 0),
        baselineScore=payload.get("baselineScore"),
        bestId=payload.get("bestId"),
        taskIds=tuple(payload.get("taskIds") or ()),
        baseSnapshot=dict(payload.get("baseSnapshot") or {}),
        optimizerTokens=payload.get("optimizerTokens"),
        optimizerCostUsd=payload.get("optimizerCostUsd"),
        optimizerRequests=int(payload.get("optimizerRequests") or 0),
        stopReason=str(payload.get("stopReason") or ""),
        createdAt=str(payload.get("createdAt") or ""),
        updatedAt=str(payload.get("updatedAt") or ""),
    )
    session.trajectory = PromptTrajectory(
        targetId=target.id,
        candidates=candidates,
        scoreBuckets=int(config.scoreBuckets),
    )
    return session


def _candidate(
    session: PromptSession,
    *,
    text: str,
    step: int,
    index: int,
    source: str,
    score: Optional[PromptScore] = None,
    violations: tuple[str, ...] = (),
) -> PromptCandidate:
    digest = hashlib.sha256(_normalize(text).encode("utf-8")).hexdigest()
    return PromptCandidate(
        id=f"{session.id}-s{step}-{index}-{digest[:8]}",
        sessionId=session.id,
        step=step,
        targetId=session.target.id,
        text=_normalize(text),
        digest=digest,
        parentIds=tuple(
            item.id for item in session.trajectory.for_meta_prompt(
                session.config.bestKInMetaPrompt,
            )
        ),
        source=source,
        score=score.value if score and score.measured else None,
        measured=bool(score and score.measured),
        runId=score.run_id if score else None,
        trials=score.trials if score else 1,
        costUsd=score.cost_usd if score else None,
        totalTokens=score.total_tokens if score else None,
        status=("scored" if score and score.measured else "rejected"),
        violations=violations,
    )


async def run_prompt_optimization(
    target: PromptTarget,
    tasks: list[Any],
    config: PromptOptimizationConfig,
    *,
    scorer: ScorerLike,
    invoke: Optional[InvokeFn] = None,
    exemplars: Optional[list[dict[str, Any]]] = None,
    session_id: Optional[str] = None,
    split: Optional[str] = None,
    clock: Any = time.monotonic,
    store: Any = None,
    persist: bool = False,
    base_snapshot: Optional[dict[str, Any]] = None,
) -> PromptSession:
    """Run one bounded OPRO session and return its full trajectory.

    The caller supplies the scorer and generator so the loop is deterministic in
    tests. In production `PromptScorer` and `build_model_invoke` are used. The
    loop never persists an activation and never writes to the production prompt.
    """
    if target.protected:
        raise ValueError(f"target {target.id!r} is protected and cannot be optimized")
    if not tasks:
        raise ValueError("a prompt optimization session needs at least one task")

    run_split = str(split or config.split or "optimization")
    started = clock()
    session = PromptSession(
        id=session_id or f"promptlab-{uuid.uuid4().hex[:12]}",
        target=target,
        config=config,
        taskIds=tuple(str(getattr(task, "id", "")) for task in tasks),
        baseSnapshot=dict(base_snapshot or {}),
    )
    seen: set[str] = set()
    evaluated = 0
    previous_best: Optional[float] = None
    stale_steps = 0

    def _persist() -> None:
        if not persist or store is None:
            return
        try:
            from .store import PromptLabStore  # noqa: PLC0415

            PromptLabStore(store).save_session(session)
        except Exception:  # noqa: BLE001 - a checkpoint write must not undo a run
            pass

    async def _score(text: str, *, step: int, index: int, source: str) -> PromptCandidate:
        nonlocal evaluated
        normalized = _normalize(text)
        validation = validate_candidate_text(
            target, normalized, existing=seen,
        )
        if not validation.ok:
            candidate = _candidate(
                session, text=normalized, step=step, index=index, source=source,
                violations=validation.violations,
            )
            session.trajectory.append(candidate)
            return candidate
        seen.add(normalized)
        evaluated += 1
        score = await scorer.score(
            target=target,
            text=normalized,
            tasks=tasks,
            trials=config.trials,
            seed=config.seed,
            temperature=None,
            split=run_split,
            session_id=session.id,
            candidate_id=f"{session.id}-s{step}-{index}",
            dataset_name=config.dataset,
            dataset_version="1",
        )
        candidate = _candidate(
            session, text=normalized, step=step, index=index, source=source, score=score,
        )
        session.trajectory.append(candidate)
        return candidate

    # Baseline: the current target text, measured on the same fixed tasks.
    baseline_text = _normalize(target.baseText)
    if baseline_text:
        baseline = await _score(baseline_text, step=0, index=0, source="baseline")
        session.baselineScore = baseline.score
        session.bestId = baseline.id if baseline.measured else None
        previous_best = baseline.score if baseline.measured else None
    else:
        baseline = None

    # Initial prompts (OPRO always starts from something; an empty base needs one).
    seeds = list(config.initialPrompts or ())
    if not seeds and not baseline_text:
        raise ValueError("an empty base target needs at least one initial prompt")
    for index, text in enumerate(seeds, start=1):
        normalized = _normalize(text)
        if not normalized or normalized in seen:
            continue
        candidate = await _score(normalized, step=0, index=index, source="seed")
        if candidate.measured and candidate.score is not None:
            if session.bestId is None or float(candidate.score) > (session.best_score() or -1):
                session.bestId = candidate.id

    if invoke is None or config.maxSteps <= 0:
        session.status = "completed"
        session.stopReason = "no generator" if invoke is None else "max_steps"
        session.updatedAt = _now()
        _persist()
        return session

    for step in range(1, int(config.maxSteps) + 1):
        session.step = step
        meta_prompt = render_meta_prompt(
            target, session.trajectory, config, exemplars=exemplars,
        )
        usage_before = _usage_snapshot(invoke)
        try:
            texts = await generate_candidates(
                meta_prompt, n=config.candidatesPerStep, invoke=invoke,
            )
            _accumulate_optimizer_usage(session, usage_before, _usage_snapshot(invoke))
        except Exception as exc:  # noqa: BLE001 - a failed step is recorded honestly
            session.stepRecords.append({
                "step": step,
                "generated": 0,
                "error": f"{type(exc).__name__}: {exc}"[:400],
            })
            session.status = "stopped"
            session.stopReason = "generator_error"
            break

        step_candidates: list[PromptCandidate] = []
        for index, text in enumerate(texts, start=1):
            if evaluated >= int(config.maxEvaluatedCandidates):
                session.stopReason = "max_evaluated"
                break
            candidate = await _score(text, step=step, index=index, source="optimizer")
            step_candidates.append(candidate)
            if candidate.measured and candidate.score is not None:
                current_best = session.best_score()
                if current_best is None or float(candidate.score) > current_best:
                    session.bestId = candidate.id
            if config.maxWallClockSeconds is not None and (
                clock() - started
            ) >= float(config.maxWallClockSeconds):
                session.stopReason = "max_wall_clock"
                break

        measured = [item for item in step_candidates if item.measured]
        best = session.best_score()
        session.stepRecords.append({
            "step": step,
            "generated": len(texts),
            "scored": len(measured),
            "bestScore": best,
            "meanScore": (
                round(sum(float(item.score or 0.0) for item in measured) / len(measured), 6)
                if measured else None
            ),
            "candidates": [item.id for item in step_candidates],
        })

        _persist()

        if session.stopReason in ("max_evaluated", "max_wall_clock"):
            session.status = "stopped"
            break

        if config.maxCostUsd is not None:
            cost = session.cost_usd()
            if cost is not None and cost >= float(config.maxCostUsd):
                session.status = "stopped"
                session.stopReason = "max_cost"
                break
        if config.maxTokens is not None:
            tokens = session.total_tokens()
            if tokens is not None and tokens >= int(config.maxTokens):
                session.status = "stopped"
                session.stopReason = "max_tokens"
                break

        if best is None:
            stale_steps += 1
        elif previous_best is None or best > previous_best + float(config.plateau):
            previous_best = best
            stale_steps = 0
        else:
            stale_steps += 1
        if stale_steps >= int(config.patience):
            session.status = "stopped"
            session.stopReason = "plateau"
            break

    if session.status == "running":
        session.status = "completed"
        session.stopReason = session.stopReason or "max_steps"
    session.updatedAt = _now()
    _persist()
    return session


__all__ = ["PromptSession", "ScorerLike", "run_prompt_optimization"]
