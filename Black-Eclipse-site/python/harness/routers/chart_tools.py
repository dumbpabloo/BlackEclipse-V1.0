"""Chart Tools route group (`/chart-tools/*`)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request

from ..chart_tools.service import ChartToolError
from ..deps import require_operator, service

router = APIRouter(tags=["chart-tools"])


def _svc():
    svc = getattr(service, "chart_tools", None)
    if svc is None:
        from ..chart_tools.bootstrap import install_chart_tools_layer  # noqa: PLC0415

        install_chart_tools_layer(service)
        svc = getattr(service, "chart_tools", None)
    if svc is None:
        raise HTTPException(status_code=503, detail="Chart Tool runtime unavailable")
    return svc


def _raise(exc: Exception) -> None:
    if isinstance(exc, ChartToolError):
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message, "issues": exc.issues},
        )
    raise HTTPException(status_code=500, detail=str(exc))


async def _body(request: Request) -> dict[str, Any]:
    try:
        data = await request.json()
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="invalid JSON body")
    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="body must be an object")
    return data


@router.get("/chart-tools/capabilities")
def chart_tools_capabilities(_: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_svc().capabilities()}
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.get("/chart-tools/catalog")
def chart_tools_catalog(_: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "catalog": _svc().catalog()}
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.get("/chart-tools/state")
def chart_tools_state_get(_: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        state = _svc().get_state()
        return {"success": True, "state": state}
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/state")
async def chart_tools_state_post(request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        body = await _body(request)
        state = body.get("state") if isinstance(body.get("state"), dict) else body
        return {"success": True, **_svc().set_state(state)}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.get("/chart-tools")
def chart_tools_list(_: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_svc().snapshot()}
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools")
async def chart_tools_create(request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_svc().create(await _body(request))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/attach")
async def chart_tools_attach(request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_svc().attach(await _body(request))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/detach")
async def chart_tools_detach(request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_svc().detach(await _body(request))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.get("/chart-tools/layout")
def chart_tools_layout_get(_: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_svc().layout_get()}
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/layout")
async def chart_tools_layout_update(request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        body = await _body(request)
        payload = body.get("patch") if isinstance(body.get("patch"), dict) else body
        return {"success": True, **_svc().layout_update(payload)}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/layout/ack")
async def chart_tools_layout_ack(request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        body = await _body(request)
        return {"success": True, **_svc().layout_ack(body.get("revision"))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/{slug}/compute")
async def chart_tools_compute(slug: str, request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        body = await _body(request)
        return {"success": True, **_svc().compute_model(slug, body)}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/{slug}/preview")
async def chart_tools_preview(slug: str, request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        body = await _body(request)
        return {"success": True, **_svc().preview(slug, body.get("version"))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.get("/chart-tools/{slug}")
def chart_tools_get(slug: str, version: str | None = None, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        svc = _svc()
        return {"success": True, "tool": svc.get_tool(slug, version), "versions": svc.list_versions(slug)}
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/{slug}/update")
async def chart_tools_update(slug: str, request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_svc().update(slug, await _body(request))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/{slug}/activate")
async def chart_tools_activate(slug: str, request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        body = await _body(request)
        return {"success": True, **_svc().activate(slug, body.get("version"))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.post("/chart-tools/{slug}/rollback")
async def chart_tools_rollback(slug: str, request: Request, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        body = await _body(request)
        return {"success": True, **_svc().rollback(slug, str(body.get("version") or ""))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        _raise(exc)


@router.delete("/chart-tools/{slug}")
def chart_tools_delete(slug: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_svc().delete(slug)}
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
