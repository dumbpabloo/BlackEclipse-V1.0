"""A chart SCENE — the compositional form of the chart spec.

A fixed list of chart kinds (`line`, `bar`, `pie`, …) can only ever draw the
charts someone thought of. A **scene** can draw any chart: it is a stack of
**panels**, and each panel is a stack of **marks**. A mark is a primitive with
its own data and styling, so a violin, a box plot, a Gantt, a funnel, a
ridgeline or a dual-axis chart is not a new "kind" — it is a composition of the
primitives.

The simple `kind` form stays supported (it is what the common cases use); a
spec with `panels` is drawn as a scene.

The rules are the engine's rules: a mark draws what it is given and never
invents a point, a value or a scale.
"""

from __future__ import annotations

import math
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, field_serializer, field_validator, model_validator

from .spec import _CAMEL, ChartHighlight, ChartReferenceLine

#: Every primitive the engine can draw.
MARK_TYPES = frozenset({
    "line", "area", "bar", "scatter", "band", "rule", "label", "box", "violin",
    "histogram", "errorbar", "heatmap", "pie", "donut", "candlestick",
    "waterfall", "ridge", "stem", "treemap", "sunburst", "funnel", "sankey",
    "scatter3d", "surface",
    # The points, the least-squares line through them, and its R-squared.
    "regression",
    # The extended Plotly 135-chart primitive layer.
    "icicle", "funnelarea", "venn", "density", "ecdf", "histogram2d",
    "contour", "hexbin", "splom", "parcoords", "gantt", "streamgraph",
    "image", "isosurface", "volume", "choropleth", "scattergeo",
    "densitymap", "quiver", "barpolar", "parcats", "chord", "network",
    "carpet", "ternary", "mesh3d", "kpi",
})

MarkType = Literal[
    "line",
    "area",
    "bar",
    "scatter",
    "band",
    "rule",
    "label",
    "box",
    "violin",
    "histogram",
    "errorbar",
    "heatmap",
    "pie",
    "donut",
    "candlestick",
    "waterfall",
    "ridge",
    "stem",
    "treemap",
    "sunburst",
    "funnel",
    "sankey",
    # The 3D family: a point cloud, a surface.
    "scatter3d",
    "surface",
    "regression",
    "icicle",
    "funnelarea",
    "venn",
    "density",
    "ecdf",
    "histogram2d",
    "contour",
    "hexbin",
    "splom",
    "parcoords",
    "gantt",
    "streamgraph",
    "image",
    "isosurface",
    "volume",
    "choropleth",
    "scattergeo",
    "densitymap",
    "quiver",
    "barpolar",
    "parcats",
    "chord",
    "network",
    "carpet",
    "ternary",
    "mesh3d",
    "kpi",
]


class ChartDataSource(BaseModel):
    """WHERE the numbers come from, instead of the numbers themselves.

    A chart of a market series does not need the series typed out: the engine
    fetches it through the same market gateway every other price comes from,
    and the chart is drawn from what the gateway returned. That is what keeps
    a 250-point chart out of the model's mouth - a chart block that spells
    out every price is a long message, and a long message gets truncated.
    """

    model_config = _CAMEL

    #: The instrument to fetch (`AAPL`, `^VIX`, `GC=F`).
    symbol: str = Field(..., min_length=1, max_length=40)
    #: The market the symbol belongs to (`US`). Optional: the gateway resolves
    #: the instrument from its own master.
    market: Optional[str] = Field(default=None, max_length=8)
    #: The bar size (`1d`).
    interval: str = Field(default="1d", max_length=8)
    #: An explicit window. Without one the gateway's default window is used.
    start: Optional[str] = Field(default=None, max_length=20)
    end: Optional[str] = Field(default=None, max_length=20)
    #: Which value the chart draws. The close, by default.
    field: Literal["close", "open", "high", "low", "volume"] = "close"
    #: The series name in the legend.
    name: Optional[str] = Field(default=None, max_length=120)


_X_FIELD_NAMES = ("x", "i", "index", "idx", "time", "date", "period", "t")
_Y_FIELD_NAMES = ("y", "value", "close", "price", "open", "high", "low", "volume", "p", "v")


