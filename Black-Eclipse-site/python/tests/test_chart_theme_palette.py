"""Theme-linked chart palette overrides (spec → engine theme).

The browser sends the active app theme's chart palette on each chart spec
(`seriesColors`, `upColor`, `downColor`); `resolve_theme` applies it on top of
the eclipse-dark / eclipse-light base without mutating the shared themes.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from harness.charts.plotly_figure import build_figure
from harness.charts.spec import ChartSpec
from harness.charts.theme import get_theme, resolve_theme


def test_spec_accepts_camel_case_palette_overrides():
    spec = ChartSpec(
        kind="line",
        categories=["Jan", "Feb"],
        series=[{"name": "NAV", "data": [1, 2]}],
        seriesColors=["#A9D95C", "#5FB09A"],
        upColor="#A8D95B",
        downColor="#E07068",
    )
    assert spec.series_colors == ["#A9D95C", "#5FB09A"]
    assert spec.up_color == "#A8D95B"
    assert spec.down_color == "#E07068"


def test_spec_rejects_malformed_palette_colors():
    with pytest.raises(ValidationError):
        ChartSpec(kind="line", series=[{"name": "s", "data": [1]}], seriesColors=["red"])
    with pytest.raises(ValidationError):
        ChartSpec(kind="line", series=[{"name": "s", "data": [1]}], upColor="#12345")


def test_resolve_theme_applies_overrides_without_mutating_the_base():
    base = get_theme("eclipse-dark")
    theme = resolve_theme(
        "eclipse-dark",
        series_colors=["#111111", "#222222"],
        up_color="#333333",
        down_color="#444444",
    )
    assert theme.palette == ("#111111", "#222222")
    assert theme.up == "#333333" and theme.down == "#444444"
    assert base.palette[0] == "#A9D95C"
    assert base.up == "#6FB89E" and base.down == "#D98585"


def test_resolve_theme_keeps_builtin_defaults_when_absent():
    assert resolve_theme("eclipse-dark") is get_theme("eclipse-dark")
    assert resolve_theme(None).name == "eclipse-dark"
    # Only an override present is applied; the rest falls back per-field.
    theme = resolve_theme("eclipse-light", up_color="#123456")
    assert theme.up == "#123456"
    assert theme.down == get_theme("eclipse-light").down
    assert theme.palette == get_theme("eclipse-light").palette


def test_plotly_figure_uses_the_resolved_theme_palette():
    spec = ChartSpec(
        kind="line",
        categories=["Jan", "Feb"],
        series=[{"name": "NAV", "data": [1, 2]}],
        seriesColors=["#112233", "#445566"],
        upColor="#778899",
        downColor="#aabbcc",
    )
    theme = resolve_theme(
        spec.theme,
        series_colors=spec.series_colors,
        up_color=spec.up_color,
        down_color=spec.down_color,
    )
    figure = build_figure(spec, theme)
    assert figure["layout"]["colorway"] == ["#112233", "#445566"]
    assert figure["data"][0]["line"]["color"] == "#112233"
