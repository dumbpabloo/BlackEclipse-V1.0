"""Phase 8: decide whether a prompt target is worth optimizing at all.

OPRO is a background capability. This module implements the deterministic
opportunity gate: a target must be bounded, measurable, high-volume enough, have
headroom, and carry acceptable risk before a session is allowed. Normal answers
never pass through here.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional

from .contract import PromptTarget

TRIGGERS: tuple[str, ...] = (
    "scheduled_review",
    "measured_regression",
    "failure_recurrence",
    "drift",
    "new_model",
    "new_skill",
    "operator_request",
    "corpus_expansion",
    "cost_anomaly",
    "single_failure_ignored",
)

TIERS: tuple[int, ...] = (0, 1, 2, 3, 4)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass(frozen=True)
class OptimizationSignals:
    """The measured signals an opportunity is judged on.

    Every value is a bounded ratio except volume and cost, so the gate never
    depends on an LLM estimate. A missing signal is a refusal, not a guess.
    """

    volumePerWeek: float = 0.0
    headroom: float = 0.0
    measurability: float = 0.0
    risk: float = 0.0
    confidence: float = 0.0
    estimatedCostUsd: float = 1.0

    def __post_init__(self) -> None:
        for name in ("headroom", "measurability", "risk", "confidence"):
            value = float(getattr(self, name))
            if not 0.0 <= value <= 1.0:
                raise ValueError(f"{name} must be between 0 and 1")
        if float(self.volumePerWeek) < 0:
            raise ValueError("volumePerWeek must be >= 0")
        if float(self.estimatedCostUsd) < 0:
            raise ValueError("estimatedCostUsd must be >= 0")

    def to_dict(self) -> dict[str, Any]:
        return {
            "volumePerWeek": float(self.volumePerWeek),
            "headroom": float(self.headroom),
            "measurability": float(self.measurability),
            "risk": float(self.risk),
            "confidence": float(self.confidence),
            "estimatedCostUsd": float(self.estimatedCostUsd),
        }


@dataclass(frozen=True)
class OpportunityPolicy:
    minVolumePerWeek: float = 3.0
    minHeadroom: float = 0.02
    minMeasurability: float = 0.7
    maxRisk: float = 0.6
    minConfidence: float = 0.5
    minPriority: float = 35.0
    tier2Priority: float = 55.0
    tier3Priority: float = 75.0
    tier4Priority: float = 90.0
    maxOpportunitiesPerWindow: int = 3
    cooldownHours: float = 24.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "minVolumePerWeek": float(self.minVolumePerWeek),
            "minHeadroom": float(self.minHeadroom),
            "minMeasurability": float(self.minMeasurability),
            "maxRisk": float(self.maxRisk),
            "minConfidence": float(self.minConfidence),
            "minPriority": float(self.minPriority),
            "tier2Priority": float(self.tier2Priority),
            "tier3Priority": float(self.tier3Priority),
            "tier4Priority": float(self.tier4Priority),
            "maxOpportunitiesPerWindow": int(self.maxOpportunitiesPerWindow),
            "cooldownHours": float(self.cooldownHours),
        }


@dataclass
class OptimizationOpportunity:
    id: str
    targetId: str
    triggerKind: str
    evidenceSignature: str
    signals: OptimizationSignals
    priority: float
    eligible: bool
    reasons: tuple[str, ...] = ()
    tier: int = 0
    window: str = ""
    status: str = "proposed"
    createdAt: str = field(default_factory=_now)

    @property
    def shouldRun(self) -> bool:
        return bool(self.eligible and self.tier >= 1 and self.status == "proposed")

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "targetId": self.targetId,
            "triggerKind": self.triggerKind,
            "evidenceSignature": self.evidenceSignature,
            "signals": self.signals.to_dict(),
            "priority": self.priority,
            "eligible": self.eligible,
            "reasons": list(self.reasons),
            "tier": int(self.tier),
            "window": self.window,
            "status": self.status,
            "shouldRun": self.shouldRun,
            "createdAt": self.createdAt,
        }


def _priority(signals: OptimizationSignals) -> float:
    frequency = min(1.0, max(0.0, float(signals.volumePerWeek) / 20.0))
    impact = max(0.0, min(1.0, float(signals.headroom) * 10.0))
    measurable = max(0.0, min(1.0, float(signals.measurability)))
    confidence = max(0.0, min(1.0, float(signals.confidence)))
    safety = 1.0 - max(0.0, min(1.0, float(signals.risk)))
    cost_factor = 1.0 / (1.0 + max(0.0, float(signals.estimatedCostUsd)) / 10.0)
    raw = (
        0.30 * frequency
        + 0.25 * impact
        + 0.20 * measurable
        + 0.15 * confidence
        + 0.10 * safety
    )
    return round(100.0 * raw * cost_factor, 2)


def _tier(priority: float, policy: OpportunityPolicy, eligible: bool) -> int:
    if not eligible:
        return 0
    if priority >= policy.tier4Priority:
        return 4
    if priority >= policy.tier3Priority:
        return 3
    if priority >= policy.tier2Priority:
        return 2
    return 1


def evaluate_opportunity(
    target: PromptTarget,
    trigger_kind: str,
    evidence_signature: str,
    signals: OptimizationSignals,
    *,
    policy: Optional[OpportunityPolicy] = None,
    window: str = "",
    protected_by_policy: bool = False,
) -> OptimizationOpportunity:
    """Deterministically decide whether a target may enter the Prompt Lab."""
    rules = policy or OpportunityPolicy()
    reasons: list[str] = []
    if trigger_kind not in TRIGGERS:
        reasons.append("unknown_trigger")
    if trigger_kind == "single_failure_ignored":
        reasons.append("single_failure_is_not_evidence")
    if target.protected or protected_by_policy:
        reasons.append("target_protected")
    if float(signals.volumePerWeek) < rules.minVolumePerWeek:
        reasons.append("low_volume")
    if float(signals.headroom) < rules.minHeadroom:
        reasons.append("no_headroom")
    if float(signals.measurability) < rules.minMeasurability:
        reasons.append("not_measurable")
    if float(signals.risk) > rules.maxRisk:
        reasons.append("risk_too_high")
    if float(signals.confidence) < rules.minConfidence:
        reasons.append("low_confidence")
    priority = _priority(signals)
    if priority < rules.minPriority:
        reasons.append("priority_below_threshold")
    eligible = not reasons
    signature = hashlib.sha256(
        json.dumps(
            {
                "targetId": target.id,
                "trigger": trigger_kind,
                "evidence": evidence_signature,
                "window": window,
            },
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()[:32]
    return OptimizationOpportunity(
        id=f"promptopp-{signature[:12]}",
        targetId=target.id,
        triggerKind=trigger_kind,
        evidenceSignature=evidence_signature,
        signals=signals,
        priority=priority,
        eligible=eligible,
        reasons=tuple(reasons),
        tier=_tier(priority, rules, eligible),
        window=window,
    )


class OpportunityRegistry:
    """A deduplicating in-memory registry with a per-target cooldown."""

    def __init__(self, *, max_per_window: int = 3, cooldown_hours: float = 24.0) -> None:
        self.max_per_window = max(1, int(max_per_window))
        self.cooldown_hours = max(0.0, float(cooldown_hours))
        self._rows: dict[str, OptimizationOpportunity] = {}
        self._last_run: dict[str, datetime] = {}

    @staticmethod
    def key(opportunity: OptimizationOpportunity) -> str:
        return "|".join((
            opportunity.targetId,
            opportunity.triggerKind,
            opportunity.evidenceSignature,
            opportunity.window,
        ))

    def add(self, opportunity: OptimizationOpportunity) -> OptimizationOpportunity:
        key = self.key(opportunity)
        existing = self._rows.get(key)
        if existing is not None:
            return existing
        window_rows = [
            row for row in self._rows.values()
            if row.window == opportunity.window and row.shouldRun
        ]
        if opportunity.shouldRun and len(window_rows) >= self.max_per_window:
            opportunity.status = "refused"
            opportunity.reasons = (*opportunity.reasons, "window_budget_exhausted")
        self._rows[key] = opportunity
        return opportunity

    def list(self, *, status: Optional[str] = None) -> list[OptimizationOpportunity]:
        rows = list(self._rows.values())
        if status is not None:
            rows = [row for row in rows if row.status == status]
        return rows

    def due(self, *, now: Optional[datetime] = None) -> list[OptimizationOpportunity]:
        """Eligible opportunities whose target has cleared its cooldown."""
        current = now or datetime.now(timezone.utc)
        if current.tzinfo is None:
            current = current.replace(tzinfo=timezone.utc)
        rows: list[OptimizationOpportunity] = []
        for row in self._rows.values():
            if not row.eligible or row.tier < 1 or row.status not in ("proposed", "ran"):
                continue
            last = self._last_run.get(row.targetId)
            if last is not None:
                elapsed = (current - last).total_seconds() / 3600.0
                if elapsed < self.cooldown_hours:
                    continue
            rows.append(row)
        return rows

    def mark_run(self, opportunity: OptimizationOpportunity, *,
                 now: Optional[datetime] = None) -> None:
        self._last_run[opportunity.targetId] = now or datetime.now(timezone.utc)
        opportunity.status = "ran"

    def to_dict(self) -> dict[str, Any]:
        return {
            "maxPerWindow": self.max_per_window,
            "opportunities": [row.to_dict() for row in self._rows.values()],
        }


__all__ = [
    "OpportunityPolicy",
    "OpportunityRegistry",
    "OptimizationOpportunity",
    "OptimizationSignals",
    "TIERS",
    "TRIGGERS",
    "evaluate_opportunity",
]
