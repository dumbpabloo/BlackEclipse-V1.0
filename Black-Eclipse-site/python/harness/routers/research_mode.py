"""Operator-gated HTTP surface for native Research Mode (`/autonomy/research/*`)."""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..deps import require_operator, service
from ..research_mode.model import ResearchError

router = APIRouter(tags=["research-mode"])


def _research():
    svc = getattr(service, "research", None)
    if svc is None:
        from ..research_mode.bootstrap import install_research_layer  # noqa: PLC0415

        svc = install_research_layer(service)
    if svc is None:
        raise HTTPException(status_code=503, detail="Research Mode runtime is unavailable")
    return svc


def _fail(exc: Exception) -> HTTPException:
    code = str(getattr(exc, "code", "RESEARCH_ERROR"))
    message = str(getattr(exc, "message", str(exc)))
    if code.endswith("NOT_FOUND"):
        status = 404
    elif code in {
        "RESEARCH_DISABLED", "RESEARCH_ALREADY_ACTIVE", "RESEARCH_DRIVER_BUSY",
        "RESEARCH_NOT_ACTIVE", "RESEARCH_NOT_PAUSED",
    }:
        status = 409
    else:
        status = 400
    return HTTPException(status_code=status, detail={"code": code, "message": message})


class StartBody(BaseModel):
    goal: str = Field(min_length=1, max_length=500)
    budget: dict[str, Any] = Field(default_factory=dict)
    workspaceId: Optional[str] = None  # noqa: N815
    reviewerModel: Optional[str] = Field(default=None, max_length=200)  # noqa: N815
    provider: Optional[str] = Field(default=None, max_length=100)
    model: Optional[str] = Field(default=None, max_length=200)
    baseUrl: Optional[str] = Field(default=None, max_length=500)  # noqa: N815


class ReasonBody(BaseModel):
    reason: str = Field(default="", max_length=500)


@router.post("/autonomy/research/sessions/{session_id}/start")
def research_start(session_id: str, body: StartBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    model = None
    if body.provider or body.model:
        model = {"provider": body.provider or "", "model": body.model or "", "baseUrl": body.baseUrl or ""}
    try:
        result = _research().start(
            session_id, body.goal, budget=body.budget,
            workspace_id=body.workspaceId, reviewer_model=body.reviewerModel,
            model_settings=model, started_by="operator",
        )
    except ResearchError as exc:
        raise _fail(exc) from exc
    return {"success": True, **result}


@router.get("/autonomy/research/sessions/{session_id}")
def research_status(session_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, **_research().status(session_id)}
    except ResearchError as exc:
        raise _fail(exc) from exc


@router.post("/autonomy/research/sessions/{session_id}/pause")
def research_pause(session_id: str, body: Optional[ReasonBody] = None, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        result = _research().pause(session_id, reason=(body.reason if body else "operator paused") or "operator paused")
    except ResearchError as exc:
        raise _fail(exc) from exc
    return {"success": True, **result}


@router.post("/autonomy/research/sessions/{session_id}/resume")
def research_resume(session_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        result = _research().resume(session_id)
    except ResearchError as exc:
        raise _fail(exc) from exc
    return {"success": True, **result}


@router.post("/autonomy/research/sessions/{session_id}/stop")
def research_stop(session_id: str, body: Optional[ReasonBody] = None, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        result = _research().stop(
            session_id, reason=(body.reason if body else "operator stopped") or "operator stopped",
            by="operator",
        )
    except ResearchError as exc:
        raise _fail(exc) from exc
    return {"success": True, **result}


@router.get("/autonomy/research/grants")
def research_grants(limit: int = 50, _: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"success": True, **_research().grants_view(limit=limit)}


@router.post("/autonomy/research/grants/{grant_id}/revoke")
def research_grant_revoke(
    grant_id: str, body: Optional[ReasonBody] = None, _: bool = Depends(require_operator),
) -> dict[str, Any]:
    try:
        result = _research().revoke_grant(
            grant_id,
            by="operator",
            reason=(body.reason if body else "") or "operator revoked grant from permissions UI",
        )
    except ResearchError as exc:
        raise _fail(exc) from exc
    return {"success": True, **result}


@router.get("/autonomy/research/sessions/{session_id}/turns")
def research_turns(session_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    data = _research().status(session_id)
    return {"success": True, "turns": data.get("turns") or []}


@router.get("/autonomy/research/sessions/{session_id}/reviews")
def research_reviews(session_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    data = _research().status(session_id)
    return {"success": True, "reviews": data.get("reviews") or []}


__all__ = ["router"]
