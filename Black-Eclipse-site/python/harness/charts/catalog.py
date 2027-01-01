"""The Python chart catalogue — one source of truth for kinds, marks and examples.

The engine's contract is in `spec.py` (simple kinds) and `scene.py` (scene
marks). This module turns that vocabulary into the small, human-readable
catalogue the agent prompt, the `python_chart` tool, the HTTP route and the chat
UI all describe. It derives names from the contract itself, so a new mark or
kind cannot silently fall out of the discovery text.

Nothing here draws a chart or invents data: it is a vocabulary + examples.
"""

from __future__ import annotations

from typing import Any, get_args

from .policy import CHARTING_POLICY_PROMPT
from .scene import MARK_TYPES
from .spec import ChartKind

#: The simple `ChartKind` values (the compositional `scene` form is separate).
SIMPLE_CHART_KINDS: tuple[str, ...] = tuple(
    kind for kind in get_args(ChartKind) if kind != "scene"
)

#: What the `python_chart` tool accepts: every simple kind, `scene` and the
#: one-call `regression` convenience door.
CHART_KINDS: tuple[str, ...] = SIMPLE_CHART_KINDS + ("scene", "regression")

#: The 25 scene mark primitives, in the canonical order the UI lists them.
MARK_ORDER: tuple[str, ...] = (
    "line", "area", "bar", "scatter", "band", "rule", "label", "box", "violin",
    "histogram", "errorbar", "heatmap", "pie", "donut", "candlestick",
    "waterfall", "ridge", "stem", "treemap", "sunburst", "funnel", "sankey",
    "scatter3d", "surface", "regression",
    "icicle", "funnelarea", "venn", "density", "ecdf", "histogram2d",
    "contour", "hexbin", "splom", "parcoords", "gantt", "streamgraph",
    "image", "isosurface", "volume", "choropleth", "scattergeo",
    "densitymap", "quiver", "barpolar", "parcats", "chord", "network",
    "carpet", "ternary", "mesh3d", "kpi",
)
assert set(MARK_ORDER) == set(MARK_TYPES), "catalog marks drifted from scene.MARK_TYPES"

#: One line saying what data each mark needs (used by docs, prompts and tests).
MARK_REQUIREMENTS: dict[str, str] = {
    "line": "`y` values (with optional `x` labels/numbers)",
    "area": "`y` values (with optional `x` labels/numbers)",
    "bar": "`y` values (with optional `x` labels/numbers)",
    "scatter": "`x` and `y` points (pairs in `y` are accepted)",
    "band": "`lower` and `upper` edges",
    "rule": "a horizontal line value in `y` (optional `label`)",
    "label": "`x`, `y` and the text `label`",
    "box": "`values` samples (at least two)",
    "violin": "`values` samples (at least two)",
    "histogram": "`values` samples and optional `bins`",
    "errorbar": "`x`, `y`, and `lower`/`upper` bounds",
    "heatmap": "`matrix` cells and optional `rowLabels`/`colLabels`",
    "pie": "`values` and `labels`",
    "donut": "`values` and `labels`",
    "candlestick": "`matrix` OHLC rows `[[open, high, low, close], ...]`",
    "waterfall": "`y` deltas (with optional `x` labels)",
    "ridge": "`y` values (optional `width` offset)",
    "stem": "`y` values (with optional `x` labels)",
    "treemap": "`labels`, `parents` (\"\" is root) and `values`",
    "sunburst": "`labels`, `parents` (\"\" is root) and `values`",
    "funnel": "`labels` and `values`",
    "sankey": "`labels`, `sources`, `targets` and `weights`",
    "scatter3d": "`x`, `y` and `z`",
    "surface": "`matrix` (or `x` + `y` + flat row-major `z`)",
    "regression": "numeric `[x, y]` points (`x` and `y`, or pairs)",
    "icicle": "`labels`, `parents`, `values` (hierarchy)",
    "funnelarea": "`labels` and `values`",
    "venn": "set `labels` and `values`",
    "density": "`y` density values (optional `x`)",
    "ecdf": "`y` values to accumulate",
    "histogram2d": "`x` and `y` observations (or `matrix`)",
    "contour": "`matrix` z grid",
    "hexbin": "`x` and `y` observations (or `matrix`)",
    "splom": "`matrix` columns (or `x`/`y` series)",
    "parcoords": "`matrix` columns",
    "gantt": "task `y` durations and optional `lower` starts",
    "streamgraph": "`y` values (stacked area recipe)",
    "image": "`matrix` pixel/value grid",
    "isosurface": "`matrix` scalar field",
    "volume": "`matrix` volume field",
    "choropleth": "region `labels` and `values`",
    "scattergeo": "longitude `x` and latitude `y`",
    "densitymap": "longitude `x`, latitude `y` and optional `values`",
    "quiver": "`x`, `y`, `lower` (dx), `upper` (dy)",
    "barpolar": "radial `values` and optional `labels`",
    "parcats": "dimension `labels` or `matrix` columns",
    "chord": "node `labels`, `sources`, `targets`, optional `weights`",
    "network": "node `labels`, `sources`, `targets`, optional `weights`",
    "carpet": "`x` and `y` surface coordinates",
    "ternary": "`matrix` rows [a, b, c]",
    "mesh3d": "`matrix` or `z` grid",
    "kpi": "a numeric `value` in `y`",
}

