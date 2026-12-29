"""The chart FIGURE — a real, vector, interactive chart.

A PNG is a picture: it cannot be zoomed, panned, or read with a pointer. This
module turns the same chart SPEC into a **Plotly figure** — vector SVG, with
zoom, pan, hover and a legend — so the browser renders a real chart instead of
an image of one.

The figure is authored in PYTHON (the same spec, the same data, the same
palette), and it is serialised to JSON: the browser draws it with plotly.js.
There is no background: the figure is transparent, so it sits on the app's
frosted surface without hiding the frost.
"""

from __future__ import annotations

import json
import math
from typing import Any, Optional

from .regression import linear_fit
from .scene import ChartMark, ChartPanel, mark_problem, surface_grid
from .spec import ChartSpec
from .theme import ChartTheme

#: The palette the app's charts use, in the theme's language.
INK = "#e5e7eb"
MUTED = "#a3a3a3"
GRID = "rgba(163,163,163,0.16)"


def _rgba(hex_color: str, alpha: float) -> str:
    """`#rrggbb` + alpha → `rgba(...)` (Plotly's fill colour)."""
    clean = hex_color.strip().lstrip("#")
    if len(clean) == 3:
        clean = "".join(c * 2 for c in clean)
    if len(clean) != 6:
        return hex_color
    r = int(clean[0:2], 16)
    g = int(clean[2:4], 16)
    b = int(clean[4:6], 16)
    return f"rgba({r},{g},{b},{max(0.0, min(1.0, alpha))})"


def _dash(style: Optional[str]) -> Optional[str]:
    return {"solid": "solid", "dashed": "dash", "dotted": "dot"}.get(style or "solid", "solid")


def _heat_scale(theme: ChartTheme) -> str:
    """Use authentic Plotly scientific RdBu colorscale for heatmaps/contours."""
    return "RdBu"


def _heatmap_positions(labels: Optional[list[Any]], count: int) -> list[Any]:
    """Coordinates matching the heatmap trace's own axis type.

    Numeric axes (scene heatmaps coerce numeric labels to floats) use the
    numbers; category axes (string labels) use the integer positions. Using the
    category NAME in an annotation is parsed as a number by Plotly and blows up
    the y range, so indices are required there.
    """
    if not labels:
        return list(range(count))
    values = list(labels)
    if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in values):
        return values
    return list(range(len(values)))


def _heatmap_cell_annotations(
    matrix: Optional[list[list[Any]]],
    x_values: Optional[list[Any]] = None,
    y_values: Optional[list[Any]] = None,
) -> list[dict[str, Any]]:
    """Cell labels for a readable heatmap: value text + contrast-aware ink.

    Plotly's heatmap textfont colour is a single colour, so per-cell contrast
    is expressed with layout annotations (which accept a colour each). Dense
    matrices (more than 240 cells) stay unlabelled so the cells remain
    readable; normal business heatmaps (months × years, correlation grids) get
    their values printed. RdBu's midpoint is pale, so near-zero cells take dark
    ink and strong cells take light ink.
    """
    rows = matrix or []
    if not rows:
        return []
    cols = len(rows[0]) if isinstance(rows[0], (list, tuple)) else 0
    if cols == 0 or any(not isinstance(row, (list, tuple)) or len(row) != cols for row in rows):
        return []
    if len(rows) * cols > 240:
        return []
    numeric = [
        float(v)
        for row in rows for v in row
        if isinstance(v, (int, float, bool)) and math.isfinite(float(v))
    ]
    if not numeric:
        return []
    max_abs = max((abs(v) for v in numeric), default=0.0)
    if max_abs == 0:
        fmt = "{:.1f}"
    elif max_abs >= 100:
        fmt = "{:,.0f}"
    elif max_abs >= 1:
        fmt = "{:.1f}"
    elif max_abs >= 0.01:
        fmt = "{:.2f}"
    else:
        fmt = "{:.3g}"

    xs = _heatmap_positions(x_values, cols)
    ys = _heatmap_positions(y_values, len(rows))
    size = 10 if cols <= 16 else (8 if cols <= 24 else 6)
    annotations: list[dict[str, Any]] = []
    for row_index, row in enumerate(rows):
        for col_index, value in enumerate(row):
            if not isinstance(value, (int, float, bool)) or not math.isfinite(float(value)):
                continue
            number = float(value)
            intensity = abs(number) / max_abs if max_abs else 0.0
            annotations.append({
                "x": xs[col_index] if col_index < len(xs) else col_index,
                "y": ys[row_index] if row_index < len(ys) else row_index,
                "xref": "x",
                "yref": "y",
                "text": fmt.format(number),
                "showarrow": False,
                "align": "center",
                "valign": "middle",
                "font": {
                    "size": size,
                    "family": "ui-monospace, SFMono-Regular, Menlo, monospace",
                    "color": "#f8fafc" if intensity >= 0.45 else "#0f172a",
                },
            })
    return annotations


def _maybe_numeric_axis(labels: Optional[list[Any]]) -> Optional[list[Any]]:
    """Coerce all-numeric string labels (e.g. '0.0018') to floats so heatmap/scatter overlays share one continuous axis."""
    if not labels:
        return None
    nums: list[float] = []
    for item in labels:
        try:
            nums.append(float(item))
        except (TypeError, ValueError):
            return labels
    return nums


def _x_values(mark: ChartMark, count: int) -> list[Any]:
    if mark.x:
        return [v if v is not None else None for v in mark.x]
    return list(range(count))


