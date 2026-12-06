"""Data contracts for the Prompt Lab.

Everything here is data-only. A candidate is natural-language text for ONE
bounded target; it is never authority, never a tool allowlist and never a
permission. The target carries the immutable text around the optimisable block,
so a candidate can only replace the block it was given.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any, Optional

from ..models import HarnessSnapshot

TARGET_KINDS: tuple[str, ...] = (
    "system_block",
    "system_prompt",
    "tool_guidance",
    "subagent_prompt",
    "task_instruction",
    "skill_instruction",
)

#: Targets that must never be optimised. This is a policy guard, not a naming
#: convention: the opportunity layer refuses any target whose id starts with one
#: of these prefixes or whose kind is not a prompt kind.
PROTECTED_TARGET_PREFIXES: tuple[str, ...] = (
    "safety.",
    "policy.",
    "permission.",
    "guardrail.",
    "finance.authority.",
    "tool.allowlist.",
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _digest(text: str) -> str:
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()


def score_bucket(score: Optional[float], buckets: int = 100) -> Optional[int]:
    """An integer score bucket, or None when the score was never measured."""
    if score is None:
        return None
    try:
        value = max(0.0, min(1.0, float(score)))
    except (TypeError, ValueError):
        return None
    count = max(1, int(buckets))
    return int(round(value * count))


def clone_snapshot(snapshot: HarnessSnapshot, **changes: Any) -> HarnessSnapshot:
    """Copy a validated snapshot and apply only the named field changes."""
    payload = snapshot.to_dict(include_digest=False)
    payload.update(changes)
    return HarnessSnapshot(**payload)


@dataclass(frozen=True)
class PromptTarget:
    """One bounded, optimisable prompt surface.

    ``baseText`` is the CURRENT text of the optimisable block. For a
    ``system_block`` target, ``immutablePrefix + baseText + immutableSuffix``
    reconstructs the full system prompt. For ``tool_guidance`` and
    ``subagent_prompt`` the field maps directly to the snapshot field. For
    ``task_instruction`` the text is inserted into a task prompt by the scorer.
    """

    id: str
    kind: str
    baseText: str
    slot: str = "system_block"
    immutablePrefix: str = ""
    immutableSuffix: str = ""
    maxChars: int = 4_000
    description: str = ""
    requiredInvariants: tuple[str, ...] = ()
    optimizable: bool = True

    def __post_init__(self) -> None:
        if self.kind not in TARGET_KINDS:
            raise ValueError(f"unknown prompt target kind {self.kind!r}")
        if not str(self.id or "").strip():
            raise ValueError("prompt target id is required")
        if int(self.maxChars) <= 0:
            raise ValueError("maxChars must be positive")
        if len(self.baseText or "") > int(self.maxChars):
            raise ValueError("baseText exceeds maxChars")

    @property
    def protected(self) -> bool:
        return (
            not self.optimizable
            or any(self.id.startswith(prefix) for prefix in PROTECTED_TARGET_PREFIXES)
        )

    def render(self, text: str) -> str:
        """The full prompt text after the optimisable block is replaced."""
        value = str(text or "")
        if self.kind == "system_block":
            return f"{self.immutablePrefix}{value}{self.immutableSuffix}"
        return value

    def snapshot_for(self, base: HarnessSnapshot, text: str) -> HarnessSnapshot:
        """Return a validated snapshot whose only prompt field is the candidate."""
        if self.protected:
            raise ValueError(f"target {self.id!r} is protected and cannot be varied")
        if self.kind == "system_block":
            return clone_snapshot(base, systemPrompt=self.render(text))
        if self.kind == "system_prompt":
            return clone_snapshot(base, systemPrompt=str(text))
        if self.kind == "tool_guidance":
            return clone_snapshot(base, toolGuidance=str(text))
        if self.kind == "subagent_prompt":
            value = str(text or "").strip()
            return clone_snapshot(base, subagentPrompt=value or None)
        if self.kind in ("task_instruction", "skill_instruction"):
            return base
        raise ValueError(f"unknown prompt target kind {self.kind!r}")

    def apply_to_task(self, task: Any, text: str) -> Any:
        """Return a task copy with the instruction inserted, for task_instruction."""
        if self.kind != "task_instruction":
            return task
        payload = dict(getattr(task, "input", {}) or {})
        base_prompt = str(payload.get("prompt") or getattr(task, "name", ""))
        placement = str(self.slot or "user_prefix")
        if placement == "user_suffix":
            prompt = f"{base_prompt}\n\n{text}".strip()
        elif placement == "user_prefix":
            prompt = f"{text}\n\n{base_prompt}".strip()
        else:
            prompt = f"{base_prompt}\n\n{text}".strip()
        payload["prompt"] = prompt
        return replace(task, input=payload)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "slot": self.slot,
            "baseText": self.baseText,
            "immutablePrefix": self.immutablePrefix,
            "immutableSuffix": self.immutableSuffix,
            "maxChars": int(self.maxChars),
            "description": self.description,
            "requiredInvariants": list(self.requiredInvariants),
            "optimizable": bool(self.optimizable),
        }


@dataclass
class PromptCandidate:
    """One generated prompt and its measured score history."""

    id: str
    sessionId: str
    step: int
    targetId: str
    text: str
    digest: str = ""
    parentIds: tuple[str, ...] = ()
    source: str = "optimizer"
    score: Optional[float] = None
    measured: bool = False
    runId: Optional[str] = None
    trials: int = 1
    costUsd: Optional[float] = None
    totalTokens: Optional[int] = None
    status: str = "proposed"
    violations: tuple[str, ...] = ()
    rationale: str = ""
    createdAt: str = field(default_factory=_now)

    def __post_init__(self) -> None:
        if not self.digest:
            self.digest = _digest(self.text)
        if not self.measured:
            self.score = None
        self.parentIds = tuple(str(item) for item in (self.parentIds or ()) if str(item))
        self.violations = tuple(str(item) for item in (self.violations or ()) if str(item))

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "sessionId": self.sessionId,
            "step": int(self.step),
            "targetId": self.targetId,
            "text": self.text,
            "digest": self.digest,
            "parentIds": list(self.parentIds),
            "source": self.source,
            "score": self.score,
            "measured": bool(self.measured),
            "runId": self.runId,
            "trials": int(self.trials),
            "costUsd": self.costUsd,
            "totalTokens": self.totalTokens,
            "status": self.status,
            "violations": list(self.violations),
            "rationale": self.rationale,
            "createdAt": self.createdAt,
        }

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> "PromptCandidate":
        return cls(
            id=str(payload["id"]),
            sessionId=str(payload.get("sessionId") or ""),
            step=int(payload.get("step") or 0),
            targetId=str(payload.get("targetId") or ""),
            text=str(payload.get("text") or ""),
            digest=str(payload.get("digest") or ""),
            parentIds=tuple(payload.get("parentIds") or ()),
            source=str(payload.get("source") or "optimizer"),
            score=payload.get("score"),
            measured=bool(payload.get("measured")),
            runId=payload.get("runId"),
            trials=int(payload.get("trials") or 1),
            costUsd=payload.get("costUsd"),
            totalTokens=payload.get("totalTokens"),
            status=str(payload.get("status") or "proposed"),
            violations=tuple(payload.get("violations") or ()),
            rationale=str(payload.get("rationale") or ""),
            createdAt=str(payload.get("createdAt") or _now()),
        )


@dataclass
class PromptTrajectory:
    """The scored candidates for one target, newest last, sorted on demand."""

    targetId: str
    candidates: list[PromptCandidate] = field(default_factory=list)
    scoreBuckets: int = 100

    def measured(self) -> list[PromptCandidate]:
        return [item for item in self.candidates if item.measured and item.score is not None]

    def ranked(self) -> list[PromptCandidate]:
        """Ascending score (OPRO order); unmeasured entries stay at the end."""
        measured = sorted(
            self.measured(),
            key=lambda item: (float(item.score or 0.0), item.createdAt, item.id),
        )
        unmeasured = [item for item in self.candidates if not item.measured]
        return measured + unmeasured

    def best(self) -> Optional[PromptCandidate]:
        ranked = self.measured()
        if not ranked:
            return None
        return max(ranked, key=lambda item: (float(item.score or 0.0), item.createdAt, item.id))

    def for_meta_prompt(self, bestK: int) -> list[PromptCandidate]:
        """The best K measured candidates, ascending, exactly as the paper does."""
        ranked = self.measured()
        if bestK <= 0:
            return []
        top = ranked[-max(1, int(bestK)):]
        return sorted(top, key=lambda item: (float(item.score or 0.0), item.createdAt, item.id))

    def append(self, candidate: PromptCandidate) -> None:
        self.candidates.append(candidate)

    def scores(self) -> list[float]:
        return [float(item.score or 0.0) for item in self.measured()]

    def best_score(self) -> Optional[float]:
        best = self.best()
        return None if best is None else float(best.score or 0.0)

    def to_dict(self) -> dict[str, Any]:
        return {
            "targetId": self.targetId,
            "scoreBuckets": int(self.scoreBuckets),
            "candidates": [item.to_dict() for item in self.candidates],
        }


def system_block_target(
    target_id: str,
    base_prompt: str,
    block_text: str,
    *,
    description: str = "",
    maxChars: int = 4_000,
    requiredInvariants: tuple[str, ...] = (),
) -> PromptTarget:
    """Build a target that replaces ONE exact block inside a system prompt.

    The block must occur exactly once. The surrounding text is stored as the
    immutable prefix/suffix, so a candidate can never rewrite it.
    """
    full = str(base_prompt or "")
    block = str(block_text or "")
    if not block:
        raise ValueError("the system block must not be empty")
    first = full.find(block)
    if first < 0 or full.find(block, first + 1) >= 0:
        raise ValueError("the system block must occur exactly once")
    return PromptTarget(
        id=target_id,
        kind="system_block",
        baseText=block,
        slot="system_block",
        immutablePrefix=full[:first],
        immutableSuffix=full[first + len(block):],
        maxChars=maxChars,
        description=description,
        requiredInvariants=requiredInvariants,
    )


def system_prompt_target(
    target_id: str,
    base_prompt: str,
    *,
    description: str = "",
    maxChars: int = 50_000,
    requiredInvariants: tuple[str, ...] = (),
) -> PromptTarget:
    """A whole-system-prompt target. Prefer a bounded system_block target."""
    return PromptTarget(
        id=target_id,
        kind="system_prompt",
        baseText=str(base_prompt or ""),
        slot="system_prompt",
        maxChars=maxChars,
        description=description,
        requiredInvariants=requiredInvariants,
        optimizable=True,
    )


def tool_guidance_target(
    target_id: str,
    base: HarnessSnapshot,
    *,
    description: str = "Bounded tool guidance appended to the system prompt.",
    maxChars: int = 4_000,
    requiredInvariants: tuple[str, ...] = (),
) -> PromptTarget:
    return PromptTarget(
        id=target_id,
        kind="tool_guidance",
        baseText=str(base.toolGuidance or ""),
        slot="tool_guidance",
        maxChars=maxChars,
        description=description,
        requiredInvariants=requiredInvariants,
    )


def subagent_prompt_target(
    target_id: str,
    base: HarnessSnapshot,
    *,
    description: str = "Bounded prompt inherited by a delegated child.",
    maxChars: int = 4_000,
    requiredInvariants: tuple[str, ...] = (),
) -> PromptTarget:
    return PromptTarget(
        id=target_id,
        kind="subagent_prompt",
        baseText=str(base.subagentPrompt or ""),
        slot="subagent_prompt",
        maxChars=maxChars,
        description=description,
        requiredInvariants=requiredInvariants,
    )


def task_instruction_target(
    target_id: str,
    base_text: str = "",
    *,
    slot: str = "user_prefix",
    description: str = "Instruction inserted into an evaluation task prompt.",
    maxChars: int = 2_000,
    requiredInvariants: tuple[str, ...] = (),
) -> PromptTarget:
    return PromptTarget(
        id=target_id,
        kind="task_instruction",
        baseText=str(base_text or ""),
        slot=slot,
        maxChars=maxChars,
        description=description,
        requiredInvariants=requiredInvariants,
    )


def skill_instruction_target(
    target_id: str,
    base_text: str = "",
    *,
    description: str = "Bounded procedure text for one inert skill draft.",
    maxChars: int = 20_000,
    requiredInvariants: tuple[str, ...] = (),
) -> PromptTarget:
    """A skill procedure target.

    The scorer must be given an explicit skill evaluator: a skill instruction is
    evaluated by the skill execution tier, never by silently substituting it into
    the agent system prompt. Without that evaluator the candidate is UNMEASURED.
    """
    return PromptTarget(
        id=target_id,
        kind="skill_instruction",
        baseText=str(base_text or ""),
        slot="skill_instruction",
        maxChars=maxChars,
        description=description,
        requiredInvariants=requiredInvariants,
    )


__all__ = [
    "PROTECTED_TARGET_PREFIXES",
    "PromptCandidate",
    "PromptTarget",
    "PromptTrajectory",
    "TARGET_KINDS",
    "clone_snapshot",
    "score_bucket",
    "skill_instruction_target",
    "subagent_prompt_target",
    "system_block_target",
    "system_prompt_target",
    "task_instruction_target",
    "tool_guidance_target",
]
