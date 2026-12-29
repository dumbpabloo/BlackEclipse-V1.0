"""Tests for Phase 5: PUCT/MCTS parallel tree scheduler, diversity, and merge trigger."""

from __future__ import annotations

from harness.experiments.tree_scheduler import (
    build_diversity_context,
    select_next_parent,
    should_trigger_merge,
)


def _sample_tree():
    exps = [
        {"id": "r1", "parentId": None, "name": "mom_root", "hypothesis": "20d momentum", "status": "COMPLETED"},
        {"id": "r1_c1", "parentId": "r1", "name": "mom_vol", "hypothesis": "vol-scaled momentum", "status": "COMPLETED"},
        {"id": "r2", "parentId": None, "name": "mr_root", "hypothesis": "5d mean reversion", "status": "COMPLETED"},
    ]
    metrics = {
        "r1": [{"name": "netSharpe", "value": 1.1, "status": "OK"}],
        "r1_c1": [{"name": "netSharpe", "value": 1.9, "status": "OK"}],
        "r2": [{"name": "netSharpe", "value": 0.4, "status": "OK"}],
    }
    return exps, metrics


def test_spawns_new_root_until_max_parallel_traces():
    exps, metrics = _sample_tree()
    # Tree has 2 roots; asking for 3 parallel traces spawns a 3rd root
    sel = select_next_parent(exps, metrics, strategy="puct_mcts", max_parallel_traces=3)
    assert sel.isNewRoot is True
    assert sel.parentId is None


def test_skips_in_flight_leaves_and_uses_puct():
    exps, metrics = _sample_tree()
    sel = select_next_parent(exps, metrics, strategy="puct_mcts", max_parallel_traces=2, in_flight_ids=["r1_c1"])
    assert sel.isNewRoot is False
    assert sel.parentId == "r2"

    # When both leaves are available, PUCT scores both leaves
    sel2 = select_next_parent(exps, metrics, strategy="puct_mcts", max_parallel_traces=2)
    assert set(sel2.scores.keys()) == {"r1_c1", "r2"}
    assert sel2.parentId in ("r1_c1", "r2")


def test_diversity_context_stops_after_sota_and_flags_correlations():
    exps, metrics = _sample_tree()
    # New root has no SOTA yet -> injects siblings & high correlation warnings
    div_root = build_diversity_context(
        exps,
        metrics,
        target_parent_id=None,
        policy="inject_until_sota",
        factor_correlations={"mom_20d": 0.86, "value_ep": 0.12},
    )
    assert div_root["inject"] is True
    assert len(div_root["siblingLineages"]) >= 2
    assert len(div_root["correlationWarnings"]) == 1
    assert "mom_20d" in div_root["correlationWarnings"][0]

    # Branch r1_c1 already has verified SOTA -> inject_until_sota turns off
    div_done = build_diversity_context(exps, metrics, target_parent_id="r1_c1", policy="inject_until_sota")
    assert div_done["inject"] is False


def test_merge_trigger_requires_budget_window_and_two_verified_lineages():
    exps, metrics = _sample_tree()
    early = should_trigger_merge(exps, metrics, elapsed_ratio=0.40, merge_ratio=0.80)
    assert early["trigger"] is False

    ready = should_trigger_merge(exps, metrics, elapsed_ratio=0.85, merge_ratio=0.80)
    assert ready["trigger"] is True
    assert ready["parents"] == ["r1_c1", "r2"]
