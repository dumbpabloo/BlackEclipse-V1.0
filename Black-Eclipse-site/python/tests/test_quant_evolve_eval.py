"""Tests for Phase 2: 4-stage fail-fast quant evaluator (`quant/evolve_eval.py`)."""

from __future__ import annotations

import numpy as np

from harness.hypotheses.schema import FalsificationCriteria
from harness.quant.evolve_eval import evaluate_staged
from harness.recovery.progress import ProgressTracker


def test_stage1_lookahead_short_circuits_before_backtest():
    called = {"backtest": False}

    def runner():
        called["backtest"] = True
        return {"netSharpe": 3.0}

    leaky = "def signal(df):\n    return df['close'].shift(-1) / df['close'] - 1\n"
    res = evaluate_staged(leaky, backtest_runner=runner)

    assert not res.passed
    assert res.failedStage == "lint"
    assert res.shortCircuited is True
    assert called["backtest"] is False
    assert res.failureSignature == "lint:LA001"


def test_stage2_smoke_rejects_high_nan_and_constant_factor():
    clean = "def signal(df):\n    return df['close'].pct_change(5)\n"
    nan_panel = np.full((20, 10), np.nan)
    fwd = np.ones((20, 10)) * 0.01
    res = evaluate_staged(clean, factor_panel=nan_panel, forward_panel=fwd)
    assert not res.passed
    assert res.failedStage == "smoke"
    assert res.failureSignature == "smoke:SMOKE_NAN_RATIO"

    const_panel = np.ones((20, 10))
    res2 = evaluate_staged(clean, factor_panel=const_panel, forward_panel=fwd)
    assert not res2.passed
    assert res2.failedStage == "smoke"
    assert res2.failureSignature == "smoke:SMOKE_CONSTANT"


def test_stage4_rigor_rejects_low_dsr_and_reports_unavailable_honestly():
    clean = "def signal(df):\n    return df['close'].pct_change(20)\n"
    criteria = FalsificationCriteria(primaryMetric="netSharpe", minDsr=0.90, minDeltaVsParent=0.10)

    # Low Sharpe across 50 trials fails DSR gate
    res_low = evaluate_staged(
        clean,
        criteria=criteria,
        backtest_metrics={"netSharpe": 0.35, "nObs": 252, "nTrials": 50},
        parent_primary_value=0.10,
    )
    assert not res_low.passed
    assert res_low.failedStage == "rigor"
    assert res_low.failureSignature == "rigor:RIGOR_LOW_DSR"

    # Missing nObs/sharpe reports UNAVAILABLE rather than fabricating DSR
    res_unavail = evaluate_staged(clean, criteria=criteria, backtest_metrics={})
    assert not res_unavail.passed
    assert res_unavail.failedStage == "rigor"
    assert res_unavail.stages[-1].metrics["dsr"]["status"] == "UNAVAILABLE"


def test_full_pass_with_strong_signal_and_high_dsr():
    rng = np.random.default_rng(42)
    factor = rng.normal(0.0, 1.0, size=(60, 12))
    forward = 0.25 * factor + rng.normal(0.0, 0.5, size=(60, 12))
    clean = "def signal(df):\n    return df['close'].pct_change(20)\n"
    criteria = FalsificationCriteria(primaryMetric="netSharpe", minDsr=0.80, minDeltaVsParent=0.10, maxTurnover=0.40)

    res = evaluate_staged(
        clean,
        criteria=criteria,
        factor_panel=factor,
        forward_panel=forward,
        backtest_metrics={"netSharpe": 2.4, "nObs": 756, "nTrials": 3, "averageTurnover": 0.22},
        parent_primary_value=1.2,
    )
    assert res.passed is True
    assert res.failedStage is None
    assert [s.status for s in res.stages] == ["PASSED", "PASSED", "PASSED", "PASSED"]


def test_progress_tracker_blocks_identical_retry():
    tracker = ProgressTracker(max_identical=1, max_no_progress=3)
    leaky = "def signal(df):\n    return df['close'].shift(-1)\n"

    r1 = evaluate_staged(leaky, tracker=tracker)
    assert r1.stuckReason is None

    r2 = evaluate_staged(leaky, tracker=tracker)
    assert r2.stuckReason is not None
    assert "identical candidate" in r2.stuckReason


def test_stage3_and_stage4_reject_failed_status_and_nonfinite_metrics():
    clean = "def signal(df):\n    return df['close'].pct_change(20)\n"
    res_fail = evaluate_staged(clean, backtest_metrics={"status": "FAILED", "error": "OOM"})
    assert not res_fail.passed
    assert res_fail.failedStage == "backtest"

    criteria = FalsificationCriteria(primaryMetric="netSharpe", minDsr=0.80, maxPbo=0.50, maxTurnover=0.40)
    res_nan = evaluate_staged(
        clean,
        criteria=criteria,
        backtest_metrics={"netSharpe": 2.5, "nObs": 500, "nTrials": 1, "pbo": float("nan"), "turnover": "bad"},
    )
    assert not res_nan.passed
    assert res_nan.failedStage == "rigor"
    codes = {f["code"] for f in res_nan.stages[-1].findings}
    assert "RIGOR_INVALID_PBO" in codes
    assert "RIGOR_INVALID_TURNOVER" in codes
