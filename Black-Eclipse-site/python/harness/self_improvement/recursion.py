"""One bounded recursive RSL experiment: k typed candidates from one observation.

This is the R7 conductor, not a second loop. It proposes typed variants from
operator/agent-supplied ops, verifies each independently through the caller's
existing verifier, records an anonymous selection, attempts a conservative
composition, and persists ONE `EvaluationRun` with the evidence. It never
activates a change and never consumes an approval.

`k=1` remains the trivial path. `k` counts against the caller's daily budget;
the existing `RSLLoop` budget and lease semantics are unchanged for single
experiments.
"""

from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import tempfile
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping, Optional, Sequence

from ..evaluation.config import GRADER_API_VERSION
from ..evaluation.contrast import render_evidence_bundle
from ..evaluation.provenance import AGENT_VERSION, repository_commit
from ..persistence import now_iso
from . import composition, proposer, selection

VerifyFn = Callable[[proposer.CandidateProposal], Any]
RoundProposeFn = Callable[[int, Optional[dict[str, Any]], Sequence[dict[str, Any]]], Any]


class BudgetIdentityError(AssertionError):
    """Raised when a recursive ledger has duplicate labels or mismatched counts."""


@dataclass
class LedgerEntry:
    kind: str
    label: str
    cost_usd: float = 0.0
    cached: bool = False
    attempts: int = 1


@dataclass
class RecursionLedger:
    """Duplicate-aware rollout/session budget accounting for recursive runs."""

    mode: str
    task_id: str
    k: int
    entries: list[LedgerEntry] = field(default_factory=list)

    def rollout(self, label: str, cost_usd: float = 0.0, *, cached: bool = False) -> None:
        self.entries.append(LedgerEntry("rollout", str(label), float(cost_usd or 0.0), cached))

    def session(
        self,
        label: str,
        cost_usd: float = 0.0,
        *,
        cached: bool = False,
        attempts: int = 1,
    ) -> None:
        self.entries.append(
            LedgerEntry("session", str(label), float(cost_usd or 0.0), cached, max(1, int(attempts)))
        )

    @property
    def R(self) -> int:
        return sum(1 for entry in self.entries if entry.kind == "rollout")

    @property
    def P(self) -> int:
        return sum(1 for entry in self.entries if entry.kind == "session")

    def labels(self, kind: str) -> list[str]:
        return [entry.label for entry in self.entries if entry.kind == kind]

    def duplicate_labels(self) -> list[str]:
        rl, sl = self.labels("rollout"), self.labels("session")
        return sorted(
            {label for label in rl if rl.count(label) > 1}
            | {label for label in sl if sl.count(label) > 1}
        )

    def assert_identity(
        self,
        *,
        expected_rollouts: Optional[int] = None,
        expected_sessions: Optional[int] = None,
    ) -> None:
        """Check duplicate labels BEFORE counts so silent overwrites never pass."""
        dupes = self.duplicate_labels()
        if dupes:
            raise BudgetIdentityError(
                f"{self.mode}-{self.k} {self.task_id}: DUPLICATE labels {dupes} -- "
                "two stages wrote the same label"
            )
        if expected_rollouts is not None and self.R != int(expected_rollouts):
            raise BudgetIdentityError(
                f"{self.mode}-{self.k} {self.task_id}: R={self.R} (want {expected_rollouts})"
            )
        if expected_sessions is not None and self.P != int(expected_sessions):
            raise BudgetIdentityError(
                f"{self.mode}-{self.k} {self.task_id}: P={self.P} (want {expected_sessions})"
            )

    def to_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "taskId": self.task_id,
            "k": int(self.k),
            "R": self.R,
            "P": self.P,
            "costUsd": round(sum(entry.cost_usd for entry in self.entries), 6),
            "rollouts": self.labels("rollout"),
            "sessions": self.labels("session"),
            "duplicateLabels": self.duplicate_labels(),
        }


