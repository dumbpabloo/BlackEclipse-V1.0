"""Chart helpers for library results.

Library adapters return numbers; the agent's answer is better with a picture, so
this module turns a result into the SAME `ChartSpec` the chart engine already
renders. It never invents points: the spec is built only from computed arrays,
and a rendering failure is reported without hiding the numbers.

The returned payload mirrors `python_chart` (`spec`, `figure`, optional live
`chart`), so a caller can embed the figure or hand the spec to `python_chart`.
"""

from __future__ import annotations

from typing import Any, Optional, Sequence

import numpy as np

from ..charts.spec import ChartSpec
from .validation import finite_float


def _figure(spec: ChartSpec, ctx: Any, source_tool: str) -> dict[str, Any]:
    try:
        from ..charts.service import register_chart_artifact, render_spec  # noqa: PLC0415

        rendered = render_spec(spec)
        entry = register_chart_artifact(ctx, rendered, source_tool=source_tool)
        figure = rendered.to_dict()
        if entry is not None:
            figure["artifactId"] = (getattr(entry, "id", None)
                                    or getattr(entry, "artifact_id", None))
        return {
            "spec": spec.to_dict(),
            "figure": figure,
            **({"chart": rendered.chart} if rendered.chart else {}),
            "artifact": {
                "id": getattr(entry, "id", None) if entry is not None else None,
                "name": rendered.name,
                "sha256": rendered.sha256,
            },
        }
    except Exception as exc:  # noqa: BLE001 - a missing renderer never hides numbers
        return {
            "spec": spec.to_dict(),
            "figure": None,
            "error": {"code": "CHART_UNAVAILABLE",
                      "message": f"{type(exc).__name__}: {exc}"},
        }


def line(ctx: Any, *, title: str, series: Sequence[tuple[str, Sequence[float]]],
         categories: Optional[Sequence[str]] = None,
         x_label: Optional[str] = None, y_label: Optional[str] = None,
         source_tool: str = "ql_indicators", note: Optional[str] = None) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "kind": "line",
        "title": title[:200],
        "x_label": x_label,
        "y_label": y_label,
        "source": "Eclipse quant-library bridge — computed",
        "footnote": (note or "Computed from the supplied series; not a forecast.")[:300],
        "series": [
            {"name": str(name)[:120],
             "data": [finite_float(v) for v in np.asarray(values, dtype=float).ravel()]}
            for name, values in series
        ],
    }
    if categories is not None:
        payload["categories"] = [str(c)[:120] for c in categories]
    return _figure(ChartSpec(**payload), ctx, source_tool)


def bar(ctx: Any, *, title: str, labels: Sequence[str], values: Sequence[float],
        x_label: Optional[str] = None, y_label: Optional[str] = None,
        source_tool: str = "ql_portfolio", note: Optional[str] = None) -> dict[str, Any]:
    spec = ChartSpec(
        kind="bar", title=title[:200], x_label=x_label, y_label=y_label,
        source="Eclipse quant-library bridge — computed",
        footnote=(note or "Computed from the supplied data.")[:300],
        labels=[str(label)[:60] for label in labels],
        values=[float(v) for v in values],
        series=[{"name": title[:120],
                 "data": [finite_float(v) for v in values]}],
    )
    return _figure(spec, ctx, source_tool)


def histogram(ctx: Any, *, title: str, values: Sequence[float],
              bins: int = 30, source_tool: str = "ql_performance",
              note: Optional[str] = None) -> dict[str, Any]:
    """A histogram is a chart-engine bar spec over computed bin counts."""
    arr = np.asarray(values, dtype=float)
    arr = arr[np.isfinite(arr)]
    if arr.size == 0:
        raise ValueError("no finite values to histogram")
    counts, edges = np.histogram(arr, bins=max(2, min(int(bins), 200)))
    labels = [f"{edges[i]:.4g}..{edges[i + 1]:.4g}" for i in range(counts.size)]
    spec = ChartSpec(
        kind="bar", title=title[:200],
        x_label="bucket", y_label="count",
        source="Eclipse quant-library bridge — computed",
        footnote=(note or "Computed histogram; buckets are data-derived.")[:300],
        labels=labels,
        values=[float(v) for v in counts],
        series=[{"name": "count", "data": [float(v) for v in counts]}],
    )
    return _figure(spec, ctx, source_tool)


__all__ = ["bar", "histogram", "line"]
