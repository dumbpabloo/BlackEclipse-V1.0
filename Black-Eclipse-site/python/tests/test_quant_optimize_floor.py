"""The optimizer must not crown a configuration that barely traded.

An aggressive objective will happily pick the one trial that traded twice and
won — a configuration that says nothing about the strategy. The floor
(`OptimizationConfig.min_trades`) excludes those from selection, and when nothing
clears it the result says so instead of implying the winner is evidence.
"""

from __future__ import annotations

import pytest

from harness.quant import data as D
from harness.quant import fixtures as F
from harness.quant import strategy as S
from harness.quant.optimize import OptimizationConfig, OptimizationEngine
from harness.quant.params import ParamSpace

SPACE = ParamSpace({"indicators.0.params.period": [3, 5, 8]})


def _strategy():
    return S.parse_strategy({
        "strategy": {"id": "ema_opt", "name": "EMA Opt", "version": "1.0.0"},
        "universe": {"symbols": ["TESTUSDT"]},
        "indicators": [
            {"id": "ema_fast", "type": "ema", "params": {"period": 5}},
            {"id": "ema_slow", "type": "ema", "params": {"period": 20}},
        ],
        "rules": {
            "entry": {"long": {"conditions": [
                {"left": {"ref": "ema_fast"}, "op": "cross_above",
                 "right": {"ref": "ema_slow"}}]}},
            "exit": {"stop_loss": {"type": "percent", "value": 3}},
        },
        "position_sizing": {"type": "percent_equity", "value": 90},
    })


def _dataset(n=240):
    rows = F.high_volatility("TESTUSDT", n=n)
    return D.build_dataset(
        {"TESTUSDT": D.series_from_rows("TESTUSDT", "1d", rows, source="synthetic")}
    )


def test_selection_reports_the_floor_and_what_it_excluded():
    engine = OptimizationEngine(
        _strategy(), _dataset(), SPACE,
        OptimizationConfig(method="grid", objective="sharpe", max_evaluations=12),
    )
    result = engine.run()
    payload = result.payload if isinstance(result.payload, dict) else {}
    selection = payload["selection"]

    assert selection["minTrades"] == 10
    assert selection["evaluated"] > 0, "the fixture must actually trade"
    assert selection["evaluated"] >= selection["eligible"]
    assert selection["excludedBelowMinTrades"] == (
        selection["evaluated"] - selection["eligible"]
    )


def test_an_impossible_floor_is_named_not_hidden():
    engine = OptimizationEngine(
        _strategy(), _dataset(), SPACE,
        OptimizationConfig(method="grid", objective="sharpe", max_evaluations=12,
                           min_trades=10_000),
    )
    result = engine.run()
    codes = {w.get("code") for w in result.warnings}
    assert "BEST_BELOW_MIN_TRADES" in codes
    warning = next(w for w in result.warnings if w["code"] == "BEST_BELOW_MIN_TRADES")
    assert warning["detail"]["minTrades"] == 10_000
    assert "not evidence" in warning["message"]
