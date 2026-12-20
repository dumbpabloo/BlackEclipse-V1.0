"""Tests for the event-loop lag watchdog (QA O1 wedge diagnosis)."""

from __future__ import annotations

import asyncio
import logging

import pytest

from harness.loop_lag import (
    DEFAULT_THRESHOLD_S,
    LoopLagMonitor,
    configured_threshold_s,
    start_loop_lag_watch,
    stop_loop_lag_watch,
    watch_loop_lag,
)


def test_normal_ticks_never_report_a_stall():
    now = [100.0]
    monitor = LoopLagMonitor(threshold_s=5.0, clock=lambda: now[0])
    assert monitor.tick(1.0) is None  # first tick arms the expectation
    now[0] += 1.0
    assert monitor.tick(1.0) is None
    now[0] += 1.2  # slight jitter, still under threshold
    assert monitor.tick(1.0) is None
    assert monitor.lag_events == 0
    assert monitor.max_lag_s == 0.0


def test_a_blocked_loop_reports_the_measured_lag():
    now = [100.0]
    monitor = LoopLagMonitor(threshold_s=5.0, clock=lambda: now[0])
    monitor.tick(1.0)
    # The loop was blocked for 30s: the tick arrives 29s after it was due.
    now[0] += 30.0
    event = monitor.tick(1.0)
    assert event == {"lagSeconds": 29.0, "thresholdSeconds": 5.0}
    assert monitor.lag_events == 1
    assert monitor.max_lag_s == 29.0
    # A second stall updates the maximum and count.
    now[0] += 1.0
    assert monitor.tick(1.0) is None
    now[0] += 41.0  # next tick due at +1 -> 40 s late
    event = monitor.tick(1.0)
    assert event["lagSeconds"] == 40.0
    assert monitor.lag_events == 2
    assert monitor.max_lag_s == 40.0


def test_threshold_is_strict():
    now = [0.0]
    monitor = LoopLagMonitor(threshold_s=2.0, clock=lambda: now[0])
    monitor.tick(1.0)
    now[0] += 3.0  # lag exactly 2.0 -> not "more than" threshold
    assert monitor.tick(1.0) is None
    now[0] += 3.6  # lag 2.6 -> reported
    assert monitor.tick(1.0)["lagSeconds"] == 2.6


def test_threshold_env_parsing(monkeypatch):
    monkeypatch.delenv("HARNESS_LOOP_LAG_SECONDS", raising=False)
    assert configured_threshold_s() == DEFAULT_THRESHOLD_S
    monkeypatch.setenv("HARNESS_LOOP_LAG_SECONDS", "12.5")
    assert configured_threshold_s() == 12.5
    monkeypatch.setenv("HARNESS_LOOP_LAG_SECONDS", "0")
    assert configured_threshold_s() == 0.0  # disabled
    monkeypatch.setenv("HARNESS_LOOP_LAG_SECONDS", "nope")
    assert configured_threshold_s() == DEFAULT_THRESHOLD_S


@pytest.mark.asyncio
async def test_watcher_logs_a_warning_with_active_run_count(caplog):
    class _Busy:
        _active = {"r1": object(), "r2": object()}
        _blocked = True

        def block_once(self):
            if self._blocked:
                self._blocked = False
                import time
                time.sleep(0.25)

    service = _Busy()
    with caplog.at_level(logging.WARNING, logger="harness.loop_lag"):
        task = asyncio.create_task(
            watch_loop_lag(
                tick_s=0.05,
                threshold_s=0.05,
                active_runs=lambda: len(service._active),
            )
        )
        await asyncio.sleep(0.12)  # let the first ticks arm the expectation
        service.block_once()  # synchronous 0.25 s stall on the event loop
        await asyncio.sleep(0.25)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    assert any("event loop stalled" in r.message and "active runs=2" in r.message for r in caplog.records)


@pytest.mark.asyncio
async def test_start_and_stop_are_idempotent(monkeypatch):
    monkeypatch.setenv("HARNESS_LOOP_LAG_SECONDS", "0")
    await start_loop_lag_watch(object(), tick_s=0.05)  # disabled -> no task
    await stop_loop_lag_watch()
    monkeypatch.setenv("HARNESS_LOOP_LAG_SECONDS", "5")
    await start_loop_lag_watch(object(), tick_s=0.05)
    await start_loop_lag_watch(object(), tick_s=0.05)  # second call is a no-op
    await stop_loop_lag_watch()
    await stop_loop_lag_watch()  # idempotent stop
