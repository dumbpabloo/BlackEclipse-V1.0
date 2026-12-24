"""Options Lab: saved strategies, deterministic grids, comparison and surface."""

from __future__ import annotations

import pytest

from harness.options_lab import (
    OptionsLabError,
    OptionsLabStore,
    analyze_strategy,
    compare_strategies,
    payoff_iv_grid,
    surface_view,
    validate_legs,
)

CALL = {"type": "call", "strike": 100, "quantity": 1, "premium": 5, "multiplier": 100}
PUT = {"type": "put", "strike": 95, "quantity": -1, "premium": 3, "multiplier": 100}


def test_store_crud_and_validation(tmp_path):
    store = OptionsLabStore(str(tmp_path / "opt.db"))
    saved = store.save_strategy(name="Bull call", underlying="spy",
                                legs=[CALL, PUT], description="vertical")
    assert saved["underlying"] == "SPY"
    assert store.get_strategy(saved["strategyId"])["name"] == "Bull call"
    updated = store.save_strategy(strategy_id=saved["strategyId"], name="Updated",
                                  underlying="SPY", legs=[CALL])
    assert updated["name"] == "Updated" and len(updated["legs"]) == 1
    assert len(store.list_strategies()) == 1
    assert store.delete_strategy(saved["strategyId"]) is True
    with pytest.raises(OptionsLabError) as exc:
        store.get_strategy(saved["strategyId"])
    assert exc.value.status_code == 404
    with pytest.raises(OptionsLabError):
        store.save_strategy(name="Bad", legs=[])
    with pytest.raises(OptionsLabError):
        validate_legs([{"type": "call", "strike": 0, "premium": 1}])


def test_analyze_strategy_matches_quant_engine():
    result = analyze_strategy(
        [CALL, PUT], spot_min=80, spot_max=120, points=41,
        valuation_spot=100, time_to_expiry=0.5, iv=0.2, risk_free=0.01)
    assert result["available"] is True
    # net debit = 5*100 - 3*100 = 200
    assert result["netPremium"] == pytest.approx(200.0)
    assert result["payoffCurve"][0]["spot"] == 80
    assert result["payoffCurve"][-1]["spot"] == 120
    assert result["labels"]["payoffCurve"] == "computed"
    assert "delta" in result["netGreeks"]


def test_payoff_iv_grid_is_deterministic_and_shaped():
    a = payoff_iv_grid([CALL], spot_min=90, spot_max=110, spot_points=5,
                       iv_min=0.1, iv_max=0.3, iv_points=3,
                       time_to_expiry=0.25, risk_free=0.01)
    b = payoff_iv_grid([CALL], spot_min=90, spot_max=110, spot_points=5,
                       iv_min=0.1, iv_max=0.3, iv_points=3,
                       time_to_expiry=0.25, risk_free=0.01)
    assert a == b
    assert a["spots"] == [90.0, 95.0, 100.0, 105.0, 110.0]
    assert a["ivs"] == [0.1, 0.2, 0.3]
    assert len(a["values"]) == 3 and all(len(row) == 5 for row in a["values"])
    # higher IV gives higher option value (and net P&L after a fixed debit)
    assert a["values"][-1][2] > a["values"][0][2]
    assert a["labels"]["observed"] is False


def test_compare_uses_shared_grids_and_requires_two():
    strategies = [
        {"strategyId": "s1", "name": "A", "legs": [CALL]},
        {"strategyId": "s2", "name": "B", "legs": [PUT]},
    ]
    result = compare_strategies(
        strategies, spot_min=90, spot_max=110, spot_points=5,
        iv_min=0.1, iv_max=0.3, iv_points=3,
        time_to_expiry=0.25, risk_free=0.01)
    assert [row["strategyId"] for row in result["strategies"]] == ["s1", "s2"]
    assert result["spots"] == [90.0, 95.0, 100.0, 105.0, 110.0]
    assert len(result["grids"]) == 2
    assert result["grids"][0]["values"][0] != result["grids"][1]["values"][0]
    with pytest.raises(OptionsLabError) as exc:
        compare_strategies(strategies[:1], spot_min=90, spot_max=110,
                           time_to_expiry=0.25)
    assert exc.value.code == "COMPARE_REQUIRES_TWO"


def test_surface_labels_observed_and_refuses_extrapolation():
    points = [{"strike": 90, "iv": 0.24}, {"strike": 100, "iv": 0.20},
              {"strike": 110, "iv": 0.22}, {"strike": 105, "iv": 0.205}]
    result = surface_view([{"forward": 100, "timeToExpiry": 0.5, "points": points}],
                          model="svi", grid_points=[80, 95, 105, 120])
    assert result["available"] is True
    sl = result["slices"][0]
    assert sl["strikeRange"] == [90.0, 110.0]
    assert len(sl["observed"]) == 4
    assert all(p["label"] == "observed" and p["observed"] is True for p in sl["observed"])
    interp = sl["interpolated"]
    assert [p["strike"] for p in interp] == [95.0, 105.0]
    assert all(p["label"] == "interpolated" and p["observed"] is False for p in interp)
    assert [p["strike"] for p in sl["refused"]] == [80.0, 120.0]
    assert all(p["iv"] is None and p["label"] == "extrapolation_refused"
               for p in sl["refused"])


def test_surface_reports_unfittable_slice_honestly():
    result = surface_view([{"forward": 100, "timeToExpiry": 0.5,
                            "points": [{"strike": 90, "iv": 0.2},
                                       {"strike": 95, "iv": 0.21}]}])
    assert result["available"] is False
    with pytest.raises(OptionsLabError):
        surface_view([], model="svi")
    with pytest.raises(OptionsLabError):
        surface_view([{"forward": 100, "timeToExpiry": 0.5, "points": []}],
                     model="bad")
