"""Tests for Research Philosophy implementation: protocol, numeric gate, and falsifier."""

from __future__ import annotations

import pytest

from harness.research.falsifier import run_falsifier
from harness.research.investment_protocol import (
    extract_research_ticker,
    investment_research_protocol,
)
from harness.research.release_gate import (
    extract_claim_numbers,
    verify_numeric_provenance,
)


@pytest.mark.parametrize("query,expected", [
    ("Research AAPL and evaluate valuation", "AAPL"),
    ("Analyze BTC-USD momentum regime", "BTC-USD"),
    ("Backtest local:SPY.US moving average", "local:SPY.US"),
    ("Evaluate jdds:HOSE:VNM fundamentals", "jdds:HOSE:VNM"),
    ("What is the weather today?", None),
])
def test_extract_research_ticker(query, expected):
    assert extract_research_ticker(query) == expected


def test_investment_protocol_includes_falsification_and_unavailable():
    proto = investment_research_protocol("Research BTC-USD")
    assert proto is not None
    assert "UNAVAILABLE" in proto
    assert "Falsifier" in proto
    assert "Invalidation Triggers" in proto


def test_numeric_provenance_gate():
    ans = "Revenue grew 15.2% to $94.8B with Sharpe 1.42."
    claims = extract_claim_numbers(ans)
    assert len(claims) == 3

    ok = verify_numeric_provenance(
        ans,
        ["quarterly revenue 94800000000, growth 0.152"],
        calculated_values=[1.42],
    )
    assert ok.status == "ok"
    assert ok.verified == 3
    assert ok.unverified == []

    bad = verify_numeric_provenance(
        "Margin was 42.5% and Sharpe was 3.90.",
        ["gross margin 0.425"],
    )
    assert bad.status == "unverified"
    assert "3.90" in bad.unverified
    assert bad.disclosure is not None

    empty = verify_numeric_provenance("Sharpe was 2.10.", [])
    assert empty.status == "no_evidence"


def test_falsifier_personas_and_triggers():
    res = run_falsifier(
        persona="quant",
        metrics={"sharpe": 1.6, "max_drawdown": -0.25, "trade_count": 12},
        warnings=[{"code": "IS_OOS_DIVERGENCE", "message": "weak OOS"}],
        conflicts=[{"field": "revenue"}],
        strict_bench={"beatsControl": False, "oosDecay": 0.08},
        risk_xray={"unavailableSections": ["regimeAttribution"]},
    )
    assert res["verdict"] == "CHALLENGED"
    codes = {f["code"] for f in res["findings"]}
    assert {
        "SOURCE_CONFLICT",
        "IS_OOS_DIVERGENCE",
        "SMALL_SAMPLE",
        "DEEP_DRAWDOWN",
        "FAILS_RANDOM_CONTROL",
        "IC_DECAY",
        "MISSING_RISK_EVIDENCE",
    }.issubset(codes)
    assert len(res["invalidationTriggers"]) >= 3
