"""Score a prompt candidate through the existing evaluator.

This module is the only bridge from prompt text to a measured score. It builds a
validated ``HarnessSnapshot`` from the target, runs the REAL evaluation graph
through ``CandidateAgentInvoker``, and reads the same ``task_success`` aggregate
the rest of RSL uses. It never invents a score: an unmeasured run stays
unmeasured.
"""

from __future__ import annotations

import hashlib
import inspect
import json
from dataclasses import dataclass
from typing import Any, Optional

from ...evaluation.candidate_invoker import CandidateAgentInvoker
from ...evaluation.runner import EvaluationRunner
from ...evaluation.store import EvaluationStore
from ...evaluation.tasks import dataset_checksum
from ..models import HarnessSnapshot
from .contract import PromptTarget
from .validator import validate_snapshot_authority


@dataclass(frozen=True)
class PromptScore:
    value: Optional[float]
    measured: bool
    run_id: Optional[str] = None
    trials: int = 1
    measured_trials: int = 0
    cost_usd: Optional[float] = None
    total_tokens: Optional[int] = None
    latency_ms: Optional[float] = None
    tier: int = 0
    unmeasured_reason: Optional[str] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "value": self.value,
            "measured": self.measured,
            "runId": self.run_id,
            "trials": int(self.trials),
            "measuredTrials": int(self.measured_trials),
            "costUsd": self.cost_usd,
            "totalTokens": self.total_tokens,
            "latencyMs": self.latency_ms,
            "tier": int(self.tier),
            "unmeasuredReason": self.unmeasured_reason,
        }


def _sum_optional(values: list[Optional[float]]) -> Optional[float]:
    if not values or any(value is None for value in values):
        return None
    return round(sum(float(value) for value in values if value is not None), 6)