def _point_fields(value: Any) -> Optional[tuple[Any, Any]]:
    """The (x, y) of a point written as a pair or a named object, or None.

    A field named like an x is the x, one named like a y is the y, and when the
    names say nothing the first two numeric fields are the point, in order.
    Missing scalars are not invented: a field that was not supplied stays None.
    """
    if isinstance(value, (list, tuple)):
        pair = list(value)
        return (pair[0] if pair else None, pair[1] if len(pair) > 1 else None)
    if isinstance(value, dict):
        lowered = {str(key).lower(): item for key, item in value.items()}
        x = next((lowered[name] for name in _X_FIELD_NAMES if name in lowered), None)
        y = next((lowered[name] for name in _Y_FIELD_NAMES if name in lowered), None)
        if x is None or y is None:
            numeric = [
                item for item in value.values()
                if isinstance(item, (int, float)) and not isinstance(item, bool)
            ]
            if len(numeric) >= 2:
                if x is None:
                    x = numeric[0]
                if y is None:
                    y = numeric[1]
            elif len(numeric) == 1 and y is None and x is None:
                y = numeric[0]
        return (x, y)
    return None


class ChartMark(BaseModel):
    """One drawn thing, with its own data and styling."""

    model_config = _CAMEL

    type: str = Field(default="line", max_length=40)
    name: Optional[str] = Field(default=None, max_length=120)

    #: The values along the category (or y) axis. A NUMBER, a label (a 3D
    #: bar's categories), an [x, y] PAIR, or an object with named fields
    #: (`{"i": 1, "close": 188.7}`) - the way a person writes a point.
    #: A pair/object carries its own x (see `_split_pairs`).
    y: list[Optional[float] | str | list[Any] | dict[str, Any]] = Field(default_factory=list)
    #: WHERE these values come from. When it is set, the engine fetches the
    #: series and fills the values itself - the mark does not carry them.
    data_source: Optional[ChartDataSource] = Field(default=None)
    #: The same values under the name a SERIES uses (`data`). An alias for `y`.
    data: list[Optional[float] | str | list[Any] | dict[str, Any]] = Field(default_factory=list)

    @model_validator(mode="after")
    def _split_pairs(self) -> "ChartMark":
        """A point carries its own x.

        A model writes points the way a person does - `[1, 258.45]` or
        `{"i": 1, "close": 188.7}` - so a mark accepts both as well as scalars.
        The point's x becomes the mark's x (unless the mark already has one) and
        its y the value; the mark is then drawn exactly as a mark with separate
        x and y would be. A field named like an x is the x, one named like a y
        is the y, and when the names say nothing the first two numeric fields are
        the point, in order.
        """
        for field in ("y", "data"):
            values = getattr(self, field, None) or []
            if not values or not any(
                isinstance(v, (list, tuple, dict)) for v in values
            ):
                continue
            xs: list[Optional[float] | str] = []
            ys: list[Optional[float] | str] = []
            for value in values:
                point = _point_fields(value)
                if point is None:
                    xs.append(None)
                    ys.append(value if not isinstance(value, (list, tuple, dict)) else None)
                else:
                    xs.append(point[0])
                    ys.append(point[1])
            # Only a REAL x vector is installed: a point with no x must fall
            # back to the index, not to a column of nulls (which would draw
            # nothing and look like a broken chart).
            if not self.x and any(item is not None for item in xs):
                object.__setattr__(self, "x", xs)
            setattr(self, field, ys)
        return self

    @field_validator("type", mode="before")
    @classmethod
    def _known_type(cls, value: Any) -> str:
        """The mark's primitive, normalised.

        A producer may write a synonym (`candles`, `bars`, `doughnut`) — those
        are mapped to the canonical primitive. An UNKNOWN word is kept as-is
        so the renderer can refuse it BY NAME with an honest reason instead of
        quietly drawing a line the producer never asked for.
        """
        raw = str(value or "line").strip().lower()
        aliases = {
            "candles": "candlestick", "candle": "candlestick", "ohlc": "candlestick",
            "bars": "bar", "columns": "bar", "line_chart": "line",
            "doughnut": "donut", "points": "scatter",
            "boxplot": "box", "violinplot": "violin", "area_chart": "area",
            "linear": "regression", "linear_regression": "regression",
            "trend": "regression", "trendline": "regression", "ols": "regression",
            "fit": "regression",
            # The 3D family, under the spellings a producer reaches for.
            "scatter_3d": "scatter3d", "scatter 3d": "scatter3d",
            "points3d": "scatter3d", "3d_scatter": "scatter3d",
            "surface3d": "surface", "surface_3d": "surface",
            "surface 3d": "surface", "3d_surface": "surface", "grid3d": "surface",
        }
        return aliases.get(raw, raw)

    @field_serializer("x")
    def _x_as_given(self, value: list[Any]) -> list[Any]:
        """Write the x vector exactly as validated (numbers stay numbers).

        A union field would otherwise ask pydantic's smart serializer to guess
        a branch and warn on every integer x, which is noise in every chart.
        """
        return list(value or [])

    @property
    def the_values(self) -> list[Optional[float] | str]:
        """The mark's values, whether they arrived as `y` or as `data`."""
        values = self.y or self.data
        # A pair that survived the split (a malformed one) is not a value.
        return [v for v in values if not isinstance(v, list)]
    #: Explicit x values (a scatter, a line over a numeric axis). A NUMBER, or
    #: a label (a 3D bar's categories).
    x: list[Optional[float] | str] = Field(default_factory=list)
    #: A distribution's samples (a box plot, a violin, a histogram).
    values: list[Optional[float]] = Field(default_factory=list)
    #: The band's lower/upper edges (a forecast band, an error bar).
    lower: list[Optional[float]] = Field(default_factory=list)
    upper: list[Optional[float]] = Field(default_factory=list)
    #: A matrix of cells (a heatmap) or the OHLC rows (a candlestick).
    matrix: list[list[float]] = Field(default_factory=list)
    #: The slice labels (a pie/donut).
    labels: list[str] = Field(default_factory=list)

    color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    alpha: float = Field(default=1.0, ge=0.0, le=1.0)
    width: Optional[float] = Field(default=None, gt=0)
    #: `solid`, `dashed` or `dotted`.
    style: Optional[Literal["solid", "dashed", "dotted"]] = None
    #: Fill the area under a line (a line mark with `fill: true`).
    fill: bool = False
    #: A text label drawn at the mark's position.
    label: Optional[str] = Field(default=None, max_length=200)
    #: Which value axis the mark belongs to (a dual-axis chart).
    y_axis: Literal["left", "right"] = "left"
    #: The stack the mark joins (marks with the same stack name stack together).
    stack: Optional[str] = Field(default=None, max_length=60)
    #: The histogram's bin count.
    bins: Optional[int] = Field(default=None, ge=1, le=200)
    #: The scatter's point sizes.
    sizes: list[Optional[float]] = Field(default_factory=list)
    #: The row/column labels (a heatmap).
    row_labels: list[str] = Field(default_factory=list)
    col_labels: list[str] = Field(default_factory=list)
    #: The parent of each node (a treemap/sunburst: "" is the root).
    parents: list[str] = Field(default_factory=list)
    #: Per-item colours (a treemap's tiles, a sunburst's branches).
    colors: list[Optional[str]] = Field(default_factory=list)
    #: A sankey's links: the source node index, the target node index, the weight.
    sources: list[int] = Field(default_factory=list)
    targets: list[int] = Field(default_factory=list)
    weights: list[float] = Field(default_factory=list)
    #: The third dimension (a 3D mark's z).
    z: list[Optional[float]] = Field(default_factory=list)


