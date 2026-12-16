"""Extended Plotly trace builders for the 135-chart primitive vocabulary.

Kept separate from plotly_figure.py so the core trace builder stays small.
"""

from __future__ import annotations

from typing import Any, Optional

from .scene import ChartMark, surface_grid
from .theme import ChartTheme


def extended_mark_traces(
    mark: ChartMark,
    theme: ChartTheme,
    index: int,
    color: str,
    name: str,
) -> Optional[list[dict[str, Any]]]:
    """Traces for an extended primitive, or None when the mark is a core one."""
    from .plotly_figure import _heat_scale, _rgba, _x_values  # noqa: PLC0415

    traces: list[dict[str, Any]] = []
    if mark.type == "icicle":
        labels = mark.labels or []
        traces.append({
            "type": "icicle", "name": name, "labels": labels,
            "parents": mark.parents or [""] * len(labels),
            "values": mark.values or mark.the_values or [],
            "marker": {"colors": mark.colors or None},
        })
        return traces

    if mark.type == "funnelarea":
        traces.append({
            "type": "funnelarea", "name": name, "labels": mark.labels or [],
            "values": mark.values or mark.the_values or [],
            "marker": {"colors": mark.colors or None},
            "textinfo": "label+percent",
        })
        return traces

    if mark.type == "venn":
        values = mark.values or mark.the_values or []
        traces.append({
            "type": "scatter", "mode": "markers+text",
            "x": [-0.5, 0.5, 0][: max(1, min(3, len(values)))],
            "y": [0, 0, 0.6][: max(1, min(3, len(values)))],
            "text": (mark.labels or ["A", "B", "C"])[: max(1, len(values))],
            "textposition": "middle center",
            "marker": {"color": color, "size": 110, "opacity": 0.4},
            "name": name, "showlegend": False,
        })
        return traces

    if mark.type in ("density", "ecdf"):
        values = mark.the_values or mark.values or []
        if mark.type == "ecdf":
            ordered = sorted(float(v) for v in values if isinstance(v, (int, float)))
            xs = ordered
            ys = [(i + 1) / max(1, len(ordered)) for i in range(len(ordered))]
            traces.append({
                "type": "scatter", "x": xs, "y": ys, "name": name, "mode": "lines",
                "line": {"color": color, "width": mark.width or 2, "shape": "hv"},
            })
        else:
            xs = mark.x or list(range(len(values)))
            traces.append({
                "type": "scatter", "x": xs, "y": values, "name": name, "mode": "lines",
                "line": {"color": color, "width": mark.width or 2, "shape": "spline"},
                "fill": "tozeroy", "fillcolor": _rgba(color, 0.2),
            })
        return traces

    if mark.type in ("histogram2d", "hexbin"):
        xs = [float(v) for v in (mark.x or []) if isinstance(v, (int, float))]
        ys = [float(v) for v in (mark.the_values or []) if isinstance(v, (int, float))]
        if xs and ys:
            traces.append({
                "type": "histogram2d",
                "x": xs, "y": ys, "name": name,
                "nbinsx": 12, "nbinsy": 12,
                "colorscale": _heat_scale(theme), "showscale": False,
            })
        elif mark.matrix:
            traces.append({
                "type": "heatmap", "z": mark.matrix, "name": name,
                "colorscale": _heat_scale(theme), "showscale": False,
            })
        return traces

    if mark.type == "contour":
        matrix = mark.matrix or []
        if matrix:
            traces.append({
                "type": "contour", "z": matrix, "name": name,
                "colorscale": _heat_scale(theme), "showscale": False,
            })
        return traces

    if mark.type in ("splom", "parcoords"):
        matrix = mark.matrix or []
        if not matrix and mark.x and (mark.the_values or mark.y):
            cols = len(mark.x)
            rows = [[mark.x[i] if i < len(mark.x) else 0,
                     (mark.the_values or [])[i] if i < len(mark.the_values or []) else 0]
                    for i in range(cols)]
            matrix = rows
        if matrix:
            cols = list(zip(*matrix))
            dims = [
                {"label": f"dim {i + 1}", "values": list(col)}
                for i, col in enumerate(cols)
            ]
            traces.append({
                "type": "splom" if mark.type == "splom" else "parcoords",
                "name": name, "dimensions": dims,
                **({"line": {"color": color}} if mark.type == "parcoords" else
                   {"marker": {"color": color, "size": 6}}),
            })
        return traces

    if mark.type == "gantt":
        ys = mark.the_values or mark.values or []
        starts = mark.lower or [0] * len(ys)
        labels = mark.labels or mark.x or [f"Task {i + 1}" for i in range(len(ys))]
        traces.append({
            "type": "bar", "orientation": "h", "name": name,
            "y": labels[:len(ys)], "x": ys,
            "base": starts[:len(ys)],
            "marker": {"color": color}, "opacity": 0.82,
        })
        return traces

    if mark.type == "streamgraph":
        ys = mark.the_values or mark.values or []
        x = _x_values(mark, len(ys))
        traces.append({
            "type": "scatter", "x": x, "y": ys, "name": name, "mode": "lines",
            "line": {"color": color, "width": 1},
            "fill": "tozeroy", "fillcolor": _rgba(color, 0.45),
        })
        return traces

    if mark.type == "image":
        matrix = mark.matrix or []
        if matrix:
            traces.append({
                "type": "heatmap", "z": matrix, "name": name,
                "colorscale": "Viridis", "showscale": False,
            })
        return traces

    if mark.type in ("isosurface", "volume"):
        grid = surface_grid(mark)
        if grid is None and mark.matrix:
            grid = surface_grid(mark)
        if grid is None and mark.z:
            side = max(2, int(len(mark.z) ** 0.5))
            vals = [float(v) if v is not None else 0.0 for v in mark.z]
            while len(vals) < side * side:
                vals.append(0.0)
            rows = [vals[i * side:(i + 1) * side] for i in range(side)]
            axis = [float(i) for i in range(side)]
            grid = (axis, axis, rows)
        if grid is not None:
            xs, ys, rows = grid
            traces.append({
                "type": "surface", "name": name, "scene": "scene",
                "z": rows, "x": xs, "y": ys, "colorscale": "Viridis",
                "showscale": False, "opacity": 0.9,
            })
        return traces

    if mark.type in ("choropleth", "scattergeo", "densitymap"):
        if mark.type == "scattergeo" or (mark.x and mark.y):
            traces.append({
                "type": "scattergeo", "name": name,
                "lat": [float(v) for v in (mark.y or []) if isinstance(v, (int, float))],
                "lon": [float(v) for v in (mark.x or []) if isinstance(v, (int, float))],
                "mode": "markers+lines" if mark.type == "densitymap" else "markers+text",
                "text": mark.labels or [],
                "marker": {"color": color, "size": 8},
            })
        else:
            traces.append({
                "type": "choropleth", "name": name,
                "locations": mark.labels or [],
                "z": mark.values or mark.the_values or [],
                "colorscale": _heat_scale(theme), "showscale": False,
            })
        return traces

    if mark.type == "quiver":
        xs = [float(v) for v in (mark.x or []) if isinstance(v, (int, float))]
        ys = mark.the_values or []
        dx = mark.lower or []
        dy = mark.upper or []
        count = min(len(xs), len(ys), len(dx), len(dy))
        if count:
            traces.append({
                "type": "scatter", "mode": "lines+markers", "name": name,
                "x": xs[:count], "y": ys[:count],
                "marker": {"color": color, "size": 5},
                "line": {"color": color, "width": 1},
            })
            sx, sy, ex, ey = [], [], [], []
            for i in range(count):
                sx.append(xs[i]); sy.append(ys[i] or 0)
                ex.append(xs[i] + dx[i]); ey.append((ys[i] or 0) + dy[i])
            traces.append({
                "type": "scatter", "mode": "lines", "name": f"{name} vectors",
                "x": [v for pair in zip(sx, ex) for v in (pair[0], pair[1], None)],
                "y": [v for pair in zip(sy, ey) for v in (pair[0], pair[1], None)],
                "line": {"color": color, "width": 1.2},
                "showlegend": False, "hoverinfo": "skip",
            })
        return traces

    if mark.type == "barpolar":
        vals = mark.values or mark.the_values or []
        labels = mark.labels or [str(i + 1) for i in range(len(vals))]
        traces.append({
            "type": "barpolar", "name": name, "r": vals, "theta": labels,
            "marker": {"color": color}, "opacity": 0.85,
        })
        return traces

    if mark.type == "parcats":
        matrix = mark.matrix or []
        labels = mark.labels or []
        if matrix:
            cols = list(zip(*matrix))
            dims = [{"label": labels[i] if i < len(labels) else f"dim {i + 1}",
                     "values": list(col)} for i, col in enumerate(cols)]
        else:
            dims = [{"label": "category", "values": labels}]
        traces.append({
            "type": "parcats", "name": name, "dimensions": dims,
            "line": {"color": color, "shape": "hspline"},
        })
        return traces

    if mark.type in ("chord", "network"):
        labels = mark.labels or []
        n = max(1, len(labels))
        import math as _math
        xs = [0.5 + 0.38 * _math.cos(2 * _math.pi * i / n) for i in range(n)]
        ys = [0.5 + 0.38 * _math.sin(2 * _math.pi * i / n) for i in range(n)]
        traces.append({
            "type": "scatter", "mode": "markers+text", "name": name,
            "x": xs, "y": ys, "text": labels,
            "textposition": "middle center",
            "marker": {"color": color, "size": 38, "opacity": 0.8},
        })
        sx, sy, ex, ey = [], [], [], []
        for s, t in zip(mark.sources or [], mark.targets or []):
            if 0 <= s < n and 0 <= t < n:
                sx.append(xs[s]); sy.append(ys[s]); ex.append(xs[t]); ey.append(ys[t])
        if sx:
            traces.append({
                "type": "scatter", "mode": "lines", "name": f"{name} links",
                "x": [v for p in zip(sx, ex) for v in (p[0], p[1], None)],
                "y": [v for p in zip(sy, ey) for v in (p[0], p[1], None)],
                "line": {"color": color, "width": 1.2}, "opacity": 0.35,
                "hoverinfo": "skip", "showlegend": False,
            })
        return traces

    if mark.type == "carpet":
        ys = mark.the_values or mark.values or []
        traces.append({
            "type": "scatter", "mode": "lines", "name": name,
            "x": _x_values(mark, len(ys)), "y": ys,
            "line": {"color": color, "width": 2},
            "fill": "tozeroy", "fillcolor": _rgba(color, 0.18),
        })
        return traces

    if mark.type == "ternary":
        rows = mark.matrix or []
        a = [row[0] if len(row) > 0 else 0.0 for row in rows]
        b = [row[1] if len(row) > 1 else 0.0 for row in rows]
        c = [row[2] if len(row) > 2 else 0.0 for row in rows]
        traces.append({
            "type": "scatterternary", "name": name,
            "a": a, "b": b, "c": c, "mode": "markers",
            "marker": {"color": color, "size": 9},
        })
        return traces

    if mark.type == "mesh3d":
        grid = surface_grid(mark)
        if grid is not None:
            xs, ys, rows = grid
            fx, fy, fz = [], [], []
            for yi, row in enumerate(rows):
                for xi, val in enumerate(row):
                    fx.append(xs[xi]); fy.append(ys[yi]); fz.append(val)
            traces.append({
                "type": "mesh3d", "name": name, "scene": "scene",
                "x": fx, "y": fy, "z": fz,
                "intensity": fz, "colorscale": "Viridis", "showscale": False,
            })
        return traces

    if mark.type == "kpi":
        vals = mark.the_values or mark.values or []
        value = float(vals[0]) if vals and isinstance(vals[0], (int, float)) else 0.0
        traces.append({
            "type": "indicator", "mode": "number",
            "value": value, "number": {"font": {"color": color}},
            "title": {"text": mark.label or mark.name or ""},
        })
        return traces

    return None
