"""SSE frames for one run's live stream (`GET /runs/{id}/stream`).

Kept out of `main.py` (which is size-ratcheted) so the stream's closing rules
live next to the constants they use. The stream MUST always end: a run that
finished while nobody was watching, or a sentinel lost to a slow client, must
never hold the connection open (that shows the answer and then hangs).

The closing rules live in `iter_run_events` so a second consumer (the OpenBB
Workspace bridge) reuses exactly the same loop instead of re-deriving it — a
divergent copy would reintroduce the output-then-hang bug in a different place.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator

from .event_finalizer import EventFinalizer
from .json_safe import json_safe
from .run_timings import TERMINAL_EVENT_TYPES

_KEEPALIVE_S = 15.0


def _is_terminal(event: dict[str, Any]) -> bool:
    return event.get("type") in TERMINAL_EVENT_TYPES


async def iter_run_events(
    service: Any,
    run_id: str,
    queue: asyncio.Queue[Any],
    since: int = 0,
) -> AsyncIterator[Any]:
    """Yield replay + live events, then stop honestly.

    A `None` yield is a keep-alive tick, not an event. Closes the stream in a
    `finally`, so every consumer unsubscribes exactly once.

    Closes on a terminal event, on the bus sentinel, or as soon as the run is no
    longer active. Waiting on the sentinel ALONE was the output-then-hang bug:
    `end_stream()` can fire between the replay and the `is_active()` check while
    the task is still finishing, so a late subscriber never got the sentinel.
    """
    finished = False
    finalizer = EventFinalizer(run_id=run_id)
    emitted_any = False
    try:
        for event in service.list_events(run_id, since=since):
            seq = int(event.get("seq") or 0)
            if seq and seq <= since:
                continue
            if _is_terminal(event):
                finished = True
            finalizer.observe(event)
            emitted_any = True
            yield event
        # Only wait for live events while the run can still produce them.
        while not finished and service.is_active(run_id):
            try:
                event = await asyncio.wait_for(queue.get(), timeout=_KEEPALIVE_S)
            except asyncio.TimeoutError:
                # Re-check the durable trace: an event emitted after the replay
                # (the terminal one) must not leave us waiting, and a full queue
                # can drop the sentinel.
                if any(_is_terminal(e) for e in service.list_events(run_id)):
                    finished = True
                    break
                if not service.is_active(run_id):
                    break
                yield None
                continue
            if event is None:
                finished = True
                break
            finalizer.observe(event)
            emitted_any = True
            yield event
            if _is_terminal(event):
                finished = True
                break
        if emitted_any and not finished:
            closing = list(finalizer.finalize())
            # A stream can close AFTER the run's real terminal frame was written
            # (the bus sentinel or `is_active` flip can win the race with the
            # replay). Synthesizing a failure here then reports a run that
            # actually finished as failed — the chat showed an error card over a
            # complete answer. Trust the durable trace: when a terminal frame
            # exists, forward it instead of the synthetic one.
            durable = None
            has_terminal = False
            for trace_event in service.list_events(run_id):
                if not _is_terminal(trace_event):
                    continue
                has_terminal = True
                # Only forward a terminal this stream has not already delivered
                # (`since` marks the last frame a reconnecting consumer saw).
                if int(trace_event.get("seq") or 0) > since:
                    durable = trace_event
                break
            if has_terminal:
                closing = [e for e in closing if e.get("type") not in TERMINAL_EVENT_TYPES]
            for event in closing:
                yield event
            if durable is not None:
                yield durable
    finally:
        service.bus.close_stream(run_id, queue)


async def run_event_frames(
    service: Any,
    run_id: str,
    queue: asyncio.Queue[Any],
    since: int = 0,
) -> AsyncIterator[str]:
    """The harness's own SSE framing (unchanged wire format)."""
    async for event in iter_run_events(service, run_id, queue, since):
        if event is None:
            yield ": keep-alive\n\n"
            continue
        seq = int(event.get("seq") or 0)
        prefix = f"id: {seq}\n" if seq else ""
        # Standard JSON only: NaN/Infinity would make JSON.parse drop the frame.
        safe = json_safe(event)
        yield f"{prefix}event: {safe['type']}\ndata: {json.dumps(safe, allow_nan=False)}\n\n"
    yield "event: stream.end\ndata: {}\n\n"


__all__ = ["iter_run_events", "run_event_frames"]
