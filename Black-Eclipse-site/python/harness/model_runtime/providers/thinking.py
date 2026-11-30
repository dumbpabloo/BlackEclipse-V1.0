"""Reasoning-item preservation across turns and providers (W13).

A reasoning model's trace is provider-specific: Anthropic returns signed
`thinking` blocks, the OpenAI Responses API returns encrypted reasoning items,
and an OpenAI-compatible chat endpoint returns neither. This module keeps those
items as opaque, JSON-safe records and decides - deterministically - whether a
target provider can accept them on replay.

It never fabricates a trace and never downgrades silently: a dropped item names
its reason (`provider_mismatch`, `unsupported_target`, `missing_payload`) so the
runtime can log it in telemetry. The items are opaque blobs; Eclipse does not
read, summarize or rewrite them.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

#: Wire styles that can carry a reusable reasoning item.
REPLAYABLE_STYLES = {"responses", "anthropic"}


@dataclass(frozen=True)
class ReasoningItem:
    """One opaque reasoning block from a provider response."""

    provider: str
    style: str
    payload: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {"provider": self.provider, "style": self.style, "payload": dict(self.payload)}


def _blocks(message: Any) -> list[dict[str, Any]]:
    """Normalize a LangChain AIMessage, a dict, or a content list to blocks."""
    content: Any = message
    if hasattr(message, "content"):
        content = getattr(message, "content")
    elif isinstance(message, dict) and "content" in message:
        content = message["content"]
    if isinstance(content, str):
        return []
    if not isinstance(content, list):
        return []
    return [block for block in content if isinstance(block, dict)]


def extract_reasoning_items(
    message: Any,
    *,
    provider: str,
    api_style: str = "responses",
) -> list[ReasoningItem]:
    """Collect reasoning blocks from a model message.

    Recognizes the Responses API's `reasoning` items (with
    `encrypted_content`) and Anthropic's `thinking` blocks (with a `signature`).
    A text/summary block is not a reusable trace and is ignored.
    """
    items: list[ReasoningItem] = []
    for block in _blocks(message):
        kind = str(block.get("type") or "").lower()
        if kind in ("reasoning", "encrypted_reasoning"):
            payload = {
                key: block[key]
                for key in ("id", "encrypted_content", "summary", "type")
                if block.get(key) not in (None, "")
            }
            if payload.get("encrypted_content"):
                items.append(ReasoningItem(provider=provider, style="responses", payload=payload))
        elif kind in ("thinking", "redacted_thinking"):
            payload = {
                key: block[key]
                for key in ("thinking", "signature", "type")
                if block.get(key) not in (None, "")
            }
            if payload.get("signature"):
                items.append(ReasoningItem(provider=provider, style="anthropic", payload=payload))
    return items


def replayable_for(items: Iterable[ReasoningItem], *, target_style: str) -> list[ReasoningItem]:
    """The subset a target wire style can accept, preserving order."""
    style = str(target_style or "").strip().lower()
    if style not in REPLAYABLE_STYLES:
        return []
    return [item for item in items if item.style == style and item.payload]


def dropped_reasons(
    items: Iterable[ReasoningItem],
    *,
    target_style: str,
    target_provider: str = "",
) -> list[dict[str, str]]:
    """Why each item cannot be replayed to this target (empty when none drop)."""
    style = str(target_style or "").strip().lower()
    reasons: list[dict[str, str]] = []
    for item in items:
        if not item.payload:
            reason = "missing_payload"
        elif style not in REPLAYABLE_STYLES:
            reason = "unsupported_target"
        elif item.style != style:
            reason = "provider_mismatch"
        elif target_provider and item.provider and item.provider != target_provider:
            reason = "provider_mismatch"
        else:
            continue
        reasons.append({"reason": reason, "provider": item.provider, "style": item.style})
    return reasons


def serialize_items(items: Iterable[ReasoningItem]) -> list[dict[str, Any]]:
    return [item.to_dict() for item in items]


def deserialize_items(records: Optional[Iterable[dict[str, Any]]]) -> list[ReasoningItem]:
    """Rebuild items from stored JSON, dropping malformed records."""
    items: list[ReasoningItem] = []
    for record in records or []:
        if not isinstance(record, dict):
            continue
        provider = str(record.get("provider") or "")
        style = str(record.get("style") or "")
        payload = record.get("payload")
        if provider and style and isinstance(payload, dict):
            items.append(ReasoningItem(provider=provider, style=style, payload=dict(payload)))
    return items


__all__ = [
    "REPLAYABLE_STYLES",
    "ReasoningItem",
    "deserialize_items",
    "dropped_reasons",
    "extract_reasoning_items",
    "replayable_for",
    "serialize_items",
]