def _axis_layout(title: Optional[str] = None, **over: Any) -> dict[str, Any]:
    layout: dict[str, Any] = {
        "showgrid": True,
        "automargin": True,
        "gridcolor": GRID,
        "zerolinecolor": GRID,
        "linecolor": GRID,
        "tickfont": {"color": MUTED, "size": 11},
        "title": {"font": {"color": MUTED, "size": 11}},
        # Cap tick density so labels stay readable when charts are narrow or
        # when several panels/axes share one figure (multiple charts in chat).
        "nticks": 6,
        # A crosshair that follows the pointer across the plot: the reader can
        # line a value up with its date without moving the mouse between axes.
        "showspikes": True,
        "spikemode": "across",
        "spikethickness": 1,
        "spikedash": "dot",
        "spikecolor": "rgba(163,163,163,0.45)",
    }
    if title:
        layout["title"] = {"text": title, "font": {"color": MUTED, "size": 11}}
    for key, value in list(over.items()):
        if value is None:
            layout.pop(key, None)
        else:
            layout[key] = value
    return layout


def _base_layout(spec: ChartSpec, theme: ChartTheme) -> dict[str, Any]:
    """The layout: authentic plotly_dark colorway, transparent background, monospace ticks."""
    has_title = bool(spec.title or spec.subtitle)
    top_margin = 68 if (spec.title and spec.subtitle) else (56 if has_title else 24)
    return {
        "paper_bgcolor": "rgba(0,0,0,0)",
        "plot_bgcolor": "rgba(0,0,0,0)",
        "colorway": list(theme.palette),
        "font": {"color": INK, "family": "ui-monospace, SFMono-Regular, Menlo, monospace", "size": 12},
        "title": (
            {
                "text": spec.title,
                "font": {"color": INK, "size": 14},
                "x": 0,
                "xanchor": "left",
                "automargin": True,
            }
            if spec.title
            else None
        ),
        "margin": {"l": 62, "r": 32, "t": top_margin, "b": 68, "autoexpand": True},
        "showlegend": bool(spec.legend),
        "legend": {
            "orientation": "h",
            "x": 0,
            "xanchor": "left",
            "y": -0.18,
            "yanchor": "top",
            "bgcolor": "rgba(0,0,0,0)",
            "font": {"color": MUTED, "size": 11},
        },
        "hoverlabel": {
            "bgcolor": "rgba(18,18,20,0.92)",
            "bordercolor": "rgba(255,255,255,0.14)",
            "font": {"color": INK, "size": 12},
        },
        # Plotly derives a default modebar background from `paper_bgcolor` at
        # 50% opacity. With a transparent paper that becomes a translucent
        # black strip behind the hover toolbar on top of the chart — remove it
        # explicitly and keep the icons legible on the frosted surface.
        "modebar": {
            "bgcolor": "rgba(0,0,0,0)",
            "color": "rgba(229,231,235,0.55)",
            "activecolor": INK,
        },
        # A point cloud (a scatter, a regression, a bubble chart) is read
        # point-by-point: "x unified" would fuse every point at that x into one
        # label. A line/bar chart is read across a category, where the unified
        # label is exactly right. `build_figure` refines this per figure.
        "hovermode": "x unified",
        "hoverdistance": 20,
        "spikedistance": -1,
        "dragmode": "zoom",
        "xaxis": _axis_layout(spec.x_label),
        "yaxis": _axis_layout(spec.y_label),
    }


