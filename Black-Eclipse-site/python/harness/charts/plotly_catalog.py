"""The 135-chart Plotly catalogue — every chart in Plotly's types-of-charts guide.

Each entry is a named RECIPE the Python engine can draw through the same
`ChartSpec` scene contract (`panels` → `marks`) as every other chart. The
recipes are data and synthetic preview fixtures — never live market or model
data. The `recipe_spec` output is a valid ChartSpec payload (Plotly live figure
+ matplotlib PNG fallback).
"""

from __future__ import annotations

from typing import Any, Optional

#: The 12 groups from https://plotly.com/blog/types-of-charts/ and their counts.
GROUPS: dict[str, int] = {
    "Bar charts and their relatives": 11,
    "Parts of a whole": 13,
    "Distributions": 15,
    "Line charts and other charts over time": 17,
    "Relationships between numbers": 12,
    "Maps and directions": 7,
    "Flows, stages and networks": 5,
    "Single numbers": 3,
    "Energy, oil and gas charts": 8,
    "Finance charts": 11,
    "Pharma, clinical and lab charts": 15,
    "Science and engineering charts": 18,
}

_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug"]
_XS = [1, 2, 3, 4, 5, 6, 7, 8]
_YS = [12, 18, 15, 24, 21, 30, 27, 36]
_MATRIX = [[1.0, 0.6, -0.2, 0.4], [0.6, 1.0, 0.3, -0.1], [-0.2, 0.3, 1.0, 0.5], [0.4, -0.1, 0.5, 1.0]]
_FIELD = [[0.2, 0.4, 0.6], [0.3, 0.7, 0.5], [0.1, 0.5, 0.8]]
_CANDLES = [[128.4, 130.8, 127.2, 130.1], [130.1, 132.2, 129.4, 131.6], [131.6, 133.1, 130.2, 130.8], [130.8, 134.4, 130.5, 133.8]]
_HIER_LABELS = ["Tech", "Software", "Semis", "Financials", "Banks"]
_HIER_PARENTS = ["", "Tech", "Tech", "", "Financials"]
_HIER_VALUES = [40, 22, 18, 30, 16]


