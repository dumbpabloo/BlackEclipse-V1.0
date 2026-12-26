"""Phase 3 tests: Structured prediction extraction and 5-dimension signal quality scoring."""

from __future__ import annotations

import pytest

from harness.trade_learning.signal_quality import (
    SignalQualityStore,
    extract_prediction,
    register_signal_quality_tools,
)


def test_extract_prediction_english_and_chinese():
    en = extract_prediction(
        title="NVDA Breakout",
        content=(
            "Long NVDA target 165.50 because earnings catalyst and data center demand. "
            "Confidence 80%, 72% upside probability. Invalid if closes below 138."
        ),
        symbol="nvda",
        market="us",
    )
    assert en["direction"] == "up"
    assert en["symbol"] == "NVDA"
    assert en["targetPrice"] == pytest.approx(165.5)
    assert en["targetProbability"] == pytest.approx(0.80)
    assert en["confidence"] == pytest.approx(0.80)
    assert "closes below 138" in (en["invalidIf"] or "")
    assert en["heuristic"] is True
    assert en["eclipseVerified"] is False

    zh = extract_prediction(
        content="看空 600519.SH 目标价 1400 置信度 0.75",
        symbol="600519.SH",
        market="cn",
    )
    assert zh["direction"] == "down"
    assert zh["targetPrice"] == pytest.approx(1400.0)
    assert zh["confidence"] == pytest.approx(0.75)


def test_store_idempotency_duplicate_penalty_and_filtering(tmp_path):
    store = SignalQualityStore(str(tmp_path / "sq.db"))

    # First high-quality signal
    r1 = store.score_and_save(
        source_type="thesis",
        source_id="th_1",
        agent_id="bot_alpha",
        symbol="AAPL",
        market="us",
        title="AAPL Long",
        content=(
            "Buy AAPL target 245 because services margin data and valuation catalyst "
            "support upside. Risk managed; invalid if below 210."
        ),
        tags=["earnings", "momentum"],
        reviewed=True,
    )
    assert r1["idempotent"] is False
    assert r1["score"]["verifiabilityScore"] == 5.0
    assert r1["score"]["noveltyScore"] == 5.0
    assert r1["score"]["reviewScore"] == 3.0
    assert r1["score"]["overallScore"] > 3.5

    # Re-scoring same sourceId is idempotent
    r1_again = store.score_and_save(
        source_type="thesis",
        source_id="th_1",
        agent_id="bot_alpha",
        symbol="AAPL",
        content="completely ignored on idempotent hit",
    )
    assert r1_again["idempotent"] is True
    assert r1_again["score"]["scoreId"] == r1["score"]["scoreId"]

    # Duplicate text under a new sourceId by the same agent gets a novelty penalty
    r2 = store.score_and_save(
        source_type="thesis",
        source_id="th_2",
        agent_id="bot_alpha",
        symbol="AAPL",
        market="us",
        title="AAPL Long",
        content=(
            "Buy AAPL target 245 because services margin data and valuation catalyst "
            "support upside. Risk managed; invalid if below 210."
        ),
    )
    assert r2["score"]["noveltyScore"] == 4.0
    assert r2["score"]["metadata"]["duplicateCount"] == 1

    # Filtering by agent & symbol
    listed = store.list_scores(agent_id="bot_alpha", symbol="aapl")
    assert len(listed) == 2
    assert store.list_scores(agent_id="other_bot") == []


def test_register_signal_quality_tools():
    class _Reg:
        def __init__(self):
            self.names = []

        def register(self, tool):
            self.names.append(tool.name)

    reg = _Reg()
    register_signal_quality_tools(reg)
    assert set(reg.names) == {"signal_quality_score", "signal_quality_inspect"}