def _mark_traces(
    mark: ChartMark,
    theme: ChartTheme,
    index: int,
    panel: ChartPanel,
) -> list[dict[str, Any]]:
    """One mark → its Plotly traces."""
    color = mark.color or theme.series_color(index)
    name = mark.name or f"series {index + 1}"
    traces: list[dict[str, Any]] = []

    if mark.type in ("line", "area", "ridge", "stem"):
        ys = mark.the_values or []
        x = _x_values(mark, len(ys))
        if mark.type == "area":
            traces.append({
                "type": "scatter", "x": x, "y": ys, "name": name, "mode": "lines",
                "line": {"color": color, "width": mark.width or 2, "dash": _dash(mark.style)},
                "fill": "tozeroy", "fillcolor": _rgba(color, 0.22),
            })
        elif mark.type == "ridge":
            offset = float(mark.width or 0.0)
            traces.append({
                "type": "scatter", "x": x, "y": [offset + (v or 0.0) for v in ys], "name": name,
                "mode": "lines", "line": {"color": color, "width": 1},
                "fill": "tozeroy", "fillcolor": _rgba(color, 0.55),
            })
        elif mark.type == "stem":
            stem_x: list[Any] = []
            stem_y: list[Any] = []
            for xi, yi in zip(x, ys):
                stem_x.extend([xi, xi, None])
                stem_y.extend([0, yi, None])
            traces.append({
                "type": "scatter", "x": stem_x, "y": stem_y, "name": f"{name} stems",
                "mode": "lines", "line": {"color": color, "width": 1.2},
                "hoverinfo": "skip", "showlegend": False,
            })
            traces.append({
                "type": "scatter", "x": x, "y": ys, "name": name, "mode": "markers",
                "marker": {"color": color, "size": 6},
            })
        else:
            traces.append({
                "type": "scatter", "x": x, "y": ys, "name": name, "mode": "lines",
                "line": {"color": color, "width": mark.width or 2, "dash": _dash(mark.style)},
            })
        return traces

    if mark.type == "bar":
        ys = mark.the_values or []
        traces.append({
            "type": "bar", "x": _x_values(mark, len(ys)), "y": ys, "name": name,
            "marker": {"color": color},
            "opacity": mark.alpha if mark.alpha is not None else 1,
        })
        return traces

    if mark.type == "scatter":
        ys = mark.the_values or []
        sizes = [s for s in (mark.sizes or []) if s is not None]
        traces.append({
            "type": "scatter", "x": _x_values(mark, len(ys)), "y": ys, "name": name,
            "mode": "markers",
            "marker": {
                "color": color,
                "size": [s for s in (mark.sizes or [])] or 7,
                "sizemode": "area" if sizes else "diameter",
                "opacity": 0.85,
                "line": {"width": 0},
            },
        })
        return traces

    if mark.type == "regression":
        # The points as they were given, ONE least-squares line, and the
        # R-squared in the legend. A fit that cannot be computed is not drawn:
        # the points are, and the trace says why.
        ys = mark.the_values or []
        xs = _x_values(mark, len(ys))
        points = [
            (x, y)
            for x, y in zip(xs, ys)
            if isinstance(x, (int, float)) and not isinstance(x, bool)
            and isinstance(y, (int, float)) and not isinstance(y, bool)
        ]
        if len(points) < 2:
            traces.append({
                "type": "scatter", "x": [p[0] for p in points], "y": [p[1] for p in points],
                "name": f"{name} (not enough points to fit)", "mode": "markers",
                "marker": {"color": color, "size": 7, "opacity": 0.85},
            })
            return traces
        fit = linear_fit([p[0] for p in points], [p[1] for p in points])
        if fit is None:
            traces.append({
                "type": "scatter", "x": [p[0] for p in points], "y": [p[1] for p in points],
                "name": f"{name} (no line to fit)", "mode": "markers",
                "marker": {"color": color, "size": 7, "opacity": 0.85},
            })
            return traces
        traces.append({
            "type": "scatter", "x": [p[0] for p in points], "y": [p[1] for p in points],
            "name": name, "mode": "markers",
            "marker": {
                "color": color, "size": 7, "opacity": 0.85, "line": {"width": 0},
            },
        })
        traces.append({
            "type": "scatter",
            "x": [fit.x_min, fit.x_max],
            "y": [fit.at(fit.x_min), fit.at(fit.x_max)],
            "name": f"{name} fit (R2 = {fit.r_squared:.3f})",
            "mode": "lines",
            "line": {"color": color, "width": 2, "dash": "dash"},
            "hovertemplate": f"y = {fit.slope:.4g}x {fit.intercept:+.4g}<br>R2 = {fit.r_squared:.3f}<extra></extra>",
        })
        return traces

    if mark.type == "band":
        lower = mark.lower or []
        upper = mark.upper or []
        count = min(len(lower), len(upper))
        x = list(range(count))
        traces.append({
            "type": "scatter", "x": x, "y": lower[:count], "name": f"{name} lower",
            "mode": "lines", "line": {"width": 0}, "hoverinfo": "skip", "showlegend": False,
        })
        traces.append({
            "type": "scatter", "x": x, "y": upper[:count], "name": name, "mode": "lines",
            "line": {"width": 0},
            "fill": "tonexty", "fillcolor": _rgba(color, 0.2),
        })
        return traces

    if mark.type == "rule":
        # A rule is a LINE ACROSS THE PANEL, not a data trace. Plotly draws it
        # as a shape; `build_figure` collects it (a trace with `x=[None]` is
        # invisible, which is what this used to return).
        return traces

    if mark.type == "label":
        ys = mark.the_values or []
        traces.append({
            "type": "scatter", "x": _x_values(mark, len(ys)), "y": ys, "name": name,
            "mode": "text", "text": [mark.label or ""] * len(ys),
            "textfont": {"color": color, "size": 12},
        })
        return traces

    if mark.type == "box":
        traces.append({
            "type": "box", "y": mark.values or mark.the_values or [], "name": name,
            "marker": {"color": color}, "boxpoints": False,
            "line": {"color": color},
        })
        return traces

    if mark.type == "violin":
        traces.append({
            "type": "violin", "y": mark.values or mark.the_values or [], "name": name,
            "line": {"color": color}, "fillcolor": _rgba(color, 0.45),
            "box": {"visible": True}, "meanline": {"visible": True},
        })
        return traces

    if mark.type == "histogram":
        traces.append({
            "type": "histogram", "x": mark.values or mark.the_values or [], "name": name,
            "marker": {"color": color}, "opacity": 0.9,
        })
        return traces

    if mark.type == "errorbar":
        ys = mark.the_values or []
        lower = mark.lower or []
        upper = mark.upper or []
        count = min(len(ys), len(lower), len(upper))
        traces.append({
            "type": "scatter", "x": _x_values(mark, count), "y": ys[:count], "name": name,
            "mode": "markers", "marker": {"color": color, "size": 6},
            "error_y": {
                "type": "data", "symmetric": False,
                "arrayminus": [max(0.0, (ys[i] or 0.0) - (lower[i] or 0.0)) for i in range(count)],
                "array": [max(0.0, (upper[i] or 0.0) - (ys[i] or 0.0)) for i in range(count)],
            },
        })
        return traces

    if mark.type == "heatmap":
        traces.append({
            "type": "heatmap",
            "z": mark.matrix or [],
            "x": _maybe_numeric_axis(mark.col_labels),
            "y": _maybe_numeric_axis(mark.row_labels),
            "name": name,
            "colorscale": _heat_scale(theme),
            "opacity": mark.alpha if mark.alpha is not None else 0.9,
            "hoverongaps": False,
            "xgap": 2,
            "ygap": 2,
        })
        return traces

    if mark.type in ("pie", "donut"):
        traces.append({
            "type": "pie", "labels": mark.labels or [],
            "values": mark.values or mark.the_values or [],
            "name": name, "hole": 0.45 if mark.type == "donut" else 0,
            "textinfo": "label+percent", "showlegend": True,
        })
        return traces

    if mark.type == "candlestick":
        candles = mark.matrix or []
        traces.append({
            "type": "candlestick", "name": name,
            "x": mark.labels or list(range(len(candles))),
            "open": [c[0] for c in candles], "high": [c[1] for c in candles],
            "low": [c[2] for c in candles], "close": [c[3] for c in candles],
            "increasing": {"line": {"color": theme.up}},
            "decreasing": {"line": {"color": theme.down}},
        })
        return traces

    if mark.type == "waterfall":
        values = mark.the_values or []
        traces.append({
            "type": "waterfall", "x": _x_values(mark, len(values)), "y": values, "name": name,
            "increasing": {"marker": {"color": theme.up}},
            "decreasing": {"marker": {"color": theme.down}},
        })
        return traces

    if mark.type == "scatter3d":
        traces.append({
            "type": "scatter3d", "name": name, "scene": "scene",
            "x": mark.x or [], "y": mark.the_values or [], "z": mark.z or [],
            "mode": "markers",
            "marker": {
                "color": mark.z or [],
                "size": 5,
                "colorscale": "Viridis",
                "showscale": True,
                "colorbar": {"title": {"text": "z"}},
            },
        })
        return traces

    if mark.type == "surface":
        grid = surface_grid(mark)
        if grid is None:
            return traces
        xs, ys, rows = grid
        traces.append({
            "type": "surface", "name": name, "scene": "scene",
            "z": rows,
            "x": xs, "y": ys,
            "colorscale": "Viridis",
            "showscale": True,
        })
        return traces

    if mark.type == "treemap":
        values = mark.values or mark.the_values or []
        labels = mark.labels or []
        traces.append({
            "type": "treemap", "name": name,
            "labels": labels,
            "parents": mark.parents or [""] * len(labels),
            "values": values,
            "marker": {"colors": mark.colors or None},
        })
        return traces

    if mark.type == "sunburst":
        values = mark.values or mark.the_values or []
        labels = mark.labels or []
        traces.append({
            "type": "sunburst", "name": name,
            "labels": labels,
            "parents": mark.parents or [""] * len(labels),
            "values": values,
            "marker": {"colors": mark.colors or None},
        })
        return traces

    if mark.type == "funnel":
        values = mark.values or mark.the_values or []
        labels = mark.labels or [str(i + 1) for i in range(len(values))]
        traces.append({
            "type": "funnel", "name": name,
            "y": labels, "x": values,
            "marker": {"color": color},
        })
        return traces

    if mark.type == "sankey":
        traces.append({
            "type": "sankey", "name": name,
            "node": {"label": mark.labels or []},
            "link": {
                "source": mark.sources or [],
                "target": mark.targets or [],
                "value": mark.weights or [],
            },
        })
        return traces

    from .plotly_extended import extended_mark_traces

    extended = extended_mark_traces(mark, theme, index, color, name)
    if extended is not None:
        return extended
    return traces

    return traces