def _fixture(kind: str, **overrides: Any) -> dict[str, Any]:
    """A valid synthetic mark for a primitive (clearly preview data)."""
    base: dict[str, Any]
    if kind in ("line", "area", "bar", "waterfall", "ridge", "stem", "streamgraph", "carpet", "kpi"):
        base = {"type": kind, "name": kind.title(), "x": _LABELS, "y": _YS}
    elif kind in ("scatter", "densitymap"):
        base = {"type": kind, "name": kind.title(), "x": _XS, "y": _YS}
    elif kind == "scatter3d":
        base = {"type": kind, "name": "Points", "x": _XS, "y": _YS, "z": [3, 6, 4, 8, 7, 10, 9, 12]}
    elif kind == "surface":
        base = {"type": kind, "name": "Surface", "matrix": _FIELD, "x": [0, 1, 2], "y": [0, 1, 2]}
    elif kind in ("box", "violin", "histogram", "density", "ecdf"):
        base = {"type": kind, "name": kind.title(), "values": [-2.4, -1.2, -0.5, 0.1, 0.8, 1.5, 2.2, 3.1]}
        if kind in ("density", "ecdf"):
            base["x"] = _XS
            base["y"] = [-2.4, -1.2, -0.5, 0.1, 0.8, 1.5, 2.2, 3.1]
    elif kind == "band":
        base = {"type": "band", "name": "Band", "lower": [8, 12, 10, 16], "upper": [16, 24, 20, 32]}
    elif kind == "rule":
        base = {"type": "rule", "name": "Reference", "y": [18], "label": "target"}
    elif kind == "label":
        base = {"type": "label", "name": "Peak", "x": [4], "y": [24], "label": "peak"}
    elif kind == "errorbar":
        base = {"type": "errorbar", "name": "Estimate", "x": _XS, "y": _YS, "lower": [v - 2 for v in _YS], "upper": [v + 2 for v in _YS]}
    elif kind == "heatmap":
        base = {"type": "heatmap", "name": "Matrix", "matrix": _MATRIX, "rowLabels": ["A", "B", "C", "D"], "colLabels": ["A", "B", "C", "D"]}
    elif kind in ("pie", "donut", "funnel", "funnelarea", "venn"):
        base = {"type": kind, "name": kind.title(), "labels": ["A", "B", "C", "D"], "values": [38, 26, 21, 15]}
    elif kind in ("treemap", "sunburst", "icicle"):
        base = {"type": kind, "name": kind.title(), "labels": _HIER_LABELS, "parents": _HIER_PARENTS, "values": _HIER_VALUES}
    elif kind == "sankey":
        base = {"type": "sankey", "name": "Flows", "labels": ["Source", "A", "B", "Sink"], "sources": [0, 0, 1, 2], "targets": [1, 2, 3, 3], "weights": [10, 6, 8, 4]}
    elif kind in ("chord", "network"):
        base = {"type": kind, "name": kind.title(), "labels": ["A", "B", "C", "D"], "sources": [0, 1, 2], "targets": [1, 2, 3], "weights": [4, 6, 3]}
    elif kind == "candlestick":
        base = {"type": "candlestick", "name": "Price", "x": _LABELS[:4], "matrix": _CANDLES}
    elif kind == "regression":
        base = {"type": "regression", "name": "Fit", "x": _XS, "y": _YS}
    elif kind in ("histogram2d", "hexbin"):
        base = {"type": kind, "name": kind.title(), "x": _XS * 4, "y": [v + i for i, v in enumerate(_YS * 4)]}
    elif kind in ("contour", "image", "isosurface", "volume", "splom", "parcoords", "ternary", "mesh3d", "parcats"):
        base = {"type": kind, "name": kind.title(), "matrix": _FIELD, "labels": ["A", "B", "C"]}
        if kind == "parcats":
            base["matrix"] = [[0, 1, 0, 1], [1, 1, 0, 0], [0, 0, 1, 1]]
    elif kind == "gantt":
        base = {"type": "gantt", "name": "Schedule", "y": [4, 6, 5, 3], "lower": [0, 2, 5, 9], "labels": ["Plan", "Build", "Test", "Ship"]}
    elif kind == "choropleth":
        base = {"type": "choropleth", "name": "By region", "labels": ["USA", "CHN", "DEU", "JPN"], "values": [30, 24, 18, 16]}
    elif kind == "scattergeo":
        base = {"type": "scattergeo", "name": "Cities", "x": [-74, -0.1, 139.7, 2.3], "y": [40.7, 51.5, 35.7, 48.8], "labels": ["NY", "London", "Tokyo", "Paris"]}
    elif kind == "quiver":
        base = {"type": "quiver", "name": "Field", "x": _XS, "y": _YS, "lower": [1, -1, 1, -1, 1, -1, 1, -1], "upper": [2, 1, -1, 2, -2, 1, -1, 2]}
    elif kind == "barpolar":
        base = {"type": "barpolar", "name": "Rose", "labels": ["N", "E", "S", "W", "NE", "SE"], "values": [4, 3, 2, 5, 2, 3]}
    elif kind == "kpi":
        base = {"type": "kpi", "name": "KPI", "y": [42.5], "label": "Metric"}
    elif kind == "contour":
        base = {"type": "contour", "name": "Contour", "matrix": _FIELD}
    else:
        base = {"type": "line", "name": "Series", "x": _LABELS, "y": _YS}
    base.update(overrides)
    return base


