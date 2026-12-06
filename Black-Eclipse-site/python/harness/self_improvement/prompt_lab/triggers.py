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


__all__ = ["FailureTrigger", "TriggerResult", "opportunities_from_failures"]