def _simple_traces(spec: ChartSpec, theme: ChartTheme) -> list[dict[str, Any]]:
    """The simple (kind-based) form → its traces."""
    kind = spec.kind
    traces: list[dict[str, Any]] = []

    if kind in ("line", "area", "stackedBar"):
        for index, series in enumerate(spec.series):
            color = series.color or theme.series_color(index)
            x = spec.categories or list(range(len(series.data)))
            if kind == "area":
                traces.append({
                    "type": "scatter", "x": x, "y": series.data, "name": series.name,
                    "mode": "lines", "line": {"color": color, "width": 2},
                    "fill": "tozeroy", "fillcolor": _rgba(color, 0.2),
                })
            elif kind == "stackedBar":
                traces.append({
                    "type": "bar", "x": x, "y": series.data, "name": series.name,
                    "marker": {"color": color},
                })
            else:
                traces.append({
                    "type": "scatter", "x": x, "y": series.data, "name": series.name,
                    "mode": "lines",
                    "line": {
                        "color": color, "width": 2,
                        "shape": "spline" if spec.smooth else "linear",
                    },
                })
            if series.band and series.band.lower and series.band.upper:
                count = min(len(series.band.lower), len(series.band.upper))
                traces.append({
                    "type": "scatter", "x": list(range(count)), "y": series.band.lower[:count],
                    "name": f"{series.name} lower", "mode": "lines", "line": {"width": 0},
                    "hoverinfo": "skip", "showlegend": False,
                })
                traces.append({
                    "type": "scatter", "x": list(range(count)), "y": series.band.upper[:count],
                    "name": f"{series.name} band", "mode": "lines", "line": {"width": 0},
                    "fill": "tonexty", "fillcolor": _rgba(color, 0.2), "showlegend": False,
                })
        return traces

    if kind == "bar":
        for index, series in enumerate(spec.series):
            color = series.color or theme.series_color(index)
            traces.append({
                "type": "bar", "x": spec.categories or list(range(len(series.data))),
                "y": series.data, "name": series.name, "marker": {"color": color},
            })
        return traces

    if kind in ("pie", "donut"):
        traces.append({
            "type": "pie", "labels": spec.labels or [], "values": spec.values or [],
            "name": spec.series[0].name if spec.series else "share",
            "hole": 0.45 if kind == "donut" else 0,
            "textinfo": "label+percent",
        })
        return traces

    if kind == "scatter":
        if spec.points:
            traces.append({
                "type": "scatter", "mode": "markers", "name": "points",
                "x": [point.x for point in spec.points],
                "y": [point.y for point in spec.points],
                "text": [point.label or "" for point in spec.points],
                "marker": {
                    "color": [point.color or theme.series_color(0) for point in spec.points],
                    "size": [point.size or 8 for point in spec.points],
                    "opacity": 0.85,
                },
            })
            return traces
        for index, series in enumerate(spec.series):
            color = series.color or theme.series_color(index)
            traces.append({
                "type": "scatter", "mode": "markers", "name": series.name,
                "x": [p[0] for p in series.data if isinstance(p, (list, tuple)) and len(p) >= 2],
                "y": [p[1] for p in series.data if isinstance(p, (list, tuple)) and len(p) >= 2],
                "marker": {"color": color, "size": 8, "opacity": 0.85},
            })
        return traces

    if kind == "histogram":
        series = spec.series[0] if spec.series else None
        traces.append({
            "type": "histogram", "x": series.data if series else [], "name": series.name if series else "values",
            "marker": {"color": theme.series_color(0)}, "opacity": 0.9,
        })
        return traces

    if kind == "heatmap":
        traces.append({
            "type": "heatmap", "z": spec.matrix or [],
            "x": spec.col_labels or None, "y": spec.row_labels or None,
            "colorscale": _heat_scale(theme), "hoverongaps": False,
            "xgap": 2, "ygap": 2,
        })
        return traces

    if kind == "candlestick":
        traces.append({
            "type": "candlestick", "name": "price",
            "x": spec.categories or list(range(len(spec.candles))),
            "open": [c.open for c in spec.candles],
            "high": [c.high for c in spec.candles],
            "low": [c.low for c in spec.candles],
            "close": [c.close for c in spec.candles],
            "increasing": {"line": {"color": theme.up}},
            "decreasing": {"line": {"color": theme.down}},
        })
        return traces

    if kind == "waterfall":
        series = spec.series[0] if spec.series else None
        traces.append({
            "type": "waterfall", "x": spec.categories or [], "y": series.data if series else [],
            "name": series.name if series else "change",
            "increasing": {"marker": {"color": theme.up}},
            "decreasing": {"marker": {"color": theme.down}},
        })
        return traces

    if kind == "radar":
        series = spec.series[0] if spec.series else None
        values = spec.values or (series.data if series else [])
        theta = spec.labels or (spec.categories if spec.categories else [str(i + 1) for i in range(len(values))])
        if values and len(theta) == len(values):
            values = list(values) + [values[0]]
            theta = list(theta) + [theta[0]]
        traces.append({
            "type": "scatterpolar", "r": values, "theta": theta,
            "name": series.name if series else "profile", "fill": "toself",
            "line": {"color": theme.series_color(0)}, "fillcolor": _rgba(theme.series_color(0), 0.25),
        })
        return traces

    if kind == "gauge":
        traces.append({
            "type": "indicator", "mode": "gauge+number", "value": spec.value or 0,
            "gauge": {
                "axis": {"range": [0, spec.gauge_max or 100]},
                "bar": {"color": theme.series_color(0)},
                "bgcolor": "rgba(255,255,255,0.06)",
            },
        })
        return traces

    if kind == "treemap":
        traces.append({
            "type": "treemap", "labels": [t.name for t in spec.tiles],
            "parents": ["" for _ in spec.tiles], "values": [t.value for t in spec.tiles],
            "marker": {"colors": [t.color for t in spec.tiles]},
            "textinfo": "label+value+percent parent",
        })
        return traces

    return traces


