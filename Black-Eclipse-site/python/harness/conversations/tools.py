"""Model-facing conversation tools on the ONE ToolRegistry.

`conversation_create` accepts a user-supplied name (plain text; never a path or
CSS selector), `conversation_set_members` resolves add/remove/all server-side,
and `conversation_post` persists the operator message and dispatches member
turns through the existing TeamService/A2A runtime.
"""

from __future__ import annotations

import json
from typing import Any

from ..tools import ToolContext, ToolDefinition, ToolRegistry
from .service import CONVERSATION_POLICIES, ConversationError, conversation_for

CONVERSATION_TOOLS: tuple[str, ...] = (
    "conversation_create",
    "conversation_list",
    "conversation_get",
    "conversation_update",
    "conversation_set_members",
    "conversation_post",
    "conversation_history",
    "conversation_delete",
)


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


def _ok(text: str, data: dict[str, Any]) -> tuple[str, Any]:
    return text, {"status": "ok", **data}


def _refused(exc: ConversationError) -> tuple[str, Any]:
    return f"Couldn't do that: {exc.reason}", {
        "status": "refused", "code": exc.code, "reason": exc.reason,
    }


async def conversation_create_handler(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    service = conversation_for(ctx)
    try:
        if args.get("members") is not None:
            members = args.get("members")
        elif args.get("memberIds") is not None:
            members = args.get("memberIds")
        else:
            # Omitting members means "add every current bot" in one operation.
            members = "all"
        view = service.create_conversation(
            name=str(args.get("name") or ""),
            members=members,
            all_bots=bool(args.get("allBots")),
            turn_policy=str(args.get("turnPolicy") or "broadcast"),
            owner=str(args.get("owner") or "operator"),
            project_id=args.get("projectId"),
            image=args.get("image"),
            conversation_id=args.get("conversationId"),
        )
    except ConversationError as exc:
        return _refused(exc)
    return _ok(
        f"Created room {view['name']!r} ({view['id']}) with {len(view['memberIds'])} member(s), "
        f"turn policy {view['turnPolicy']}.",
        {"conversation": view},
    )


async def conversation_list_handler(_args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    service = conversation_for(ctx)
    rooms = service.list_conversations()
    if not rooms:
        return _ok("0 room(s).", {"conversations": rooms})
    lines = [f"{len(rooms)} room(s). Use the id with conversation_get/post/history:"]
    for room in rooms[:20]:
        members = len(room.get("memberIds") or [])
        lines.append(
            f"- id={room.get('id')} name={room.get('name')!r} "
            f"({members} member(s), policy {room.get('turnPolicy')}, "
            f"{room.get('messageCount', 0)} message(s))"
        )
    if len(rooms) > 20:
        lines.append(f"... and {len(rooms) - 20} more room(s).")
    return _ok("\n".join(lines), {"conversations": rooms})


async def conversation_get_handler(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    service = conversation_for(ctx)
    try:
        view = service.get_conversation(str(args.get("conversationId") or ""), include_messages=False)
    except ConversationError as exc:
        return _refused(exc)
    pending = view.get("pendingBots") or []
    return _ok(
        f"Room {view['name']!r} (id={view['id']}): {len(view['memberIds'])} member(s), "
        f"{len(pending)} joinable bot(s), {view['messageCount']} message(s).",
        {"conversation": view},
    )


async def conversation_update_handler(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    service = conversation_for(ctx)
    try:
        view = service.update_conversation(
            str(args.get("conversationId") or ""),
            name=args.get("name"),
            turn_policy=args.get("turnPolicy"),
            image=args["image"] if args.get("image") is not None else ...,
        )
    except ConversationError as exc:
        return _refused(exc)
    return _ok(f"Updated room {view['name']!r}.", {"conversation": view})


async def conversation_set_members_handler(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    service = conversation_for(ctx)
    try:
        view = service.set_members(
            str(args.get("conversationId") or ""),
            add=args.get("add") or args.get("memberIds"),
            remove=args.get("remove"),
            all_bots=bool(args.get("allBots")),
        )
    except ConversationError as exc:
        return _refused(exc)
    return _ok(
        f"Room {view['name']!r} now has {len(view['memberIds'])} member(s).",
        {"conversation": view},
    )


async def conversation_post_handler(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    service = conversation_for(ctx)
    try:
        result = await service.post_message(
            str(args.get("conversationId") or ""),
            str(args.get("content") or args.get("message") or ""),
            policy=args.get("policy") or args.get("turnPolicy"),
            target_bot_id=args.get("targetBotId") or args.get("botId"),
        )
    except ConversationError as exc:
        return _refused(exc)
    if result.get("error"):
        return (
            f"Room message was saved but member dispatch failed: {result['error']}",
            {"status": "error", "code": "CONVERSATION_DISPATCH_FAILED", **result},
        )
    targets = result.get("targets") or []
    return _ok(
        f"Posted to room; {len(targets)} member turn(s) dispatched ({result.get('policy')}).",
        {
            "conversation": result.get("conversation"),
            "operatorMessage": result.get("operatorMessage"),
            "messages": result.get("messages") or [],
            "targets": targets,
            "policy": result.get("policy"),
            "turnRoot": result.get("turnRoot"),
        },
    )


async def conversation_history_handler(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    service = conversation_for(ctx)
    try:
        messages = service.history(
            str(args.get("conversationId") or ""),
            limit=int(args.get("limit") or 200),
            offset=int(args.get("offset") or 0),
        )
    except ConversationError as exc:
        return _refused(exc)
    return _ok(_dumps({"count": len(messages), "messages": messages}), {"messages": messages})


async def conversation_delete_handler(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    service = conversation_for(ctx)
    removed = service.delete_conversation(str(args.get("conversationId") or ""))
    return _ok(
        f"{'Deleted' if removed else 'No such'} room.",
        {"deleted": removed},
    )


def _obj(properties: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    return {
        "type": "object", "properties": properties, "required": required or [],
        "additionalProperties": False,
    }


def _str(desc: str = "") -> dict[str, Any]:
    return {"type": "string", "description": desc} if desc else {"type": "string"}


_POLICY = {"type": "string", "enum": list(CONVERSATION_POLICIES)}


def _definitions() -> list[ToolDefinition]:
    return [
        ToolDefinition(
            name="conversation_create",
            description=(
                "Create a persistent named group-conversation room. Omit memberIds to add "
                "every current bot in one server-side operation (allBots=true is also accepted), "
                "or pass explicit bot ids. The room name is plain user text."
            ),
            input_schema=_obj({
                "name": _str("The room name, e.g. eclipse-gold-rush."),
                "memberIds": {"type": "array", "items": {"type": "string"}},
                "allBots": {"type": "boolean", "description": "Add every current bot."},
                "turnPolicy": _POLICY,
                "owner": _str(),
                "projectId": _str(),
                "image": _str("Optional bounded data URL."),
                "conversationId": _str("Optional stable id (HTTP UI compatibility)."),
            }, ["name"]),
            handler=conversation_create_handler, permission="read", risk="low",
        ),
        ToolDefinition(
            name="conversation_list",
            description="List persistent group-conversation rooms with members and pending bots.",
            input_schema=_obj({}),
            handler=conversation_list_handler, permission="read", risk="none",
        ),
        ToolDefinition(
            name="conversation_get",
            description="Get one room's members, turn policy, pending/joinable bots and message count.",
            input_schema=_obj({"conversationId": _str()}, ["conversationId"]),
            handler=conversation_get_handler, permission="read", risk="none",
        ),
        ToolDefinition(
            name="conversation_update",
            description="Rename a room or change its turn policy (broadcast, routed, round_robin).",
            input_schema=_obj({
                "conversationId": _str(),
                "name": _str(),
                "turnPolicy": _POLICY,
                "image": _str(),
            }, ["conversationId"]),
            handler=conversation_update_handler, permission="read", risk="low",
        ),
        ToolDefinition(
            name="conversation_set_members",
            description=(
                "Add/remove bot members by id, or set allBots=true to add every current bot. "
                "New bots never join silently; call this explicitly to add them."
            ),
            input_schema=_obj({
                "conversationId": _str(),
                "add": {"type": "array", "items": {"type": "string"}},
                "remove": {"type": "array", "items": {"type": "string"}},
                "memberIds": {"type": "array", "items": {"type": "string"},
                              "description": "Alias for add."},
                "allBots": {"type": "boolean"},
            }, ["conversationId"]),
            handler=conversation_set_members_handler, permission="read", risk="low",
        ),
        ToolDefinition(
            name="conversation_post",
            description=(
                "Post an operator message into a room. Persists it once, then dispatches member "
                "turns through the team/A2A runtime according to the room or message policy: "
                "broadcast reaches every member, routed picks one member, round_robin picks the "
                "next member in order. Returns immediately; poll conversation_history for replies."
            ),
            input_schema=_obj({
                "conversationId": _str(),
                "content": _str("The operator message."),
                "message": _str("Alias for content."),
                "policy": _POLICY,
                "turnPolicy": _POLICY,
                "targetBotId": _str("Explicit target member for a routed turn."),
                "botId": _str("Alias for targetBotId."),
            }, ["conversationId"]),
            handler=conversation_post_handler, permission="read", risk="low",
        ),
        ToolDefinition(
            name="conversation_history",
            description="Read a room's ordered, paged transcript with per-bot attribution.",
            input_schema=_obj({
                "conversationId": _str(),
                "limit": {"type": "integer", "minimum": 1, "maximum": 2000},
                "offset": {"type": "integer", "minimum": 0},
            }, ["conversationId"]),
            handler=conversation_history_handler, permission="read", risk="none",
        ),
        ToolDefinition(
            name="conversation_delete",
            description="Delete a room and its stored transcript.",
            input_schema=_obj({"conversationId": _str()}, ["conversationId"]),
            handler=conversation_delete_handler, permission="read", risk="low",
        ),
    ]


def register_conversation_tools(registry: ToolRegistry) -> list[str]:
    names: list[str] = []
    for definition in _definitions():
        if registry.get(definition.name) is not None:
            continue
        registry.register(definition)
        names.append(definition.name)
    return names


__all__ = [
    "CONVERSATION_TOOLS",
    "register_conversation_tools",
]
