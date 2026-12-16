"""Batched command-stream tests for the Computer Use toolset.

A batch must run predictable steps in order, still gate every step, stop
fail-closed on a refusal, and report its own safety/batch telemetry.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from harness.computer.config import computer_config
from harness.computer.manager import ComputerManager
from harness.computer.policy import ALLOW
from harness.computer.runtime import set_computer_manager
from harness.computer.tools import register_computer_tools
from harness.tools import ToolContext, ToolRegistry

from tests.test_computer_safety import _FakeDriver


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []

    async def emit(self, event_type: str, data: dict[str, Any]) -> None:
        self.events.append((event_type, data))


@pytest.fixture()
def manager(monkeypatch):
    cfg = computer_config(refresh=True)
    cfg.driver_backend = "null"
    cfg.verification_enabled = False
    mgr = ComputerManager(config=cfg)
    mgr.driver = _FakeDriver()
    mgr.ax = None
    from harness.computer.applications.learned import LearnedAdapterBook

    mgr.learned_adapters = LearnedAdapterBook(None)
    loop = asyncio.new_event_loop()
    try:
        loop.run_until_complete(mgr.start())
    finally:
        loop.close()
    set_computer_manager(mgr)
    yield mgr
    set_computer_manager(None)


@pytest.fixture()
def registry():
    reg = ToolRegistry()
    register_computer_tools(reg)
    return reg


def _ctx(emitter: _Emitter | None = None) -> ToolContext:
    return ToolContext(run_id="test-run", log=lambda *_: None, user_id="tester", emitter=emitter)


def _allow(session: Any, *permissions: str) -> None:
    for permission in permissions:
        session.policy.permissions[permission] = ALLOW


@pytest.mark.asyncio
async def test_batch_runs_steps_in_order_with_safety_and_batch_events(registry, manager):
    await registry.execute("computer_session_start", "c", {}, _ctx())
    session = manager.any_session()
    _allow(session, "type", "key", "observe")
    emitter = _Emitter()
    result = await registry.execute(
        "computer_use", "c",
        {
            "action": "batch",
            "steps": [
                {"action": "type", "text": "hello", "capture_after": False},
                {"action": "key", "key": "enter", "capture_after": False},
            ],
        },
        _ctx(emitter),
    )
    assert result.ok
    assert result.data["status"] == "ok"
    assert result.data["completed"] == 2
    assert [step["status"] for step in result.data["steps"]] == ["ok", "ok"]
    assert manager.driver.typed == ["hello"]
    assert manager.driver.keys == ["enter"]
    names = [name for name, _ in emitter.events]
    assert names.count("computer.safety.started") == 2
    assert names.count("computer.safety.finished") == 2
    assert "computer.batch.started" in names
    assert "computer.batch" in names
    outcomes = [data["outcome"] for name, data in emitter.events if name == "computer.safety.finished"]
    assert outcomes == ["allowed", "allowed"]
    telemetry = manager.telemetry.snapshot()
    assert telemetry["safetyChecks"] == 2
    assert telemetry["safetyBlocks"] == 0
    assert telemetry["batches"] == 1
    assert telemetry["avgBatchSteps"] == 2.0


@pytest.mark.asyncio
async def test_batch_dry_run_changes_nothing(registry, manager):
    await registry.execute("computer_session_start", "c", {}, _ctx())
    result = await registry.execute(
        "computer_use", "c",
        {
            "action": "batch", "dry_run": True,
            "steps": [
                {"action": "scroll", "dx": 0, "dy": 120},
                {"action": "type", "text": "hello"},
                {"action": "key", "key": "enter"},
            ],
        },
        _ctx(),
    )
    assert result.ok and result.data["status"] == "ok" and result.data["completed"] == 3
    assert "Batch: 3/3" in result.text
    assert manager.driver.clicks == []
    assert manager.driver.typed == []
    assert manager.driver.keys == []


@pytest.mark.asyncio
async def test_batch_refuses_at_the_first_ungated_step_and_reports_partial(registry, manager):
    await registry.execute("computer_session_start", "c", {}, _ctx())
    session = manager.any_session()
    _allow(session, "type")  # click stays ASK by default
    emitter = _Emitter()
    result = await registry.execute(
        "computer_use", "c",
        {
            "action": "batch",
            "steps": [
                {"action": "type", "text": "hello", "capture_after": False},
                {"action": "click", "element": 1, "snapshot_id": "snap"},
                {"action": "type", "text": "never", "capture_after": False},
            ],
        },
        _ctx(emitter),
    )
    assert result.ok
    assert result.data["status"] == "partial"
    assert result.data["completed"] == 1
    assert result.data["steps"][1]["status"] == "refused"
    assert result.data["steps"][1]["data"]["code"] == "COMPUTER_APPROVAL_REQUIRED"
    assert "Stopped at step 2" in result.text
    # The step after the refusal never ran, and the refusal is not success.
    assert manager.driver.typed == ["hello"]
    assert len(result.data["steps"]) == 2
    finished = [data for name, data in emitter.events if name == "computer.safety.finished"]
    assert [item["outcome"] for item in finished] == ["allowed", "approval_required"]
    assert manager.telemetry.snapshot()["safetyBlocks"] == 1


@pytest.mark.asyncio
async def test_batch_rejects_invalid_and_oversized_steps(registry, manager):
    await registry.execute("computer_session_start", "c", {}, _ctx())
    nested = await registry.execute(
        "computer_use", "c", {"action": "batch", "steps": [{"action": "batch"}]}, _ctx(),
    )
    assert nested.data["code"] == "COMPUTER_BATCH_INVALID"
    missing = await registry.execute(
        "computer_use", "c", {"action": "batch", "steps": []}, _ctx(),
    )
    assert missing.data["code"] == "COMPUTER_BATCH_INVALID"
    huge = await registry.execute(
        "computer_use", "c",
        {"action": "batch", "steps": [{"action": "capture"} for _ in range(13)]},
        _ctx(),
    )
    assert huge.data["code"] == "COMPUTER_BATCH_TOO_LARGE"


@pytest.mark.asyncio
async def test_single_action_still_emits_safety_events(registry, manager):
    await registry.execute("computer_session_start", "c", {}, _ctx())
    emitter = _Emitter()
    result = await registry.execute("computer_use", "c", {"action": "capture"}, _ctx(emitter))
    assert result.ok and result.data["media"]["dataUrl"].startswith("data:image/")
    names = [name for name, _ in emitter.events]
    assert names.count("computer.safety.started") == 1
    assert names.count("computer.safety.finished") == 1
    assert manager.telemetry.snapshot()["safetyChecks"] == 1
