"""The chart engine's compositional door — a scene, and a regression in it.

These tests pin the two defects that made "draw a linear regression" fail from
the agent tool while the chat could draw it:

  * a spec with `panels` was validated as its `kind`, so `kind: "line"` +
    `panels` was refused ("a line chart needs at least one series") even though
    the renderer draws panels first; and
  * the tool schema did not offer `scene` and refused `[x, y]` pairs, the most
    natural way to write the points of a fit.

The arithmetic is covered by `test_chart_figure.py`; this file proves the DOOR.
"""

from __future__ import annotations

import asyncio

from harness.charts.plotly_figure import build_figure
from harness.charts.scene import ChartMark, ChartPanel
from harness.charts.service import render_spec
from harness.charts.spec import ChartSpec
from harness.charts.theme import get_theme
from harness.charts.tools import chart_schema, python_chart
from harness.tools import ToolContext, ToolRegistry

POINTS = [[1, 2.1], [2, 3.9], [3, 6.2], [4, 8.1]]


def _ctx() -> ToolContext:
    return ToolContext(
        run_id="run_chart_regression",
        log=lambda *_: None,
        user_id="local",
        memory_store=None,
        tool_registry=ToolRegistry(),
    )


def _scene_spec(kind: str = "scene") -> ChartSpec:
    return ChartSpec(
        kind=kind,
        title="Price vs time",
        panels=[
            ChartPanel(
                xLabel="t",
                yLabel="price",
                marks=[ChartMark(type="regression", name="Price", y=POINTS)],
            )
        ],
    )


def test_panels_are_a_scene_whatever_the_kind_says():
    # The producer wrote `line`; the panels make it a scene. It must validate.
    spec = _scene_spec(kind="line")
    assert spec.panels and spec.panels[0].marks[0].type == "regression"
    assert spec.panels[0].marks[0].x == [1, 2, 3, 4]


def test_a_pair_is_split_into_x_and_y():
    mark = ChartMark(type="regression", y=[[1, 2], [2, 4], [3, 6]])
    assert mark.x == [1, 2, 3]
    assert mark.y == [2, 4, 6]


def test_a_named_object_is_a_point():
    mark = ChartMark(
        type="regression",
        y=[{"i": 1, "close": 2.0}, {"i": 2, "close": 4.0}, {"i": 3, "close": 6.0}],
    )
    assert mark.x == [1, 2, 3]
    assert mark.y == [2.0, 4.0, 6.0]


def test_a_scene_with_no_marks_is_still_refused():
    import pytest

    with pytest.raises(Exception):
        ChartSpec(kind="scene", panels=[ChartPanel(marks=[])])


def test_the_figure_draws_the_points_and_the_fitted_line():
    figure = build_figure(_scene_spec(), get_theme("eclipse-dark"))
    traces = figure["data"]
    assert len(traces) == 2
    assert traces[0]["mode"] == "markers"
    fit = traces[1]
    assert fit["mode"] == "lines"
    assert "R2" in fit["name"]
    # A point cloud is read point by point, not as one fused x label.
    assert figure["layout"]["hovermode"] == "closest"
    # The crosshair is part of every axis.
    assert figure["layout"]["xaxis"]["showspikes"] is True


def test_the_png_renderer_accepts_the_same_scene():
    rendered = render_spec(_scene_spec())
    assert rendered.bytes > 0
    assert rendered.chart is not None


def test_the_tool_can_name_a_scene():
    kinds = chart_schema()["properties"]["kind"]["enum"]
    assert "scene" in kinds
    assert "treemap" in kinds


def test_the_tool_accepts_pair_values():
    mark = chart_schema()["properties"]["panels"]["items"]["properties"]["marks"]["items"]
    assert "array" in mark["properties"]["y"]["items"]["type"]
    assert "data" in mark["properties"]
    assert "string" in mark["properties"]["x"]["items"]["type"]


def test_the_tool_draws_a_regression_from_pairs():
    text, data = asyncio.run(
        python_chart(
            {
                "kind": "scene",
                "title": "Fit",
                "panels": [
                    {
                        "marks": [
                            {"type": "regression", "name": "Price", "y": POINTS},
                        ]
                    }
                ],
            },
            _ctx(),
        )
    )
    assert data["status"] == "ok", text
    traces = data["chart"]["data"]
    assert len(traces) == 2
    assert "R2" in traces[1]["name"]
    assert data["figure"]["isEvidence"] is False


def test_the_tool_draws_a_regression_from_points():
    # The one-call door: kind=regression + points, no panel plumbing needed.
    text, data = asyncio.run(
        python_chart(
            {
                "kind": "regression",
                "title": "Six-point fit",
                "points": [
                    {"x": 1, "y": 2.1}, {"x": 2, "y": 3.9}, {"x": 3, "y": 6.2},
                    {"x": 4, "y": 8.1}, {"x": 5, "y": 10.2}, {"x": 6, "y": 11.8},
                ],
            },
            _ctx(),
        )
    )
    assert data["status"] == "ok", text
    traces = data["chart"]["data"]
    assert len(traces) == 2
    assert "R2" in traces[1]["name"]


def test_a_regression_with_too_few_points_is_refused_by_name():
    text, data = asyncio.run(
        python_chart(
            {"kind": "regression", "points": [{"x": 1, "y": 2}]},
            _ctx(),
        )
    )
    assert data["status"] == "refused"
    assert "two numeric points" in data["reason"]


def test_the_old_broken_shape_now_draws():
    # `kind: "line"` + panels used to be refused by the kind validator.
    text, data = asyncio.run(
        python_chart(
            {
                "kind": "line",
                "panels": [
                    {"marks": [{"type": "regression", "name": "Fit", "y": POINTS}]}
                ],
            },
            _ctx(),
        )
    )
    assert data["status"] == "ok", text
    assert data["chart"]["data"]
