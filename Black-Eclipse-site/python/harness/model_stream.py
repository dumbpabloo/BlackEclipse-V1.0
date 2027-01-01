"""Model invocation + streaming helpers for the agent graph.

Extracted from `graph.py` (pure move) so the graph stays under its size ratchet.
These are the token-streaming best-effort path and the small message helpers it
uses. Behavior is unchanged.
"""

from __future__ import annotations

import asyncio
import copy
import os
import time
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from langchain_core.messages import BaseMessage

from .async_timeout import await_bounded

#: Longest gap allowed BETWEEN streamed chunks after the first token. A provider
#: that stops mid-answer is indistinguishable from a hang, and the outer call
#: deadline is minutes away (observed 2026-11-26: a stream went quiet after 196
#: chars and the run was only settled by the stall watchdog at 6.5 minutes).
DEFAULT_CHUNK_IDLE_TIMEOUT_S = 45.0

#: Interval for durable `model.heartbeat` events while a stream is actively
#: receiving chunks. `model.delta` is transient (never persisted to
#: `HarnessEvent`), so without a periodic durable heartbeat the stall watchdog
#: sees `MAX(e.at)` frozen at `model.first_token` and kills long live streams
#: as `RUN_STALLED`.
STREAM_HEARTBEAT_INTERVAL_S = 60.0


def _chunk_idle_timeout_s(override: float | None = None) -> float:
    if override is not None and override > 0:
        return float(override)
    try:
        value = float((os.environ.get("HARNESS_MODEL_IDLE_S") or "").strip())
        return value if value > 0 else DEFAULT_CHUNK_IDLE_TIMEOUT_S
    except (TypeError, ValueError):
        return DEFAULT_CHUNK_IDLE_TIMEOUT_S


def _streaming_unsupported(exc: BaseException) -> bool:
    """True only when the failure means "this model cannot stream".

    The streaming path is best-effort, but the fallback is a SECOND full model
    call. Anything that looks like a provider verdict (auth, rate limit, bad
    request, overflow, server error) must be raised, not retried blindly.
    """
    if isinstance(exc, (NotImplementedError, AttributeError)):
        # `AttributeError`: no `astream` on the model object at all.
        return True
    try:
        from .model_runtime.errors import ErrorClass, classify_exception  # noqa: PLC0415

        error_class = classify_exception(exc).error_class
    except Exception:  # noqa: BLE001 - classification is advisory only
        return False
    if error_class is not ErrorClass.INVALID_REQUEST:
        return False
    # A 400 that explicitly names streaming support is the one rejection that
    # is a capability statement rather than a request problem.
    text = str(exc).lower()
    return "stream" in text and any(
        marker in text
        for marker in ("not supported", "unsupported", "does not support", "not implemented")
    )


