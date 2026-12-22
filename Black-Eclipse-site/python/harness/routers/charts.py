"""The chart route group — draw a chart from a spec.

The front door (Next.js) is the only caller: it validates the request, calls
this route, and hands the browser the recorded artifact. The route never
serves a file from a caller-supplied path — the picture is drawn here, then
recorded in the Artifact Center, and the browser fetches it back through the
artifact route like any other produced file.

Every route carries `require_operator`, exactly as the artifact route group
does: a directly reachable runtime must not draw pictures for an
unauthenticated caller.
"""

from __future__ import annotations

import base64
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException

from ..charts.codegen import generate_source
from ..charts.render import (
    CHART_RENDER_FAILED,
    CHART_RENDER_UNAVAILABLE,
    CHART_SPEC_INVALID,
    ChartRenderError,
)
from ..charts.service import chart_health, register_chart_artifact, render_spec
from ..charts.source import ChartSourceError, resolve_data_sources
from ..charts.spec import ChartSpec
from ..deps import require_operator, service

router = APIRouter(tags=["charts"])


def _market_ctx() -> Any:
    """The context a chart's named source is fetched through.

    Outside a run the gateway has no bridge (it is bound per run), so the
    server bridge is bound here: a chart that names its series is drawn from
    the same market data a quote would come from.
    """
    gateway = getattr(service, "server_market_gateway", None)
    if callable(gateway):
        gateway = gateway()
    if gateway is None:
        return service
    return _GatewayCtx(service, gateway)


class _GatewayCtx:
    """A tiny context that carries the gateway the chart's source needs."""

    def __init__(self, ctx: Any, gateway: Any) -> None:
        self._ctx = ctx
        self.market_gateway = gateway

    def __getattr__(self, name: str) -> Any:
        return getattr(self._ctx, name)


def _spec_body(body: dict[str, Any]) -> dict[str, Any]:
    """Drop the front-door transport flag before validating a chart spec.

    The native proxy injects `operator: true` into authorized JSON mutations.
    That flag authenticates the HTTP request; it is not a ChartSpec field, and
    `ChartSpec` forbids extra inputs.
    """
    return {key: value for key, value in body.items() if key != "operator"}


@router.post("/charts/render")
async def render_chart_route(
    body: dict[str, Any] = Body(...),
    _: None = Depends(require_operator),
) -> dict[str, Any]:
    """Draw a chart and record it in the Artifact Center.

    The body IS the chart spec — the same contract the `python_chart` tool
    takes, so there is exactly one shape to learn and one validator. A spec
    that does not satisfy its kind is a 400 with the missing part named; a
    missing matplotlib is a 503 (the picture cannot be drawn here); anything
    else that goes wrong is a 500 that says what failed.
    """
    try:
        spec = ChartSpec(**_spec_body(body))
    except Exception as exc:  # noqa: BLE001 - a malformed spec is a bad request
        raise HTTPException(
            status_code=400,
            detail={"code": CHART_SPEC_INVALID, "message": str(exc)},
        ) from exc

    # A chart may NAME its series instead of carrying it. The engine fetches
    # it through the same market gateway every price comes from, so a 250-point
    # chart never has to travel inside a message.
    try:
        spec = await resolve_data_sources(spec, _market_ctx())
    except ChartSourceError as exc:
        raise HTTPException(
            status_code=503,
            detail={"code": exc.code, "message": exc.reason},
        ) from exc

    try:
        rendered = render_spec(spec)
    except ChartRenderError as exc:
        status = 503 if exc.code == CHART_RENDER_UNAVAILABLE else 500
        raise HTTPException(
            status_code=status,
            detail={"code": exc.code, "message": exc.reason},
        ) from exc

    ctx = service
    entry = register_chart_artifact(ctx, rendered, source_tool="chart_render")
    figure = rendered.to_dict()
    artifact_id = getattr(entry, "id", None) if entry is not None else None
    if artifact_id:
        figure["artifactId"] = artifact_id
    payload: dict[str, Any] = {
        "status": "OK",
        "figure": figure,
        # The LIVE chart: a Plotly figure the browser renders (vector, zoomable).
        **({"chart": rendered.chart} if rendered.chart else {}),
        "artifact": {
            "id": artifact_id,
            "name": rendered.name,
            "bytes": rendered.bytes,
            "sha256": rendered.sha256,
            # The browser fetches the picture back through the artifact route;
            # the chart engine never serves bytes from a caller-supplied path.
            "downloadUrl": f"/artifacts/{artifact_id}/download" if artifact_id else None,
        },
    }
    if not artifact_id:
        # The Artifact Center is best-effort (a locked/absent database must not
        # make a drawn chart disappear). When the picture could not be stored,
        # return it inline so the UI still shows the chart; the artifact URL is
        # simply absent. A chart is never replaced by a "could not be stored"
        # error box when the bytes exist.
        payload["image"] = {
            "mimeType": "image/png",
            "data": base64.b64encode(rendered.png).decode("ascii"),
        }
    return payload