def _right_axes(panels: list[ChartPanel]) -> dict[int, str]:
    """Panel index (0-based) → the Plotly layout key of its right-hand axis.

    A mark may set `yAxis: "right"` (a dual-axis chart). Plotly needs a NEW axis
    that overlays the panel's own: the left axis keeps the panel's slot and the
    right one takes the next free number, so the two scales never share ticks.
    """
    out: dict[int, str] = {}
    next_number = len(panels) + 1
    for index, panel in enumerate(panels):
        if not any(getattr(mark, "y_axis", "left") == "right" for mark in panel.marks):
            continue
        if next_number < 2:
            next_number = 2
        out[index] = f"yaxis{next_number}"
        next_number += 1
    return out


def _panel_domains(count: int, gap: float = 0.14) -> list[tuple[float, float]]:
    """Split [0, 1] top-to-bottom into `count` non-overlapping vertical slices."""
    if count <= 1:
        return [(0.0, 1.0)]
    effective_gap = min(gap, 0.45 / (count - 1))
    panel_height = (1.0 - effective_gap * (count - 1)) / count
    domains: list[tuple[float, float]] = []
    for idx in range(count):
        top = 1.0 - idx * (panel_height + effective_gap)
        bottom = max(0.0, top - panel_height)
        domains.append((round(bottom, 4), round(top, 4)))
    return domains


