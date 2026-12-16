"""The `python_chart` tool — draw a chart from a spec.

This is the agent-facing door of the chart engine. The model describes WHAT to
draw (a kind, some series, a title); the engine decides how it looks. That
division is the point: a model cannot hand over a callback, a URL or a path,
so a chart it asks for is always data the engine can check.

The tool is honest by construction:

* a figure is labelled ``computed`` — it is never evidence (ADR-H123);
* a spec that does not satisfy its kind is REFUSED with the missing part
  named, so the model can fix it in one more call;
* a missing matplotlib is reported as a missing picture, not as a chart.
"""

from __future__ import annotations

from typing import Any, Optional

from ..tools import ToolContext, ToolDefinition, ToolRegistry
from .source import ChartSourceError, resolve_data_sources
from .render import (
    CHART_RENDER_FAILED,
    CHART_RENDER_UNAVAILABLE,
    CHART_SPEC_INVALID,
    ChartRenderError,
)
from .service import register_chart_artifact, render_spec
from .catalog import CHART_KINDS, MARK_ORDER
from .plotly_catalog import RECIPE_BY_ID, recipe_spec
from .spec import ChartSpec

#: A mark value: a scalar, a missing reading, or an `[x, y]` pair. A pair is the
#: way a person writes a point, so the tool accepts it instead of refusing the
#: most natural regression/scatter input.
_MARK_VALUE = {
    "type": ["number", "string", "null", "array"],
    "items": {"type": ["number", "null"]},
}