async def ainvoke_streaming(
    model: Any,
    messages: list[BaseMessage],
    timeout_s: float,
    emitter: Any,
    finalizing: bool,
    *,
    first_token_timeout_s: float | None = None,
    chunk_idle_timeout_s: float | None = None,
) -> Any:
    """Invoke the model, streaming tokens live when it supports it.

    Streaming is best-effort: a provider/model that cannot stream falls back to
    a single `ainvoke`. Token deltas are emitted as transient `model.delta`
    events so the UI shows the agent working and writing, without persisting
    every fragment. The assembled message is what the graph stores, so tool
    calls and usage metadata still work exactly as before.

    The deadline is HARD (`await_bounded`): a provider that ignores cancellation
    cannot hold the run hostage past `timeout_s` — the run fails with a timeout
    instead of hanging forever, and the abandoned stream is flagged so it stops
    emitting deltas.

    On the final step (`finalizing`) tools are unbound upstream, so this only
    ever yields the closing answer.
    """
    abandoned = False
    idle_timeout_s = _chunk_idle_timeout_s(chunk_idle_timeout_s)

    async def _stream() -> Any:
        nonlocal abandoned
        aggregated: Any = None
        last_with_tools: Any = None
        last_with_usage: Any = None
        first = True
        started = time.monotonic()
        last_heartbeat = started
        chunks_seen = 0
        effective_first_token_s = min(
            float(first_token_timeout_s or timeout_s), float(timeout_s)
        )
        iterator = model.astream(messages).__aiter__()
        try:
            while True:
                try:
                    if first:
                        # Wait at most the first-token budget for the FIRST chunk; a
                        # provider that never starts is a different failure from one
                        # that stalls mid-answer.
                        chunk = await await_bounded(
                            iterator.__anext__(),
                            effective_first_token_s,
                            on_timeout=_abandon,
                        )
                    else:
                        # Bound every chunk after the first. Without this, a stalled
                        # provider stream is only noticed by the outer call deadline
                        # (or, worse, by the stall watchdog minutes later).
                        chunk = await await_bounded(
                            iterator.__anext__(),
                            min(idle_timeout_s, float(timeout_s)),
                            on_timeout=_abandon,
                        )
                except StopAsyncIteration:
                    break
                except asyncio.TimeoutError:
                    if first:
                        try:
                            await emitter.emit("model.first_token_timeout", {
                                "timeoutS": effective_first_token_s,
                                "finalizing": finalizing,
                            })
                        except Exception:  # noqa: BLE001 - telemetry must not mask the timeout
                            pass
                    else:
                        # Persist this as a durable event: the watchdog and the UI
                        # both need to see why a stream went quiet.
                        try:
                            await emitter.emit("model.stalled", {
                                "idleTimeoutS": idle_timeout_s,
                                "finalizing": finalizing,
                                "partialChars": len(message_text(aggregated)) if aggregated is not None else 0,
                            })
                        except Exception:  # noqa: BLE001 - telemetry must not mask the timeout
                            pass
                    raise
                if abandoned:
                    break
                if first:
                    first = False
                    last_heartbeat = time.monotonic()
                    try:
                        await emitter.emit("model.first_token", {
                            "ttftMs": int((last_heartbeat - started) * 1000.0),
                            "finalizing": finalizing,
                        })
                    except Exception:  # noqa: BLE001 - telemetry must not break the stream
                        pass
                else:
                    chunks_seen += 1
                    now = time.monotonic()
                    if (now - last_heartbeat) >= STREAM_HEARTBEAT_INTERVAL_S:
                        last_heartbeat = now
                        try:
                            await emitter.emit("model.heartbeat", {
                                "elapsedMs": int((now - started) * 1000.0),
                                "chunks": chunks_seen,
                                "finalizing": finalizing,
                            })
                        except Exception:  # noqa: BLE001 - telemetry must not break the stream
                            pass
                aggregated = chunk if aggregated is None else merge_chunks(aggregated, chunk)
                if getattr(chunk, "tool_calls", None):
                    last_with_tools = chunk
                if getattr(chunk, "usage_metadata", None):
                    last_with_usage = chunk
                text = message_text(chunk) if getattr(chunk, "content", "") else ""
                if text:
                    emitter.emit_transient(
                        "model.delta", {"text": text, "finalizing": finalizing}
                    )
        finally:
            await close_iterator_bounded(iterator)
        # Some providers/tests stream full AIMessage objects, whose `+` drops
        # tool_calls/usage. Carry those forward so the graph still sees them.
        return preserve_chunk_metadata(aggregated, last_with_tools, last_with_usage)

    def _abandon() -> None:
        nonlocal abandoned
        abandoned = True

    try:
        aggregated = await await_bounded(_stream(), timeout_s, on_timeout=_abandon)
        if aggregated is None:
            # An empty stream is not an answer; fall back to a plain call.
            return await await_bounded(model.ainvoke(messages), timeout_s)
        return aggregated
    except (asyncio.TimeoutError, asyncio.CancelledError):
        raise
    except Exception as exc:  # noqa: BLE001 - not all models implement astream
        # Only a model that CANNOT stream may fall back to a second, full call.
        # A real provider rejection (401/403/429/400/5xx) must surface: retrying
        # it silently doubles latency, bypasses the circuit breaker and skips
        # credential rotation — and hides a context overflow as a "no stream".
        if not _streaming_unsupported(exc):
            raise
        return await await_bounded(model.ainvoke(messages), timeout_s)


