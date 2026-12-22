"""Operator-gated HTTP surface for experiments, verified metrics/views and swarms."""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..deps import require_operator, service
from ..experiments.bootstrap import experiments_for
from ..experiments.compute import ComputeError
from ..experiments.metrics import MetricError
from ..experiments.service import ExperimentError
from ..experiments.swarm import SwarmError
from ..experiments.views import ViewError

router = APIRouter(tags=["experiments"])


def _exp():
    return experiments_for(service)


def _swarm():
    _exp()
    sw = getattr(service, "swarms", None)
    if sw is None:
        raise HTTPException(status_code=503, detail="swarm runtime unavailable")
    return sw


def _fail(exc: Exception) -> None:
    code = getattr(exc, "code", "ERROR")
    msg = getattr(exc, "message", str(exc))
    status = 404 if code.endswith("NOT_FOUND") else 400
    raise HTTPException(status_code=status, detail={"code": code, "message": msg})


class ExperimentBody(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    hypothesis: str = ""
    parentId: Optional[str] = None  # noqa: N815
    branch: Optional[str] = None
    commit: Optional[str] = None
    runCommand: list[str] = Field(default_factory=list)  # noqa: N815
    workspaceId: Optional[str] = None  # noqa: N815
    workspaceRootId: Optional[str] = None  # noqa: N815
    description: str = ""
    tags: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class RunBody(BaseModel):
    command: Optional[list[str]] = None
    root: Optional[str] = None
    commit: Optional[str] = None
    snapshotFiles: Optional[list[str]] = None  # noqa: N815
    backend: str = "local"
    timeoutSeconds: int = Field(default=300, ge=1, le=3600)  # noqa: N815
    force: bool = False
    execute: bool = True
    queued: bool = False


class CancelBody(BaseModel):
    reason: str = "operator cancelled"


class MetricBody(BaseModel):
    runId: str = Field(min_length=1)  # noqa: N815
    name: str = Field(min_length=1, max_length=80)
    value: Optional[float] = None
    locator: Any
    unit: Optional[str] = None
    step: Optional[int] = None
    epoch: Optional[int] = None
    root: Optional[str] = None
    direction: str = "higher"


class ViewBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: str = "table"
    spec: dict[str, Any] = Field(default_factory=dict)


class SwarmBody(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    objective: str = Field(min_length=1, max_length=4000)
    roster: list[str] = Field(min_length=1)
    envelope: dict[str, Any] = Field(default_factory=dict)
    rootRunId: Optional[str] = None  # noqa: N815
    metadata: dict[str, Any] = Field(default_factory=dict)


class ApproveBody(BaseModel):
    approvedBy: str = Field(min_length=1, max_length=80)  # noqa: N815
    approve: bool = True


class DispatchBody(BaseModel):
    agentId: str = Field(min_length=1)  # noqa: N815
    objective: str = Field(min_length=1)
    taskId: Optional[str] = None  # noqa: N815
    spendUsd: float = Field(default=0.0, ge=0.0)  # noqa: N815


class CompleteBody(BaseModel):
    status: str = "COMPLETED"
    computeSpendUsd: float = Field(default=0.0, ge=0.0)  # noqa: N815


class DirectorBody(BaseModel):
    action: str = Field(min_length=1)
    reason: str = ""
    agentId: Optional[str] = None  # noqa: N815
    taskId: Optional[str] = None  # noqa: N815
    spendUsd: float = Field(default=0.0, ge=0.0)  # noqa: N815


class ClaimBody(BaseModel):
    agentId: str = Field(min_length=1)  # noqa: N815
    text: str = Field(min_length=1, max_length=4000)
    evidenceRefs: list[str] = Field(default_factory=list)  # noqa: N815
    runId: Optional[str] = None  # noqa: N815


class ReviewBody(BaseModel):
    reviewerAgentId: str = Field(min_length=1)  # noqa: N815
    decision: str = Field(min_length=1)
    note: str = ""


class StopBody(BaseModel):
    reason: str = "operator stopped"
    cancel: bool = False


# ── gated swarms (static /swarm routes before /{experiment_id}) ──────────────


@router.post("/experiments/swarm/sessions")
async def swarm_create(body: SwarmBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "session": _swarm().create_session(name=body.name, objective=body.objective, roster=body.roster, envelope=body.envelope, rootRunId=body.rootRunId, metadata=body.metadata)}
    except SwarmError as exc:
        _fail(exc)


@router.get("/experiments/swarm/sessions")
def swarm_list(limit: int = 100, _: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"success": True, "sessions": _exp().store.list_swarms(limit=limit)}


@router.get("/experiments/swarm/sessions/{session_id}")
def swarm_get(session_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    session = _swarm().get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail={"code": "SWARM_NOT_FOUND", "message": "no such swarm session"})
    return {"success": True, "session": session, "claims": _swarm().list_claims(session_id)}


@router.post("/experiments/swarm/sessions/{session_id}/approve")
async def swarm_approve(session_id: str, body: ApproveBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "session": _swarm().approve_session(session_id, approved_by=body.approvedBy, approve=body.approve)}
    except SwarmError as exc:
        _fail(exc)


@router.post("/experiments/swarm/sessions/{session_id}/start")
async def swarm_start(session_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "session": _swarm().start_session(session_id)}
    except SwarmError as exc:
        _fail(exc)


@router.post("/experiments/swarm/sessions/{session_id}/dispatch")
async def swarm_dispatch(session_id: str, body: DispatchBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "session": _swarm().dispatch_member(session_id, agent_id=body.agentId, objective=body.objective, task_id=body.taskId, spend_usd=body.spendUsd)}
    except SwarmError as exc:
        _fail(exc)


@router.post("/experiments/swarm/sessions/{session_id}/dispatches/{dispatch_id}/complete")
async def swarm_complete(session_id: str, dispatch_id: str, body: CompleteBody,
                         _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "session": _swarm().complete_member(session_id, dispatch_id, status=body.status, compute_spend_usd=body.computeSpendUsd)}
    except SwarmError as exc:
        _fail(exc)


@router.post("/experiments/swarm/sessions/{session_id}/director")
async def swarm_director(session_id: str, body: DirectorBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "session": _swarm().director_action(session_id, action=body.action, reason=body.reason, agent_id=body.agentId, task_id=body.taskId, spend_usd=body.spendUsd)}
    except SwarmError as exc:
        _fail(exc)


@router.post("/experiments/swarm/sessions/{session_id}/claims")
async def swarm_claim(session_id: str, body: ClaimBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "claim": _swarm().add_claim(session_id, agent_id=body.agentId, text=body.text, evidence_refs=body.evidenceRefs, run_id=body.runId)}
    except SwarmError as exc:
        _fail(exc)


@router.get("/experiments/swarm/sessions/{session_id}/claims")
def swarm_claims(session_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"success": True, "claims": _swarm().list_claims(session_id)}


@router.post("/experiments/swarm/sessions/{session_id}/claims/{claim_id}/review")
async def swarm_review(session_id: str, claim_id: str, body: ReviewBody,
                       _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "claim": _swarm().review_claim(session_id, claim_id, reviewer_agent_id=body.reviewerAgentId, decision=body.decision, note=body.note)}
    except SwarmError as exc:
        _fail(exc)


@router.post("/experiments/swarm/sessions/{session_id}/stop")
async def swarm_stop(session_id: str, body: StopBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "session": _swarm().stop_session(session_id, reason=body.reason, cancel=body.cancel)}
    except SwarmError as exc:
        _fail(exc)


# ── experiments ───────────────────────────────────────────────────────────────


@router.post("/experiments/runs/{run_id}/cancel")
async def experiment_run_cancel(run_id: str, body: CancelBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        run = _exp().cancel_run(run_id, reason=body.reason)
        return {"success": True, "run": run, "verified": bool(run.get("cancelVerifiedAt"))}
    except ExperimentError as exc:
        _fail(exc)


@router.post("/experiments")
async def experiment_create(body: ExperimentBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        exp = _exp().create_experiment(**body.model_dump())
        return {"success": True, "experiment": exp}
    except ExperimentError as exc:
        _fail(exc)


@router.get("/experiments")
def experiment_list(rootId: Optional[str] = None, includeArchived: bool = False,  # noqa: N803
                    _: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"success": True, "tree": _exp().tree(rootId, include_archived=includeArchived)}


@router.get("/experiments/{experiment_id}")
def experiment_get(experiment_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    svc = _exp()
    exp = svc.get_experiment(experiment_id)
    if exp is None:
        raise HTTPException(status_code=404, detail={"code": "EXPERIMENT_NOT_FOUND", "message": "no such experiment"})
    return {
        "success": True, "experiment": exp, "runs": svc.list_runs(experiment_id, limit=100),
        "metrics": svc.list_metrics(experiment_id), "views": svc.store.list_views(experiment_id),
        "events": svc.store.list_events(experiment_id),
    }


@router.post("/experiments/{experiment_id}/archive")
async def experiment_archive(experiment_id: str, archived: bool = True, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "experiment": _exp().archive_experiment(experiment_id, archived=archived)}
    except ExperimentError as exc:
        _fail(exc)


@router.post("/experiments/{experiment_id}/run")
async def experiment_run(experiment_id: str, body: RunBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        run = await _exp().run_experiment(experiment_id, command=body.command, root=body.root, commit=body.commit, snapshot_files=body.snapshotFiles, backend=body.backend, timeout_s=body.timeoutSeconds, force=body.force, execute=body.execute, queued=body.queued)
        return {"success": True, "run": run}
    except ExperimentError as exc:
        _fail(exc)


@router.get("/experiments/{experiment_id}/runs")
def experiment_runs(experiment_id: str, limit: int = 100, _: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"success": True, "runs": _exp().list_runs(experiment_id, limit=limit)}


@router.post("/experiments/{experiment_id}/metrics")
async def experiment_metric_record(experiment_id: str, body: MetricBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        metric = _exp().record_metric(experiment_id=experiment_id, run_id=body.runId, name=body.name, value=body.value, locator=body.locator, unit=body.unit, step=body.step, epoch=body.epoch, root=body.root, direction=body.direction)
        return {"success": True, "metric": metric}
    except (ExperimentError, MetricError) as exc:
        _fail(exc)


@router.get("/experiments/{experiment_id}/metrics")
def experiment_metrics(experiment_id: str, name: Optional[str] = None, okOnly: bool = False,  # noqa: N803
                       _: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"success": True, "metrics": _exp().list_metrics(experiment_id, name=name, ok_only=okOnly)}


@router.post("/experiments/{experiment_id}/views")
async def experiment_view_set(experiment_id: str, body: ViewBody, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "view": _exp().set_view(experiment_id, name=body.name, kind=body.kind, spec=body.spec)}
    except (ExperimentError, ViewError) as exc:
        _fail(exc)


@router.get("/experiments/{experiment_id}/views/{name}")
def experiment_view_get(experiment_id: str, name: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    view = _exp().get_view(experiment_id, name)
    if view is None:
        raise HTTPException(status_code=404, detail={"code": "VIEW_NOT_FOUND", "message": "no such experiment view"})
    return {"success": True, "view": view}


@router.get("/experiments/{experiment_id}/report")
def experiment_report(experiment_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"success": True, "markdown": _exp().report_markdown(experiment_id)}
    except ExperimentError as exc:
        _fail(exc)


@router.post("/experiments/{experiment_id}/report")
async def experiment_report_register(experiment_id: str, _: bool = Depends(require_operator)) -> dict[str, Any]:
    svc = _exp()
    try:
        markdown = svc.report_markdown(experiment_id)
        artifact = svc.register_report_artifact(experiment_id)
        return {"success": True, "markdown": markdown, "artifact": getattr(artifact, "id", None)}
    except (ExperimentError, ComputeError) as exc:
        _fail(exc)


__all__ = ["router"]