#: A tiny human description per simple kind.
KIND_DESCRIPTIONS: dict[str, str] = {
    "line": "Line chart over categories or dates.",
    "area": "Filled line/area chart.",
    "bar": "Grouped or stacked bar chart.",
    "stackedBar": "Bar chart with stacked series.",
    "pie": "Part-to-whole slices.",
    "donut": "Part-to-whole ring with a total.",
    "scatter": "Two-variable point cloud.",
    "histogram": "Distribution of one series.",
    "heatmap": "Matrix of values with row/column labels.",
    "candlestick": "OHLC price candles.",
    "waterfall": "Running total of signed changes.",
    "radar": "Polar profile over labelled axes.",
    "gauge": "Single reading on a 0..max arc.",
    "treemap": "Nested tiles sized by value.",
    "scene": "Compositional chart: `panels` of `marks`.",
    "regression": "Points plus a least-squares fit and R² (shortcut).",
}

#: User-facing request examples, mirrored by the chat UI catalogue.
CHART_EXAMPLES: list[dict[str, str]] = [
    {"label": "Line", "kind": "line", "prompt": "Show a line chart of the series over time."},
    {"label": "Area", "kind": "area", "prompt": "Show an area chart of cumulative return."},
    {"label": "Bar", "kind": "bar", "prompt": "Compare revenue by segment in a bar chart."},
    {"label": "Stacked bar", "kind": "stackedBar", "prompt": "Show a stacked bar chart of the mix by period."},
    {"label": "Candlestick", "kind": "candlestick", "prompt": "Draw a candlestick chart of the daily OHLC bars."},
    {"label": "Scatter", "kind": "scatter", "prompt": "Plot return against volatility as a scatter chart."},
    {"label": "Histogram", "kind": "histogram", "prompt": "Show a histogram of daily returns."},
    {"label": "Heatmap", "kind": "heatmap", "prompt": "Show a heatmap of correlations."},
    {"label": "Pie / donut", "kind": "pie", "prompt": "Show a donut chart of the allocation."},
    {"label": "Waterfall", "kind": "waterfall", "prompt": "Show a waterfall chart of the P&L bridge."},
    {"label": "Radar", "kind": "radar", "prompt": "Show a radar chart of factor exposures."},
    {"label": "Gauge", "kind": "gauge", "prompt": "Show a gauge of the confidence reading."},
    {"label": "Treemap", "kind": "treemap", "prompt": "Show a treemap of sector weights."},
    {"label": "Box", "kind": "scene", "mark": "box", "prompt": "Show a box plot of returns by fold."},
    {"label": "Violin", "kind": "scene", "mark": "violin", "prompt": "Show a violin plot of the distribution."},
    {"label": "Regression", "kind": "regression", "prompt": "Fit a regression line to these points and show R²."},
    {"label": "Funnel", "kind": "scene", "mark": "funnel", "prompt": "Show a funnel chart of the pipeline stages."},
    {"label": "Sankey", "kind": "scene", "mark": "sankey", "prompt": "Show a sankey diagram of the flows."},
    {"label": "Sunburst", "kind": "scene", "mark": "sunburst", "prompt": "Show a sunburst of the hierarchy."},
    {"label": "3D surface", "kind": "scene", "mark": "surface", "prompt": "Show a 3D surface of the parameter sweep."},
    {"label": "3D scatter", "kind": "scene", "mark": "scatter3d", "prompt": "Show a 3D scatter of the points."},
]