def _recipes() -> list[tuple[str, str, str, list[dict[str, Any]]]]:
    """(id, title, group, marks) for all 135 Plotly chart types."""
    R: list[tuple[str, str, str, list[dict[str, Any]]]] = []
    G = "Bar charts and their relatives"
    R += [
        ("bar", "Bar chart", G, [_fixture("bar")]),
        ("stacked-bar", "Stacked bar chart", G, [_fixture("bar", name="A", y=[12, 18, 15, 20], stack="s"), _fixture("bar", name="B", y=[8, 10, 12, 9], stack="s")]),
        ("lollipop", "Lollipop chart", G, [_fixture("stem")]),
        ("dot-plot", "Dot plot", G, [_fixture("scatter")]),
        ("dumbbell", "Dumbbell chart", G, [_fixture("scatter", name="Start", x=_LABELS, y=[10, 12, 9, 14, 11, 16, 13, 18]), _fixture("scatter", name="End", x=_LABELS, y=[14, 17, 13, 19, 16, 22, 18, 25])]),
        ("pareto", "Pareto chart", G, [_fixture("bar", y=[40, 28, 18, 9, 5]), _fixture("line", name="Cumulative %", x=_LABELS[:5], y=[40, 68, 86, 95, 100])]),
        ("waterfall", "Waterfall chart", G, [_fixture("waterfall", x=["Start", "Revenue", "Costs", "Tax", "Net"], y=[100, 42, -24, -9, 109])]),
        ("likert-scale", "Likert scale chart", G, [_fixture("bar", name="Disagree", y=[-3, -2, -4, -1]), _fixture("bar", name="Agree", y=[4, 3, 2, 5])]),
        ("radar", "Radar chart", G, [_fixture("line", x=["Momentum", "Value", "Quality", "Low vol", "Growth"], y=[0.78, 0.52, 0.66, 0.44, 0.83])]),
        ("3d-bar", "3D bar chart", G, [_fixture("bar", x=["A", "B", "C"], y=[12, 18, 15], z=[4, 6, 5])]),
        ("word-cloud", "Word cloud", G, [_fixture("label", x=[1, 2, 3], y=[2, 3, 2], label="markets inflation growth")]),
    ]
    G = "Parts of a whole"
    R += [
        ("pie", "Pie chart", G, [_fixture("pie")]),
        ("treemap", "Treemap", G, [_fixture("treemap")]),
        ("sunburst", "Sunburst chart", G, [_fixture("sunburst")]),
        ("icicle", "Icicle chart", G, [_fixture("icicle")]),
        ("flame-graph", "Flame graph", G, [_fixture("icicle", labels=["root", "main", "io", "parse"], parents=["", "root", "root", "main"], values=[100, 60, 25, 35])]),
        ("marimekko", "Marimekko chart", G, [_fixture("bar", name="A", y=[20, 35, 25], stack="s"), _fixture("bar", name="B", y=[30, 25, 20], stack="s")]),
        ("waffle", "Waffle chart", G, [_fixture("heatmap", matrix=[[1] * 10 for _ in range(10)], rowLabels=[str(i) for i in range(10)], colLabels=[str(i) for i in range(10)])]),
        ("funnel-area", "Funnel area chart", G, [_fixture("funnelarea")]),
        ("dendrogram", "Dendrogram", G, [_fixture("line", x=[0, 1, 1, 2, 3, 3], y=[0, 1, 0, 2, 3, 0])]),
        ("packed-bubble", "Packed bubble chart", G, [_fixture("scatter", x=[1, 2, 3, 1.5, 2.5], y=[1, 1, 1, 2, 2], sizes=[40, 70, 30, 50, 60])]),
        ("parliament", "Parliament chart", G, [_fixture("scatter", x=[-3, -2, -1, 0, 1, 2, 3], y=[0, 1, 1, 1, 1, 1, 0])]),
        ("upset", "UpSet plot", G, [_fixture("bar", x=["A", "AB", "B", "C", "AC"], y=[20, 12, 8, 15, 6]), _fixture("heatmap", matrix=[[1, 1, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1]])]),
        ("venn", "Venn diagram", G, [_fixture("venn")]),
    ]
    G = "Distributions"
    R += [
        ("histogram", "Histogram", G, [_fixture("histogram")]),
        ("density-plot", "Density plot", G, [_fixture("density")]),
        ("strip-chart", "Strip chart", G, [_fixture("scatter", x=[1, 1, 1, 2, 2, 2, 3, 3], y=[-1, 0, 1, 0, 2, 3, -2, 1])]),
        ("box-plot", "Box plot", G, [_fixture("box")]),
        ("violin-plot", "Violin plot", G, [_fixture("violin")]),
        ("beeswarm", "Beeswarm plot", G, [_fixture("scatter", x=[1, 1.1, 1.2, 2, 2.1, 2.2], y=[0, 1, 2, 0.5, 1.5, 2.5])]),
        ("ridgeline", "Ridgeline plot", G, [_fixture("ridge", y=[1, 2, 1, 3, 2, 1])]),
        ("ecdf", "ECDF plot", G, [_fixture("ecdf")]),
        ("population-pyramid", "Population pyramid", G, [_fixture("bar", name="Male", y=[-4, -6, -5, -3]), _fixture("bar", name="Female", y=[4, 6, 5, 3])]),
        ("2d-histogram", "2D histogram and density contour", G, [_fixture("histogram2d")]),
        ("hexbin", "Hexbin plot", G, [_fixture("hexbin")]),
        ("error-bars", "Error bars", G, [_fixture("errorbar")]),
        ("confidence-band", "Confidence band", G, [_fixture("line", y=_YS), _fixture("band", lower=[v - 3 for v in _YS[:4]], upper=[v + 3 for v in _YS[:4]])]),
        ("qq-plot", "Q-Q plot", G, [_fixture("scatter", x=[-2, -1, 0, 1, 2], y=[-1.8, -0.9, 0.1, 1.2, 2.1]), _fixture("line", name="Reference", x=[-2, 2], y=[-2, 2])]),
        ("lorenz-curve", "Lorenz curve", G, [_fixture("line", x=[0, 0.2, 0.4, 0.6, 0.8, 1], y=[0, 0.05, 0.15, 0.32, 0.56, 1])]),
    ]
    G = "Line charts and other charts over time"
    R += [
        ("line", "Line chart", G, [_fixture("line")]),
        ("shaded-time-periods", "Shaded time periods", G, [_fixture("line")]),
        ("area", "Area chart", G, [_fixture("area")]),
        ("dual-axis", "Dual-axis chart", G, [_fixture("bar", name="Precip", y=[2, 4, 3, 6]), _fixture("line", name="Temp", y=[12, 14, 16, 15])]),
        ("fan-chart", "Fan chart", G, [_fixture("line"), _fixture("band", lower=[8, 10, 8, 12], upper=[16, 26, 28, 32])]),
        ("step-chart", "Step chart", G, [_fixture("line", y=[1, 1, 2, 2, 3, 3, 4, 4])]),
        ("slope-chart", "Slope chart", G, [_fixture("line", x=["Start", "End"], y=[10, 22]), _fixture("line", x=["Start", "End"], y=[18, 14])]),
        ("bump-chart", "Bump chart", G, [_fixture("line", x=_LABELS, y=[1, 2, 1, 3, 2, 1, 2, 1]), _fixture("line", x=_LABELS, y=[2, 1, 3, 1, 3, 2, 1, 2])]),
        ("streamgraph", "Streamgraph", G, [_fixture("streamgraph")]),
        ("small-multiples", "Small multiples", G, [_fixture("line"), _fixture("area")]),
        ("sparkline", "Sparkline", G, [_fixture("line", y=[10, 12, 11, 14, 13, 16, 15, 18])]),
        ("calendar-heatmap", "Calendar heatmap", G, [_fixture("heatmap", matrix=[[0.2, 0.4, 0.1, 0.6], [0.5, 0.3, 0.8, 0.2], [0.1, 0.7, 0.4, 0.5]])]),
        ("cohort-retention-heatmap", "Cohort retention heatmap", G, [_fixture("heatmap", matrix=[[100, 80, 65, 50], [100, 75, 60, 0], [100, 82, 0, 0], [100, 0, 0, 0]])]),
        ("latency-heatmap", "Latency heatmap", G, [_fixture("heatmap", matrix=[[5, 12, 30, 80], [4, 10, 25, 70], [3, 8, 18, 60]])]),
        ("gantt", "Gantt chart", G, [_fixture("gantt")]),
        ("burn-down", "Burn-down chart", G, [_fixture("line", x=["W1", "W2", "W3", "W4"], y=[100, 75, 45, 10]), _fixture("line", name="Ideal", x=["W1", "W2", "W3", "W4"], y=[100, 70, 40, 10])]),
        ("cumulative-flow", "Cumulative flow diagram", G, [_fixture("area", name="Done", y=[10, 15, 22, 30]), _fixture("area", name="Doing", y=[5, 8, 10, 9])]),
    ]
    G = "Relationships between numbers"
    R += [
        ("scatter", "Scatter plot", G, [_fixture("scatter")]),
        ("regression", "Regression plot", G, [_fixture("regression")]),
        ("bubble", "Bubble chart", G, [_fixture("scatter", sizes=[30, 50, 70, 40, 90, 60, 80, 45])]),
        ("scatter-plot-matrix", "Scatter plot matrix", G, [_fixture("splom")]),
        ("parallel-coordinates", "Parallel coordinates plot", G, [_fixture("parcoords")]),
        ("marginal", "Marginal plot", G, [_fixture("scatter")]),
        ("heatmap", "Heatmap", G, [_fixture("heatmap")]),
        ("correlation-matrix", "Correlation matrix plot", G, [_fixture("heatmap", matrix=_MATRIX)]),
        ("3d-scatter", "3D scatter plot", G, [_fixture("scatter3d")]),
        ("image-plot", "Image plot (imshow)", G, [_fixture("image")]),
        ("3d-surface", "3D surface plot", G, [_fixture("surface")]),
        ("isosurface", "Isosurface and volume plot", G, [_fixture("isosurface")]),
    ]
    G = "Maps and directions"
    R += [
        ("choropleth-map", "Choropleth map", G, [_fixture("choropleth")]),
        ("bubble-map", "Bubble map", G, [_fixture("scattergeo")]),
        ("scatter-map", "Scatter map", G, [_fixture("scattergeo")]),
        ("density-map", "Density map", G, [_fixture("densitymap", labels=["NY", "London", "Tokyo", "Paris"])]),
        ("contour", "Contour plot", G, [_fixture("contour")]),
        ("vector-field", "Vector field plot", G, [_fixture("quiver")]),
        ("polar", "Polar chart", G, [_fixture("barpolar")]),
    ]
    G = "Flows, stages and networks"
    R += [
        ("sankey", "Sankey diagram", G, [_fixture("sankey")]),
        ("parallel-categories", "Parallel categories diagram", G, [_fixture("parcats")]),
        ("chord", "Chord diagram", G, [_fixture("chord")]),
        ("funnel", "Funnel chart", G, [_fixture("funnel")]),
        ("network-graph", "Network graph", G, [_fixture("network")]),
    ]
    G = "Single numbers"
    R += [
        ("kpi-card", "KPI card", G, [_fixture("kpi")]),
        ("gauge", "Gauge chart", G, [_fixture("kpi", name="Gauge", y=[72], label="Confidence")]),
        ("bullet", "Bullet chart", G, [_fixture("bar", y=[72]), _fixture("rule", y=[90], label="target")]),
    ]
    G = "Energy, oil and gas charts"
    R += [
        ("decline-curve", "Decline curve", G, [_fixture("line", x=[1, 2, 3, 4, 5, 6], y=[100, 80, 65, 52, 42, 34])]),
        ("type-curve", "Type curve", G, [_fixture("line", x=[1, 2, 3, 4, 5], y=[10, 20, 28, 34, 38])]),
        ("duck-curve", "Duck curve", G, [_fixture("line", x=[0, 4, 8, 12, 16, 20], y=[30, 35, 28, 12, 38, 42])]),
        ("load-duration", "Load duration curve", G, [_fixture("line", x=[0, 20, 40, 60, 80, 100], y=[100, 85, 70, 55, 40, 25])]),
        ("well-log", "Well log plot", G, [_fixture("line", x=_YS, y=list(range(len(_YS))))]),
        ("striplog", "Striplog", G, [_fixture("heatmap", matrix=[[1, 2, 3], [2, 3, 1], [3, 1, 2]])]),
        ("neutron-density", "Neutron-density crossplot", G, [_fixture("scatter")]),
        ("ragone", "Ragone plot", G, [_fixture("scatter")]),
    ]
    G = "Finance charts"
    R += [
        ("candlestick", "Candlestick chart", G, [_fixture("candlestick")]),
        ("ohlc", "OHLC chart", G, [_fixture("candlestick", name="OHLC")]),
        ("depth-chart", "Depth chart", G, [_fixture("area", y=[10, 8, 6, 4, 2]), _fixture("area", name="Bids", y=[2, 4, 6, 8, 10])]),
        ("yield-curve", "Yield curve", G, [_fixture("line", x=["3M", "1Y", "2Y", "5Y", "10Y"], y=[4.2, 4.0, 3.8, 3.9, 4.1])]),
        ("futures-curve", "Futures curve", G, [_fixture("line", x=["M1", "M2", "M3", "M4", "M6"], y=[100, 101, 102.5, 103, 105])]),
        ("volatility-surface", "Volatility surface", G, [_fixture("surface")]),
        ("efficient-frontier", "Efficient frontier", G, [_fixture("scatter"), _fixture("line", x=[0.1, 0.4, 0.7], y=[0.05, 0.09, 0.15])]),
        ("drawdown", "Drawdown chart", G, [_fixture("area", y=[0, -2, -5, -3, -8, -6, -1, 0])]),
        ("periodic-table-returns", "Periodic table of investment returns", G, [_fixture("heatmap", matrix=[[10, -4, 8, 2], [6, 3, -2, 9], [-5, 12, 4, 1]])]),
        ("tornado", "Tornado chart", G, [_fixture("bar", name="Low", y=[-4, -6, -3, -2]), _fixture("bar", name="High", y=[4, 6, 3, 2])]),
        ("loss-development-triangle", "Loss development triangle", G, [_fixture("heatmap", matrix=[[100, 120, 135, 150], [98, 118, 130, 0], [105, 125, 0, 0], [110, 0, 0, 0]])]),
    ]
    G = "Pharma, clinical and lab charts"
    R += [
        ("forest-plot", "Forest plot", G, [_fixture("errorbar")]),
        ("kaplan-meier", "Kaplan-Meier curve", G, [_fixture("line", x=[0, 2, 4, 6, 8, 10], y=[100, 90, 78, 72, 65, 60])]),
        ("swimmer-plot", "Swimmer plot", G, [_fixture("gantt")]),
        ("tumor-waterfall", "Tumor waterfall plot", G, [_fixture("waterfall", y=[25, 18, 10, -5, -12, -20, -30])]),
        ("dose-response", "Dose-response curve", G, [_fixture("line", x=[0.1, 1, 10, 100], y=[5, 20, 55, 80])]),
        ("pk-curve", "Concentration-time curve", G, [_fixture("line", x=[0, 1, 2, 4, 8, 12, 24], y=[0, 40, 55, 35, 18, 9, 4])]),
        ("volcano-plot", "Volcano plot", G, [_fixture("scatter")]),
        ("manhattan-plot", "Manhattan plot", G, [_fixture("scatter", x=_XS * 4, y=[1, 3, 2, 8, 4, 2, 6, 3] * 4)]),
        ("roc-curve", "Receiver operating characteristic (ROC) curve", G, [_fixture("line", x=[0, 0.1, 0.3, 0.6, 1], y=[0, 0.5, 0.75, 0.9, 1])]),
        ("growth-chart", "Growth chart", G, [_fixture("line", x=[1, 2, 3, 4, 5], y=[50, 54, 58, 63, 68])]),
        ("audiogram", "Audiogram", G, [_fixture("line", x=[250, 500, 1000, 2000, 4000], y=[10, 15, 20, 35, 55])]),
        ("bland-altman", "Bland-Altman plot", G, [_fixture("scatter"), _fixture("rule", y=[2], label="bias")]),
        ("levey-jennings", "Levey-Jennings chart", G, [_fixture("line", y=[10, 11, 9, 12, 10, 13, 11, 10]), _fixture("rule", y=[12.5], label="+2SD")]),
        ("chromatogram", "Chromatogram", G, [_fixture("line", x=[0, 1, 2, 3, 4, 5], y=[1, 2, 8, 3, 2, 1])]),
        ("mass-spectrum", "Mass spectrum", G, [_fixture("stem", x=[50, 60, 70, 80, 90, 100], y=[10, 25, 100, 45, 20, 15])]),
    ]
    G = "Science and engineering charts"
    R += [
        ("control-chart", "Control chart", G, [_fixture("line", y=[10, 11, 9, 12, 10, 13, 11, 10]), _fixture("rule", y=[13], label="UCL")]),
        ("bode-plot", "Bode plot", G, [_fixture("line", x=[0.1, 1, 10, 100], y=[0, -20, -40, -60]), _fixture("line", name="Phase", x=[0.1, 1, 10, 100], y=[-10, -45, -80, -90])]),
        ("nyquist-plot", "Nyquist plot", G, [_fixture("line", x=[1, 0.5, 0, -0.5, -1], y=[0, 0.5, 1, 0.5, 0])]),
        ("spectrogram", "Spectrogram", G, [_fixture("heatmap", matrix=[[2, 4, 8, 4], [1, 3, 6, 3], [0.5, 2, 4, 2]])]),
        ("smith-chart", "Smith chart", G, [_fixture("line", x=[0.2, 0.5, 0.8, 0.5, 0.2], y=[0.1, 0.3, 0.1, -0.3, -0.1])]),
        ("carpet-plot", "Carpet plot", G, [_fixture("carpet", y=_YS)]),
        ("psychrometric", "Psychrometric chart", G, [_fixture("line", x=[10, 20, 30, 40], y=[5, 10, 18, 28])]),
        ("moody-diagram", "Moody diagram", G, [_fixture("line", x=[1000, 10000, 100000], y=[0.05, 0.03, 0.02])]),
        ("stress-strain", "Stress-strain curve", G, [_fixture("line", x=[0, 0.01, 0.02, 0.04, 0.08], y=[0, 100, 150, 170, 190])]),
        ("s-n-curve", "S-N curve", G, [_fixture("scatter", x=[1000, 10000, 100000, 1000000], y=[300, 250, 200, 170])]),
        ("ashby-chart", "Ashby chart", G, [_fixture("scatter")]),
        ("phase-diagram", "Phase diagram", G, [_fixture("line", x=[0, 0.3, 0.5, 0.7, 1], y=[0, 0, 1, 1, 0])]),
        ("arrhenius-plot", "Arrhenius plot", G, [_fixture("regression")]),
        ("piper-diagram", "Piper diagram", G, [_fixture("ternary")]),
        ("ternary-plot", "Ternary plot", G, [_fixture("ternary", matrix=[[0.6, 0.3, 0.1], [0.2, 0.5, 0.3], [0.3, 0.2, 0.5]])]),
        ("wind-rose", "Wind rose", G, [_fixture("barpolar")]),
        ("skew-t", "Skew-T log-P diagram", G, [_fixture("line", x=[0, 2, 4, 6], y=[1000, 850, 700, 500])]),
        ("hertzsprung-russell", "Hertzsprung-Russell diagram", G, [_fixture("scatter", x=[3000, 5000, 6000, 8000, 10000], y=[10000, 100, 1, 0.1, 0.01])]),
    ]
    return R


