"""Pre-registered stress suite, drawdown-constrained Kelly, crowding check."""

from __future__ import annotations

from harness.portfolio.crowding import crowding_report
from harness.portfolio.scenarios import (
    PRE_REGISTERED_SCENARIOS,
    pre_registered_scenarios,
    run_pre_registered,
)
from harness.quant.sizing import SizingContext, compute_quantity, drawdown_scaled_kelly
from harness.quant.strategy import PositionSizing


def test_pre_registered_scenarios_are_copied():
    a = pre_registered_scenarios()
    a[0]["factorShocks"]["market"] = 999
    b = pre_registered_scenarios()
    assert b[0]["factorShocks"]["market"] == PRE_REGISTERED_SCENARIOS[0]["factorShocks"]["market"]
    assert {"gfc-2008", "covid-2020", "rates-2022", "liquidity-freeze"} <= {
        s["id"] for s in b}


def test_run_pre_registered_reports_metadata():
    weights = {"AAPL": 0.5, "TLT": 0.5}
    loadings = {"AAPL": {"market": 1.1, "growth": 0.8}, "TLT": {"rates": -0.9}}
    out = run_pre_registered(weights, loadings)
    assert out["suite"] == "pre_registered"
    assert out["nScenarios"] == 4
    ids = {s["scenarioId"] for s in out["scenarios"]}
    assert ids == {"gfc-2008", "covid-2020", "rates-2022", "liquidity-freeze"}
    gfc = next(s for s in out["scenarios"] if s["scenarioId"] == "gfc-2008")
    # 'credit' has no loading on any held name and must be named, not hidden.
    assert "credit" in gfc["missingFactors"]


def test_drawdown_scaled_kelly_shrinks_to_budget():
    full, base = drawdown_scaled_kelly(0.2, current_drawdown=0.0, max_drawdown=0.2)
    assert full == 0.2 and base["scale"] == 1.0
    half, _ = drawdown_scaled_kelly(0.2, current_drawdown=0.1, max_drawdown=0.2)
    assert abs(half - 0.1) < 1e-9
    zero, _ = drawdown_scaled_kelly(0.2, current_drawdown=0.25, max_drawdown=0.2)
    assert zero == 0.0


def test_kelly_sizing_applies_drawdown_budget():
    cfg = PositionSizing(type="fractional_kelly", kelly_fraction=0.5)
    ctx = SizingContext(equity=100_000, price=100, kelly_win_rate=0.6, kelly_payoff=2.0)
    full, det_full = compute_quantity(cfg, ctx)
    ctx2 = SizingContext(equity=100_000, price=100, kelly_win_rate=0.6,
                         kelly_payoff=2.0, current_drawdown=0.15, max_drawdown=0.20)
    reduced, det = compute_quantity(cfg, ctx2)
    assert full is not None and reduced is not None
    assert reduced < full
    assert abs(det["drawdown"]["scale"] - 0.25) < 1e-9


def test_crowding_flags_identical_strategy():
    series = [0.01, -0.02, 0.03, 0.01, -0.01, 0.02]
    out = crowding_report(series, {"bot-a": list(series), "bot-b": [0.02, -0.01, 0.0, 0.01, 0.0, -0.02]})
    assert out["crowded"] is True
    assert out["maxAbsCorrelation"] == 1.0
    assert out["mostCorrelatedBot"] == "bot-a"


def test_crowding_handles_short_series():
    out = crowding_report([0.01, 0.02], {"bot-a": [0.01]})
    assert out["available"] is False
    assert out["pairs"][0]["correlation"] is None
    assert out["pairs"][0]["reason"]