def _scene_layout(
    spec: ChartSpec,
    theme: ChartTheme,
    panels: list[ChartPanel],
    right_axes: dict[int, str] | None = None,
) -> dict[str, Any]:
    """A scene's layout: one non-overlapping row per panel, each with its own axes."""
    layout = _base_layout(spec, theme)
    layout.pop("xaxis", None)
    layout.pop("yaxis", None)
    has_title = bool(spec.title or spec.subtitle)
    has_panel_titles = any(bool(p.title) for p in panels)
    top_margin = 68 if (spec.title and spec.subtitle) else (58 if has_title else 24)
    if has_panel_titles:
        top_margin += 14
    layout["margin"] = {"l": 64, "r": 32, "t": top_margin, "b": 68, "autoexpand": True}

    domains = _panel_domains(len(panels))
    annotations: list[dict[str, Any]] = []
    multi = len(panels) > 1

    for index, panel in enumerate(panels, start=1):
        # Plotly's axis keys: `xaxis`/`yaxis`, then `xaxis2`/`yaxis2` for the
        # second panel.
        suffix = "" if index == 1 else str(index)
        axis = f"yaxis{suffix}"
        xaxis = f"xaxis{suffix}"
        y0, y1 = domains[index - 1]
        is_bottom = index == len(panels)

        y_label = panel.y_label or (spec.y_label if not multi else None)
        x_label = panel.x_label or (spec.x_label if is_bottom else None)
        # Dense multi-panel figures need fewer ticks so axis labels do not collide.
        y_nticks = 4 if len(panels) > 3 else 6

        layout[axis] = _axis_layout(y_label, domain=[y0, y1], anchor=f"x{suffix}", nticks=y_nticks)
        layout[xaxis] = _axis_layout(
            x_label,
            showgrid=False,
            anchor=f"y{suffix}",
            showticklabels=True if (not multi or is_bottom) else False,
        )
        if index > 1:
            layout[xaxis]["matches"] = "x"
        if panel.title and (multi or panel.title != spec.title):
            annotations.append({
                "text": panel.title,
                "x": 0,
                "xanchor": "left",
                "y": y1,
                "yanchor": "bottom",
                "yshift": 4,
                "xref": "paper",
                "yref": "paper",
                "showarrow": False,
                "font": {"color": MUTED, "size": 12},
            })
        right = (right_axes or {}).get(index - 1)
        if right:
            # A dual-axis panel: the right ticks/title get their own margin so
            # they are never drawn on top of the plot or clipped at the edge.
            layout[right] = _axis_layout(None, showgrid=False)
            layout[right].update({"overlaying": f"y{suffix}", "side": "right", "position": 1.0})
            layout["margin"]["r"] = max(layout["margin"]["r"], 68)

    if annotations:
        layout["annotations"] = annotations
    return layout


#: The 3D scene: the axes, the camera and the box's proportions.
def _scene3d_layout(spec: ChartSpec) -> dict[str, Any]:
    """The layout of a 3D chart: a camera, three axes, and a box."""
    return {
        "scene": {
            "xaxis": {"title": {"text": spec.x_label or "x"}, "backgroundcolor": "rgba(0,0,0,0)", "gridcolor": GRID, "showbackground": False},
            "yaxis": {"title": {"text": spec.y_label or "y"}, "backgroundcolor": "rgba(0,0,0,0)", "gridcolor": GRID, "showbackground": False},
            "zaxis": {"title": {"text": "z"}, "backgroundcolor": "rgba(0,0,0,0)", "gridcolor": GRID, "showbackground": False},
            "aspectmode": "cube",
            # The 2-D layout pans (`dragmode: "pan"`). A 3-D scene inherits that
            # value and then drag only PANS: the chart cannot be orbited. A 3-D
            # figure must say so explicitly.
            "dragmode": "turntable",
            "camera": {"eye": {"x": 1.6, "y": 1.5, "z": 1.1}},
        }
    }


_DOMAIN_TRACES = frozenset({
    "pie", "sunburst", "treemap", "icicle", "funnel", "funnelarea",
    "sankey", "indicator", "parcoords", "parcats", "splom",
})
_GEO_TRACES = frozenset({"choropleth", "scattergeo", "densitymapbox"})
_POLAR_TRACES = frozenset({"scatterpolar", "barpolar"})


