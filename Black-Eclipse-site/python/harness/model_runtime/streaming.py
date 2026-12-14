"""Streaming normalization for the model runtime (spec §29).

Extracted from `runtime.py` (a pure move) so the runtime module keeps its size
ratchet. The vocabulary is the runtime's, not a provider's: text deltas, tool
call ends, usage and one terminal `done`.

`_stream_normalized` enforces a HARD total deadline: every wait for the next
chunk is bounded by the time remaining, so a provider that stalls mid-stream —
or swallows cancellation — cannot outlive `timeout_s`.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any, AsyncIterator

from ..async_timeout import await_bounded
from ..model_stream import close_iterator_bounded, merge_chunks, preserve_chunk_metadata
from .errors import classify_exception
from .types import StreamEvent, ToolCall
from .usage import extract_usage

#: Sentinel for "the provider stream ended" that survives an asyncio Task.
_STREAM_END = object()


def _text(message: Any) -> str:
    content = getattr(message, "content", "")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                parts.append(block.get("text", ""))
            elif isinstance(block, str):
                parts.append(block)
        return "".join(parts)
    return str(content)


def _tool_call_events(response: Any) -> list[StreamEvent]:
    events: list[StreamEvent] = []
    for call in (getattr(response, "tool_calls", None) or []):
        if isinstance(call, dict):
            events.append(StreamEvent(
                type="tool_call_end",
                tool_call=ToolCall(
                    id=str(call.get("id") or ""),
                    name=str(call.get("name") or ""),
                    arguments=call.get("args") or {},
                ),
            ))
    return events


async def _events_from_message(response: Any) -> AsyncIterator[StreamEvent]:
    text = _text(response)
    if text:
        yield StreamEvent(type="text_delta", text=text)
    for event in _tool_call_events(response):
        yield event
    usage = extract_usage(response)
    if usage.total_tokens:
        yield StreamEvent(type="usage", usage=usage)


async def _next_or_end(iterator: Any) -> Any:
    """`__anext__` that reports exhaustion instead of raising through a Task."""
    try:
        return await iterator.__anext__()
    except StopAsyncIteration:
        return _STREAM_END


async def _stream_normalized(
    model: Any, messages: list[Any], timeout_s: float,
) -> AsyncIterator[StreamEvent]:
    """Normalize a provider stream into the runtime's event vocabulary."""
    aggregated: Any = None
    last_with_tools: Any = None
    last_with_usage: Any = None
    deadline = time.monotonic() + float(timeout_s)
    iterator = model.astream(messages).__aiter__()
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise asyncio.TimeoutError()
            chunk = await await_bounded(_next_or_end(iterator), remaining)
            if chunk is _STREAM_END:
                break
            aggregated = chunk if aggregated is None else merge_chunks(aggregated, chunk)
            if getattr(chunk, "tool_calls", None):
                last_with_tools = chunk
            if getattr(chunk, "usage_metadata", None):
                last_with_usage = chunk
            text = _text(chunk) if getattr(chunk, "content", "") else ""
            if text:
                yield StreamEvent(type="text_delta", text=text)
        aggregated = preserve_chunk_metadata(aggregated, last_with_tools, last_with_usage)
        for event in _tool_call_events(aggregated):
            yield event
        usage = extract_usage(aggregated)
        if usage.total_tokens:
            yield StreamEvent(type="usage", usage=usage)
    except Exception as exc:  # noqa: BLE001
        yield StreamEvent(type="error", error=classify_exception(exc).to_dict())
    finally:
        # Release a provider stream abandoned at the deadline; bound `aclose()`
        # so a hung provider stream cannot hang cleanup after a timeout.
        await close_iterator_bounded(iterator)
        yield StreamEvent(type="done")


__all__ = ["_events_from_message", "_stream_normalized", "_text"]
