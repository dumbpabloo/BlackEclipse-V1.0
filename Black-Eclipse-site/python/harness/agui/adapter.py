"""AG-UI protocol adapter and client-defined runtime tool registry.

Translates Black Eclipse harness events into standard AG-UI SSE frames and
lets frontends register ephemeral client-executed tools (UI actions,
human-in-the-loop handoffs) scoped to a run.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import json
import time
from typing import Any, Mapping, Optional


def to_agui_event(event_type: str, data: Mapping[str, Any], *, run_id: str, thread_id: str = "") -> dict[str, Any]:
    """Translate a Black Eclipse harness event into an AG-UI protocol event."""
    ts = int(time.time() * 1000)
    if event_type == "run.started":
        return {"type": "RUN_STARTED", "threadId": thread_id, "runId": run_id, "timestamp": ts}
    if event_type == "model.delta":
        return {
            "type": "TEXT_MESSAGE_CONTENT",
            "messageId": str(data.get("messageId") or f"msg_{run_id}"),
            "delta": str(data.get("delta") or data.get("text") or ""),
            "timestamp": ts,
        }
    if event_type == "tool.started":
        return {
            "type": "TOOL_CALL_START",
            "toolCallId": str(data.get("toolCallId") or ""),
            "toolCallName": str(data.get("name") or ""),
            "timestamp": ts,
        }
    if event_type == "tool.completed":
        return {
            "type": "TOOL_CALL_RESULT",
            "toolCallId": str(data.get("toolCallId") or ""),
            "content": str(data.get("text") or data.get("output") or ""),
            "timestamp": ts,
        }
    if event_type == "run.completed":
        return {"type": "RUN_FINISHED", "threadId": thread_id, "runId": run_id, "timestamp": ts}
    if event_type in ("run.failed", "run.cancelled"):
        return {
            "type": "RUN_ERROR",
            "message": str(data.get("error") or event_type),
            "code": str(data.get("code") or event_type.upper()),
            "timestamp": ts,
        }
    return {"type": "CUSTOM", "name": event_type, "value": dict(data), "timestamp": ts}


def format_agui_sse(event: Mapping[str, Any]) -> str:
    return f"data: {json.dumps(event, separators=(',', ':'))}\n\n"


@dataclass(frozen=True)
class ClientToolSpec:
    name: str
    description: str
    parameters: dict[str, Any] = field(default_factory=dict)


class ClientToolRegistry:
    """In-memory registry for client-defined runtime tools and pending results."""

    def __init__(self) -> None:
        self._tools: dict[str, dict[str, ClientToolSpec]] = {}
        self._pending: dict[str, asyncio.Future[Any]] = {}

    def register(self, run_id: str, tools: list[ClientToolSpec]) -> list[str]:
        bucket = self._tools.setdefault(run_id, {})
        for t in tools:
            bucket[t.name] = t
        return sorted(bucket.keys())

    def list_tools(self, run_id: str) -> list[dict[str, Any]]:
        bucket = self._tools.get(run_id, {})
        return [
            {"name": t.name, "description": t.description, "parameters": t.parameters}
            for t in bucket.values()
        ]

    def create_pending_call(self, tool_call_id: str) -> asyncio.Future[Any]:
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[Any] = loop.create_future()
        self._pending[tool_call_id] = fut
        return fut

    def resolve_call(self, tool_call_id: str, result: Any) -> bool:
        fut = self._pending.pop(tool_call_id, None)
        if fut is None or fut.done():
            return False
        fut.set_result(result)
        return True

    def clear_run(self, run_id: str) -> None:
        self._tools.pop(run_id, None)


__all__ = ["ClientToolRegistry", "ClientToolSpec", "format_agui_sse", "to_agui_event"]
