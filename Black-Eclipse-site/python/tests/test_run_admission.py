"""Background run admission: bots/tasks are bounded, foreground chat is not."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from harness.run_admission import build_run_slots, is_background_run, run_slots_for


def test_background_ids_are_classified():
    assert is_background_run(SimpleNamespace(runId="autorun_123"))
    assert is_background_run(SimpleNamespace(runId="taskrun_task_1_1"))
    assert not is_background_run(SimpleNamespace(runId="run_abc"))
    assert not is_background_run(SimpleNamespace())


def test_slots_default_to_bounded_background_and_unbounded_foreground():
    foreground, background = build_run_slots({})
    assert foreground is None
    assert isinstance(background, asyncio.Semaphore)
    assert background._value == 3  # noqa: SLF001 - contract value


def test_slots_honor_env_and_zero_disables():
    foreground, background = build_run_slots({
        "HARNESS_MAX_CONCURRENT_RUNS": "2",
        "HARNESS_MAX_BACKGROUND_RUNS": "0",
    })
    assert isinstance(foreground, asyncio.Semaphore)
    assert foreground._value == 2  # noqa: SLF001
    assert background is None


def test_run_slots_for_selects_background_for_bot_and_task_runs():
    fg, bg = object(), object()
    service = SimpleNamespace(_run_slots=fg, _background_slots=bg)
    assert run_slots_for(service, SimpleNamespace(runId="autorun_x")) is bg
    assert run_slots_for(service, SimpleNamespace(runId="taskrun_x_1")) is bg
    assert run_slots_for(service, SimpleNamespace(runId="run_x")) is fg
