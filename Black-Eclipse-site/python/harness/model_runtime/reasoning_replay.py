"""Graph-level reasoning replay (W13).

A reasoning model's trace is provider-specific and opaque. This module binds the
pure preserve/replay policy (`providers/thinking.py`) to the run graph:

- **save**: after a model response, extract the Responses encrypted items or the
  Anthropic signed `thinking` blocks and persist them for the run's SESSION and
  wire style. Nothing is extracted from a chat-completions answer.
- **load**: before the next turn's model call, load the latest trace for the same
  session + style and merge it into the last assistant history message, so the
  provider receives its own reasoning item ahead of the answer it produced.
  A mismatch is dropped (never coerced) and reported in `dropped`.

Controlled by `HARNESS_REASONING_REPLAY` (`on` by default; `off` disables saving
and replay). Only a session with a `sessionId`/`conversationId` is persisted, so a
trace can never leak across chats.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional

from langchain_core.messages import AIMessage, BaseMessage
from .providers.thinking import (
    ReasoningItem,
    deserialize_items,
    dropped_reasons,
    extract_reasoning_items,
    replayable_for,
    serialize_items,
)

MAX_REPLAY_ITEMS = 8
MAX_REPLAY_BYTES = 256 * 1024

_DDL = """
CREATE TABLE IF NOT EXISTS HarnessReasoningTrace (
  sessionId TEXT NOT NULL,
  provider TEXT NOT NULL,
  style TEXT NOT NULL,
  itemsJson TEXT NOT NULL,
  runId TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  PRIMARY KEY (sessionId, provider, style)
);
"""


def replay_enabled() -> bool:
    return (os.environ.get("HARNESS_REASONING_REPLAY") or "on").strip().lower() not in (
        "0", "off", "false", "no",
    )


def reasoning_style(settings: Any) -> str:
    """The wire style a response can carry a trace for."""
    explicit = str(getattr(settings, "api_style", None) or "").strip().lower()
    if explicit in ("responses", "anthropic"):
        return explicit
    provider = str(getattr(settings, "provider", None) or "").strip().lower()
    if provider == "anthropic":
        return "anthropic"
    return "chat"


def _session_id(request: Any) -> Optional[str]:
    for attr in ("sessionId", "conversationId"):
        value = getattr(request, attr, None)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


class ReasoningTraceStore:
    """Per-session reasoning traces on the runtime's own database."""

    def __init__(self, store: Any) -> None:
        self._store = store
        if store is None:
            raise ValueError("a store is required for reasoning traces")
        self._db.executescript(_DDL)
        self._db.commit()

    @property
    def _db(self):
        return self._store._db

    def save(self, session_id: str, provider: str, style: str, items: list[ReasoningItem], run_id: str) -> bool:
        records = serialize_items(items[:MAX_REPLAY_ITEMS])
        payload = json.dumps(records, sort_keys=True)
        if len(payload.encode("utf-8")) > MAX_REPLAY_BYTES:
            # An oversized trace is dropped rather than truncated mid-blob.
            return False
        with self._db:
            self._db.execute(
                "INSERT OR REPLACE INTO HarnessReasoningTrace"
                " (sessionId, provider, style, itemsJson, runId, createdAt)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (session_id, provider, style, payload, run_id,
                 datetime.now(timezone.utc).isoformat()),
            )
        return True

    def load(self, session_id: str, provider: str, style: str) -> list[ReasoningItem]:
        row = self._db.execute(
            "SELECT itemsJson FROM HarnessReasoningTrace"
            " WHERE sessionId = ? AND provider = ? AND style = ?",
            (session_id, provider, style),
        ).fetchone()
        if row is None:
            return []
        try:
            return deserialize_items(json.loads(row["itemsJson"] or "[]"))
        except (ValueError, TypeError):
            return []

    def clear(self, session_id: str) -> None:
        with self._db:
            self._db.execute(
                "DELETE FROM HarnessReasoningTrace WHERE sessionId = ?", (session_id,),
            )


def extract_for_response(response: Any, *, provider: str, style: str) -> list[ReasoningItem]:
    if style not in ("responses", "anthropic"):
        return []
    try:
        return extract_reasoning_items(response, provider=provider, api_style=style)
    except Exception:  # noqa: BLE001 - extraction must never break a run
        return []


