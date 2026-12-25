"""Tests for the 7-stage research pipeline modules: brief, combiner, break_suite, improver."""

from __future__ import annotations

import json

from harness.quant.cli import run_cli as quant_cli
from harness.quant.discovery.break_suite import run_break_suite
from harness.quant.discovery.brief import build_research_brief
from harness.quant.discovery.combiner import IdeaComponent, combine_ideas, find_regime_candidates
from harness.quant.discovery.improver import (
    HoldoutPeekTracker,
    propose_mutations,
    run_improvement_loop,
    should_accept_child,
    split_train_val_holdout,
)


def test_brief_routes_lanes_tracks_and_symbols():
    inv = build_research_brief("Is NVDA undervalued over the next 3 years?")
    assert inv.track == "investor"
    assert inv.persona == "investor"
    assert inv.lane == "quick"
    assert inv.budgets.max_improve_rounds == 0
    assert [r.symbol for r in inv.routes] == ["NVDA"]

    lab = build_research_brief("Discover and combine momentum ideas on local:SPY.US and BTC-USD")
    assert lab.track == "quant_ds"
    assert lab.lane == "lab"
    assert lab.budgets.time_budget_sec == 180
    assert {(r.source, r.symbol) for r in lab.routes} == {("local", "SPY"), (None, "BTC-USD")}

    aud = build_research_brief("Stress-test and falsify my feature IC on AAPL")
    assert aud.persona == "data_scientist"
    assert aud.lane == "audit"


def test_combiner_enforces_caps_and_rejects_redundant_pairs():
    sig = IdeaComponent(id="sig_a", role="signal", source="zoo", returns=(0.01, -0.02, 0.03, 0.01, -0.01))
    dup = IdeaComponent(id="flt_dup", role="filter", source="library", returns=(0.02, -0.04, 0.06, 0.02, -0.02))
    orth = IdeaComponent(id="flt_orth", role="filter", source="library", returns=(0.01, 0.02, 0.01, -0.03, 0.02))
    risk = IdeaComponent(id="vol_cap", role="risk_overlay", source="library")

    rejected = combine_ideas(sig, dup)
    assert rejected["status"] == "REJECTED_REDUNDANT"

    ok = combine_ideas(sig, orth, risk)
    assert ok["status"] == "OK"
    assert ok["origin"] == "combined"
    assert ok["complexity"]["componentCount"] == 3
    assert len(find_regime_candidates("trending")) >= 3


def test_break_suite_collects_severity_ordered_break_codes():
    rep = run_break_suite(
        experiment={
            "id": "e1", "strategyId": "s", "strategyVersion": "1", "kind": "backtest",
            "metrics": {"sharpe": 1.1, "max_drawdown": -0.28, "trade_count": 10},
        },
        cost_stress_2x_sharpe=-0.2,
        lookahead_issues=[{"node": "n1"}],
    )
    assert rep["passed"] is False
    assert "LOOKAHEAD_RISK" in rep["breakCodes"]
    assert "COST_STRESS_FAIL" in rep["breakCodes"]
    assert "DEEP_DRAWDOWN" in rep["breakCodes"]
    assert "SMALL_SAMPLE" in rep["breakCodes"]


def test_embargoed_split_peek_tracker_and_improvement_loop():
    rows = [{"i": i} for i in range(100)]
    sp = split_train_val_holdout(rows, val_frac=0.20, holdout_frac=0.20, embargo_bars=5)
    assert sp["available"] is True
    assert sp["counts"]["embargo"] == 5
    # Embargo bars appear in neither validation nor holdout
    val_ids = {r["i"] for r in sp["validation"]}
    emb_ids = {r["i"] for r in sp["embargo"]}
    hold_ids = {r["i"] for r in sp["holdout"]}
    assert not (val_ids & emb_ids)
    assert not (emb_ids & hold_ids)
    assert not (val_ids & hold_ids)

    # Multi-session holdout peek tracker
    tracker = HoldoutPeekTracker(max_peeks=2)
    assert tracker.record_peek("SPY", "2024-01-01", "2024-12-31")["warning"] is None
    assert tracker.record_peek("SPY", "2024-01-01", "2024-12-31")["warning"] is None
    assert tracker.record_peek("SPY", "2024-01-01", "2024-12-31")["warning"] == "HOLDOUT_OVERPEEKED"

    # Simplification-first proposals + complexity penalty
    props = propose_mutations(["DEEP_DRAWDOWN"])
    assert props[0]["action"] == "simplify_prune"
    assert should_accept_child(1.0, 1.03, complexity_delta=1, complexity_penalty=0.05) is False
    assert should_accept_child(1.0, 1.08, complexity_delta=1, complexity_penalty=0.05) is True

    # Bounded improvement loop with stagnation stop rule
    res = run_improvement_loop(
        initial_candidate={"id": "c0", "step": 0},
        evaluate_val_fn=lambda c: {"valScore": 0.5, "passed": False, "breakCodes": ["DEEP_DRAWDOWN"]},
        mutate_fn=lambda c, p: {"id": f"{c['id']}_{p['action']}", "step": c["step"] + 1},
        max_rounds=5,
        max_trials=20,
        max_stagnant_rounds=2,
    )
    assert res["stopReason"] == "stagnant_validation"
    assert res["trialCount"] >= 3


def test_quant_cli_loop_command(capsys):
    assert quant_cli(["loop", "Discover momentum ideas on local:SPY.US", "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["brief"]["lane"] == "lab"
    assert out["brief"]["track"] == "quant_ds"
    assert out["starterCandidates"]
