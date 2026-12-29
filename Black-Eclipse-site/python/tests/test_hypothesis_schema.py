"""Tests for Phase 1: structured HypothesisSpec schema and pre-code critique brief."""

from __future__ import annotations

import json
import pytest

from harness.hypotheses.schema import (
    CodingSketch,
    FalsificationCriteria,
    HypothesisSpec,
    ScenarioAnalysis,
    SourceCitation,
    hypothesis_spec_summary,
    validate_hypothesis_spec,
)
from harness.research_mode.reviewer import REVIEW_JSON_SCHEMA, build_critique_brief, parse_review_output


def _valid_raw() -> dict:
    return {
        "title": "Volatility-scaled 20d momentum",
        "thesis": "Scaling 20d cross-sectional returns by trailing 20d realized volatility reduces tail drawdowns.",
        "arm": "factor",
        "parentHypothesisId": "hyp_abc123def456",
        "scenarioAnalysis": {
            "dataRegime": "US large-cap daily bars 2018-2025",
            "sotaGap": "Raw momentum suffers sharp reversals in high-vol regimes",
            "domainCoherence": "Risk parity weighting aligns with Barroso & Santa-Clara (2015)",
            "datasetVersionId": "ds_v3",
        },
        "falsification": {
            "primaryMetric": "netSharpe",
            "direction": "higher",
            "minDeltaVsParent": 0.15,
            "minDsr": 0.80,
            "maxPbo": 0.45,
            "maxTurnover": 0.35,
            "requireZeroLookahead": True,
        },
        "codingSketch": {
            "arm": "factor",
            "targetFiles": ["factors/vol_mom.py"],
            "inputs": ["close", "volume"],
            "expectedRuntimeSec": 30,
            "summary": "Compute 20d return / 20d std(ret), cross-sectionally z-score.",
        },
        "sourceCitations": [
            {"documentId": "doc_paper_1", "page": 4, "quote": "Volatility-managed momentum doubles Sharpe."}
        ],
        "tags": ["momentum", "volatility"],
    }


def test_validate_hypothesis_spec_roundtrip():
    spec = validate_hypothesis_spec(_valid_raw())
    assert isinstance(spec, HypothesisSpec)
    assert spec.arm == "factor"
    assert spec.falsification.requireZeroLookahead is True
    summary = hypothesis_spec_summary(spec)
    assert summary["primaryMetric"] == "netSharpe"
    assert summary["citationCount"] == 1
    assert summary["targetFiles"] == ["factors/vol_mom.py"]


def test_validate_hypothesis_spec_rejects_missing_falsification():
    raw = _valid_raw()
    del raw["falsification"]
    with pytest.raises(ValueError, match="invalid hypothesis spec"):
        validate_hypothesis_spec(raw)


def test_validate_hypothesis_spec_rejects_mismatched_arms():
    raw = _valid_raw()
    raw["codingSketch"]["arm"] = "model"
    with pytest.raises(ValueError, match="must match hypothesis arm"):
        validate_hypothesis_spec(raw)


def test_validate_hypothesis_spec_rejects_unknown_fields():
    raw = _valid_raw()
    raw["unknownExtra"] = True
    with pytest.raises(ValueError, match="invalid hypothesis spec"):
        validate_hypothesis_spec(raw)


def test_validate_hypothesis_spec_rejects_out_of_bounds_dsr():
    raw = _valid_raw()
    raw["falsification"]["minDsr"] = 1.5
    with pytest.raises(ValueError, match="invalid hypothesis spec"):
        validate_hypothesis_spec(raw)


def test_build_critique_brief_embeds_schema_and_context():
    spec = validate_hypothesis_spec(_valid_raw())
    brief = build_critique_brief(
        {"goal": "Improve US equity momentum Sharpe without overfitting"},
        spec.model_dump(),
        parent_metrics=[{"name": "netSharpe", "value": 1.12, "status": "OK"}],
        rejected_history=[{"title": "5d raw mom", "reason": "high_turnover"}],
    )
    assert "PRE-CODE CRITIQUE RULES" in brief
    assert "Volatility-scaled 20d momentum" in brief
    assert "high_turnover" in brief
    assert json.dumps(REVIEW_JSON_SCHEMA, ensure_ascii=False) in brief

    # Verify a compliant critique response parses cleanly through existing parser
    parsed = parse_review_output(
        json.dumps(
            {
                "verdict": "continue",
                "recommendedMove": "refine",
                "summary": "Spec is sound; add explicit transaction cost bps to falsification.",
                "nextIdea": "Include 10bps round-trip cost in Stage 4.",
                "evidenceRefs": [],
            }
        )
    )
    assert parsed["verdict"] == "continue"
    assert parsed["recommendedMove"] == "refine"
