"""Tests for Phase 6A: citation-backed paper/filing hypothesis extraction."""

from __future__ import annotations

from harness.quant.paper_extract import SourcePassage, validate_extracted_hypotheses


def _candidate(quote: str, *, with_citation: bool = True) -> dict:
    return {
        "title": "Post-Earnings Announcement Drift",
        "thesis": "Positive standardized unexpected earnings predict 20-day excess returns.",
        "arm": "factor",
        "falsification": {
            "primaryMetric": "netSharpe",
            "minDsr": 0.80,
            "requireZeroLookahead": True,
        },
        "codingSketch": {
            "arm": "factor",
            "targetFiles": ["factors/pead.py"],
            "inputs": ["eps_actual", "eps_est", "close"],
        },
        "sourceCitations": (
            [{"documentId": "sec_10k_2025", "page": 12, "quote": quote}] if with_citation else []
        ),
    }


def test_accepts_grounded_citation_and_rejects_ungrounded_or_missing():
    passages = [
        SourcePassage(
            documentId="sec_10k_2025",
            page=12,
            text="Empirical results show standardized unexpected earnings predict positive drift over 20 trading days.",
        )
    ]
    res = validate_extracted_hypotheses(
        [
            _candidate("standardized unexpected earnings predict positive drift"),
            _candidate("fabricated quote not present anywhere in the document"),
            _candidate("ignored", with_citation=False),
        ],
        passages,
    )
    assert res["acceptedCount"] == 1
    assert res["rejectedCount"] == 2
    assert res["drafts"][0].title == "Post-Earnings Announcement Drift"
    codes = {r["code"] for r in res["rejected"]}
    assert codes == {"UNGROUNDED_CITATION", "MISSING_CITATION"}
