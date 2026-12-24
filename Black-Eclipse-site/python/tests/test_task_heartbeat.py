"""The task lease heartbeat retries transient store errors instead of dying."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from harness.tasks import scheduler as scheduler_mod
from harness.tasks.scheduler import TaskScheduler


class _Store:
    def __init__(self) -> None:
        self.calls = 0

    def heartbeat_task(self, task_id, *, claim_token, lease_seconds, now=None):  # noqa: ANN001
        self.calls += 1
        if self.calls == 1:
            raise RuntimeError("database is locked")
        return self.calls < 3


@pytest.mark.asyncio
async def test_heartbeat_survives_transient_error_and_stops_when_claim_is_gone(monkeypatch):
    store = _Store()
    scheduler = TaskScheduler(manager=SimpleNamespace(_store=store), lease_seconds=40)
    real_sleep = scheduler_mod.asyncio.sleep

    async def fast_sleep(_seconds):  # noqa: ANN001
        await real_sleep(0)

    monkeypatch.setattr(scheduler_mod.asyncio, "sleep", fast_sleep)
    await scheduler._heartbeat("task_1", "token_1")  # noqa: SLF001
    # first call raises, second renews, third reports the claim is gone
    assert store.calls == 3
