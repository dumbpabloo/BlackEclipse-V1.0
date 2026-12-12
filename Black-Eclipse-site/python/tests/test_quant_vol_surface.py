"""Volatility-surface fits, portfolio Greeks, event implied move."""

from __future__ import annotations

import math

import numpy as np
import pytest

from harness.quant.vol_surface import (
    VolSurfaceError,
    event_implied_move,
    fit_sabr,
    fit_surface,
    fit_svi,
    portfolio_greeks,
    sabr_iv,
    svi_iv,
)


def _svi_smile(true_params, forward=100.0, tte=1.0, strikes=None):
    strikes = strikes or [70, 80, 90, 100, 110, 120, 130]
    k = np.log(np.asarray(strikes) / forward)
    iv = svi_iv(k, **true_params, time_to_expiry=tte)
    return [{"strike": float(s), "iv": float(v)} for s, v in zip(strikes, iv)]


def test_svi_recovers_generated_smile():
    true = {"a": 0.01, "b": 0.10, "rho": -0.4, "m": 0.0, "sigma": 0.15}
    points = _svi_smile(true)
    fit = fit_svi(points, forward=100.0, time_to_expiry=1.0)
    assert fit["available"] is True
    assert fit["rmse"] < 5e-3
    assert fit["nPoints"] == len(points)
    assert fit["arbitrage"]["bNonNegative"] is True
    assert fit["arbitrage"]["sigmaPositive"] is True


def test_svi_requires_three_strikes():
    with pytest.raises(VolSurfaceError):
        fit_svi([{"strike": 100, "iv": 0.2}, {"strike": 110, "iv": 0.21}],
                forward=100.0, time_to_expiry=1.0)


def test_sabr_recovers_generated_smile():
    forward, tte = 100.0, 0.5
    strikes = np.array([80, 90, 100, 110, 120], dtype=float)
    iv = sabr_iv(forward, strikes, tte, alpha=0.2, beta=0.5, rho=-0.5, nu=0.6)
    points = [{"strike": float(s), "iv": float(v)} for s, v in zip(strikes, iv)]
    fit = fit_sabr(points, forward=forward, time_to_expiry=tte, beta=0.5)
    assert fit["available"] is True
    assert fit["rmse"] < 5e-3
    assert abs(fit["params"]["rho"]) < 1.0
    assert fit["params"]["nu"] > 0


def test_fit_surface_reports_bad_slice():
    good = _svi_smile({"a": 0.01, "b": 0.1, "rho": -0.3, "m": 0.0, "sigma": 0.15})
    out = fit_surface([
        {"forward": 100.0, "timeToExpiry": 1.0, "points": good},
        {"forward": None, "timeToExpiry": 0.5, "points": good},
    ])
    assert out["nSlices"] == 2
    assert out["slices"][0]["available"] is True
    assert out["slices"][1]["available"] is False


def test_portfolio_greeks_are_additive():
    leg = {"type": "call", "spot": 100.0, "strike": 100.0,
           "timeToExpiry": 0.5, "iv": 0.2, "quantity": 1.0, "multiplier": 100.0}
    one = portfolio_greeks([leg])
    two = portfolio_greeks([leg, dict(leg)])
    assert two["netGreeks"]["delta"] == pytest.approx(2 * one["netGreeks"]["delta"], abs=1e-6)
    assert one["netGreeks"]["value"] > 0


def test_portfolio_greeks_rejects_missing_field():
    with pytest.raises(VolSurfaceError):
        portfolio_greeks([{"type": "call", "strike": 100}])


def test_event_implied_move():
    out = event_implied_move(atm_straddle_price=5.0, spot=100.0)
    assert out["impliedMoveFraction"] == pytest.approx(0.05)
    assert out["band"] == pytest.approx([95.0, 105.0])


def test_event_implied_move_rejects_bad_spot():
    with pytest.raises(VolSurfaceError):
        event_implied_move(atm_straddle_price=1.0, spot=0.0)