def _cache_key(
    candidate_digest: str,
    target: PromptTarget,
    tasks: list[Any],
    *,
    live: bool,
    model: str,
    provider: str,
    trials: int,
    seed: Optional[int],
) -> str:
    payload = {
        "candidateDigest": candidate_digest,
        "targetId": target.id,
        "targetKind": target.kind,
        "taskIds": [str(getattr(task, "id", "")) for task in tasks],
        "taskVersions": [int(getattr(task, "version", 1) or 1) for task in tasks],
        "live": bool(live),
        "model": model,
        "provider": provider,
        "trials": int(trials),
        "seed": seed,
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _tasks_for(target: PromptTarget, tasks: list[Any], text: str) -> list[Any]:
    if target.kind != "task_instruction":
        return list(tasks)
    return [target.apply_to_task(task, text) for task in tasks]


class PromptScorer:
    """Measure candidates on a fixed task set, with an in-memory score cache."""

    def __init__(
        self,
        store: Any,
        *,
        base: HarnessSnapshot,
        eval_store: Optional[EvaluationStore] = None,
        skill_store: Any = None,
        live: bool = False,
        model_settings: Any = None,
        skill_evaluator: Any = None,
    ) -> None:
        self.store = store
        self.base = base
        self.eval_store = eval_store or EvaluationStore(store)
        self.skill_store = skill_store
        self.live = bool(live)
        self.model_settings = model_settings
        self.skill_evaluator = skill_evaluator
        self._cache: dict[str, PromptScore] = {}

    @property
    def model_identity(self) -> tuple[str, str]:
        if self.model_settings is None:
            return "", ""
        return (
            str(getattr(self.model_settings, "provider", "") or ""),
            str(getattr(self.model_settings, "model", "") or ""),
        )

    async def _score_skill(
        self,
        *,
        target: PromptTarget,
        text: str,
        tasks: list[Any],
        session_id: str,
        candidate_id: str,
    ) -> PromptScore:
        """Delegate a skill procedure to the skill execution tier.

        The evaluator is injected because a skill instruction is measured by
        running the skill's own cases, not by editing the agent system prompt.
        No evaluator means UNMEASURED, never a fabricated skill score.
        """
        if self.skill_evaluator is None:
            return PromptScore(
                value=None, measured=False,
                unmeasured_reason="skill evaluator is not configured",
            )
        try:
            result = self.skill_evaluator(
                target=target, text=text, tasks=tasks,
                session_id=session_id, candidate_id=candidate_id,
            )
            if inspect.isawaitable(result):
                result = await result
        except Exception as exc:  # noqa: BLE001 - evaluator failure is unmeasured
            return PromptScore(
                value=None, measured=False,
                unmeasured_reason=f"skill_evaluator_error:{type(exc).__name__}:{exc}"[:400],
            )
        if isinstance(result, PromptScore):
            return result
        if isinstance(result, dict):
            return PromptScore(
                value=result.get("value"),
                measured=bool(result.get("measured")),
                run_id=result.get("runId") or result.get("run_id"),
                trials=int(result.get("trials") or 1),
                measured_trials=int(result.get("measuredTrials") or 0),
                cost_usd=result.get("costUsd"),
                total_tokens=result.get("totalTokens"),
                tier=int(result.get("tier") or 0),
                unmeasured_reason=result.get("unmeasuredReason"),
            )
        return PromptScore(
            value=None, measured=False,
            unmeasured_reason="skill evaluator returned an unsupported result",
        )

    async def score(
        self,
        *,
        target: PromptTarget,
        text: str,
        tasks: list[Any],
        trials: int = 1,
        seed: Optional[int] = None,
        temperature: Optional[float] = None,
        split: str = "optimization",
        session_id: str = "",
        candidate_id: str = "",
        dataset_name: str = "prompt_optimization_v1",
        dataset_version: str = "1",
    ) -> PromptScore:
        digest = hashlib.sha256(str(text or "").encode("utf-8")).hexdigest()
        provider, model = self.model_identity
        key = _cache_key(
            digest, target, tasks, live=self.live, model=model, provider=provider,
            trials=trials, seed=seed,
        )
        if key in self._cache:
            return self._cache[key]

        if target.kind == "skill_instruction":
            score = await self._score_skill(
                target=target, text=text, tasks=tasks,
                session_id=session_id, candidate_id=candidate_id,
            )
            self._cache[key] = score
            return score

        snapshot = target.snapshot_for(self.base, text)
        violations = validate_snapshot_authority(self.base, snapshot)
        if violations:
            score = PromptScore(
                value=None, measured=False, unmeasured_reason="authority:" + ",".join(violations),
            )
            self._cache[key] = score
            return score

        scored_tasks = _tasks_for(target, tasks, text)
        try:
            invoker = CandidateAgentInvoker(
                self.store, snapshot, base=self.base, skill_store=self.skill_store,
                live=self.live, model_settings=self.model_settings,
            )
        except Exception as exc:  # noqa: BLE001 - a refused snapshot is unmeasured
            score = PromptScore(
                value=None, measured=False,
                unmeasured_reason=f"snapshot_refused:{type(exc).__name__}:{exc}"[:400],
            )
            self._cache[key] = score
            return score

        runner = EvaluationRunner(self.store, invoker=invoker, eval_store=self.eval_store)
        try:
            suite = await runner.run_suite(
                scored_tasks,
                dataset_name=str(dataset_name or "prompt_optimization_v1"),
                dataset_version=str(dataset_version or "1"),
                dataset_checksum=dataset_checksum(scored_tasks),
                suite="prompt-lab",
                trials=max(1, int(trials)),
                tier=2 if self.live else 0,
                persist=True,
                split=split,
                seed=seed,
                temperature=temperature,
                metadata={
                    "kind": "prompt-lab",
                    "sessionId": session_id,
                    "candidateId": candidate_id,
                    "targetId": target.id,
                    "targetKind": target.kind,
                    "promptDigest": digest,
                    "live": bool(self.live),
                },
                extra_config={
                    "kind": "prompt-lab",
                    "sessionId": session_id,
                    "candidateId": candidate_id,
                    "targetId": target.id,
                    "promptDigest": digest,
                },
            )
        except Exception as exc:  # noqa: BLE001 - an evaluator failure is not a score
            score = PromptScore(
                value=None, measured=False,
                unmeasured_reason=f"evaluation_error:{type(exc).__name__}:{exc}"[:400],
            )
            self._cache[key] = score
            return score

        value = suite.aggregates.get("task_success")
        measured = value is not None and suite.measured_trials > 0
        costs = [
            trial.score.cost
            for task in suite.tasks for trial in task.trials
            if not trial.unmeasured
        ]
        tokens = [
            trial.score.total_tokens
            for task in suite.tasks for trial in task.trials
            if not trial.unmeasured
        ]
        latencies = [
            trial.score.latency_ms
            for task in suite.tasks for trial in task.trials
            if not trial.unmeasured and trial.score.latency_ms is not None
        ]
        score = PromptScore(
            value=float(value) if measured and value is not None else None,
            measured=bool(measured),
            run_id=suite.run_id,
            trials=max(1, int(trials)) * len(scored_tasks),
            measured_trials=suite.measured_trials,
            cost_usd=_sum_optional([c for c in costs]),
            total_tokens=(
                sum(int(item) for item in tokens if item is not None)
                if tokens and all(item is not None for item in tokens) else None
            ),
            latency_ms=round(sum(latencies), 3) if latencies else None,
            tier=suite.tier,
            unmeasured_reason=(
                None if measured else "no measured trials in the evaluation run"
            ),
        )
        self._cache[key] = score
        return score


__all__ = ["PromptScore", "PromptScorer"]