def chart_schema() -> dict[str, Any]:
    """The tool's input schema — the chart spec, field by field."""
    return {
        "type": "object",
        "properties": {
            "kind": {
                "type": "string",
                "enum": list(CHART_KINDS) + ["preset"],
                "description": (
                    "What to draw: line, area, bar, stackedBar, pie, donut, scatter, histogram, "
                    "heatmap, candlestick, waterfall, radar, gauge, treemap, scene, regression, or "
                    "`preset` with `preset: \"<id>\"` for any of the 135 Plotly chart recipes "
                    "(fetched from `GET /charts/kinds` or `GET /charts/catalog`). Use `regression` "
                    "with `points` (`[{x, y}, …]`) for a least-squares fit — the engine draws the "
                    "points and the line and prints R². Use `scene` with `panels` for anything "
                    "composed of marks: " + ", ".join(MARK_ORDER) + "."
                ),
            },
            "preset": {
                "type": "string",
                "description": (
                    "A Plotly chart catalogue recipe id (e.g. pareto, sankey, volcano-plot, "
                    "yield-curve, ternary-plot). Use with `kind: \"preset\"`."
                ),
            },
            "title": {"type": "string", "description": "A short title."},
            "subtitle": {"type": "string", "description": "One line under the title — what the chart shows."},
            "footnote": {"type": "string", "description": "A note under the chart (for example: 'what-if, not a forecast')."},
            "source": {"type": "string", "description": "Where the numbers came from, drawn at the corner."},
            "x_label": {"type": "string", "description": "The x-axis label."},
            "y_label": {"type": "string", "description": "The y-axis label."},
            "categories": {
                "type": "array", "items": {"type": "string"},
                "description": "The x-axis labels (dates, tickers, periods), in order.",
            },
            "series": {
                "type": "array",
                "description": "The series to draw. Each one has a name and its values, in the same order as the categories.",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "data": {
                            "type": "array",
                            "items": {"type": ["number", "null"]},
                            "description": "The values. Use null for a missing reading — never 0 for one.",
                        },
                        "color": {"type": "string", "description": "Optional #rrggbb colour."},
                        "style": {"type": "string", "enum": ["line", "area", "bar", "step", "scatter"]},
                    },
                    "required": ["name"],
                    "additionalProperties": False,
                },
            },
            "labels": {
                "type": "array", "items": {"type": "string"},
                "description": "The slice names for a pie/donut chart, or the axes for a radar chart.",
            },
            "values": {
                "type": "array", "items": {"type": "number"},
                "description": "The values for a pie/donut chart, a waterfall or a radar chart.",
            },
            "points": {
                "type": "array",
                "description": "The points of a scatter chart, or the points to fit with kind=regression.",
                "items": {
                    "type": "object",
                    "properties": {
                        "x": {"type": "number"},
                        "y": {"type": "number"},
                        "label": {"type": "string"},
                        "size": {"type": "number"},
                        "color": {"type": "string"},
                    },
                    "required": ["x", "y"],
                    "additionalProperties": False,
                },
            },
            "matrix": {
                "type": "array",
                "description": "The cells of a heatmap — rows of numbers.",
                "items": {"type": "array", "items": {"type": "number"}},
            },
            "row_labels": {"type": "array", "items": {"type": "string"}, "description": "The heatmap's row labels."},
            "col_labels": {"type": "array", "items": {"type": "string"}, "description": "The heatmap's column labels."},
            "candles": {
                "type": "array",
                "description": "The bars of a candlestick chart.",
                "items": {
                    "type": "object",
                    "properties": {
                        "open": {"type": "number"},
                        "high": {"type": "number"},
                        "low": {"type": "number"},
                        "close": {"type": "number"},
                    },
                    "required": ["open", "high", "low", "close"],
                    "additionalProperties": False,
                },
            },
            "stacked": {"type": "boolean", "description": "Stack the series on top of each other."},
            "normalized": {"type": "boolean", "description": "Show each slice as a percentage of the whole."},
            "smooth": {"type": "boolean", "description": "Draw a smooth curve instead of straight segments."},
            "show_points": {"type": "boolean", "description": "Mark each point of a line chart."},
            "value_format": {
                "type": "string", "enum": ["percent", "currency", "compact", "r", "number"],
                "description": "How the value axis is written.",
            },
            "currency_symbol": {"type": "string", "description": "The currency symbol for value_format=currency."},
            "legend": {"type": "boolean", "description": "Draw the legend for a multi-series chart."},
            "log_scale": {"type": "boolean", "description": "Draw the value axis on a log scale."},
            "gauge_max": {"type": "number", "description": "A gauge's maximum scale (100 by default)."},
            "value": {"type": "number", "description": "A gauge's reading."},
            "tiles": {
                "type": "array",
                "description": "A treemap's tiles: name, value, optional color/label and nested children.",
                "items": {"type": "object"},
            },
            "reference_lines": {
                "type": "array",
                "description": "Named horizontal lines: {label, value, color?, dashed?}.",
                "items": {"type": "object"},
            },
            "highlights": {
                "type": "array",
                "description": "Shaded category spans: {start, end, color?, label?}.",
                "items": {"type": "object"},
            },
            "volume_data": {"type": "array", "items": {"type": ["number", "null"]}},
            "theme": {
                "type": "string", "enum": ["eclipse-dark", "eclipse-light"],
                "description": "The palette family. The dark one matches the app's default surface.",
            },
            "panels": {
                "type": "array",
                "description": (
                    "A COMPOSITIONAL chart: panels of marks, drawn exactly as given. Use this "
                    "for anything the simple kinds do not cover (a violin, a box plot, a Gantt, a "
                    "funnel, a ridgeline, a dual-axis chart). Each panel has its own axes and marks."
                ),
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "xLabel": {"type": "string"},
                        "yLabel": {"type": "string"},
                        "valueFormat": {
                            "type": "string",
                            "enum": ["percent", "currency", "compact", "r", "number"],
                            "description": "How the value axis is written.",
                        },
                        "logScale": {"type": "boolean", "description": "Draw the value axis on a log scale."},
                        "height": {"type": "number", "description": "The panel's height relative to the others."},
                        "marks": {
                            "type": "array",
                            "description": "The drawn things. Each mark carries its own data.",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "type": {
                                        "type": "string",
                                        "enum": list(MARK_ORDER),
                                        "description": "The primitive to draw.",
                                    },
                                    "name": {"type": "string", "description": "The series name (the legend)."},
                                    "y": {
                                        "type": "array", "items": _MARK_VALUE,
                                        "description": (
                                            "The values. A number, a label, or an [x, y] pair — a pair "
                                            "carries its own x, so `[1, 258.45]` is a point."
                                        ),
                                    },
                                    "data": {
                                        "type": "array", "items": _MARK_VALUE,
                                        "description": "The same values under a series' name (an alias for `y`).",
                                    },
                                    "x": {
                                        "type": "array", "items": {"type": ["number", "string", "null"]},
                                        "description": "Explicit x values (numbers, or category labels).",
                                    },
                                    "values": {"type": "array", "items": {"type": ["number", "null"]}, "description": "A distribution's samples (a box, a violin, a histogram)."},
                                    "lower": {"type": "array", "items": {"type": ["number", "null"]}, "description": "The band's lower edge."},
                                    "upper": {"type": "array", "items": {"type": ["number", "null"]}, "description": "The band's upper edge."},
                                    "sizes": {"type": "array", "items": {"type": ["number", "null"]}, "description": "The scatter's point sizes."},
                                    "z": {"type": "array", "items": {"type": ["number", "null"]}, "description": "The third dimension (a scatter3d/surface mark)."},
                                    "matrix": {"type": "array", "items": {"type": "array", "items": {"type": "number"}}, "description": "The cells (a heatmap), OHLC rows (candlestick) or surface z grid."},
                                    "labels": {"type": "array", "items": {"type": "string"}, "description": "Slice/node labels (pie/donut/treemap/sunburst/funnel/sankey)."},
                                    "parents": {"type": "array", "items": {"type": "string"}, "description": "Hierarchy parents (treemap/sunburst; \"\" is root)."},
                                    "colors": {"type": "array", "items": {"type": ["string", "null"]}, "description": "Per-item #rrggbb colours."},
                                    "sources": {"type": "array", "items": {"type": "integer"}, "description": "Sankey link source node indices."},
                                    "targets": {"type": "array", "items": {"type": "integer"}, "description": "Sankey link target node indices."},
                                    "weights": {"type": "array", "items": {"type": "number"}, "description": "Sankey link weights."},
                                    "rowLabels": {"type": "array", "items": {"type": "string"}},
                                    "colLabels": {"type": "array", "items": {"type": "string"}},
                                    "color": {"type": "string", "description": "#rrggbb."},
                                    "alpha": {"type": "number", "description": "0-1."},
                                    "width": {"type": "number"},
                                    "style": {"type": "string", "enum": ["solid", "dashed", "dotted"]},
                                    "fill": {"type": "boolean", "description": "Fill the area under a line."},
                                    "label": {"type": "string", "description": "A text label at the mark."},
                                    "yAxis": {"type": "string", "enum": ["left", "right"], "description": "Which value axis the mark belongs to (a dual-axis chart)."},
                                    "stack": {"type": "string", "description": "The stack the mark joins."},
                                    "bins": {"type": "integer", "description": "The histogram's bin count."},
                                    "dataSource": {
                                        "type": "object",
                                        "description": (
                                            "WHERE this mark's numbers come from, instead of the numbers "
                                            "themselves. The engine fetches the series through the same "
                                            "market gateway every price comes from. Use it for a market "
                                            "series: a chart that spells out 250 prices is a long message, "
                                            "and a long message gets truncated."
                                        ),
                                        "properties": {
                                            "symbol": {"type": "string", "description": "The instrument (AAPL, ^VIX, GC=F)."},
                                            "market": {"type": "string", "description": "The market the symbol belongs to (US)."},
                                            "interval": {"type": "string", "description": "The bar size (1d)."},
                                            "start": {"type": "string", "description": "The window's first day (YYYY-MM-DD)."},
                                            "end": {"type": "string", "description": "The window's last day (YYYY-MM-DD)."},
                                            "field": {
                                                "type": "string",
                                                "enum": ["close", "open", "high", "low", "volume"],
                                                "description": "Which value the chart draws. The close, by default.",
                                            },
                                            "name": {"type": "string", "description": "The series name in the legend."},
                                        },
                                        "required": ["symbol"],
                                        "additionalProperties": False,
                                    },
                                },
                                "required": ["type"],
                                "additionalProperties": False,
                            },
                        },
                    },
                    "required": ["marks"],
                    "additionalProperties": False,
                },
            },
            "width": {"type": "integer", "description": "The picture width in pixels (320-2400)."},
            "height": {"type": "integer", "description": "The picture height in pixels (240-2400)."},
        },
        "required": ["kind"],
        "additionalProperties": False,
    }