def _apply_special_layout(
    layout: dict[str, Any],
    traces: list[dict[str, Any]],
    spec: ChartSpec,
) -> dict[str, Any]:
    """Give domain, geo, polar and 3D figures the layout their trace type expects."""
    types = {str(trace.get("type") or "") for trace in traces}
    if types & {"scatter3d", "surface", "mesh3d", "isosurface", "volume"}:
        layout.pop("xaxis", None)
        layout.pop("yaxis", None)
        layout.update(_scene3d_layout(spec))
        return layout
    if types and types <= _DOMAIN_TRACES:
        layout.pop("xaxis", None)
        layout.pop("yaxis", None)
        layout["margin"] = {
            "l": 16, "r": 16,
            "t": 52 if spec.title else 24,
            "b": 16,
        }
        return layout
    if types and types <= _GEO_TRACES:
        layout.pop("xaxis", None)
        layout.pop("yaxis", None)
        layout["geo"] = {
            "bgcolor": "rgba(0,0,0,0)",
            "showland": True,
            "landcolor": "#1e293b",
            "showocean": True,
            "oceancolor": "#0f172a",
            "showcoastlines": True,
            "coastlinecolor": "#475569",
            "projection": {"type": "natural earth"},
        }
        return layout
    if types and types <= _POLAR_TRACES:
        layout.pop("xaxis", None)
        layout.pop("yaxis", None)
        layout["polar"] = {
            "bgcolor": "rgba(0,0,0,0)",
            "radialaxis": {
                "visible": True,
                "gridcolor": GRID,
                "linecolor": GRID,
                "tickfont": {"color": MUTED, "size": 10},
            },
            "angularaxis": {
                "gridcolor": GRID,
                "linecolor": GRID,
                "tickfont": {"color": INK, "size": 11},
            },
        }
        return layout
    if "scatterternary" in types:
        layout.pop("xaxis", None)
        layout.pop("yaxis", None)
        layout["ternary"] = {
            "bgcolor": "rgba(0,0,0,0)",
            "aaxis": {"gridcolor": GRID, "linecolor": GRID},
            "baxis": {"gridcolor": GRID, "linecolor": GRID},
            "caxis": {"gridcolor": GRID, "linecolor": GRID},
        }
        return layout
    return layout


def _hover_mode(traces: list[dict[str, Any]]) -> str:
    """How the pointer reads this figure.

    A marker-only scatter is read point by point ("closest"); anything read
    across a category (a line, a bar, a band) keeps the unified label.
    """
    marker_only = any(
        trace.get("type") == "scatter" and trace.get("mode") == "markers"
        for trace in traces
    )
    return "closest" if marker_only else "x unified"


def _magnitude(values: list[Optional[float]]) -> float:
    """The largest absolute value a series reaches (0 for an empty/all-gap one)."""
    numeric = [abs(float(v)) for v in values if isinstance(v, (int, float))]
    return max(numeric, default=0.0)


def _split_index(value_lists: list[list[Optional[float]]]) -> Optional[int]:
    """The index of the series that must ride a RIGHT axis, or None.

    Two series in different units (a Sharpe ratio of ~1.3 beside a drawdown of
    ~-70%) share one value axis by default. The larger-magnitude series then
    flattens the other to a hairline at zero - the chart is technically correct
    and completely unreadable. When the magnitudes differ by an order of
    magnitude or more, the smaller series moves to its own scale so both are
    legible. 25x is conservative: a 2x/5x difference is a real comparison on one
    scale; two orders of magnitude is two different units.
    """
    if len(value_lists) < 2:
        return None
    magnitudes = [_magnitude(values) for values in value_lists]
    positive = [value for value in magnitudes if value > 0]
    if len(positive) < 2:
        return None
    biggest = max(positive)
    smallest = min(positive)
    if biggest < smallest * 25:
        return None
    if smallest > biggest * 0.08:
        return None
    return magnitudes.index(smallest)


def _right_axis_series(spec: ChartSpec) -> Optional[int]:
    """The simple-form series that needs its own scale (see `_split_index`)."""
    if spec.stacked or spec.kind in ("stackedBar", "area", "pie", "donut"):
        return None
    if len(spec.series) < 2 or any(entry.band for entry in spec.series):
        return None
    return _split_index([entry.data for entry in spec.series])