@router.post("/charts/code")
async def chart_code_route(
    body: dict[str, Any] = Body(...),
    _: None = Depends(require_operator),
) -> dict[str, Any]:
    """Return an editable matplotlib starting script for a chart spec.

    The spec is validated and its named series are resolved exactly as the render
    route does, so the generated program reads the SAME numbers the picture was
    drawn from. The script is a starting point; `unsupported` names anything the
    template could not reproduce.
    """
    try:
        spec = ChartSpec(**_spec_body(body))
    except Exception as exc:  # noqa: BLE001 - a malformed spec is a bad request
        raise HTTPException(
            status_code=400,
            detail={"code": CHART_SPEC_INVALID, "message": str(exc)},
        ) from exc
    try:
        spec = await resolve_data_sources(spec, _market_ctx())
    except ChartSourceError as exc:
        raise HTTPException(
            status_code=503,
            detail={"code": exc.code, "message": exc.reason},
        ) from exc

    source, unsupported = generate_source(spec)
    # The resolved spec rides along: a chart that NAMED its series now carries
    # the fetched data, so the cell's `inputs["chart"]` matches the script.
    return {
        "status": "OK",
        "source": source,
        "unsupported": unsupported,
        "spec": spec.to_dict(),
    }


@router.get("/charts/health")
async def chart_engine_health(_: None = Depends(require_operator)) -> dict[str, Any]:
    """Whether THIS runtime can draw, and with which interpreter.

    Constant-time (module-spec lookups, no imports), so it can be probed by the
    front door and the doctor without drawing a chart.
    """
    return chart_health()


async def _chart_catalog_payload() -> dict[str, Any]:
    from ..charts.catalog import catalog_payload  # noqa: PLC0415
    from ..charts.plotly_catalog import catalog_payload as plotly_catalog_payload  # noqa: PLC0415

    return {"status": "OK", **catalog_payload(), **plotly_catalog_payload()}


@router.get("/charts/kinds")
async def list_chart_kinds(_: None = Depends(require_operator)) -> dict[str, Any]:
    """The chart kinds, scene marks and 135 Plotly recipes the engine can draw."""
    return await _chart_catalog_payload()


@router.get("/charts/catalog")
async def list_chart_catalog(_: None = Depends(require_operator)) -> dict[str, Any]:
    """Alias for the complete chart discovery catalogue."""
    return await _chart_catalog_payload()


def _annotation_store() -> Any:
    from ..charts.annotations import AnnotationStore

    memory = getattr(service, "store", None)
    if memory is None:
        raise HTTPException(status_code=503, detail={"code": "ANNOTATION_STORE_UNAVAILABLE"})
    return AnnotationStore(memory)


@router.get("/charts/annotations")
async def list_annotations(
    symbol: str, timeframe: str = "", _: None = Depends(require_operator),
) -> dict[str, Any]:
    """Annotations for a symbol (optionally one timeframe; `*` always applies)."""
    from ..charts.annotations import AnnotationError

    try:
        records = _annotation_store().list(symbol, timeframe or None)
    except AnnotationError as exc:
        raise HTTPException(status_code=422, detail={"code": exc.code, "message": exc.message}) from exc
    return {"status": "OK", "annotations": records}


@router.post("/charts/annotations")
async def add_annotation(
    body: dict[str, Any] = Body(...), _: None = Depends(require_operator),
) -> dict[str, Any]:
    from ..charts.annotations import AnnotationError

    store = _annotation_store()
    try:
        record = store.add(
            str(body.get("symbol") or ""),
            str(body.get("timeframe") or "1D"),
            str(body.get("kind") or ""),
            body.get("payload") if isinstance(body.get("payload"), dict) else {},
            label=str(body.get("label") or ""),
            note=str(body.get("note") or ""),
            source=str(body.get("source") or ""),
            is_opinion=bool(body.get("isOpinion", False)),
        )
    except AnnotationError as exc:
        raise HTTPException(status_code=422, detail={"code": exc.code, "message": exc.message}) from exc
    return {"status": "OK", "annotation": record}


@router.delete("/charts/annotations/{annotation_id}")
async def remove_annotation(
    annotation_id: str, _: None = Depends(require_operator),
) -> dict[str, Any]:
    removed = _annotation_store().remove(annotation_id)
    if not removed:
        raise HTTPException(status_code=404, detail={"code": "ANNOTATION_NOT_FOUND"})
    return {"status": "OK", "removed": annotation_id}


@router.get("/charts/annotations/{annotation_id}/comments")
async def list_annotation_comments(
    annotation_id: str, _: None = Depends(require_operator),
) -> dict[str, Any]:
    return {"status": "OK", "comments": _annotation_store().comments(annotation_id)}


@router.post("/charts/annotations/{annotation_id}/comments")
async def add_annotation_comment(
    annotation_id: str, body: dict[str, Any] = Body(...), _: None = Depends(require_operator),
) -> dict[str, Any]:
    from ..charts.annotations import AnnotationError

    try:
        comment = _annotation_store().add_comment(
            annotation_id,
            str(body.get("body") or ""),
            source=str(body.get("source") or ""),
            is_opinion=bool(body.get("isOpinion", False)),
        )
    except AnnotationError as exc:
        status = 404 if exc.code == "ANNOTATION_NOT_FOUND" else 422
        raise HTTPException(status_code=status, detail={"code": exc.code, "message": exc.message}) from exc
    return {"status": "OK", "comment": comment}


@router.get("/charts/plotly")
def plotly_bundle() -> Any:
    """Serve the installed plotly.min.js bundle for the inline chart viewer."""
    import os

    from fastapi.responses import FileResponse, JSONResponse

    try:
        import plotly  # noqa: PLC0415

        path = os.path.join(
            os.path.dirname(plotly.__file__), "package_data", "plotly.min.js",
        )
    except Exception:  # noqa: BLE001 - missing optional package is honest 503
        path = ""
    if not path or not os.path.isfile(path):
        return JSONResponse(
            {"status": "UNAVAILABLE", "error": "the chart library is not installed"},
            status_code=503,
        )
    return FileResponse(
        path,
        media_type="application/javascript; charset=utf-8",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


__all__ = ["router"]
