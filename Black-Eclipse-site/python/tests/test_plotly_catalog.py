"""Every one of the 135 Plotly chart recipes renders through the Python engine."""

from __future__ import annotations

import asyncio

import pytest

from harness.charts.plotly_catalog import GROUPS, RECIPES, _fixture, recipe_spec
from harness.charts.scene import MARK_TYPES
from harness.charts.catalog import CHART_KINDS, MARK_ORDER
from harness.charts.plotly_figure import build_figure
from harness.charts.render import render_chart
from harness.charts.spec import ChartSpec
from harness.charts.theme import get_theme
from harness.charts.tools import python_chart
from harness.tools import ToolContext, ToolRegistry
from harness.ml.figures import FIGURE_CATALOG as ML_FIGURES
from harness.quant.visuals import FIGURE_CATALOG as QUANT_FIGURES


def _ctx() -> ToolContext:
    return ToolContext(
        run_id="run_plotly_catalog",
        log=lambda *_: None,
        user_id="local",
        model_settings=None,
        tool_registry=ToolRegistry(),
        memory_store=None,
    )


def test_catalog_has_135_recipes_in_twelve_groups():
    assert len(RECIPES) == 135
    assert sum(GROUPS.values()) == 135
    assert len({recipe[0] for recipe in RECIPES}) == 135


def test_ml_and_quant_figure_catalogs_remain_available():
    assert len(ML_FIGURES) == 11
    assert len(QUANT_FIGURES) == 12
    assert {"shap_summary", "training_curve"} <= set(ML_FIGURES)


def test_mark_vocabulary_exposes_extended_primitives():
    for mark in ("icicle", "contour", "choropleth", "ternary", "network", "kpi"):
        assert mark in MARK_ORDER
    assert "scene" in CHART_KINDS and "regression" in CHART_KINDS


@pytest.mark.parametrize("recipe_id,title,group,marks", RECIPES, ids=[r[0] for r in RECIPES])
def test_every_recipe_renders_plotly_and_png(recipe_id, title, group, marks):
    spec = ChartSpec(**recipe_spec(recipe_id))
    figure = build_figure(spec, get_theme("eclipse-dark"))
    assert figure["data"], f"{recipe_id} produced no Plotly trace"
    assert figure["data"][0].get("type"), f"{recipe_id} has no trace type"
    png = render_chart(spec)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    assert len(png) > 500


@pytest.mark.parametrize("mark_type", sorted(MARK_TYPES))
def test_every_mark_primitive_renders_plotly_and_png(mark_type):
    spec = ChartSpec(kind="scene", panels=[{"marks": [_fixture(mark_type)]}])
    figure = build_figure(spec, get_theme("eclipse-dark"))
    assert figure["data"] or figure["layout"].get("shapes"), f"{mark_type} produced no Plotly drawing"
    png = render_chart(spec)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"


def test_missing_mark_data_is_refused_with_named_reason():
    from harness.charts.render import CHART_SPEC_INVALID, ChartRenderError

    for mark in ({"type": "sankey", "labels": ["A"]}, {"type": "box", "values": [1]}, {"type": "no_such_mark", "y": [1, 2]}):
        spec = ChartSpec(kind="scene", panels=[{"marks": [mark]}])
        with pytest.raises(ChartRenderError) as exc:
            render_chart(spec)
        assert exc.value.code == CHART_SPEC_INVALID
        assert mark["type"] in exc.value.reason


def test_python_chart_preset_door_draws_a_recipe():
    text, data = asyncio.run(python_chart({"kind": "preset", "preset": "pareto"}, _ctx()))
    assert data["status"] == "ok", data
    assert data["figure"]["label"] == "computed"
    assert data["figure"]["kind"] == "scene"


def test_unknown_preset_is_refused_by_name():
    _text, data = asyncio.run(python_chart({"kind": "preset", "preset": "nope"}, _ctx()))
    assert data["status"] == "refused"
    assert "nope" in data["reason"]
