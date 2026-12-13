"""Out-of-band Intelligent UI event emitters (AG-UI-aligned).

These helpers emit structured tool-call, activity-surface, and shared-state
events over the existing `RunEmitter` SSE bus — replacing fragile in-band
`eclipse-response` JSON fences inside markdown prose.
"""

from __future__ import annotations

from typing import Any, Optional

from .events import RunEmitter


async def emit_tool_call_start(
    emitter: RunEmitter,
    *,
    tool_call_id: str,
    name: str,
    message_id: Optional[str] = None,
) -> dict[str, Any]:
    """Emit the start of a typed UI or backend tool call."""
    payload: dict[str, Any] = {
        "toolCallId": tool_call_id,
        "name": name,
    }
    if message_id:
        payload["messageId"] = message_id
    return await emitter.emit("tool.call.start", payload)


def emit_tool_call_args(
    emitter: RunEmitter,
    *,
    tool_call_id: str,
    delta: str,
) -> None:
    """Stream a partial JSON argument chunk (transient, live-only)."""
    emitter.emit_transient(
        "tool.call.args",
        {"toolCallId": tool_call_id, "delta": delta},
    )


async def emit_tool_call_end(
    emitter: RunEmitter,
    *,
    tool_call_id: str,
    name: Optional[str] = None,
) -> dict[str, Any]:
    """Signal that argument streaming for a tool call has completed."""
    payload: dict[str, Any] = {"toolCallId": tool_call_id}
    if name:
        payload["name"] = name
    return await emitter.emit("tool.call.end", payload)


async def emit_tool_call_result(
    emitter: RunEmitter,
    *,
    tool_call_id: str,
    name: str,
    result: Any,
    status: str = "completed",
) -> dict[str, Any]:
    """Emit the final result of a tool call."""
    return await emitter.emit(
        "tool.call.result",
        {
            "toolCallId": tool_call_id,
            "name": name,
            "status": status,
            "result": result,
        },
    )


async def emit_ui_activity_snapshot(
    emitter: RunEmitter,
    *,
    activity_id: str,
    activity_type: str,
    content: dict[str, Any],
) -> dict[str, Any]:
    """Emit a full declarative UI activity surface snapshot."""
    return await emitter.emit(
        "ui.activity.snapshot",
        {
            "activityId": activity_id,
            "activityType": activity_type,
            "content": content,
        },
    )


async def emit_ui_activity_delta(
    emitter: RunEmitter,
    *,
    activity_id: str,
    patch: list[dict[str, Any]],
) -> dict[str, Any]:
    """Emit an RFC 6902 JSON Patch delta against an existing UI activity."""
    return await emitter.emit(
        "ui.activity.delta",
        {
            "activityId": activity_id,
            "patch": patch,
        },
    )


async def emit_ui_state_snapshot(
    emitter: RunEmitter,
    *,
    snapshot: dict[str, Any],
) -> dict[str, Any]:
    """Emit a full shared-state snapshot for bidirectional UI sync."""
    return await emitter.emit("ui.state.snapshot", {"snapshot": snapshot})


async def emit_ui_state_delta(
    emitter: RunEmitter,
    *,
    patch: list[dict[str, Any]],
) -> dict[str, Any]:
    """Emit an RFC 6902 JSON Patch delta for bidirectional UI state sync."""
    return await emitter.emit("ui.state.delta", {"patch": patch})


def emit_predictive_state(
    emitter: RunEmitter,
    *,
    state_key: str,
    value: Any,
) -> None:
    """Emit a transient predictive state delta while tool arguments stream."""
    emitter.emit_transient(
        "ui.state.delta",
        {"patch": [{"op": "replace", "path": f"/{state_key}", "value": value}]},
    )


async def emit_ui_suggestions(
    emitter: RunEmitter,
    *,
    suggestions: list[str],
) -> dict[str, Any]:
    """Emit context-aware follow-up suggestions for Zone 4 of the turn."""
    return await emitter.emit("ui.suggestions", {"suggestions": suggestions})


__all__ = [
    "emit_predictive_state",
    "emit_tool_call_args",
    "emit_tool_call_end",
    "emit_tool_call_result",
    "emit_tool_call_start",
    "emit_ui_activity_delta",
    "emit_ui_activity_snapshot",
    "emit_ui_state_delta",
    "emit_ui_state_snapshot",
    "emit_ui_suggestions",
]
