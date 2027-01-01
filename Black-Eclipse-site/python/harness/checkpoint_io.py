"""Checkpoint (de)serialization, extracted from `graph.py` (size ratchet).

A checkpoint payload is a bounded REFERENCE to a run's progress, never a second
copy of the trace. These helpers are pure: they serialize the most recent
messages (truncating each), restore them, and build a minimal terminal payload.
`graph.py` owns WHEN a checkpoint is written; this module owns the encoding.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from langchain_core.messages import BaseMessage

# A checkpoint payload is a bounded reference, not a second trace. The full
# conversation already lives once in RunMessage; keep only a small tail here
# for legacy fallback resume. The old 60 x 12k bound let a long-lived install
# grow RunCheckpoint past 7 GB (tens of thousands of checkpoints per run).
MAX_CHECKPOINT_MESSAGES = 4
MAX_CHECKPOINT_MESSAGE_CHARS = 2_000

# The durable message log (RunMessage) is a cursor, not a bounded tail. It keeps
# the WHOLE conversation so a long run resumes with its early evidence intact;
# only a pathological single message is capped (200k chars), with the cap named
# in the stored payload rather than silently changing it.
MAX_RUN_MESSAGES = 2_000
MAX_RUN_MESSAGE_CHARS = 200_000


def serialize_messages(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    """Serialize the conversation tail for a checkpoint (bounded).

    Keeps the most recent messages, truncating each message's text, so a resume
    has enough to continue without duplicating the whole trace.
    """
    from langchain_core.messages import messages_to_dict  # noqa: PLC0415
    tail = messages[-MAX_CHECKPOINT_MESSAGES:]
    out: list[dict[str, Any]] = []
    for msg in tail:
        try:
            dumped = messages_to_dict([msg])[0]
        except Exception:  # noqa: BLE001 - an unserializable message is skipped
            continue
        data = dumped.get("data", {})
        if isinstance(data.get("content"), str) and len(data["content"]) > MAX_CHECKPOINT_MESSAGE_CHARS:
            data["content"] = data["content"][:MAX_CHECKPOINT_MESSAGE_CHARS]
        out.append(dumped)
    return out


def restore_messages(serialized: list[dict[str, Any]]) -> list[BaseMessage]:
    """Rebuild a message list from a checkpoint's serialized tail."""
    if not serialized:
        return []
    from langchain_core.messages import messages_from_dict  # noqa: PLC0415
    try:
        return list(messages_from_dict(serialized))
    except Exception:  # noqa: BLE001 - an unreadable payload yields no seed
        return []


def serialize_run_messages(messages: list[BaseMessage]) -> list[dict[str, Any]]:
    """Serialize the full conversation for the durable `RunMessage` cursor."""
    from langchain_core.messages import messages_to_dict  # noqa: PLC0415
    out: list[dict[str, Any]] = []
    for msg in messages[-MAX_RUN_MESSAGES:]:
        try:
            dumped = messages_to_dict([msg])[0]
        except Exception:  # noqa: BLE001 - an unserializable message is skipped
            continue
        data = dumped.get("data", {})
        content = data.get("content")
        if isinstance(content, str) and len(content) > MAX_RUN_MESSAGE_CHARS:
            data["content"] = content[:MAX_RUN_MESSAGE_CHARS]
            data["contentTruncated"] = True
        out.append(dumped)
    return out


def dedupe_tool_messages(messages: list[BaseMessage]) -> list[BaseMessage]:
    """Keep at most one ToolMessage per `tool_call_id`, in place.

    A previously shipped prune bug appended a fresh copy of an old tool result
    on every step (a replacement message got a new id, and the graph reducer
    merges by id). Those cursors are already on disk. When one is resumed, keep
    the copy with the most content: it is the original evidence rather than a
    `[pruned tool result]` placeholder. The next prune pass then rewrites it with
    its identity intact. Legitimate repeated CALLS have different call ids, so
    this never drops a real result.
    """
    from langchain_core.messages import ToolMessage  # noqa: PLC0415

    best: dict[str, int] = {}
    for index, message in enumerate(messages):
        if not isinstance(message, ToolMessage):
            continue
        call_id = str(getattr(message, "tool_call_id", "") or "")
        if not call_id:
            continue
        previous = best.get(call_id)
        if previous is None or len(str(message.content or "")) > len(
            str(messages[previous].content or "")
        ):
            best[call_id] = index
    keep = set(best.values())
    return [
        message for index, message in enumerate(messages)
        if not isinstance(message, ToolMessage)
        or not str(getattr(message, "tool_call_id", "") or "")
        or index in keep
    ]


def checkpoint_payload_of(state: dict[str, Any]) -> dict[str, Any]:
    """A minimal terminal checkpoint payload from a final graph state."""
    return {
        "step": state.get("step", 0),
        "toolCalls": state.get("tool_calls", 0),
        "toolErrors": state.get("tool_errors", 0),
        "messages": serialize_messages(state.get("messages", []) or []),
    }


__all__ = [
    "MAX_CHECKPOINT_MESSAGES",
    "MAX_CHECKPOINT_MESSAGE_CHARS",
    "MAX_RUN_MESSAGES",
    "MAX_RUN_MESSAGE_CHARS",
    "dedupe_tool_messages",
    "serialize_messages",
    "serialize_run_messages",
    "restore_messages",
    "checkpoint_payload_of",
]