def _refusal(code: str, reason: str) -> tuple[str, Any]:
    data = {"status": "refused", "code": code, "reason": reason}
    return f"REFUSED ({code}): {reason}", data


def _regression_scene(payload: dict[str, Any]) -> tuple[dict[str, Any], Optional[str]]:
    """`kind=regression` + points → a scene with one regression mark.

    A top-level convenience, because "fit these points" is the most common one
    call a reader makes. The underlying contract still carries a scene; this
    helper only moves the points into the mark the engine already understands.
    """
    x: list[float] = []
    y: list[float] = []
    points = payload.get("points")
    if isinstance(points, list):
        for point in points:
            if not isinstance(point, dict):
                continue
            px, py = point.get("x"), point.get("y")
            if isinstance(px, (int, float)) and not isinstance(px, bool) \
                    and isinstance(py, (int, float)) and not isinstance(py, bool):
                x.append(float(px))
                y.append(float(py))
    if len(x) < 2:
        # A series of [x, y] pairs is the other natural way to write points.
        for series in payload.get("series") or []:
            for point in (series or {}).get("data") or []:
                if isinstance(point, (list, tuple)) and len(point) >= 2 \
                        and isinstance(point[0], (int, float)) \
                        and isinstance(point[1], (int, float)):
                    x.append(float(point[0]))
                    y.append(float(point[1]))
    if len(x) < 2:
        return payload, (
            "a regression needs at least two numeric points; send `points` as "
            "[{x, y}, ...] (or a series of [x, y] pairs)"
        )
    name = "Observations"
    series = payload.get("series") or []
    if series and isinstance(series[0], dict) and series[0].get("name"):
        name = str(series[0]["name"])
    converted = {
        key: value for key, value in payload.items()
        if key not in ("points", "series", "categories")
    }
    converted["kind"] = "scene"
    converted["panels"] = [{
        "xLabel": payload.get("x_label"),
        "yLabel": payload.get("y_label"),
        "marks": [{"type": "regression", "name": name, "x": x, "y": y}],
    }]
    return converted, None