RECIPES: list[tuple[str, str, str, list[dict[str, Any]]]] = _recipes()
assert len(RECIPES) == 135, f"expected 135 Plotly recipes, found {len(RECIPES)}"
assert len({recipe[0] for recipe in RECIPES}) == 135, "duplicate Plotly recipe id"
for _group, _count in GROUPS.items():
    assert sum(1 for r in RECIPES if r[2] == _group) == _count, _group


def recipe_index() -> dict[str, tuple[str, str, str, list[dict[str, Any]]]]:
    return {recipe[0]: recipe for recipe in RECIPES}


RECIPE_BY_ID = recipe_index()


def recipe_description(recipe_id: str, title: str, group: str) -> str:
    return (
        f"{title} — a Plotly-style chart ({group}) drawn by the Python chart engine "
        "through the scene contract; synthetic preview fixture."
    )


def recipe_spec(recipe_id: str) -> dict[str, Any]:
    """A validated ChartSpec payload for one catalogue recipe."""
    key = str(recipe_id or "").strip().lower()
    entry = RECIPE_BY_ID.get(key)
    if entry is None:
        raise KeyError(f"unknown Plotly chart preset {recipe_id!r}")
    _rid, title, group, marks = entry
    return {
        "kind": "scene",
        "title": title,
        "subtitle": group,
        "source": "Plotly chart catalogue · synthetic preview fixture",
        "theme": "eclipse-dark",
        "width": 960,
        "height": 440,
        "legend": True,
        "panels": [{
            "title": title,
            "marks": [dict(mark) for mark in marks],
        }],
    }


def catalog_entries() -> list[dict[str, Any]]:
    return [
        {
            "id": rid,
            "title": title,
            "group": group,
            "description": recipe_description(rid, title, group),
            "marks": [str(mark.get("type") or "line") for mark in marks],
            "preset": True,
        }
        for rid, title, group, marks in RECIPES
    ]


def catalog_payload() -> dict[str, Any]:
    return {
        "recipes": catalog_entries(),
        "groups": [{"name": name, "count": count} for name, count in GROUPS.items()],
        "count": len(RECIPES),
    }


__all__ = [
    "GROUPS",
    "RECIPES",
    "RECIPE_BY_ID",
    "catalog_entries",
    "catalog_payload",
    "recipe_spec",
]
