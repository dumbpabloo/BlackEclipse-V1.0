"""The live FIGURE — a real, vector, interactive chart.

The chat's charts are not pictures: the engine authors them in Python and the
browser renders them as vector SVG with zoom, pan, hover and a legend. These
tests pin that contract: the figure is well formed, it has no background, and
every chart kind and every mark reaches a trace.
"""

from __future__ import annotations

import pytest

from harness.charts.plotly_figure import build_figure
from harness.charts.spec import ChartSpec
from harness.charts.theme import get_theme

THEME = get_theme("eclipse-dark")


def _figure(spec: ChartSpec) -> dict:
    return build_figure(spec, THEME)


def test_a_line_chart_becomes_a_trace_with_the_app_ink():
    spec = ChartSpec(
        kind="line",
        categories=["Jan", "Feb"],
        series=[{"name": "NAV", "data": [100, 104]}],
    )
    figure = _figure(spec)
    assert figure["data"][0]["type"] == "scatter"
    assert figure["data"][0]["x"] == ["Jan", "Feb"]
    assert figure["data"][0]["y"] == [100, 104]
    assert figure["layout"]["font"]["color"] == "#e5e7eb"


def test_the_figure_has_NO_background():
    """The chart sits on the app's frosted surface: it must not hide the frost."""
    spec = ChartSpec(kind="line", categories=["a"], series=[{"name": "s", "data": [1]}])
    layout = _figure(spec)["layout"]
    assert layout["paper_bgcolor"] == "rgba(0,0,0,0)"
    assert layout["plot_bgcolor"] == "rgba(0,0,0,0)"
    assert layout["modebar"]["bgcolor"] == "rgba(0,0,0,0)"


def test_a_heatmap_labels_cells_with_values_and_gaps():
    spec = ChartSpec(
        kind="heatmap",
        matrix=[[1.4, -2.2], [0.05, 3.0]],
        row_labels=["2024", "2025"],
        col_labels=["Jan", "Feb"],
    )
    figure = _figure(spec)
    trace = figure["data"][0]
    assert trace["xgap"] == 2 and trace["ygap"] == 2
    cells = figure["layout"]["annotations"]
    assert [cell["text"] for cell in cells] == ["1.4", "-2.2", "0.1", "3.0"]
    # Strong values get light ink; near-zero values get dark ink.
    assert cells[0]["font"]["color"] != cells[2]["font"]["color"]
    # String labels are a category axis: annotations use integer positions.
    assert cells[0]["x"] == 0 and cells[0]["y"] == 0


def test_a_numeric_heatmap_uses_numeric_annotation_positions():
    spec = ChartSpec(
        kind="scene",
        panels=[{"marks": [{
            "type": "heatmap",
            "matrix": [[1.0, 2.0], [3.0, 4.0]],
            "col_labels": ["0.001", "0.010"],
            "row_labels": ["0.5", "1.5"],
        }]}],
    )
    cells = _figure(spec)["layout"]["annotations"]
    assert cells[0]["x"] == 0.001 and cells[0]["y"] == 0.5


def test_a_candlestick_keeps_its_ohlc():
    spec = ChartSpec(
        kind="candlestick",
        categories=["d1", "d2"],
        candles=[
            {"open": 1, "high": 2, "low": 0.5, "close": 1.5},
            {"open": 1.5, "high": 1.8, "low": 1.1, "close": 1.2},
        ],
    )
    trace = _figure(spec)["data"][0]
    assert trace["type"] == "candlestick"
    assert trace["open"] == [1, 1.5]
    assert trace["high"] == [2, 1.8]
    assert trace["low"] == [0.5, 1.1]
    assert trace["close"] == [1.5, 1.2]


def test_a_scene_stacks_its_panels_on_their_own_axes():
    spec = ChartSpec(
        kind="scene",
        panels=[
            {"title": "price", "marks": [{"type": "line", "y": [1, 2, 3]}]},
            {"title": "volume", "marks": [{"type": "bar", "y": [4, 5, 6]}]},
        ],
    )
    figure = _figure(spec)
    assert [trace["type"] for trace in figure["data"]] == ["scatter", "bar"]
    # The second panel rides its own axes.
    assert figure["data"][1]["yaxis"] == "y2"
    assert "yaxis2" in figure["layout"]


