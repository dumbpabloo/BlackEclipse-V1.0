"""Phase 8 trigger adapters: turn recorded failures into opportunities.

This is the missing automatic collector. It reads the REAL evaluation failure
ledger, counts failures per category, and emits the same deterministic
`OptimizationOpportunity` the operator/API path uses. It never starts a session,
never calls a model and never activates.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from .contract import PromptTarget
from .opportunity import (
    OpportunityPolicy,
    OptimizationOpportunity,
    OptimizationSignals,
    evaluate_opportunity,
)


@dataclass(frozen=True)
class FailureTrigger:
    target: PromptTarget
    categories: tuple[str, ...] = ()
    minFailures: int = 3
    volumePerWeek: float = 12.0
    headroom: float = 0.1
    measurability: float = 0.9
    risk: float = 0.2
    confidence: float = 0.8
    estimatedCostUsd: float = 1.0

    def matches(self, category: str) -> bool:
        return not self.categories or category in self.categories


@dataclass
class TriggerResult:
    opportunities: list[OptimizationOpportunity] = field(default_factory=list)
    ignored: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "opportunities": [item.to_dict() for item in self.opportunities],
            "ignored": list(self.ignored),
        }


def opportunities_from_failures(
    eval_store: Any,
    triggers: Iterable[FailureTrigger],
    *,
    policy: Optional[OpportunityPolicy] = None,
    window: str = "",
    limit: int = 500,
) -> TriggerResult:
    """Create one opportunity per trigger whose failure count clears its floor."""
    failures = eval_store.list_failures(limit=max(1, int(limit))) if eval_store else []
    counts: dict[str, int] = {}
    for failure in failures or ():
        category = str(failure.get("category") or "")
        if category:
            counts[category] = counts.get(category, 0) + 1
    result = TriggerResult()
    for trigger in triggers or ():
        count = sum(value for category, value in counts.items() if trigger.matches(category))
        if count < trigger.minFailures:
            result.ignored.append({
                "targetId": trigger.target.id,
                "reason": "failure_floor_not_met",
                "observed": count,
                "required": int(trigger.minFailures),
            })
            continue
        signals = OptimizationSignals(
            volumePerWeek=max(float(trigger.volumePerWeek), float(count)),
            headroom=trigger.headroom,
            measurability=trigger.measurability,
            risk=trigger.risk,
            confidence=trigger.confidence,
            estimatedCostUsd=trigger.estimatedCostUsd,
        )
        result.opportunities.append(evaluate_opportunity(
            trigger.target,
            "failure_recurrence",
            f"failures:{count}",
            signals,
            policy=policy,
            window=window,
        ))
    return result


@dataclass(frozen=True)
class FeedbackTrigger:
    """Maps recurring explicit thumbs-down feedback reasons to a PromptTarget."""

    target: PromptTarget
    reasons: tuple[str, ...] = ()
    minNegative: int = 3
    volumePerWeek: float = 12.0
    headroom: float = 0.1
    measurability: float = 0.85
    risk: float = 0.2
    confidence: float = 0.8
    estimatedCostUsd: float = 1.0

    def matches(self, reason: str) -> bool:
        if not self.reasons:
            return True
        normalized = str(reason or "").strip().lower()
        return normalized in {r.strip().lower() for r in self.reasons}


def opportunities_from_feedback(
    feedback_store: Any,
    triggers: Iterable[FeedbackTrigger],
    *,
    policy: Optional[OpportunityPolicy] = None,
    window: str = "",
    limit: int = 500,
) -> TriggerResult:
    """Create one inert opportunity per trigger clearing its negative-rating floor."""
    rows = feedback_store.list(rating="down", limit=max(1, int(limit))) if feedback_store else []
    counts: dict[str, int] = {}
    for row in rows or ():
        reason = str(row.get("reason") or "unspecified").strip().lower() or "unspecified"
        counts[reason] = counts.get(reason, 0) + 1
    result = TriggerResult()
    for trigger in triggers or ():
        count = sum(value for reason, value in counts.items() if trigger.matches(reason))
        if count < trigger.minNegative:
            result.ignored.append({
                "targetId": trigger.target.id,
                "reason": "feedback_floor_not_met",
                "observed": count,
                "required": int(trigger.minNegative),
            })
            continue
        signals = OptimizationSignals(
            volumePerWeek=max(float(trigger.volumePerWeek), float(count)),
            headroom=trigger.headroom,
            measurability=trigger.measurability,
            risk=trigger.risk,
            confidence=trigger.confidence,
            estimatedCostUsd=trigger.estimatedCostUsd,
        )
        result.opportunities.append(evaluate_opportunity(
            trigger.target,
            "user_feedback",
            f"feedback_down:{count}",
            signals,
            policy=policy,
            window=window,
        ))
    return result


def default_triggers() -> tuple[list[FailureTrigger], list[FeedbackTrigger]]:
    """Bounded default triggers for Eclipse's core optimisable prompt blocks."""
    honesty = PromptTarget(
        id="agent.eclipse.honesty",
        kind="system_block",
        slot="system_block",
        baseText="Report missing or stale data as UNAVAILABLE and cite every source.",
        description="Financial data honesty, freshness, and source-citation guidance.",
    )
    tool_guidance = PromptTarget(
        id="agent.eclipse.tool_guidance",
        kind="tool_guidance",
        slot="tool_guidance",
        baseText="Choose the narrowest verified tool before answering.",
        description="Tool-selection and verification guidance.",
    )
    conciseness = PromptTarget(
        id="agent.eclipse.style",
        kind="system_block",
        slot="system_block",
        baseText="Answer concisely and lead with the decision-relevant result.",
        description="Response clarity and conciseness.",
    )
    return (
        [
            FailureTrigger(target=honesty, categories=("hallucination", "missing_source", "unsupported_claim")),
            FailureTrigger(target=tool_guidance, categories=("tool_failure", "misrouted_request", "wrong_tool")),
        ],
        [
            FeedbackTrigger(target=honesty, reasons=("wrong data", "stale source", "missed risk")),
            FeedbackTrigger(target=tool_guidance, reasons=("wrong tool",)),
            FeedbackTrigger(target=conciseness, reasons=("too verbose",)),
        ],
    )


__all__ = [
    "FailureTrigger",
    "FeedbackTrigger",
    "TriggerResult",
    "default_triggers",
    "opportunities_from_failures",
    "opportunities_from_feedback",
]
