"""Tests for Phase 3: overfitting-aware contextual bandit & budget extensions."""

from __future__ import annotations

import pytest

from harness.research_mode.arm_selector import (
    BANDIT_ARMS,
    QuantArmBandit,
    compute_reward,
    extract_context_vector,
)
from harness.research_mode.model import ResearchError, model_snapshot, normalize_budget


def test_extract_context_masks_missing_fields_honestly():
    ctx = extract_context_vector({"netSharpe": 1.8, "dsr": 0.92})
    assert ctx.vector[2] == pytest.approx(1.8)
    assert ctx.vector[3] == pytest.approx(0.92)
    assert "ic" in ctx.missingFields
    assert "negPbo" in ctx.missingFields
    assert "netSharpe" not in ctx.missingFields


def test_failed_rigor_yields_zero_reward():
    good_metrics = {"netSharpe": 3.0, "dsr": 0.99, "ic": 0.08}
    assert compute_reward(good_metrics, rigor_passed=True) > 0.0
    assert compute_reward(good_metrics, rigor_passed=False) == 0.0


def test_ensemble_arm_unlocks_only_with_two_validated_lineages():
    bandit = QuantArmBandit(seed=42)
    d0 = bandit.decide({"netSharpe": 1.0}, validated_lineages=0)
    assert d0["eligibleArms"] == ["factor", "model"]
    assert d0["arm"] in ("factor", "model")

    d2 = bandit.decide({"netSharpe": 1.0}, validated_lineages=2)
    assert d2["eligibleArms"] == list(BANDIT_ARMS)


def test_bandit_learns_winning_arm_and_roundtrips_json():
    bandit = QuantArmBandit(seed=7)
    metrics = {"netSharpe": 2.0, "dsr": 0.95, "ic": 0.06, "maxDrawdown": 0.08}
    for _ in range(8):
        bandit.update("factor", metrics, rigor_passed=True)
        bandit.update("model", metrics, rigor_passed=False)

    restored = QuantArmBandit.from_dict(bandit.to_dict(), seed=7)
    assert restored.pulls == {"factor": 8, "model": 8, "ensemble": 0}
    picks = [restored.decide(metrics, validated_lineages=1)["arm"] for _ in range(10)]
    assert picks.count("factor") >= 8


def test_normalize_budget_validates_new_rd_fields():
    b = normalize_budget(
        {
            "maxInnerLoops": 6,
            "maxParallelTraces": 3,
            "treeStrategy": "puct_mcts",
            "cPuct": 1.5,
            "quantCoOpt": True,
        }
    )
    assert b["maxParallelTraces"] == 3
    assert b["treeStrategy"] == "puct_mcts"
    assert b["quantCoOpt"] is True

    with pytest.raises(ResearchError, match="RESEARCH_BUDGET_OUT_OF_RANGE"):
        normalize_budget({"maxParallelTraces": 8})

    with pytest.raises(ResearchError, match="RESEARCH_BUDGET_TREE_STRATEGY_INVALID"):
        normalize_budget({"treeStrategy": "magic"})

    snap = model_snapshot({"provider": "openai", "model": "gpt-4.1", "apiKey": "secret-should-drop"})
    assert snap == {"provider": "openai", "model": "gpt-4.1"}


def test_bandit_from_dict_rejects_corrupted_shapes_or_nans():
    bandit = QuantArmBandit(seed=1)
    bad = bandit.to_dict()
    bad["mean"]["factor"] = [1.0, 2.0]  # wrong shape
    with pytest.raises(ValueError, match="invalid bandit mean"):
        QuantArmBandit.from_dict(bad)

    bad2 = bandit.to_dict()
    bad2["precision"]["model"][0][0] = float("nan")
    with pytest.raises(ValueError, match="invalid bandit precision matrix"):
        QuantArmBandit.from_dict(bad2)