def test_a_right_axis_mark_gets_its_own_overlaying_scale():
    """`yAxis: "right"` is a real second scale, not a label the engine ignores."""
    spec = ChartSpec(
        kind="scene",
        panels=[{
            "marks": [
                {"type": "line", "y": [100, 101]},
                {"type": "bar", "y": [500, 700], "yAxis": "right"},
            ],
        }],
    )
    figure = _figure(spec)
    assert figure["data"][1]["yaxis"] == "y2"
    assert figure["data"][0].get("yaxis", "y") == "y"
    right = figure["layout"]["yaxis2"]
    assert right["overlaying"] == "y"
    assert right["side"] == "right"
    assert figure["layout"]["margin"]["r"] >= 60


def test_a_3d_scene_orbits_instead_of_panning():
    """The 2-D `dragmode: "pan"` must never disable orbiting a 3-D scene."""
    spec = ChartSpec(
        kind="scene",
        panels=[{"marks": [{"type": "scatter3d", "x": [1, 2], "y": [1, 2], "z": [1, 2]}]}],
    )
    assert _figure(spec)["layout"]["scene"]["dragmode"] == "turntable"


@pytest.mark.parametrize(
    "mark,expected",
    [
        ({"type": "line", "y": [1, 2]}, "scatter"),
        ({"type": "area", "y": [1, 2]}, "scatter"),
        ({"type": "bar", "y": [1, 2]}, "bar"),
        ({"type": "scatter", "x": [1], "y": [2]}, "scatter"),
        ({"type": "box", "values": [1, 2, 3]}, "box"),
        ({"type": "violin", "values": [1, 2, 3]}, "violin"),
        ({"type": "histogram", "values": [1, 2, 3]}, "histogram"),
        ({"type": "heatmap", "matrix": [[1, 2]]}, "heatmap"),
        ({"type": "pie", "y": [1, 2], "labels": ["a", "b"]}, "pie"),
        ({"type": "donut", "y": [1, 2], "labels": ["a", "b"]}, "pie"),
        ({"type": "waterfall", "y": [1, -2]}, "waterfall"),
        ({"type": "treemap", "values": [1], "labels": ["a"]}, "treemap"),
        ({"type": "sunburst", "values": [1], "labels": ["a"]}, "sunburst"),
        ({"type": "funnel", "y": [1], "labels": ["a"]}, "funnel"),
    ],
)
def test_every_mark_reaches_a_trace(mark, expected):
    spec = ChartSpec(kind="scene", panels=[{"marks": [mark]}])
    traces = _figure(spec)["data"]
    assert traces, f"the mark {mark['type']} produced no trace"
    assert traces[0]["type"] == expected


def test_a_band_becomes_two_traces_that_fill_between():
    spec = ChartSpec(
        kind="scene",
        panels=[{
            "marks": [{
                "type": "band", "lower": [1, 2], "upper": [3, 4], "name": "range",
            }],
        }],
    )
    traces = _figure(spec)["data"]
    assert len(traces) == 2
    assert traces[1]["fill"] == "tonexty"


def test_the_figure_is_json_serialisable():
    import json

    spec = ChartSpec(
        kind="scene",
        panels=[{"marks": [{"type": "violin", "values": [1, 2, 3]}]}],
    )
    payload = json.dumps(_figure(spec))
    assert '"data"' in payload and '"layout"' in payload


def test_multi_panel_scene_assigns_non_overlapping_domains_and_titles():
    spec = ChartSpec(
        kind="scene",
        title="Equity and drawdown",
        x_label="Date",
        panels=[
            {
                "title": "Cumulative return (%)",
                "marks": [{"type": "line", "name": "Overlay", "x": ["2025-01", "2025-02"], "y": [0.0, 2.5]}],
            },
            {
                "title": "Underwater / drawdown (%)",
                "marks": [{"type": "area", "name": "Drawdown", "x": ["2025-01", "2025-02"], "y": [0.0, -1.2]}],
            },
        ],
    )
    layout = _figure(spec)["layout"]
    y1 = layout["yaxis"]["domain"]
    y2 = layout["yaxis2"]["domain"]
    # Panel 1 sits strictly above panel 2 with a gap between them.
    assert y1[0] > y2[1]
    assert layout["xaxis"]["anchor"] == "y"
    assert layout["xaxis2"]["anchor"] == "y2"
    assert layout["xaxis"]["showticklabels"] is False
    assert layout["xaxis2"]["showticklabels"] is True
    assert layout["xaxis2"]["title"]["text"] == "Date"
    ann_texts = [a["text"] for a in layout.get("annotations", [])]
    assert "Cumulative return (%)" in ann_texts
    assert "Underwater / drawdown (%)" in ann_texts


