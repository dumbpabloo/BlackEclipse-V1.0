"""Persistent group-conversation routes (operator-gated).

Thin shell over ConversationService; the same service backs the agent tools
and the Next front door.
"""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, HTTPException

from ..conversations.service import ConversationError, ConversationService
from ..deps import require_operator, service

router = APIRouter(tags=["conversations"])


def _svc() -> ConversationService:
    svc = getattr(service, "conversations", None)
    if svc is None:
        from ..conversations.bootstrap import install_conversation_layer  # noqa: PLC0415

        install_conversation_layer(service)
        svc = getattr(service, "conversations", None)
    if svc is None:
        raise HTTPException(status_code=503, detail="conversation runtime unavailable")
    return svc


def _raise(exc: Exception) -> None:
    if isinstance(exc, ConversationError):
        code = 404 if exc.code in ("CONVERSATION_NOT_FOUND", "UNKNOWN_BOT") else 400
        if exc.code == "CONVERSATION_EXISTS":
            code = 409
        raise HTTPException(status_code=code, detail={"code": exc.code, "message": exc.reason})
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=400, detail=str(exc))
    raise HTTPException(status_code=500, detail=str(exc))


@router.get("/conversations")
async def list_conversations(_: Any = Depends(require_operator)) -> dict[str, Any]:
    return {"success": True, "conversations": _svc().list_conversations()}


@router.post("/conversations")
async def create_conversation(
    body: dict[str, Any] = Body(...), _: Any = Depends(require_operator),
) -> dict[str, Any]:
    try:
        if "members" in body:
            members = body.get("members")
        elif "memberIds" in body:
            members = body.get("memberIds")
        else:
            members = "all"
        view = _svc().create_conversation(
            name=body.get("name", ""),
            members=members,
            all_bots=bool(body.get("allBots")),
            turn_policy=str(body.get("turnPolicy") or "broadcast"),
            owner=str(body.get("owner") or "operator"),
            project_id=body.get("projectId"),
            image=body.get("image"),
            conversation_id=body.get("id"),
        )
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "conversation": view}


@router.get("/conversations/{conversation_id}")
async def get_conversation(
    conversation_id: str, limit: int = 500, offset: int = 0,
    _: Any = Depends(require_operator),
) -> dict[str, Any]:
    try:
        svc = _svc()
        view = svc.get_conversation(conversation_id)
        view["messages"] = svc.history(conversation_id, limit=limit, offset=offset)
        view["totalMessages"] = view.get("messageCount", 0)
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "conversation": view, "messages": view["messages"]}


@router.patch("/conversations/{conversation_id}")
async def update_conversation(
    conversation_id: str, body: dict[str, Any] = Body(...),
    _: Any = Depends(require_operator),
) -> dict[str, Any]:
    try:
        svc = _svc()
        view = svc.update_conversation(
            conversation_id,
            name=body.get("name"),
            turn_policy=body.get("turnPolicy"),
            image=body["image"] if "image" in body else ...,
        )
        if any(k in body for k in ("add", "remove", "addMemberIds", "removeMemberIds", "allBots", "memberIds")):
            view = svc.set_members(
                conversation_id,
                add=body.get("add") or body.get("addMemberIds") or body.get("memberIds"),
                remove=body.get("remove") or body.get("removeMemberIds"),
                all_bots=bool(body.get("allBots")),
            )
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "conversation": view}


@router.put("/conversations/{conversation_id}/members")
async def set_members(
    conversation_id: str, body: dict[str, Any] = Body(...),
    _: Any = Depends(require_operator),
) -> dict[str, Any]:
    try:
        view = _svc().set_members(
            conversation_id,
            add=body.get("add") or body.get("memberIds"),
            remove=body.get("remove"),
            all_bots=bool(body.get("allBots")),
        )
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "conversation": view}


@router.delete("/conversations/{conversation_id}")
async def delete_conversation(
    conversation_id: str, _: Any = Depends(require_operator),
) -> dict[str, Any]:
    return {"success": True, "deleted": _svc().delete_conversation(conversation_id)}


@router.get("/conversations/{conversation_id}/messages")
async def list_messages(
    conversation_id: str, limit: int = 500, offset: int = 0,
    _: Any = Depends(require_operator),
) -> dict[str, Any]:
    try:
        messages = _svc().history(conversation_id, limit=limit, offset=offset)
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    return {"success": True, "messages": messages}


@router.post("/conversations/{conversation_id}/messages")
async def post_message(
    conversation_id: str, body: dict[str, Any] = Body(...),
    _: Any = Depends(require_operator),
) -> dict[str, Any]:
    try:
        result = await _svc().post_message(
            conversation_id,
            str(body.get("content") or body.get("message") or ""),
            policy=body.get("policy") or body.get("turnPolicy"),
            target_bot_id=body.get("targetBotId") or body.get("botId"),
        )
    except Exception as exc:  # noqa: BLE001
        _raise(exc)
    status = 502 if result.get("error") else 200
    return {"success": not result.get("error"), **result}
