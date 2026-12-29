"""Structured, falsifiable hypothesis specifications for autonomous R&D.

Extends `hypotheses/registry.py` without changing its pure ID/status/search contract.
Every quant/ML hypothesis must state an explicit `FalsificationCriteria` and a
`CodingSketch` before compute is spent; missing or invalid fields fail closed.
"""

from __future__ import annotations

from typing import Any, Literal, Mapping, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

RESEARCH_ARMS: tuple[str, ...] = ("factor", "model", "ensemble", "feature")
ResearchArm = Literal["factor", "model", "ensemble", "feature"]
MetricDirection = Literal["higher", "lower"]


class ScenarioAnalysis(BaseModel):
    """Structured domain & data context motivating a hypothesis."""

    model_config = ConfigDict(extra="forbid")

    dataRegime: str = Field(default="", max_length=600)
    sotaGap: str = Field(default="", max_length=600)
    domainCoherence: str = Field(default="", max_length=600)
    datasetVersionId: Optional[str] = Field(default=None, max_length=120)


class FalsificationCriteria(BaseModel):
    """Explicit pass/reject bar recorded before running an experiment."""

    model_config = ConfigDict(extra="forbid")

    primaryMetric: str = Field(..., min_length=1, max_length=80)
    direction: MetricDirection = "higher"
    minDeltaVsParent: float = 0.0
    minDsr: Optional[float] = Field(default=0.75, ge=0.0, le=1.0)
    maxPbo: Optional[float] = Field(default=0.50, ge=0.0, le=1.0)
    maxTurnover: Optional[float] = Field(default=None, ge=0.0)
    requireZeroLookahead: bool = True

    @field_validator("primaryMetric")
    @classmethod
    def _clean_metric(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("primaryMetric must not be blank")
        return cleaned


class CodingSketch(BaseModel):
    """Concrete implementation plan before writing or editing code."""

    model_config = ConfigDict(extra="forbid")

    arm: ResearchArm
    targetFiles: list[str] = Field(default_factory=list, max_length=24)
    inputs: list[str] = Field(default_factory=list, max_length=32)
    expectedRuntimeSec: Optional[int] = Field(default=None, ge=1, le=86_400)
    summary: str = Field(default="", max_length=600)


class SourceCitation(BaseModel):
    """Document/filing citation grounding an extracted hypothesis."""

    model_config = ConfigDict(extra="forbid")

    documentId: str = Field(..., min_length=1, max_length=200)
    page: Optional[int] = Field(default=None, ge=1)
    quote: str = Field(default="", max_length=500)


class HypothesisSpec(BaseModel):
    """Falsifiable, component-scoped R&D hypothesis specification."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(..., min_length=1, max_length=200)
    thesis: str = Field(..., min_length=1, max_length=1500)
    arm: ResearchArm
    parentHypothesisId: Optional[str] = Field(default=None, max_length=80)
    scenarioAnalysis: ScenarioAnalysis = Field(default_factory=ScenarioAnalysis)
    falsification: FalsificationCriteria
    codingSketch: CodingSketch
    sourceCitations: list[SourceCitation] = Field(default_factory=list, max_length=16)
    tags: list[str] = Field(default_factory=list, max_length=16)

    @field_validator("title", "thesis")
    @classmethod
    def _strip_required(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            raise ValueError("field must not be blank")
        return cleaned

    @model_validator(mode="after")
    def _check_arm_alignment(self) -> "HypothesisSpec":
        if self.codingSketch.arm != self.arm:
            raise ValueError(
                f"codingSketch.arm ({self.codingSketch.arm!r}) must match hypothesis arm ({self.arm!r})"
            )
        return self


def validate_hypothesis_spec(raw: Any) -> HypothesisSpec:
    """Validate an untrusted mapping or model into a strict HypothesisSpec.

    Fails closed with ValueError on missing falsification criteria, unknown keys,
    or mismatched arms.
    """
    if isinstance(raw, HypothesisSpec):
        return raw
    if not isinstance(raw, Mapping):
        raise ValueError("hypothesis spec must be a mapping")
    try:
        return HypothesisSpec.model_validate(dict(raw))
    except ValidationError as exc:
        raise ValueError(f"invalid hypothesis spec: {exc}") from exc


def hypothesis_spec_summary(spec: HypothesisSpec) -> dict[str, Any]:
    """Bounded, JSON-safe summary suitable for prompts and Experiment.metadata."""
    return {
        "title": spec.title,
        "thesis": spec.thesis[:400],
        "arm": spec.arm,
        "parentHypothesisId": spec.parentHypothesisId,
        "primaryMetric": spec.falsification.primaryMetric,
        "direction": spec.falsification.direction,
        "minDeltaVsParent": spec.falsification.minDeltaVsParent,
        "minDsr": spec.falsification.minDsr,
        "maxPbo": spec.falsification.maxPbo,
        "requireZeroLookahead": spec.falsification.requireZeroLookahead,
        "targetFiles": list(spec.codingSketch.targetFiles[:8]),
        "citationCount": len(spec.sourceCitations),
    }


__all__ = [
    "CodingSketch",
    "FalsificationCriteria",
    "HypothesisSpec",
    "MetricDirection",
    "RESEARCH_ARMS",
    "ResearchArm",
    "ScenarioAnalysis",
    "SourceCitation",
    "hypothesis_spec_summary",
    "validate_hypothesis_spec",
]