FINALIZE_INSTRUCTION = (
    "You have reached the last allowed step. Tools are no longer available. "
    "Answer the user's request NOW using only the information already gathered "
    "above. Do not call tools, do not describe what you would do, and do not ask "
    "for permission. If some data was unavailable, say so plainly in the answer."
)


def preserve_chunk_metadata(
    aggregated: Any, last_with_tools: Any, last_with_usage: Any,
) -> Any:
    """Carry forward `tool_calls` and `usage_metadata` dropped by full-AIMessage `+`."""
    if aggregated is None:
        return None
    if not getattr(aggregated, "tool_calls", None) and last_with_tools is not None:
        try:
            aggregated.tool_calls = last_with_tools.tool_calls
        except Exception:  # noqa: BLE001
            pass
    if not getattr(aggregated, "usage_metadata", None) and last_with_usage is not None:
        try:
            aggregated.usage_metadata = last_with_usage.usage_metadata
        except Exception:  # noqa: BLE001
            pass
    return aggregated


async def close_iterator_bounded(iterator: Any, timeout_s: float = 1.0) -> None:
    """Best-effort, deadline-bounded `aclose()` so a hung stream cannot hang cleanup."""
    close = getattr(iterator, "aclose", None)
    if close is None:
        return
    try:
        await await_bounded(close(), timeout_s)
    except Exception:  # noqa: BLE001
        pass


def _without_usage_metadata(chunk: Any) -> Any:
    """Return a chunk with usage_metadata cleared.

    LangChain's chunk `+` sums usage_metadata. Providers that repeat cumulative
    usage on every stream chunk therefore inflated input/output counts (observed
    66M input tokens on one request). The final chunk's usage is carried forward
    by `preserve_chunk_metadata` instead of summed.
    """
    if chunk is None or getattr(chunk, "usage_metadata", None) is None:
        return chunk
    try:
        return chunk.model_copy(update={"usage_metadata": None})
    except Exception:  # noqa: BLE001 - non-pydantic chunk
        try:
            clone = copy.copy(chunk)
            clone.usage_metadata = None
            return clone
        except Exception:  # noqa: BLE001
            return chunk


def merge_chunks(a: Any, b: Any) -> Any:
    """Merge two stream chunks, tolerating providers that yield full messages.

    LangChain's `AIMessageChunk + AIMessageChunk` is correct for content and
    tool calls; a full `AIMessage` addition is not (it drops tool_calls and can
    raise). Usage metadata is stripped before merging because addition sums it
    across chunks; the last chunk's usage is adopted once by the caller.
    """
    left = _without_usage_metadata(a)
    right = _without_usage_metadata(b)
    try:
        merged = left + right
    except Exception:  # noqa: BLE001
        merged = b if getattr(b, "content", None) or getattr(b, "tool_calls", None) else a
    if getattr(merged, "usage_metadata", None) is not None:
        merged = _without_usage_metadata(merged)
    return merged


def message_text(message: Any) -> str:
    content = getattr(message, "content", "")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, dict):
                btype = block.get("type")
                if btype in ("text", "output_text") or (btype is None and "text" in block):
                    text_val = block.get("text", "")
                    if isinstance(text_val, str):
                        parts.append(text_val)
            elif isinstance(block, str):
                parts.append(block)
        return "".join(parts)
    return str(content)


__all__ = [
    "DEFAULT_CHUNK_IDLE_TIMEOUT_S",
    "ainvoke_streaming",
    "merge_chunks",
    "message_text",
    "FINALIZE_INSTRUCTION",
]