def catalog_payload() -> dict[str, Any]:
    """The wire shape for `/charts/kinds` and the discovery UI/prompt."""
    return {
        "kinds": list(CHART_KINDS),
        "simpleKinds": list(SIMPLE_CHART_KINDS),
        "marks": list(MARK_ORDER),
        "markRequirements": {name: MARK_REQUIREMENTS[name] for name in MARK_ORDER},
        "kindDescriptions": {name: KIND_DESCRIPTIONS[name] for name in CHART_KINDS},
        "examples": [dict(example) for example in CHART_EXAMPLES],
    }


def chart_guide_text() -> str:
    """Compact prompt guide derived from the catalogue (cannot drift)."""
    kinds = ", ".join(CHART_KINDS)
    marks = ", ".join(MARK_ORDER)
    return (
        "Charts (`python_chart` tool + `chart` response blocks). The Python engine draws every "
        "kind and mark below through Plotly (live) with a matplotlib PNG fallback.\n"
        f"- Simple `kind` form: {kinds}. Give `categories` once and each series' `name` + `data`.\n"
        "- Compositional form: `kind: \"scene\"` with `panels: [{\"marks\": [...]}]` (any mark). "
        f"Marks: {marks}.\n"
        "- Regression shortcut: `kind: \"regression\"` with `points: [{x, y}, ...]` (or send a "
        "`regression` mark in a scene). The engine fits OLS and prints R².\n"
        "- Chat block forms: simple `chartType` + `series`; scene `panels`/`marks`; computed ML "
        "`ml: {runId, figure}`; computed quant `quant: {experimentId, figure}`. A figure is always "
        "`computed`, never evidence. Missing data is refused with a named reason — never draw an "
        "empty chart.\n"
        "- Mark data: " + "; ".join(f"{name}: {MARK_REQUIREMENTS[name]}" for name in MARK_ORDER) + ".\n"
        "- 135 ready-made Plotly chart recipes (bar, pareto, treemap, volcano-plot, yield-curve, "
        "ternary-plot, sankey, network-graph, …) are accepted as `kind: \"preset\"` + "
        "`preset: \"<id>\"`; `GET /charts/kinds` returns the full recipe list.\n"
        "- INTERACTIVE FIRST: a chart the user should hover, zoom or inspect uses `show_chart` "
        "(ECharts) or a `chart` block / `python_chart` (Plotly) — never a captured image. "
        "Matplotlib/Seaborn/mplfinance/quantstats captures from `analysis_run` are STATIC PNG "
        "images: use them for statistical diagnostics, print tearsheets, or when the user "
        "explicitly names that library or asks for a static figure. Open Matplotlib/Seaborn/"
        "mplfinance figures are auto-captured and shown inline, so do NOT also emit a `chart` "
        "block for the same figure (use `eclipse_chart_theme(\"eclipse-light\")` for light-mode "
        "plots). Returned/`.show()` Plotly figures in `analysis_run` are captured as interactive "
        "computed charts. Never invent points; label simulated data as simulated.\n\n"
        f"{CHARTING_POLICY_PROMPT}"
    )


def plotly_catalog_payload() -> dict[str, Any]:
    from .plotly_catalog import catalog_payload  # noqa: PLC0415

    return catalog_payload()


__all__ = [
    "CHART_EXAMPLES",
    "CHART_KINDS",
    "KIND_DESCRIPTIONS",
    "MARK_ORDER",
    "MARK_REQUIREMENTS",
    "SIMPLE_CHART_KINDS",
    "catalog_payload",
    "chart_guide_text",
]
