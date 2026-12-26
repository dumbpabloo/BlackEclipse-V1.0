"""Unit tests for sqrt-participation impact calibration in cost_calibration."""

from __future__ import annotations

import math

import pytest

from harness.quant.cost_calibration import calibrate_slippage_coefficient, market_impact_bps


def test_market_impact_bps_scales_with_sqrt_participation() -> None:
    assert market_impact_bps(10_000, 1_000_000, coefficient=20.0) == pytest.approx(2.0)
    with pytest.raises(ValueError):
        market_impact_bps(1000, 0.0)


def test_calibrate_slippage_coefficient_recovers_synthetic_k() -> None:
    true_k = 15.0
    adv = {"AAPL": 1_000_000.0}
    fills = []
    for qty in (100, 400, 900, 1600, 2500, 4900):
        arrival = 100.0
        bps = true_k * math.sqrt(qty / adv["AAPL"])
        fills.append({
            "symbol": "AAPL",
            "quantity": qty,
            "arrivalPrice": arrival,
            "price": arrival * (1.0 + bps / 10_000.0),
        })

    res = calibrate_slippage_coefficient(fills, average_daily_volume=adv)
    assert res["status"] == "OK"
    assert res["mode"] == "sqrt_impact"
    assert res["sampleCount"] == 6
    assert abs(res["coefficientK"] - true_k) < 1e-3


def test_calibrate_slippage_coefficient_constant_fallback_and_unavailable() -> None:
    empty = calibrate_slippage_coefficient([])
    assert empty["status"] == "UNAVAILABLE"
    assert empty["coefficientK"] is None

    fills = [
        {"symbol": "AAPL", "arrivalPrice": 100.0, "price": 100.05},
        {"symbol": "AAPL", "arrivalPrice": 100.0, "price": 99.95},
    ]
    const = calibrate_slippage_coefficient(fills)
    assert const["status"] == "OK"
    assert const["mode"] == "constant"
    assert abs(const["coefficientK"] - 5.0) < 1e-3