def build_figure(spec: ChartSpec, theme: ChartTheme) -> dict[str, Any]:
    """The spec → a Plotly figure (JSON-serialisable)."""
    try:
        import plotly.graph_objects as go  # noqa: PLC0415
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"plotly is not available: {exc}") from exc

    if spec.panels:
        panels = spec.panels
        for panel in panels:
            for mark in panel.marks:
                problem = mark_problem(mark)
                if problem:
                    raise ValueError(
                        f"the {mark.type} mark cannot be drawn: {problem}"
                    )
        right_axes = _right_axes(panels)
        traces: list[dict[str, Any]] = []
        shapes: list[dict[str, Any]] = []
        rule_annotations: list[dict[str, Any]] = []
        cell_annotations: list[dict[str, Any]] = []
        # `(thumbprint, trace indices)` for the single-panel scale check below.
        mark_traces: list[tuple[dict[str, Any], list[int]]] = []
        for panel_index, panel in enumerate(panels):
            # The value axis this panel's marks ride (its own left axis, or the
            # overlaying scale a mark asked for).
            panel_y = "y" if panel_index == 0 else f"y{panel_index + 1}"
            for mark_index, mark in enumerate(panel.marks):
                if mark.type == "rule":
                    value = (mark.y or [None])[0]
                    if value is None:
                        continue
                    right = right_axes.get(panel_index)
                    yref = (
                        right.replace("axis", "")
                        if right and getattr(mark, "y_axis", "left") == "right"
                        else panel_y
                    )
                    color = mark.color or theme.series_color(mark_index)
                    shapes.append({
                        "type": "line", "xref": "paper", "x0": 0, "x1": 1,
                        "yref": yref, "y0": value, "y1": value,
                        "line": {
                            "color": color, "width": 1.2,
                            "dash": _dash(mark.style) if mark.style else "dash",
                        },
                        "layer": "below",
                    })
                    label = mark.label or mark.name
                    if label:
                        rule_annotations.append({
                            "text": label, "xref": "paper", "x": 1,
                            "xanchor": "right", "yref": yref, "y": value,
                            "yanchor": "bottom", "yshift": 3,
                            "showarrow": False,
                            "font": {"color": MUTED, "size": 10},
                        })
                    continue
                built = _mark_traces(mark, theme, mark_index, panel)
                if mark.type == "heatmap":
                    cell_annotations.extend(_heatmap_cell_annotations(
                        mark.matrix,
                        _maybe_numeric_axis(mark.col_labels),
                        _maybe_numeric_axis(mark.row_labels),
                    ))
                start = len(traces)
                for trace in built:
                    trace = dict(trace)
                    if panel_index > 0:
                        # A scene's panels stack: the later panels ride their own axes.
                        suffix = str(panel_index + 1)
                        trace["xaxis"] = f"x{suffix}"
                        trace["yaxis"] = f"y{suffix}"
                    if (
                        getattr(mark, "y_axis", "left") == "right"
                        and panel_index in right_axes
                    ):
                        # A dual-axis mark rides the panel's right-hand scale.
                        trace["yaxis"] = right_axes[panel_index].replace("axis", "")
                    traces.append(trace)
                if len(built) == 1 and panel_index == 0:
                    mark_traces.append((mark, [start]))
        layout = _scene_layout(spec, theme, panels, right_axes)
        # A one-panel scene can hit the same unit collision as the simple form
        # (a line of prices beside a bar of percents). Split it the same way,
        # unless a mark already asked for the right axis explicitly.
        if len(panels) == 1 and not right_axes:
            eligible = [
                (mark, indices)
                for mark, indices in mark_traces
                if mark.type in ("bar", "line")
                and getattr(mark, "y_axis", "left") != "right"
            ]
            split = _split_index([
                list(mark.the_values or []) for mark, _ in eligible
            ]) if len(eligible) >= 2 else None
            if split is not None:
                for index in eligible[split][1]:
                    traces[index]["yaxis"] = "y2"
                layout["yaxis2"] = _axis_layout(None, showgrid=False)
                layout["yaxis2"].update({
                    "overlaying": "y", "side": "right",
                    "position": 1.0, "anchor": "x",
                })
                layout["margin"]["r"] = max(layout["margin"]["r"], 72)
        if any(
            mark.type == "bar" and getattr(mark, "stack", None)
            for panel in panels for mark in panel.marks
        ):
            layout["barmode"] = "stack"
        if shapes:
            layout["shapes"] = list(layout.get("shapes") or []) + shapes
        if rule_annotations or cell_annotations:
            layout["annotations"] = (
                list(layout.get("annotations") or []) + rule_annotations + cell_annotations
            )
        layout["hovermode"] = _hover_mode(traces)
        if any(trace.get("type") in ("heatmap", "contour", "surface") for trace in traces):
            layout["margin"]["r"] = max(layout["margin"]["r"], 72)
        if any(trace.get("type") in ("scatter3d", "surface") for trace in traces):
            # A 3D chart lives in its own scene; the flat axes would fight it.
            layout.pop("xaxis", None)
            layout.pop("yaxis", None)
            layout.update(_scene3d_layout(spec))
        layout = _apply_special_layout(layout, traces, spec)
        figure = go.Figure(data=traces, layout=layout)
        return json.loads(figure.to_json())

    traces = _simple_traces(spec, theme)
    layout = _base_layout(spec, theme)
    if spec.kind in ("bar", "stackedBar"):
        # Grouped is the default, but say it explicitly so a stacked spec and a
        # grouped spec can never render the same bars by accident.
        layout["barmode"] = "stack" if (spec.stacked or spec.kind == "stackedBar") else "group"
    right_index = _right_axis_series(spec)
    if right_index is not None and right_index < len(traces):
        # Two units, two scales: the small series gets its own right-hand axis
        # instead of collapsing to zero against the large one.
        traces[right_index]["yaxis"] = "y2"
        layout["yaxis2"] = _axis_layout(None, showgrid=False)
        layout["yaxis2"].update({
            "overlaying": "y", "side": "right", "position": 1.0, "anchor": "x",
        })
        layout["margin"]["r"] = max(layout["margin"]["r"], 72)
    layout["hovermode"] = _hover_mode(traces)
    if any(trace.get("type") in ("heatmap", "contour", "surface") for trace in traces):
        layout["margin"]["r"] = max(layout["margin"]["r"], 72)
    if spec.kind == "heatmap":
        cell_annotations = _heatmap_cell_annotations(spec.matrix, spec.col_labels, spec.row_labels)
        if cell_annotations:
            layout["annotations"] = list(layout.get("annotations") or []) + cell_annotations
    if spec.subtitle:
        layout["title"] = {
            "text": f"{spec.title}<br><sup>{spec.subtitle}</sup>" if spec.title else spec.subtitle,
            "font": {"color": INK, "size": 14}, "x": 0, "xanchor": "left", "automargin": True,
        }
    if spec.value_format:
        layout["yaxis"] = dict(layout.get("yaxis") or {})
        layout["yaxis"]["tickformat"] = _TICK_FORMATS.get(spec.value_format)
    layout = _apply_special_layout(layout, traces, spec)
    figure = go.Figure(data=traces, layout=layout)
    return json.loads(figure.to_json())


#: The value axis formats, in Plotly's `tickformat` language.
_TICK_FORMATS = {
    "percent": ".0%",
    "currency": ",.0f",
    "compact": "~s",
    "r": ".1f",
    "number": None,
}


__all__ = ["build_figure"]