def ops_diversity(candidates: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """Pairwise line-Jaccard across candidate op payloads to detect collapse."""
    items = [c for c in candidates or () if isinstance(c, Mapping)]
    if len(items) < 2:
        return {"n": len(items), "n_distinct": len(items), "mean_line_jaccard": 1.0}

    def _lines(item: Mapping[str, Any]) -> set[str]:
        rendered = json.dumps(item.get("ops") or [], sort_keys=True, default=str)
        return {line.strip() for line in rendered.splitlines() if line.strip()}

    sets = [_lines(item) for item in items]
    sims: list[float] = []
    for i in range(len(sets)):
        for j in range(i + 1, len(sets)):
            union = sets[i] | sets[j]
            sims.append(len(sets[i] & sets[j]) / len(union) if union else 1.0)
    distinct = len({
        json.dumps(item.get("ops") or [], sort_keys=True, default=str)
        for item in items
    })
    return {
        "n": len(items),
        "n_distinct": distinct,
        "mean_line_jaccard": round(sum(sims) / len(sims), 4),
    }


def budgeted_k(
    k: int,
    *,
    started_today: int = 0,
    max_per_day: Optional[int] = None,
) -> dict[str, Any]:
    """How many candidate experiments the daily budget allows right now.

    `k` is a cost cap, not a promise: a recursive experiment stops at the
    remaining daily allowance. A budget of zero refuses the experiment rather
    than silently running a different one.
    """
    requested = max(1, int(k))
    if max_per_day is None:
        return {
            "requested": requested, "allowed": requested,
            "remaining": None, "refused": False,
        }
    remaining = max(0, int(max_per_day) - max(0, int(started_today)))
    allowed = min(requested, remaining)
    return {
        "requested": requested,
        "allowed": allowed,
        "remaining": remaining,
        "refused": allowed < 1,
    }


async def _resolve(value: Any) -> Any:
    if inspect.isawaitable(value):
        return await value
    return value


def _number(value: Any, *, integer: bool = False) -> Any:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return int(value) if integer else float(value)


def _usage(result: Mapping[str, Any], key: str) -> Any:
    """Read an optional usage number from a verifier result.

    A verifier may report the cost directly (`costUsd` / `cost`) or inside the
    measured aggregates of a suite (`metrics.aggregates.cost`). Absent stays
    None (UNKNOWN) - never a fabricated zero.
    """
    for name in ("costUsd", "cost") if key == "cost" else ("totalTokens", "tokens"):
        value = result.get(name)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return value
    metrics = result.get("metrics")
    if isinstance(metrics, Mapping):
        aggregates = metrics.get("aggregates")
        if isinstance(aggregates, Mapping):
            value = aggregates.get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return value
    return None


def _normalised_result(result: Any) -> dict[str, Any]:
    result = dict(result) if isinstance(result, Mapping) else {}
    answered = result.get("answered") is not False and result.get("passed") is not None
    return {
        "answered": answered,
        "passed": bool(result.get("passed")) if answered else False,
        "score": selection.result_score(result),
        "benchmark": str(result.get("benchmark") or "UNMEASURED").upper(),
        "runId": result.get("runId"),
        "cause": str(result.get("cause") or ("no_answer" if not answered else "")) or None,
        # Optional real usage from the verifier; absent stays None (UNKNOWN),
        # never a fabricated zero.
        "costUsd": _number(_usage(result, "cost")),
        "totalTokens": _number(_usage(result, "totalTokens"), integer=True),
    }


def _checksum(candidate: Mapping[str, Any], proposals: Sequence[proposer.CandidateProposal]) -> str:
    raw = json.dumps(
        {
            "proposalId": candidate.get("id"),
            "signature": candidate.get("signature"),
            "variants": [proposal.to_dict() for proposal in proposals],
        },
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _append_event(
    run_store: Any,
    source_run_id: Optional[str],
    *,
    payload: Mapping[str, Any],
) -> None:
    if run_store is None or not source_run_id:
        return
    try:
        events = run_store.list_events(source_run_id)
        seq = max((int(event.get("seq") or 0) for event in events), default=0) + 1
        run_store.append_event(
            source_run_id, "self_improvement.experiment_completed", seq, dict(payload),
        )
    except Exception:  # noqa: BLE001 - recording must not undo the experiment
        pass


async def run_recursive(
    candidate: Mapping[str, Any],
    *,
    verify_fn: VerifyFn,
    k: int = 1,
    variants: Optional[Sequence[Mapping[str, Any]]] = None,
    seed: int = 0,
    max_parallel: int = 1,
    actor: Any = None,
    novelty_min: float = 0.0,
    measure: Optional[composition.Measurement] = None,
    trajectories: Optional[Mapping[str, Any]] = None,
    evidence_dir: Optional[Path | str] = None,
    started_today: int = 0,
    max_per_day: Optional[int] = None,
    eval_store: Any = None,
    run_store: Any = None,
    record: bool = True,
    record_attempts: bool = True,
) -> dict[str, Any]:
    """Run one recursive experiment and return its bounded record.

    The caller owns verification (the existing tests-only code verifier or the
    measured surface verifier). A verification exception is recorded as a
    non-answer with its cause, never as a pass. A verdict leak in a contrast
    bundle raises `VerdictLeakError` — a hard error, not a warning.
    """
    budget = budgeted_k(k, started_today=started_today, max_per_day=max_per_day)
    if budget["refused"]:
        return {
            "refused": True,
            "reason": "daily_budget",
            "budget": budget,
            "selection": None,
            "composition": None,
        }

    try:
        proposals = proposer.propose_many(
            candidate, int(budget["allowed"]), variants=variants, actor=actor,
            novelty_min=novelty_min,
        )
    except proposer.ProposalRefused as exc:
        return {
            "refused": True,
            "reason": "proposal_refused",
            "code": exc.code,
            "detail": exc.detail,
            "budget": budget,
            "selection": None,
            "composition": None,
        }

    labels = selection.anonymous_labels(
        [proposal.id for proposal in proposals], seed=seed,
    )
    limit = max(1, min(8, int(max_parallel or 1)))
    semaphore = asyncio.Semaphore(limit)

    async def _verify_one(proposal: Any) -> Any:
        async with semaphore:
            try:
                return await _resolve(verify_fn(proposal))
            except Exception as exc:  # noqa: BLE001 - a failed verification is a non-answer
                return {
                    "answered": False,
                    "cause": f"verification_error:{type(exc).__name__}",
                }

    raw_results = await asyncio.gather(
        *(_verify_one(proposal) for proposal in proposals),
    )
    candidates: list[dict[str, Any]] = []
    for proposal, raw in zip(proposals, raw_results):
        normalised = _normalised_result(raw)
        candidates.append({
            "id": proposal.id,
            "label": labels.get(proposal.id),
            "kind": proposal.kind,
            "targetPath": proposal.targetPath,
            "ops": list(proposal.ops),
            **normalised,
        })

    costs = [
        item["costUsd"] for item in candidates
        if item.get("costUsd") is not None
    ]
    tokens = [
        item["totalTokens"] for item in candidates
        if item.get("totalTokens") is not None
    ]
    total_cost = round(sum(costs), 6) if costs else None
    total_tokens = sum(tokens) if tokens else None

    selected = selection.build_selection(candidates, seed=seed)
    composed = await composition.compose_verified(candidates, measure=measure)
    diversity = ops_diversity(candidates)
    ledger = RecursionLedger(
        mode="parallel",
        task_id=str(candidate.get("id") or "anonymous"),
        k=len(proposals),
    )
    for item in candidates:
        lbl = str(item.get("label") or item.get("id"))
        ledger.rollout(lbl, cost_usd=float(item.get("costUsd") or 0.0))
    ledger.assert_identity(expected_rollouts=len(candidates))

    bundle_path: Optional[str] = None
    if trajectories:
        directory = Path(evidence_dir) if evidence_dir else Path(
            tempfile.mkdtemp(prefix="rsl-recursion-")
        )
        render_evidence_bundle(
            directory,
            task_text=str(candidate.get("problemStatement") or candidate.get("title") or ""),
            mission_job=(
                "Compare the independently verified candidates against the "
                "baseline. Cite the trajectory moment behind every claim."
            ),
            trajectories=trajectories,
            baseline_label="base",
            produced={
                item["label"]: json.dumps(
                    {"kind": item.get("kind"), "ops": item.get("ops")}, default=str,
                )
                for item in candidates if item.get("label")
            },
        )
        bundle_path = str(directory)

    run_id = f"rsl-recursive-{uuid.uuid4().hex[:16]}"
    attempt_ids: list[str] = []
    if record and record_attempts and run_store is not None and eval_store is not None and candidate.get("id"):
        from ..code.evolution_store import EvolutionStore  # noqa: PLC0415

        try:
            evolution = EvolutionStore(run_store)
            for proposal, item in zip(proposals, candidates):
                attempt = evolution.save_attempt({
                    "candidateId": candidate.get("id"),
                    "targetPath": proposal.targetPath,
                    "baseDigest": "",
                    "diffDigest": f"{run_id}:{proposal.id}",
                    "proposedOps": list(proposal.ops),
                    "evaluation": {
                        "benchmark": item.get("benchmark"),
                        "answered": item.get("answered"),
                        "passed": item.get("passed"),
                        "score": item.get("score"),
                        "runId": item.get("runId"),
                    },
                    "outcome": "success" if item.get("passed") else "failure",
                    "outcomeReason": item.get("cause") or (
                        "verified" if item.get("passed") else "not_verified"
                    ),
                    "finishedAt": now_iso(),
                })
                attempt_ids.append(str(attempt.get("id")))
        except Exception:  # noqa: BLE001 - the ledger must not undo the experiment
            attempt_ids = []

    payload = {
        "runId": run_id,
        "k": len(proposals),
        "requestedK": int(budget["requested"]),
        "maxParallel": limit,
        "budget": budget,
        "costUsd": total_cost,
        "totalTokens": total_tokens,
        "selection": selected,
        "composition": composed,
        "diversity": diversity,
        "ledger": ledger.to_dict(),
        "attemptIds": attempt_ids,
        "variants": [
            {
                "id": item.get("id"),
                "label": item.get("label"),
                "kind": item.get("kind"),
                "benchmark": item.get("benchmark"),
                "runId": item.get("runId"),
                "answered": item.get("answered"),
            }
            for item in candidates
        ],
        "evidenceBundle": bundle_path,
        "benchmark": composed.get("benchmark", "UNMEASURED"),
    }

    if record and eval_store is not None:
        config = {
            "kind": "rsl-recursion",
            "proposalId": candidate.get("id"),
            "k": len(proposals),
            "requestedK": int(budget["requested"]),
            "maxParallel": limit,
            "seed": int(seed),
            "graderVersion": GRADER_API_VERSION,
            "benchmark": payload["benchmark"],
            "costUsd": total_cost,
            "totalTokens": total_tokens,
        }
        metadata = {
            "kind": "rsl-recursion",
            "proposalId": candidate.get("id"),
            "selection": selected,
            "selectionDigest": selection.selection_digest(selected),
            "composition": composed,
            "attemptIds": attempt_ids,
            "variants": payload["variants"],
            "evidenceBundle": bundle_path,
            "benchmark": payload["benchmark"],
            "costUsd": total_cost,
            "totalTokens": total_tokens,
        }
        eval_store.create_run(
            id=run_id,
            suite="rsl-recursion",
            datasetName="rsl-recursion",
            datasetVersion="1",
            datasetChecksum=_checksum(candidate, proposals),
            tier=0,
            invoker="rsl-recursion",
            agentVersion=AGENT_VERSION,
            gitCommit=repository_commit(),
            config=config,
            metadata=metadata,
            status="completed",
        )
        _append_event(
            run_store,
            str(candidate.get("createdByRunId") or "") or None,
            payload={
                "candidateId": candidate.get("id"),
                "recursiveRunId": run_id,
                "k": len(proposals),
                "decision": composed.get("decision"),
                "benchmark": payload["benchmark"],
            },
        )

    return {**payload, "refused": False}


async def run_sequential(
    candidate: Mapping[str, Any],
    *,
    verify_fn: VerifyFn,
    rounds: int = 2,
    k_per_round: int = 2,
    propose_round: Optional[RoundProposeFn] = None,
    round_variants: Optional[Sequence[Sequence[Mapping[str, Any]]]] = None,
    seed: int = 0,
    max_parallel: int = 2,
    actor: Any = None,
    novelty_min: float = 0.0,
    measure: Optional[composition.Measurement] = None,
    started_today: int = 0,
    max_per_day: Optional[int] = None,
) -> dict[str, Any]:
    """Sequential multi-round recursion (depth): carry checkpoints across rounds.

    Each round `t = 1..rounds` proposes candidates conditioned on the current
    checkpoint and full history of prior rounds, verifies them, composes them,
    and advances the checkpoint only when the new round does not regress on the
    current checkpoint's score. Never self-promotes or bypasses operator gates.
    """
    n_rounds = max(1, int(rounds))
    per_round = max(1, int(k_per_round))
    total_budget = budgeted_k(
        n_rounds * per_round, started_today=started_today, max_per_day=max_per_day
    )
    if total_budget["refused"]:
        return {
            "refused": True,
            "reason": "daily_budget",
            "budget": total_budget,
            "rounds": [],
            "finalCheckpoint": None,
        }

    ledger = RecursionLedger(
        mode="sequential",
        task_id=str(candidate.get("id") or "anonymous"),
        k=n_rounds,
    )
    current_checkpoint: Optional[dict[str, Any]] = None
    history: list[dict[str, Any]] = []
    remaining = int(total_budget["allowed"])

    for round_t in range(1, n_rounds + 1):
        if remaining < 1:
            break
        round_k = min(per_round, remaining)
        variants_for_round: Optional[Sequence[Mapping[str, Any]]] = None
        if propose_round is not None:
            raw_v = propose_round(round_t, current_checkpoint, list(history))
            variants_for_round = await _resolve(raw_v)
        elif round_variants is not None and (round_t - 1) < len(round_variants):
            variants_for_round = round_variants[round_t - 1]

        ledger.session(f"r{round_t}.propose")
        round_res = await run_recursive(
            candidate,
            verify_fn=verify_fn,
            k=round_k,
            variants=variants_for_round,
            seed=int(seed) + round_t,
            max_parallel=max_parallel,
            actor=actor,
            novelty_min=novelty_min,
            measure=measure,
            record=False,
            record_attempts=False,
        )
        if round_res.get("refused"):
            history.append({
                "round": round_t,
                "refused": True,
                "reason": round_res.get("reason"),
                "keptCheckpoint": True,
                "checkpoint": current_checkpoint,
            })
            continue

        remaining -= int(round_res.get("k") or 0)
        for variant in round_res.get("variants") or []:
            ledger.rollout(f"r{round_t}.{variant.get('label') or variant.get('id')}")

        composed = round_res.get("composition") or {}
        selected = round_res.get("selection") or {}
        candidate_checkpoint: Optional[dict[str, Any]] = None
        candidate_score: Optional[float] = None
        if composed.get("decision") == "composed":
            candidate_checkpoint = {
                "round": round_t,
                "source": "composed",
                "label": f"c{round_t}",
                "ops": composed.get("composedOps"),
                "score": composed.get("composedScore"),
                "benchmark": composed.get("benchmark"),
            }
            candidate_score = composed.get("composedScore")
        elif selected and not selected.get("fallback"):
            chosen_id = selected.get("chosen")
            candidate_score = composed.get("bestSingleScore")
            candidate_checkpoint = {
                "round": round_t,
                "source": "selected",
                "label": f"c{round_t}",
                "chosenId": chosen_id,
                "chosenLabel": selected.get("chosenLabel"),
                "score": candidate_score,
                "benchmark": selected.get("benchmark"),
            }

        kept_checkpoint = False
        if candidate_checkpoint is None:
            kept_checkpoint = True
        elif current_checkpoint is None:
            current_checkpoint = candidate_checkpoint
        else:
            prev_score = current_checkpoint.get("score")
            if prev_score is not None and candidate_score is not None:
                if float(candidate_score) > float(prev_score):
                    current_checkpoint = candidate_checkpoint
                else:
                    kept_checkpoint = True
            elif prev_score is None and candidate_score is not None:
                current_checkpoint = candidate_checkpoint
            else:
                kept_checkpoint = True

        history.append({
            "round": round_t,
            "refused": False,
            "k": round_res.get("k"),
            "selection": selected,
            "composition": composed,
            "diversity": round_res.get("diversity"),
            "keptCheckpoint": kept_checkpoint,
            "checkpoint": current_checkpoint,
        })

    ledger.assert_identity()
    return {
        "refused": False,
        "mode": "sequential",
        "roundsRequested": n_rounds,
        "roundsCompleted": len(history),
        "rounds": history,
        "finalCheckpoint": current_checkpoint,
        "ledger": ledger.to_dict(),
    }


__all__ = [
    "BudgetIdentityError",
    "LedgerEntry",
    "RecursionLedger",
    "RoundProposeFn",
    "VerifyFn",
    "budgeted_k",
    "ops_diversity",
    "run_recursive",
    "run_sequential",
]