def save_from_response(store: Any, request: Any, response: Any) -> bool:
    """Persist the response's trace for this session/style. Never raises."""
    if not replay_enabled() or store is None:
        return False
    session = _session_id(request)
    if not session:
        return False
    settings = getattr(request, "modelSettings", None)
    style = reasoning_style(settings)
    items = extract_for_response(
        response, provider=str(getattr(settings, "provider", "") or ""), style=style,
    )
    if not items:
        return False
    try:
        return ReasoningTraceStore(store).save(
            session, str(getattr(settings, "provider", "") or ""), style, items,
            str(getattr(request, "runId", "") or ""),
        )
    except Exception:  # noqa: BLE001
        return False


@dataclass
class ReplayOutcome:
    messages: list[BaseMessage]
    applied: int = 0
    dropped: list[dict[str, str]] = None  # type: ignore[assignment]

    def __post_init__(self) -> None:
        if self.dropped is None:
            self.dropped = []


def apply_replay(
    messages: list[BaseMessage],
    items: list[ReasoningItem],
    *,
    style: str,
    target_provider: str = "",
) -> ReplayOutcome:
    """Merge replayable items into the LAST assistant message.

    No assistant message means the trace cannot be attached: the items are
    reported as dropped (`no_assistant_message`) and the messages are unchanged.
    """
    if not items:
        return ReplayOutcome(messages=list(messages), applied=0, dropped=[])
    replayable = replayable_for(items, target_style=style)
    dropped = dropped_reasons(items, target_style=style, target_provider=target_provider)
    if not replayable:
        return ReplayOutcome(messages=list(messages), applied=0, dropped=dropped)
    for index in range(len(messages) - 1, -1, -1):
        message = messages[index]
        if not isinstance(message, AIMessage):
            continue
        blocks = [dict(item.payload) for item in replayable]
        content = getattr(message, "content", "")
        if isinstance(content, str):
            if content:
                blocks.append({"type": "text", "text": content})
        elif isinstance(content, list):
            blocks.extend(block for block in content if isinstance(block, dict))
        updated = messages[:]
        updated[index] = AIMessage(
            content=blocks,
            id=getattr(message, "id", None),
            tool_calls=list(getattr(message, "tool_calls", None) or []),
            additional_kwargs=dict(getattr(message, "additional_kwargs", None) or {}),
            response_metadata=dict(getattr(message, "response_metadata", None) or {}),
            usage_metadata=getattr(message, "usage_metadata", None),
        )
        return ReplayOutcome(messages=updated, applied=len(replayable), dropped=dropped)
    dropped = [*dropped, {"reason": "no_assistant_message", "provider": "", "style": style}]
    return ReplayOutcome(messages=list(messages), applied=0, dropped=dropped)


def load_for_request(
    store: Any, request: Any, messages: Optional[list[BaseMessage]] = None,
) -> ReplayOutcome:
    """Load this session's trace and apply it to the request's (already bounded) history."""
    if messages is None:
        from ..history import _history_messages  # noqa: PLC0415

        messages = _history_messages(request)
    if not replay_enabled() or store is None:
        return ReplayOutcome(messages=messages)
    session = _session_id(request)
    if not session:
        return ReplayOutcome(messages=messages)
    settings = getattr(request, "modelSettings", None)
    style = reasoning_style(settings)
    if style not in ("responses", "anthropic"):
        return ReplayOutcome(messages=messages)
    provider = str(getattr(settings, "provider", "") or "")
    try:
        items = ReasoningTraceStore(store).load(session, provider, style)
    except Exception:  # noqa: BLE001 - a trace read must never break a run
        return ReplayOutcome(messages=messages)
    return apply_replay(messages, items, style=style, target_provider=provider)


__all__ = [
    "MAX_REPLAY_ITEMS",
    "ReasoningTraceStore",
    "ReplayOutcome",
    "apply_replay",
    "extract_for_response",
    "load_for_request",
    "reasoning_style",
    "replay_enabled",
    "save_from_response",
]
