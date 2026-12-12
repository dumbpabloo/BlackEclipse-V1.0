"""Unit tests for Phase 1 Intelligent UI events and EventFinalizer."""

from __future__ import annotations

import asyncio

from harness.event_finalizer import EventFinalizer
from harness.events import EventBus, RunEmitter
from harness.ui_events import (
    emit_tool_call_args,
    emit_tool_call_end,
    emit_tool_call_result,
    emit_tool_call_start,
    emit_ui_activity_delta,
    emit_ui_activity_snapshot,
    emit_ui_state_delta,
    emit_ui_state_snapshot,
)


class _MemoryStoreStub:
    def __init__(self) -> None:
        self.events: list[tuple[str, str, int, dict]] = []

    def append_event(self, run_id: str, event_type: str, seq: int, data: dict) -> None:
        self.events.append((run_id, event_type, seq, data))


def test_event_finalizer_closes_open_tool_calls_and_missing_terminal() -> None:
    fin = EventFinalizer(run_id="run_1")
    fin.observe({"type": "tool.call.start", "data": {"toolCallId": "tc_1", "name": "render_chart"}})
    fin.observe({"type": "tool.call.args", "data": {"toolCallId": "tc_1", "delta": "{\"title\":"}})

    closing = fin.finalize()
    types = [e["type"] for e in closing]
    assert types == ["tool.call.end", "tool.call.result", "run.failed"]
    assert closing[1]["data"]["status"] == "interrupted"
    assert closing[2]["data"]["code"] == "INCOMPLETE_STREAM"


def test_event_finalizer_noop_when_cleanly_completed() -> None:
    fin = EventFinalizer(run_id="run_2")
    fin.observe({"type": "tool.call.start", "data": {"toolCallId": "tc_1", "name": "render_table"}})
    fin.observe({"type": "tool.call.end", "data": {"toolCallId": "tc_1"}})
    fin.observe({"type": "tool.call.result", "data": {"toolCallId": "tc_1", "status": "completed"}})
    fin.observe({"type": "run.completed", "data": {}})

    assert fin.finalize() == []


def test_ui_events_emit_expected_envelopes() -> None:
    async def _run() -> list[dict]:
        bus = EventBus()
        seen: list[dict] = []
        bus.subscribe(seen.append)
        emitter = RunEmitter("run_ui", _MemoryStoreStub(), bus)

        await emit_tool_call_start(emitter, tool_call_id="tc_1", name="render_chart")
        emit_tool_call_args(emitter, tool_call_id="tc_1", delta='{"chartType":"line"}')
        await emit_tool_call_end(emitter, tool_call_id="tc_1", name="render_chart")
        await emit_tool_call_result(emitter, tool_call_id="tc_1", name="render_chart", result={"ok": True})
        await emit_ui_activity_snapshot(
            emitter,
            activity_id="act_1",
            activity_type="dashboard",
            content={"title": "Overview"},
        )
        await emit_ui_activity_delta(
            emitter,
            activity_id="act_1",
            patch=[{"op": "replace", "path": "/title", "value": "Updated"}],
        )
        await emit_ui_state_snapshot(emitter, snapshot={"symbol": "AAPL"})
        await emit_ui_state_delta(emitter, patch=[{"op": "replace", "path": "/symbol", "value": "MSFT"}])
        return seen

    events = asyncio.run(_run())
    assert [e["type"] for e in events] == [
        "tool.call.start",
        "tool.call.args",
        "tool.call.end",
        "tool.call.result",
        "ui.activity.snapshot",
        "ui.activity.delta",
        "ui.state.snapshot",
        "ui.state.delta",
    ]
    assert events[1]["transient"] is True
    assert events[5]["data"]["patch"][0]["value"] == "Updated"
    assert events[7]["data"]["patch"][0]["value"] == "MSFT"
