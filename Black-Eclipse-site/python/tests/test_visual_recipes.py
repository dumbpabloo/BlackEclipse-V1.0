"""Tests for Workstream 5A: policy-compliant visual quant recipes."""

from __future__ import annotations

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

from harness.quant.visual_recipes import (
    plot_backtest_tearsheet_static,
    plot_experiment_leaderboard_plotly,
    plot_factor_diagnostics_static,
)


def test_visual_recipes_refuse_empty_data_honestly():
    assert plot_experiment_leaderboard_plotly([])["status"] == "UNAVAILABLE"
    assert plot_factor_diagnostics_static([0.1])["status"] == "UNAVAILABLE"
    assert plot_backtest_tearsheet_static([100.0])["status"] == "UNAVAILABLE"


def test_visual_recipes_select_correct_library_per_policy():
    lb = plot_experiment_leaderboard_plotly([
        {"id": "e1", "name": "v_multi_cap", "sharpe": 1.725, "provenance": "quant_run_record"},
        {"id": "e2", "name": "spy_pullback", "sharpe": -0.44, "provenance": "quant_run_record"},
    ])
    assert lb["status"] == "OK"
    assert lb["library"] == "plotly"
    assert lb["mode"] == "interactive"

    diag = plot_factor_diagnostics_static([0.04, 0.06, -0.02, 0.08, 0.05, 0.03])
    assert diag["status"] == "OK"
    assert diag["library"] == "matplotlib_seaborn_statsmodels"
    assert diag["mode"] == "static"
    plt.close(diag["figure"])

    tear = plot_backtest_tearsheet_static([100.0, 102.0, 101.0, 105.0, 108.0])
    assert tear["status"] == "OK"
    assert tear["library"] == "mplfinance_quantstats"
    assert tear["mode"] == "static"
    plt.close(tear["figure"])
