"""Unit tests for the 6 native Intelligent Chat UI v2 tool schemas."""

from __future__ import annotations

from harness.ui_tools import (
    ShowChartInput,
    ShowMetricsInput,
    list_ui_tool_schemas,
)


def test_list_ui_tool_schemas_returns_six_crisp_tools() -> None:
    schemas = list_ui_tool_schemas()
    names = [s["name"] for s in schemas]
    assert names == [
        "show_chart",
        "show_table",
        "show_metrics",
        "show_diagram",
        "show_calculator",
        "show_media",
        "show_options_payoff",
        "show_impact_curve",
    ]
    for schema in schemas:
        assert "description" in schema and schema["description"]
        assert "parameters" in schema and "properties" in schema["parameters"]


def test_show_chart_and_metrics_pydantic_validation() -> None:
    chart = ShowChartInput(
        title="AAPL vs MSFT",
        chartType="line",
        categories=["D1", "D2"],
        series=[{"name": "AAPL", "data": [100, 102]}],
    )
    assert chart.chartType == "line"
    assert len(chart.series) == 1

    metrics = ShowMetricsInput(
        title="Snapshot",
        metrics=[{"label": "P/E", "value": None, "unavailable": True}],
    )
    assert metrics.metrics[0].unavailable is True
