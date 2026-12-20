"""Event-loop lag watchdog (QA O1 wedge diagnosis).

The harness runs on ONE asyncio event loop. A synchronous call on that loop (a
non-async HTTP fetch, a large SQLite write, a CPU-heavy loop) stops
`/health/live` from answering while the process stays alive — QA observed this
during a retrieval-bearing `tool_code` run (I6: `/health/live` timed out for
>6 minutes with the process busy, leaving no trace of when the loop stalled).

This task ticks once a second. When a tick arrives late by more than the
threshold it logs a warning with the measured lag and the active run count, so
the next wedge leaves a timestamped trace in the harness log instead of silence.

Read-only and fail-open: it never cancels or alters a run.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any, Callable, Optional

log = logging.getLogger("harness.loop_lag")

DEFAULT_TICK_S = 1.0
DEFAULT_THRESHOLD_S = 5.0

_task: Optional["asyncio.Task[None]"] = None


def configured_threshold_s() -> float:
    """Warning threshold from `HARNESS_LOOP_LAG_SECONDS` (0 disables the task)."""
    raw = (os.environ.get("HARNESS_LOOP_LAG_SECONDS") or "").strip()
    if not raw:
        return DEFAULT_THRESHOLD_S
    try:
        value = float(raw)
    except ValueError:
        return DEFAULT_THRESHOLD_S
    return max(0.0, value)


class LoopLagMonitor:
    """Pure bookkeeping for the watchdog; the clock is injected for tests."""

    def __init__(
        self,
        *,
        threshold_s: float = DEFAULT_THRESHOLD_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._threshold_s = float(threshold_s)
        self._clock = clock
        self._expected: Optional[float] = None
        self.lag_events = 0
        self.max_lag_s = 0.0

    def tick(self, interval_s: float) -> Optional[dict[str, float]]:
        """Record one tick; return the stall details when the loop was late."""
        now = self._clock()
        expected = self._expected
        self._expected = now + interval_s
        if expected is None:
            return None
        lag = now - expected
        if lag <= self._threshold_s:
            return None
        self.lag_events += 1
        self.max_lag_s = max(self.max_lag_s, lag)
        return {"lagSeconds": round(lag, 3), "thresholdSeconds": self._threshold_s}


async def watch_loop_lag(
    *,
    tick_s: float = DEFAULT_TICK_S,
    threshold_s: float = DEFAULT_THRESHOLD_S,
    active_runs: Optional[Callable[[], int]] = None,
) -> None:
    """Tick forever (until cancelled), warning when the event loop stalls."""
    monitor = LoopLagMonitor(threshold_s=threshold_s)
    while True:
        await asyncio.sleep(tick_s)
        event = monitor.tick(tick_s)
        if event is None:
            continue
        runs = active_runs() if active_runs is not None else None
        log.warning(
            "event loop stalled %.1fs (threshold %.1fs%s) - a synchronous call is blocking the runtime",
            event["lagSeconds"],
            event["thresholdSeconds"],
            f", active runs={runs}" if runs is not None else "",
        )


def _active_runs(service: Any) -> int:
    return len(getattr(service, "_active", {}) or {})


async def start_loop_lag_watch(service: Any, *, tick_s: float = DEFAULT_TICK_S) -> None:
    """Start the lag watchdog (idempotent). Best-effort; never blocks boot."""
    global _task
    if _task is not None and not _task.done():
        return
    threshold = configured_threshold_s()
    if threshold <= 0:
        return
    _task = asyncio.create_task(
        watch_loop_lag(
            tick_s=tick_s,
            threshold_s=threshold,
            active_runs=lambda: _active_runs(service),
        )
    )


async def stop_loop_lag_watch() -> None:
    """Stop the lag watchdog (idempotent, never raises)."""
    global _task
    task = _task
    _task = None
    if task is None or task.done():
        return
    task.cancel()
    try:
        await task
    except (asyncio.CancelledError, Exception):  # noqa: BLE001
        pass


__all__ = [
    "DEFAULT_TICK_S",
    "DEFAULT_THRESHOLD_S",
    "LoopLagMonitor",
    "configured_threshold_s",
    "start_loop_lag_watch",
    "stop_loop_lag_watch",
    "watch_loop_lag",
]