def test_a_stacked_bar_uses_barmode_stack():
    """`stackedBar` / `stacked` must actually stack, not render as grouped bars."""
    spec = ChartSpec(
        kind="stackedBar",
        categories=["a", "b"],
        series=[{"name": "x", "data": [1, 2]}, {"name": "y", "data": [3, 4]}],
    )
    assert _figure(spec)["layout"]["barmode"] == "stack"


def test_a_simple_bar_is_grouped_not_stacked():
    spec = ChartSpec(
        kind="bar",
        categories=["a", "b"],
        series=[{"name": "x", "data": [1, 2]}, {"name": "y", "data": [3, 4]}],
    )
    assert _figure(spec)["layout"]["barmode"] == "group"


def test_incompatible_scales_do_not_flatten_one_series():
    """Sharpe (~1.3) next to a drawdown (~-70%) needs its own scale."""
    spec = ChartSpec(
        kind="bar",
        categories=["Keltner", "MACD", "SMA200", "ROC90"],
        series=[
            {"name": "Sharpe", "data": [1.31, 1.25, 1.08, 1.04]},
            {"name": "Max drawdown %", "data": [-35.7, -50.3, -72.1, -64.6]},
        ],
    )
    figure = _figure(spec)
    assert figure["data"][0]["yaxis"] == "y2"
    assert figure["layout"]["yaxis2"]["side"] == "right"
    assert figure["layout"]["yaxis2"]["overlaying"] == "y"


def test_same_scale_series_keep_one_axis():
    spec = ChartSpec(
        kind="bar",
        categories=["a", "b"],
        series=[{"name": "x", "data": [10, 20]}, {"name": "y", "data": [12, 18]}],
    )
    figure = _figure(spec)
    assert all(trace.get("yaxis", "y") == "y" for trace in figure["data"])
    assert "yaxis2" not in figure["layout"]


def test_a_one_panel_scene_splits_incompatible_units_too():
    spec = ChartSpec(
        kind="scene",
        categories=["a", "b"],
        panels=[{"marks": [
            {"type": "bar", "name": "drawdown", "y": [-35.7, -50.3]},
            {"type": "line", "name": "sharpe", "y": [1.31, 1.25]},
        ]}],
    )
    figure = _figure(spec)
    assert figure["data"][1]["yaxis"] == "y2"
    assert figure["layout"]["yaxis2"]["overlaying"] == "y"


def test_a_rule_is_a_real_line_not_an_invisible_trace():
    spec = ChartSpec(
        kind="scene",
        panels=[{"marks": [
            {"type": "line", "y": [1, 2]},
            {"type": "rule", "y": [1.5], "label": "stop"},
        ]}],
    )
    layout = _figure(spec)["layout"]
    shape = layout["shapes"][0]
    assert shape["type"] == "line"
    assert shape["y0"] == shape["y1"] == 1.5
    assert layout["annotations"][0]["text"] == "stop"


def test_smooth_line_asks_plotly_for_a_spline():
    spec = ChartSpec(kind="line", series=[{"name": "x", "data": [1, 2, 3]}], smooth=True)
    assert _figure(spec)["data"][0]["line"]["shape"] == "spline"


def test_heatmap_with_scatter_overlay_separates_legend_from_colorbar():
    spec = ChartSpec(
        kind="scene",
        title="Decision boundary",
        x_label="abs_1",
        y_label="rv_ratio",
        panels=[{
            "marks": [
                {
                    "type": "heatmap",
                    "name": "P(stress)",
                    "matrix": [[0.1, 0.9], [0.2, 0.8]],
                    "col_labels": ["0.001", "0.010"],
                    "row_labels": ["0.5", "1.5"],
                },
                {"type": "scatter", "name": "Calm", "x": [0.002], "y": [0.8]},
                {"type": "scatter", "name": "Stress", "x": [0.009], "y": [1.2]},
            ],
        }],
    )
    layout = _figure(spec)["layout"]
    assert layout["legend"]["orientation"] == "h"
    assert layout["legend"]["y"] < 0
    assert layout["margin"]["r"] >= 72
    assert layout["title"]["automargin"] is True
    assert layout["xaxis"]["title"]["text"] == "abs_1"
    assert layout["yaxis"]["title"]["text"] == "rv_ratio"