async def python_chart(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    """Draw a chart from a spec and record it in the Artifact Center."""
    payload = {k: v for k, v in (args or {}).items() if v is not None}
    if str(payload.get("kind") or "").strip().lower() == "regression":
        payload, regression_error = _regression_scene(payload)
        if regression_error is not None:
            return _refusal(CHART_SPEC_INVALID, regression_error)
    preset = payload.pop("preset", None)
    if preset is not None or str(payload.get("kind") or "").strip().lower() == "preset":
        key = str(preset or "").strip().lower()
        if not key or key not in RECIPE_BY_ID:
            return _refusal(
                CHART_SPEC_INVALID,
                f"unknown Plotly chart preset {preset!r}; pass one of the 135 recipe ids from /charts/kinds",
            )
        base = recipe_spec(key)
        base.update({k: v for k, v in payload.items() if k not in ("kind", "preset")})
        payload = base
    try:
        spec = ChartSpec(**payload)
    except Exception as exc:  # noqa: BLE001 - a malformed spec is a refusal
        return _refusal(CHART_SPEC_INVALID, f"that chart cannot be described: {exc}")

    # A chart may NAME its series instead of carrying it: the engine fetches
    # it through the same market gateway every price comes from.
    try:
        spec = await resolve_data_sources(spec, ctx)
    except ChartSourceError as exc:
        return _refusal(exc.code, exc.reason)

    try:
        rendered = render_spec(spec)
    except ChartRenderError as exc:
        if exc.code == CHART_RENDER_UNAVAILABLE:
            return _refusal(
                CHART_RENDER_UNAVAILABLE,
                "the chart engine is not available on this computer right now",
            )
        return _refusal(exc.code, exc.reason)

    entry = register_chart_artifact(ctx, rendered, source_tool="python_chart")
    figure = rendered.to_dict()
    if entry is not None:
        figure["artifactId"] = getattr(entry, "id", None) or getattr(entry, "artifact_id", None)

    title = spec.title or spec.summary()
    lines = [
        f"Drew a {spec.kind} chart: {spec.summary()}.",
        f"Title: {title}." if spec.title else "",
        "A chart is a picture of numbers Eclipse worked out — it is not a source and not a forecast.",
    ]
    text = "\n".join(line for line in lines if line)
    data = {
        "status": "ok",
        "figure": figure,
        # The live figure (vector, interactive) next to the picture.
        **({"chart": rendered.chart} if rendered.chart else {}),
        "spec": spec.to_dict(),
        "artifact": {
            "id": getattr(entry, "id", None) if entry is not None else None,
            "name": rendered.name,
            "bytes": rendered.bytes,
            "sha256": rendered.sha256,
        } if entry is not None else {
            "id": None,
            "name": rendered.name,
            "bytes": rendered.bytes,
            "sha256": rendered.sha256,
        },
    }
    return text, data



async def chart_annotate(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    """Persist/list/remove chart annotations (W22). One store, provenance required."""
    from .annotations import AnnotationError, AnnotationStore

    memory = getattr(ctx, "memory_store", None)
    if memory is None:
        return (
            "ANNOTATION_STORE_UNAVAILABLE: the annotation store is unavailable in this run.",
            {"status": "ERROR", "error": {"code": "ANNOTATION_STORE_UNAVAILABLE"}},
        )
    store = AnnotationStore(memory)
    action = str(args.get("action") or "list").strip().lower()
    try:
        if action == "add":
            record = store.add(
                str(args.get("symbol") or ""),
                str(args.get("timeframe") or "1D"),
                str(args.get("kind") or ""),
                args.get("payload") if isinstance(args.get("payload"), dict) else {},
                label=str(args.get("label") or ""),
                note=str(args.get("note") or ""),
                source=str(args.get("source") or ""),
                is_opinion=bool(args.get("isOpinion", False)),
            )
            return (
                f"Saved {record['kind']} annotation {record['id']} on {record['symbol']} "
                f"({record['timeframe']}).",
                {"status": "OK", "annotation": record},
            )
        if action == "remove":
            removed = store.remove(str(args.get("id") or ""))
            return (
                "Removed the annotation." if removed else "No annotation with that id.",
                {"status": "OK" if removed else "NOT_FOUND", "removed": removed},
            )
        if action == "comment":
            comment = store.add_comment(
                str(args.get("id") or ""),
                str(args.get("body") or ""),
                source=str(args.get("source") or ""),
                is_opinion=bool(args.get("isOpinion", False)),
            )
            return (
                f"Added a comment to annotation {comment['annotationId']}.",
                {"status": "OK", "comment": comment},
            )
        if action == "comments":
            annotation_id = str(args.get("id") or "")
            comments = store.comments(annotation_id)
            return (
                f"{len(comments)} comment(s) on {annotation_id}.",
                {"status": "OK", "comments": comments},
            )
        if action != "list":
            return "ANNOTATION_ACTION_INVALID: action must be add, list, comment, comments or remove.", {"status": "ERROR"}
        records = store.list(
            str(args.get("symbol") or ""),
            str(args.get("timeframe") or "") or None,
        )
        return (
            f"{len(records)} annotation(s) for {str(args.get('symbol') or '').upper()}.",
            {"status": "OK", "annotations": records},
        )
    except AnnotationError as exc:
        return f"{exc.code}: {exc.message}", {"status": "ERROR", "error": {"code": exc.code, "message": exc.message}}
    except Exception as exc:  # noqa: BLE001 - a store error is reported, never a fake success
        return f"ANNOTATION_ERROR: {exc}", {"status": "ERROR"}


def register_chart_tools(registry: ToolRegistry) -> list[str]:
    """Register the chart engine's agent tools."""
    registry.register(ToolDefinition(
        name="python_chart",
        description=(
            "Draw a chart from the numbers you have. Give the chart's kind and its data — "
            "the engine does the rest (Plotly live figure + matplotlib PNG fallback). Simple "
            "kinds: " + ", ".join(CHART_KINDS) + ". For a linear regression use "
            "`kind: \"regression\"` with `points: [{x, y}, …]`: the engine draws the points, "
            "fits the least-squares line and prints its R-squared. Use `kind: \"scene\"` with "
            "`panels` for composed marks: " + ", ".join(MARK_ORDER) + ". A chart is always "
            "labelled as worked out by Eclipse, never as a source. If the data is missing, "
            "ask for it — never invent a point."
        ),
        input_schema=chart_schema(),
        handler=python_chart,
        permission="read", risk="low", timeout_ms=120_000,
    ))
    registry.register(ToolDefinition(
        name="chart_annotate",
        description=(
            "Save, list or remove persistent chart annotations (horizontal line, price zone, "
            "time marker) and attach comments to one annotation. Every annotation/comment "
            "MUST cite a source or be marked isOpinion=true; unsourced text is refused. "
            "Annotations survive restarts and render on the ECharts price chart."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["add", "list", "comment", "comments", "remove"]},
                "symbol": {"type": "string"},
                "timeframe": {"type": "string", "enum": ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1M", "*"]},
                "kind": {"type": "string", "enum": ["line", "zone", "marker"]},
                "payload": {"type": "object", "description": "line:{price}; zone:{low,high}; marker:{price,time}"},
                "label": {"type": "string"},
                "note": {"type": "string"},
                "source": {"type": "string"},
                "isOpinion": {"type": "boolean"},
                "id": {"type": "string", "description": "annotation id for remove/comment/comments"},
                "body": {"type": "string", "description": "comment text for action=comment"},
            },
            "required": ["action"],
        },
        handler=chart_annotate,
        permission="write", effect="write", risk="low", timeout_ms=30_000,
    ))
    return ["python_chart", "chart_annotate"]


__all__ = [
    "CHART_KINDS",
    "CHART_RENDER_FAILED",
    "CHART_RENDER_UNAVAILABLE",
    "CHART_SPEC_INVALID",
    "chart_annotate",
    "chart_schema",
    "python_chart",
    "register_chart_tools",
]
