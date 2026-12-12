"""A resumed tool call is replayed through the SAME postflight as a live one.

Regression: `ToolGuardrail.after()` is synchronous, but the resume branch
`await`ed it. Any run that resumed from a checkpoint and replayed a recorded
tool call crashed with `TypeError: object NoneType can't be used in 'await'
expression` — the whole resume path, not just the guardrail.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage

from harness.retry_policy import RunDeadline
from harness.tool_guardrails import ToolGuardrail
from harness.tool_turn import ToolTurn, ToolTurnDeps
from harness.tools import ToolContext, ToolDefinition, ToolRegistry


class _Store:
    def __init__(self) -> None:
        self.executions: list[tuple] = []

    def append_event(self, *args, **kwargs):  # noqa: ANN002, ANN003
        return None

    def record_tool_execution(self, *args, **kwargs):  # noqa: ANN002, ANN003
        self.executions.append(args)

    def update_run(self, run_id, **kwargs):  # noqa: ANN001, ANN003
        return None

    def list_tool_executions(self, run_id):  # noqa: ANN001
        return []


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    async def emit(self, name, payload):  # noqa: ANN001
        self.events.append((name, payload))


class _Gaps:
    def record_result(self, *args, **kwargs):  # noqa: ANN002, ANN003
        return None


class _Lineage:
    """Reports the recorded call as already `done` (a resumed run)."""

    def __init__(self) -> None:
        self.started = 0
        self.done = 0

    def was_tool_executed(self, run_id, step_index, call_id):  # noqa: ANN001
        return {
            "name": "counting_tool", "ok": True, "text": "counted (recorded)",
            "state": "done", "error": None,
        }

    def mark_tool_started(self, *args, **kwargs):  # noqa: ANN002, ANN003
        self.started += 1

    def mark_tool_done(self, *args, **kwargs):  # noqa: ANN002, ANN003
        self.done += 1


def _registry(counter: dict[str, int]) -> ToolRegistry:
    reg = ToolRegistry()

    async def handler(_args, _ctx):  # noqa: ANN001
        counter["executed"] += 1
        return "counted", {"status": "OK"}

    reg.register(ToolDefinition(
        name="counting_tool", description="counts",
        input_schema={"type": "object", "properties": {"x": {"type": "integer"}}},
        handler=handler, permission="read", risk="low",
    ))
    return reg


def _deps(reg: ToolRegistry, guard: ToolGuardrail) -> ToolTurnDeps:
    async def hook(*args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def checkpoint(*args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def step_completed(*args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def authorize(_tool, _args, _ctx):  # noqa: ANN001
        return True

    return ToolTurnDeps(
        request=SimpleNamespace(runId="run-resume", taskId=None),
        store=_Store(), emitter=_Emitter(), registry=reg,
        ctx=ToolContext(
            run_id="run-resume", log=lambda *_: None, tool_registry=reg,
            authorize_effect=authorize,
        ),
        effects=None, lineage=_Lineage(), plan=None, gaps=_Gaps(),
        gap_need="", deadline=RunDeadline(30), run_timeout_s=30,
        max_tool_calls=None, tool_timeout_ms=5_000, allowed=None,
        guard=guard, hook=hook, write_checkpoint=checkpoint,
        emit_step_completed=step_completed,
    )


def _state(name: str, args: dict, call_id: str) -> dict:
    return {
        "messages": [AIMessage(content="", tool_calls=[
            {"name": name, "args": args, "id": call_id},
        ])],
        "step": 1,
    }


@pytest.mark.asyncio
async def test_a_resumed_tool_call_goes_through_the_guardrail_postflight():
    counter = {"executed": 0}
    reg = _registry(counter)
    # `warn` is the mode that exercises `after()` for real (it records the
    # observation and re-arms cycle detection); `off` returns immediately.
    guard = ToolGuardrail(mode="warn")
    turn = ToolTurn(_deps(reg, guard))

    result = await turn.run(_state("counting_tool", {"x": 1}, "c1"))

    # The recorded result was reused, the handler did not run again...
    assert counter["executed"] == 0
    assert result["messages"][1].content == "counted (recorded)"
    # ...and the postflight still completed and emitted the resumed event.
    assert guard.observations, "the resumed call must be recorded by the guardrail"
    events = [name for name, _payload in turn.d.emitter.events]
    assert "tool.completed" in events
