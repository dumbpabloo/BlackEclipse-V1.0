"""Operator routes for durable FIFO queue, agent sessions, ownership locks, ACP runtimes, and AG-UI tools."""

from __future__ import annotations

from typing import Any, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ..a2a.ownership import ChannelOwnershipManager
from ..acp.client import detect_available_runtimes
from ..agui import ClientToolRegistry, ClientToolSpec
from ..deps import require_operator, service
from ..queue import DurableAgentQueue
from ..sessions import AgentSessionManager

router = APIRouter(tags=["harness-runtime"], dependencies=[Depends(require_operator)])

_queue: Optional[DurableAgentQueue] = None
_sessions: Optional[AgentSessionManager] = None
_ownership: Optional[ChannelOwnershipManager] = None
_client_tools = ClientToolRegistry()


def _get_queue() -> DurableAgentQueue:
    global _queue
    if _queue is None:
        _queue = DurableAgentQueue(service.store._pool)
    return _queue


def _get_sessions() -> AgentSessionManager:
    global _sessions
    if _sessions is None:
        _sessions = AgentSessionManager(service.store._pool)
    return _sessions


def _get_ownership() -> ChannelOwnershipManager:
    global _ownership
    if _ownership is None:
        _ownership = ChannelOwnershipManager(service.store._pool)
    return _ownership


class EnqueueBody(BaseModel):
    agentId: str = Field(..., min_length=1, max_length=128)
    prompt: str = Field(..., min_length=1, max_length=32000)
    sessionId: Optional[str] = None
    payload: dict[str, Any] = Field(default_factory=dict)
    maxAttempts: int = Field(default=3, ge=1, le=10)


class SessionResumeBody(BaseModel):
    agentId: str = Field(..., min_length=1, max_length=128)
    sessionId: Optional[str] = None
    instructions: Optional[str] = None


class NewChatBody(BaseModel):
    summary: Optional[str] = None


class OwnershipAcquireBody(BaseModel):
    channelId: str = Field(..., min_length=1, max_length=128)
    resourceKey: str = Field(..., min_length=1, max_length=256)
    ownerAgentId: str = Field(..., min_length=1, max_length=128)
    runId: Optional[str] = None
    ttlSeconds: int = Field(default=120, ge=5, le=3600)


class OwnershipReleaseBody(BaseModel):
    channelId: str
    resourceKey: str
    ownerAgentId: str


class ClientToolRegisterBody(BaseModel):
    runId: str
    tools: list[dict[str, Any]] = Field(default_factory=list)


class ClientToolResolveBody(BaseModel):
    toolCallId: str
    result: Any = None


@router.post("/queue/enqueue")
def queue_enqueue(body: EnqueueBody) -> dict[str, Any]:
    item = _get_queue().enqueue(
        body.agentId, body.prompt,
        session_id=body.sessionId, payload=body.payload, max_attempts=body.maxAttempts,
    )
    return {"item": item.to_dict()}


@router.get("/queue/items")
def queue_list(agentId: Optional[str] = None, status: Optional[str] = None, limit: int = 100) -> dict[str, Any]:
    items = _get_queue().list_items(agent_id=agentId, status=status, limit=limit)
    return {"items": [i.to_dict() for i in items]}


@router.post("/queue/{agent_id}/pause")
def queue_pause(agent_id: str) -> dict[str, Any]:
    _get_queue().pause(agent_id)
    return {"agentId": agent_id, "paused": True}


@router.post("/queue/{agent_id}/resume")
def queue_resume(agent_id: str) -> dict[str, Any]:
    _get_queue().resume(agent_id)
    return {"agentId": agent_id, "paused": False}


@router.post("/queue/{agent_id}/claim")
def queue_claim(agent_id: str) -> dict[str, Any]:
    item = _get_queue().claim_next(agent_id)
    return {"item": item.to_dict() if item else None}


@router.post("/queue/items/{item_id}/cancel")
def queue_cancel(item_id: str) -> dict[str, Any]:
    return {"cancelled": _get_queue().cancel(item_id)}


@router.post("/queue/recover")
def queue_recover() -> dict[str, int]:
    return _get_queue().recover_interrupted()


@router.post("/agent-sessions/resume")
def agent_session_resume(body: SessionResumeBody) -> dict[str, Any]:
    sess = _get_sessions().create_or_resume(
        body.agentId, session_id=body.sessionId, instructions=body.instructions,
    )
    return {"session": sess.to_dict()}


@router.post("/agent-sessions/{session_id}/new-chat")
def agent_session_new_chat(session_id: str, body: NewChatBody) -> dict[str, Any]:
    sess = _get_sessions().new_chat(session_id, summary=body.summary)
    if not sess:
        raise HTTPException(status_code=404, detail="session not found")
    return {"session": sess.to_dict()}


@router.post("/agent-sessions/unload-idle")
def agent_session_unload_idle(idleSeconds: int = 1800) -> dict[str, Any]:
    return {"unloaded": _get_sessions().unload_idle(idle_seconds=idleSeconds)}


@router.get("/agent-sessions")
def agent_session_list(agentId: Optional[str] = None, state: Optional[str] = None) -> dict[str, Any]:
    return {"sessions": [s.to_dict() for s in _get_sessions().list_sessions(agent_id=agentId, state=state)]}


@router.post("/ownership/acquire")
def ownership_acquire(body: OwnershipAcquireBody) -> dict[str, Any]:
    ok, lease = _get_ownership().acquire(
        body.channelId, body.resourceKey, body.ownerAgentId,
        run_id=body.runId, ttl_seconds=body.ttlSeconds,
    )
    return {"acquired": ok, "lease": lease.to_dict() if lease else None}


@router.post("/ownership/release")
def ownership_release(body: OwnershipReleaseBody) -> dict[str, Any]:
    return {"released": _get_ownership().release(body.channelId, body.resourceKey, body.ownerAgentId)}


@router.get("/ownership/active")
def ownership_active(channelId: Optional[str] = None) -> dict[str, Any]:
    return {"leases": [l.to_dict() for l in _get_ownership().list_active(channel_id=channelId)]}


@router.get("/acp/runtimes")
def acp_runtimes() -> dict[str, Any]:
    return {"runtimes": detect_available_runtimes()}


@router.post("/agui/tools/register")
def agui_register_tools(body: ClientToolRegisterBody) -> dict[str, Any]:
    specs = [
        ClientToolSpec(
            name=str(t["name"]),
            description=str(t.get("description") or ""),
            parameters=dict(t.get("parameters") or {}),
        )
        for t in body.tools if t.get("name")
    ]
    return {"registered": _client_tools.register(body.runId, specs)}


@router.get("/agui/tools/{run_id}")
def agui_list_tools(run_id: str) -> dict[str, Any]:
    return {"tools": _client_tools.list_tools(run_id)}


@router.post("/agui/tools/resolve")
def agui_resolve_tool(body: ClientToolResolveBody) -> dict[str, Any]:
    return {"resolved": _client_tools.resolve_call(body.toolCallId, body.result)}
