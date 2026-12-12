"""Intelligent UI middleware for Black Eclipse's Python LangGraph harness.

Ports two core CopilotKit v2 patterns (`sdk-python/copilotkit/`):
1. Strip-and-Restore (`CopilotKitMiddleware`): injects live `app_context` into
   the system prompt, merges `frontend_tools` into the LLM tool list, strips
   frontend tool calls before backend `ToolNode` execution so it never errors
   on unknown UI tools, and restores them on `after_agent` for client execution.
2. Safe Multi-Interrupt Resume (`LangGraphAGUIAgent._build_command_from_agui_resume`):
   keys resumes by `interrupt_id` whenever multiple interrupts are open or a
   `None`/cancelled payload is sent.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Sequence

CANCELLED_SENTINEL_KEY = "__eclipse_hitl_cancelled__"


@dataclass(frozen=True)
class ContextItem:
    description: str
    value: str


@dataclass(frozen=True)
class SplitToolCalls:
    backend: list[dict[str, Any]]
    frontend: list[dict[str, Any]]


@dataclass(frozen=True)
class ResumeEntry:
    interrupt_id: str
    payload: Any = None
    cancelled: bool = False


def inject_context_prompt(
    system_prompt: str,
    context_items: Sequence[ContextItem | dict[str, Any]],
) -> str:
    """Append serialized live UI context to the system prompt."""
    lines: list[str] = []
    for item in context_items:
        if isinstance(item, ContextItem):
            desc, val = item.description, item.value
        else:
            desc = str(item.get("description") or "").strip()
            val = str(item.get("value") or "").strip()
        if desc and val:
            lines.append(f"- {desc}: {val}")
    if not lines:
        return system_prompt
    block = "\n\nApp Context:\n" + "\n".join(lines)
    return f"{system_prompt}{block}"


def merge_tools(
    backend_tools: Sequence[dict[str, Any]],
    frontend_tools: Sequence[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge backend and frontend tool definitions, excluding wildcard `*`."""
    merged: list[dict[str, Any]] = list(backend_tools)
    seen = {str(t.get("name") or "") for t in backend_tools}
    for tool in frontend_tools:
        name = str(tool.get("name") or "")
        if not name or name == "*" or name in seen:
            continue
        merged.append(tool)
        seen.add(name)
    return merged


def strip_frontend_tool_calls(
    tool_calls: Sequence[dict[str, Any]],
    frontend_tool_names: set[str],
) -> SplitToolCalls:
    """Separate backend tool calls from frontend UI tool calls."""
    backend: list[dict[str, Any]] = []
    frontend: list[dict[str, Any]] = []
    for call in tool_calls:
        name = str(call.get("name") or "")
        if name in frontend_tool_names:
            frontend.append(dict(call))
        else:
            backend.append(dict(call))
    return SplitToolCalls(backend=backend, frontend=frontend)


def restore_frontend_tool_calls(
    backend_tool_calls: Sequence[dict[str, Any]],
    intercepted_frontend_calls: Sequence[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Restore intercepted frontend tool calls onto the final AIMessage."""
    restored = [dict(c) for c in backend_tool_calls]
    existing_ids = {str(c.get("id") or "") for c in restored}
    for call in intercepted_frontend_calls:
        call_id = str(call.get("id") or "")
        if call_id and call_id in existing_ids:
            continue
        restored.append(dict(call))
        if call_id:
            existing_ids.add(call_id)
    return restored


def build_resume_payload(
    entries: Sequence[ResumeEntry],
    *,
    open_interrupt_ids: Sequence[str],
) -> Any:
    """Build a LangGraph `Command(resume=...)` payload safely.

    LangGraph rejects unkeyed resumes when multiple interrupts are open and
    treats `Command(resume=None)` as no resume. Always key by `interrupt_id`
    when multiple interrupts are open or when a payload is `None`/cancelled.
    """
    if not entries:
        return None

    needs_keyed = len(open_interrupt_ids) > 1 or len(entries) > 1
    if not needs_keyed:
        entry = entries[0]
        if entry.cancelled:
            return {
                entry.interrupt_id: {
                    CANCELLED_SENTINEL_KEY: True,
                    "interrupt_id": entry.interrupt_id,
                },
            }
        if entry.payload is None:
            return {entry.interrupt_id: {"acknowledged": True}}
        return entry.payload

    keyed: dict[str, Any] = {}
    for entry in entries:
        if entry.cancelled:
            keyed[entry.interrupt_id] = {
                CANCELLED_SENTINEL_KEY: True,
                "interrupt_id": entry.interrupt_id,
            }
        elif entry.payload is None:
            keyed[entry.interrupt_id] = {"acknowledged": True}
        else:
            keyed[entry.interrupt_id] = entry.payload
    return keyed


__all__ = [
    "CANCELLED_SENTINEL_KEY",
    "ContextItem",
    "ResumeEntry",
    "SplitToolCalls",
    "build_resume_payload",
    "inject_context_prompt",
    "merge_tools",
    "restore_frontend_tool_calls",
    "strip_frontend_tool_calls",
]