class ChartPanel(BaseModel):
    """One panel of a scene: its own axes, its own marks."""

    model_config = _CAMEL

    title: Optional[str] = Field(default=None, max_length=200)
    x_label: Optional[str] = Field(default=None, max_length=120)
    y_label: Optional[str] = Field(default=None, max_length=120)
    marks: list[ChartMark] = Field(default_factory=list)
    #: How the value axis is written.
    value_format: Optional[Literal["percent", "currency", "compact", "r", "number"]] = None
    #: Draw the value axis on a log scale.
    log_scale: bool = False
    #: The panel's height relative to the others.
    height: Optional[float] = Field(default=None, gt=0)
    #: Named horizontal lines for this panel.
    reference_lines: list[ChartReferenceLine] = Field(default_factory=list)
    #: Shaded spans of the category axis.
    highlights: list[ChartHighlight] = Field(default_factory=list)


def _axis(values: list[Any]) -> list[float]:
    out: list[float] = []
    for value in values or []:
        try:
            out.append(float(value))
        except (TypeError, ValueError):
            out.append(float("nan"))
    return out


def surface_grid(mark: ChartMark) -> Optional[tuple[list[float], list[float], list[list[float]]]]:
    """The (x, y, z-rows) grid of a `surface` mark, or None.

    Two shapes are accepted because both are natural ways to write a surface:

    * `matrix` — the rows of z, with optional `x`/`y` axis vectors; and
    * a FLAT `z` — what a model writes for an x-by-y parameter sweep
      (`x` = 10 values, `y` = 10 values, `z` = 100 values). A flat z is
      reshaped row-major (y-major), matching the order the sweep was written.
    """
    x = _axis(mark.x)
    y = _axis(mark.y)
    z = _axis(mark.z)

    matrix = [[float(v) for v in row] for row in (mark.matrix or []) if row]
    if len(matrix) >= 2:
        cols = max(len(row) for row in matrix)
        if cols >= 2:
            rows = [
                row + [float("nan")] * (cols - len(row)) for row in matrix
            ]
            xs = x[:cols] if len(x) >= cols else [float(i) for i in range(cols)]
            ys = y[:len(rows)] if len(y) >= len(rows) else [float(i) for i in range(len(rows))]
            return xs, ys, rows

    if len(z) < 4:
        return None
    if x and y and len(x) * len(y) == len(z):
        rows = [z[i * len(x):(i + 1) * len(x)] for i in range(len(y))]
        return x, y, rows

    side = math.isqrt(len(z))
    if side >= 2 and side * side == len(z):
        axis = [float(i) for i in range(side)]
        rows = [z[i * side:(i + 1) * side] for i in range(side)]
        return axis, axis, rows
    return None


