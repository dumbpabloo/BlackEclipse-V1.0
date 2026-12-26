"""Unit tests for the 101-Quant-Strategies blueprint catalog, synthetic lab, and DSR gates."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from harness.quant.discovery import (
    blueprint_families,
    check_blueprint_data_availability,
    get_blueprint,
    get_blueprints_attribution,
    list_blueprints,
)
from harness.quant.discovery.break_suite import run_break_suite
from harness.quant.robustness_gates import (
    deflated_sharpe_ratio,
    evaluate_cost_stress,
    evaluate_neighbour_robustness,
    evaluate_seven_gates,
)
from harness.quant.synthetic_lab import (
    check_runtime_lookahead,
    generate_paired_markets,
    run_synthetic_lab,
)


def test_blueprints_catalog_loads_all_101():
    all_bps = list_blueprints()
    assert len(all_bps) == 101

    ids = [b["id"] for b in all_bps]
    assert ids == list(range(1, 102))

    for bp in all_bps:
        assert bp["slug"]
        assert bp["name"]
        assert bp["family"]
        assert bp["taxonomyFamily"]
        assert bp["origin"] in ("classic", "adapted", "original")
        assert bp["edge"]
        assert bp["rules"]
        assert bp["breaks"]
        assert bp["source"]
        assert bp["referenceLab"]["label"] == "SYNTHETIC_LAB_REFERENCE"

    attr = get_blueprints_attribution()
    assert attr["license"] == "MIT"
    assert "ruuOnChain/101-Quant-Strategies" in attr["sourceRepo"]

    fams = blueprint_families()
    assert sum(fams.values()) == 101
    assert fams["trend"] == 14
    assert fams["options"] == 8
    assert fams["crypto"] == 6


def test_blueprints_lookup_and_filtering():
    bp1 = get_blueprint(1)
    assert bp1["slug"] == "vol_scaled_tsmom"
    assert get_blueprint("001")["id"] == 1
    assert get_blueprint("vol_scaled_tsmom")["id"] == 1

    # Experimental flags match upstream caveats
    assert get_blueprint(88)["experimental"] is True
    assert get_blueprint(100)["experimental"] is True
    assert get_blueprint(63)["experimental"] is True
    assert len(list_blueprints(include_experimental=False)) == 98

    trend_only = list_blueprints(family="trend")
    assert len(trend_only) == 14
    assert all(b["family"] == "trend" for b in trend_only)


def test_blueprints_honest_data_availability_gating():
    # OHLCV-only strategy is READY even with no aux series
    ohlcv = check_blueprint_data_availability("vol_scaled_tsmom", available_series=[])
    assert ohlcv["status"] == "READY"
    assert ohlcv["missingSeries"] == []

    # VIX curve carry requires VIX and VIX3M
    vix_miss = check_blueprint_data_availability("vix_curve_carry", available_series=["VIX"])
    assert vix_miss["status"] == "UNAVAILABLE"
    assert vix_miss["missingSeries"] == ["VIX3M"]

    vix_ok = check_blueprint_data_availability("vix_curve_carry", available_series=["vix", "vix3m"])
    assert vix_ok["status"] == "READY"

    # Funding carry requires FUNDING
    fund_miss = check_blueprint_data_availability("funding_carry", available_series=[])
    assert fund_miss["status"] == "UNAVAILABLE"
    assert "FUNDING" in fund_miss["missingSeries"]

    # only_ready filter excludes strategies missing required series
    ready = list_blueprints(family="options", available_series=[], only_ready=True)
    assert ready == []


def test_runtime_lookahead_detects_leak_and_passes_causal():
    planted, _ = generate_paired_markets("trend", seed=7, n_bars=200, n_assets=3)

    def causal_fn(px: pd.DataFrame) -> pd.DataFrame:
        return np.sign(px / px.shift(20) - 1.0)

    def leaky_fn(px: pd.DataFrame) -> pd.DataFrame:
        return np.sign(px.shift(-1) / px - 1.0)

    ok = check_runtime_lookahead(causal_fn, planted)
    assert ok["passed"] is True
    assert ok["checkedCutoffs"] >= 1
    assert ok["violations"] == []

    bad = check_runtime_lookahead(leaky_fn, planted)
    assert bad["passed"] is False
    assert len(bad["violations"]) >= 1


def test_synthetic_lab_passes_trend_strategy():
    def simple_tsmom(px: pd.DataFrame) -> pd.DataFrame:
        sig = np.sign(px / px.shift(63) - 1.0)
        return sig.fillna(0.0) / px.shape[1]

    res = run_synthetic_lab(
        simple_tsmom,
        effect="trend",
        seeds=10,
        n_bars=800,
        n_assets=4,
        cost_bps=1.0,
    )
    assert res["label"] == "SYNTHETIC_LAB"
    assert res["lookaheadPassed"] is True
    assert res["plantedSharpe"] is not None and res["plantedSharpe"] > 0
    assert res["liftT"] is not None and res["liftT"] > 2.0
    assert res["passed"] is True


def test_deflated_sharpe_ratio_and_seven_gates():
    # Single trial with high Sharpe clears DSR
    dsr_good = deflated_sharpe_ratio(1.5, n_obs=1000, n_trials=1)
    assert dsr_good["status"] == "OK"
    assert dsr_good["passed"] is True
    assert dsr_good["dsr"] > 0.95

    # Weak Sharpe across many trials fails DSR
    dsr_bad = deflated_sharpe_ratio(0.4, n_obs=1000, n_trials=174)
    assert dsr_bad["status"] == "OK"
    assert dsr_bad["passed"] is False
    assert dsr_bad["dsr"] < 0.95

    # Unavailable inputs stay honest
    assert deflated_sharpe_ratio(float("nan"), n_obs=1000)["status"] == "UNAVAILABLE"
    assert evaluate_cost_stress(None)["status"] == "UNAVAILABLE"

    rob_ok = evaluate_neighbour_robustness([0.5, 0.3, 0.1, 0.2, -0.05])
    assert rob_ok["passed"] is True
    assert rob_ok["positiveRatio"] == 0.8

    rob_fail = evaluate_neighbour_robustness([0.5, -0.1, -0.2, 0.1])
    assert rob_fail["passed"] is False

    gates = evaluate_seven_gates(
        net_sharpe=0.55,
        sharpe_ci_low=0.25,
        first_half_sharpe=0.50,
        second_half_sharpe=0.60,
        sharpe_3x_cost=0.35,
        neighbour_sharpes=[0.4, 0.5, 0.3, 0.2, 0.6],
        alpha_t_stat=2.2,
        dsr_result=dsr_bad,
    )
    assert gates["schemaVersion"] == "seven-gates-1"
    assert gates["passedCount"] == 6
    assert gates["evaluatedCount"] == 7
    assert gates["unavailableCount"] == 0
    assert gates["grade"] == "B"


def test_break_suite_new_optional_hooks():
    base_exp = {"metrics": {"sharpe": 0.6, "profitFactor": 1.3, "tradeCount": 120}, "warnings": []}

    report = run_break_suite(
        experiment=base_exp,
        cost_stress_3x_sharpe=-0.1,
        neighbour_robustness={"status": "OK", "passed": False, "positiveRatio": 0.5},
        dsr_result={"status": "OK", "passed": False, "dsr": 0.42, "nTrials": 50},
        synthetic_lab_result={
            "passed": False,
            "lookaheadPassed": True,
            "effect": "trend",
            "plantedSharpe": 0.05,
            "placeboSharpe": -0.02,
            "liftT": 1.1,
        },
    )
    codes = set(report["breakCodes"])
    assert "COST_STRESS_3X_FAIL" in codes
    assert "NEIGHBOUR_ROBUSTNESS_FAIL" in codes
    assert "DSR_FAIL" in codes
    assert "PLACEBO_PASS_FAIL" in codes
    assert report["verdict"] == "CHALLENGED"
