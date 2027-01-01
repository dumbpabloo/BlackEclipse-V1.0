"""Tests for Workstream 1: Multi-library Charting Policy."""

from __future__ import annotations

from harness.charts.catalog import chart_guide_text
from harness.charts.policy import CHARTING_POLICY_PROMPT, recommend_chart_library


def test_chart_guide_includes_charting_policy_override():
    guide = chart_guide_text()
    assert "Do not use one chart library by default." in guide
    assert "mplfinance / quantstats" in guide
    assert "Matplotlib / Seaborn / Statsmodels" in guide
    assert "`analysis_run`" in guide
    assert "INTERACTIVE FIRST" in guide
    assert "STATIC PNG" in guide
    assert CHARTING_POLICY_PROMPT in guide


def test_recommend_chart_library_selection_rules():
    assert recommend_chart_library("dashboard").library == "plotly"
    assert recommend_chart_library("sankey").mode == "interactive"

    diag = recommend_chart_library("qq_plot")
    assert diag.library == "matplotlib_seaborn_statsmodels"
    assert diag.mode == "static"

    tear = recommend_chart_library("backtest_tearsheet")
    assert tear.library == "mplfinance_quantstats"
    assert tear.mode == "static"

    # Explicit user override always wins
    override = recommend_chart_library("qq_plot", user_override="plotly", interactive=True)
    assert override.library == "plotly"
    assert override.mode == "interactive"