def _numeric_list(values: list[Any]) -> list[float]:
    out: list[float] = []
    for value in values or []:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            out.append(float(value))
    return out


def mark_problem(mark: ChartMark) -> Optional[str]:
    """Why a mark cannot be drawn, or None when its data is sufficient.

    A mark with no data used to draw nothing and leave an empty panel under the
    title of a chart. The engine refuses it by name instead: the caller gets a
    named reason (``CHART_SPEC_INVALID``) rather than a blank picture.
    """
    kind = mark.type
    if kind not in MARK_TYPES:
        return (
            f"unknown mark type {kind!r}; a mark's primitive is one of: "
            + ", ".join(sorted(MARK_TYPES))
        )
    series_values = _numeric_list(list(mark.the_values or []))
    values = _numeric_list(list(mark.values or []))

    if kind in ("line", "area", "bar", "scatter", "ridge", "stem", "waterfall"):
        if not series_values and not values:
            return f"a {kind} mark needs numeric values in `y` (or `values`)"
        return None
    if kind == "band":
        lower = _numeric_list(list(mark.lower or []))
        upper = _numeric_list(list(mark.upper or []))
        if len(lower) < 2 or len(upper) < 2:
            return "a band mark needs `lower` and `upper` edges (at least two points each)"
        return None
    if kind == "rule":
        raw = mark.the_values or []
        if not raw or not _numeric_list([raw[0]]):
            return "a rule mark needs a numeric line value in `y`"
        return None
    if kind == "label":
        if not (mark.label or "").strip():
            return "a label mark needs `label` text"
        if not mark.x or not series_values:
            return "a label mark needs `x` and `y` positions"
        return None
    if kind in ("box", "violin"):
        samples = values or series_values
        if len(samples) < 2:
            return f"a {kind} mark needs at least two numeric `values` samples"
        return None
    if kind == "histogram":
        samples = values or series_values
        if not samples:
            return "a histogram mark needs numeric `values` samples"
        return None
    if kind == "errorbar":
        if not series_values:
            return "an errorbar mark needs numeric `y` values"
        if not _numeric_list(list(mark.lower or [])) or not _numeric_list(list(mark.upper or [])):
            return "an errorbar mark needs `lower` and `upper` bounds"
        return None
    if kind == "heatmap":
        rows = [row for row in (mark.matrix or []) if row]
        if not rows:
            return "a heatmap mark needs a non-empty `matrix`"
        widths = {len(row) for row in rows}
        if len(widths) > 1:
            return "every row of a heatmap mark must have the same length"
        return None
    if kind in ("pie", "donut"):
        slices = values or series_values
        if not slices:
            return f"a {kind} mark needs numeric `values`"
        if mark.labels and len(mark.labels) != len(slices):
            return (
                f"a {kind} mark needs one label per value "
                f"({len(mark.labels)} labels, {len(slices)} values)"
            )
        return None
    if kind == "candlestick":
        rows = [row for row in (mark.matrix or []) if isinstance(row, (list, tuple))]
        if not rows:
            return "a candlestick mark needs OHLC rows in `matrix`"
        if any(len(row) < 4 or len(_numeric_list(list(row[:4]))) < 4 for row in rows):
            return "each candlestick row needs four numeric [open, high, low, close] values"
        return None
    if kind in ("treemap", "sunburst"):
        samples = values or series_values
        if not mark.labels or not samples:
            return f"a {kind} mark needs `labels` and `values`"
        if len(mark.labels) != len(samples):
            return (
                f"a {kind} mark needs one label per value "
                f"({len(mark.labels)} labels, {len(samples)} values)"
            )
        if mark.parents and len(mark.parents) != len(mark.labels):
            return (
                f"a {kind} mark needs one parent per label "
                f"({len(mark.parents)} parents, {len(mark.labels)} labels)"
            )
        return None
    if kind == "funnel":
        stages = values or series_values
        if not stages:
            return "a funnel mark needs numeric `values`"
        if mark.labels and len(mark.labels) != len(stages):
            return (
                "a funnel mark needs one label per value "
                f"({len(mark.labels)} labels, {len(stages)} values)"
            )
        return None
    if kind == "sankey":
        if not mark.labels:
            return "a sankey mark needs node `labels`"
        if not mark.sources or not mark.targets or not mark.weights:
            return "a sankey mark needs `sources`, `targets` and `weights` links"
        if not (len(mark.sources) == len(mark.targets) == len(mark.weights)):
            return "a sankey mark needs one source, target and weight per link"
        upper = len(mark.labels) - 1
        if any(source < 0 or source > upper for source in mark.sources) or any(
            target < 0 or target > upper for target in mark.targets
        ):
            return "a sankey link index is outside its node `labels`"
        return None
    if kind == "scatter3d":
        xs = mark.x or []
        ys = mark.y or []
        zs = mark.z or []
        if not xs or not ys or not zs:
            return "a scatter3d mark needs `x`, `y` and `z`"
        if not _numeric_list(list(zs)):
            return "a scatter3d mark needs numeric `z` values"
        return None
    if kind == "surface":
        if surface_grid(mark) is None:
            return "a surface mark needs a grid: `matrix`, or `x`/`y` plus a flat `z`"
        return None
    if kind == "regression":
        xs = mark.x or []
        ys = list(mark.the_values or [])
        pairs = [
            (x, y) for x, y in zip(xs, ys)
            if isinstance(x, (int, float)) and not isinstance(x, bool)
            and isinstance(y, (int, float)) and not isinstance(y, bool)
        ]
        if not pairs:
            return "a regression mark needs numeric `[x, y]` points"
        return None
    if kind in ("icicle", "funnelarea"):
        samples = values or series_values
        if not mark.labels or not samples:
            return f"a {kind} mark needs `labels` and `values`"
        if len(mark.labels) != len(samples):
            return f"a {kind} mark needs one label per value"
        return None
    if kind in ("density", "ecdf", "streamgraph", "carpet", "densitymap"):
        if not series_values and not values and not (mark.x or []):
            return f"a {kind} mark needs numeric values"
        return None
    if kind in ("histogram2d", "hexbin", "parcoords", "splom", "image", "contour", "isosurface", "volume"):
        if mark.matrix:
            return None
        if kind in ("histogram2d", "hexbin", "quiver") or (mark.x and mark.the_values):
            if mark.x and (mark.the_values or mark.y):
                return None
        return f"a {kind} mark needs `matrix` or `x`/`y` data"
    if kind == "venn":
        if not mark.labels or (not values and not series_values):
            return "a venn mark needs set `labels` and `values`"
        return None
    if kind == "gantt":
        if not series_values and not values:
            return "a gantt mark needs task durations in `y`"
        return None
    if kind in ("choropleth", "scattergeo"):
        if kind == "scattergeo":
            if not mark.x or not mark.y:
                return "a scattergeo mark needs longitude `x` and latitude `y`"
            return None
        if not mark.labels or (not values and not series_values and not mark.matrix):
            return "a choropleth mark needs region `labels` and `values`"
        return None
    if kind == "quiver":
        if not mark.x or not mark.y or not mark.lower or not mark.upper:
            return "a quiver mark needs `x`, `y`, `lower` (dx) and `upper` (dy)"
        return None
    if kind == "barpolar":
        if not values and not series_values:
            return "a barpolar mark needs radial `values`"
        return None
    if kind == "parcats":
        if not mark.labels and not mark.matrix:
            return "a parcats mark needs `labels` or `matrix` categories"
        return None
    if kind in ("chord", "network"):
        if not mark.labels:
            return f"a {kind} mark needs node `labels`"
        if not mark.sources or not mark.targets:
            return f"a {kind} mark needs `sources` and `targets` links"
        return None
    if kind == "ternary":
        if not mark.matrix:
            return "a ternary mark needs `matrix` rows [a, b, c]"
        return None
    if kind == "mesh3d":
        if not (mark.matrix or mark.z):
            return "a mesh3d mark needs `matrix` or `z` grid"
        return None
    if kind == "kpi":
        if not series_values and not values:
            return "a kpi mark needs a numeric value"
        return None
    return None


__all__ = ["ChartMark", "ChartPanel", "MarkType", "mark_problem", "surface_grid"]
