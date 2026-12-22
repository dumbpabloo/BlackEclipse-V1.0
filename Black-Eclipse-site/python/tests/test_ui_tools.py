"""Unit tests for the 6 native Intelligent Chat UI v2 tool schemas/tools."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from harness.retry_policy import RunDeadline
from harness.tool_guardrails import ToolGuardrail
from harness.tool_turn import ToolTurn, ToolTurnDeps
from harness.tools import ToolContext, ToolRegistry
from harness.ui_tools import (
    NATIVE_UI_TOOL_NAMES,
    ShowChartInput,
    ShowMetricsInput,
    list_ui_tool_schemas,
    register_native_ui_tools,
)
from langchain_core.messages import AIMessage


def test_list_ui_tool_schemas_returns_six_crisp_tools() -> None:
    schemas = list_ui_tool_schemas()
    names = [s["name"] for s in schemas]
    assert names == [
        "show_chart",
        "show_table",
        "show_metrics",
        "show_diagram",
        "show_calculator",
        "show_media",
        "show_options_payoff",
        "show_impact_curve",
    ]
    for schema in schemas:
        assert "description" in schema and schema["description"]
        assert "parameters" in schema and "properties" in schema["parameters"]


def test_show_chart_and_metrics_pydantic_validation() -> None:
    chart = ShowChartInput(
        title="AAPL vs MSFT",
        chartType="line",
        categories=["D1", "D2"],
        series=[{"name": "AAPL", "data": [100, 102]}],
    )
    assert chart.chartType == "line"
    assert len(chart.series) == 1

    metrics = ShowMetricsInput(
        title="Snapshot",
        metrics=[{"label": "P/E", "value": None, "unavailable": True}],
    )
    assert metrics.metrics[0].unavailable is True


def test_native_ui_tools_register_and_return_a_ui_payload() -> None:
    registry = ToolRegistry()
    assert tuple(register_native_ui_tools(registry)) == NATIVE_UI_TOOL_NAMES
    for name in NATIVE_UI_TOOL_NAMES:
        tool = registry.get(name)
        assert tool is not None and tool.permission == "read"
    ctx = ToolContext(run_id="run_ui", log=lambda *_: None)
    result = asyncio.run(
        registry.execute(
            "show_chart",
            "call_ui",
            {
                "title": "AAPL",
                "chartType": "line",
                "categories": ["D1", "D2"],
                "series": [{"name": "AAPL", "data": [1, 2]}],
            },
            ctx,
        )
    )
    assert result.ok
    assert result.data["uiTool"] == "show_chart"
    assert result.data["ui"]["series"][0]["name"] == "AAPL"


class _Store:
    def append_event(self, *args, **kwargs):  # noqa: ANN002, ANN003
        return None

    def record_tool_execution(self, *args, **kwargs):  # noqa: ANN002, ANN003
        return None

    def update_run(self, run_id, **kwargs):  # noqa: ANN001, ANN003
        return None

    def list_tool_executions(self, run_id):  # noqa: ANN001
        return []


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    async def emit(self, name, payload):  # noqa: ANN001
        self.events.append((name, payload))

    def emit_transient(self, name, payload):  # noqa: ANN001
        self.events.append((name, payload))


class _Gaps:
    def record_result(self, *args, **kwargs):  # noqa: ANN002, ANN003
        return None


def test_tool_turn_streams_native_ui_tool_call_events() -> None:
    registry = ToolRegistry()
    register_native_ui_tools(registry)

    async def hook(*args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def noop(*args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def authorize(_tool, _args, _ctx):  # noqa: ANN001
        return True

    emitter = _Emitter()
    deps = ToolTurnDeps(
        request=SimpleNamespace(runId="run_ui", taskId=None),
        store=_Store(), emitter=emitter, registry=registry,
        ctx=ToolContext(
            run_id="run_ui", log=lambda *_: None, tool_registry=registry,
            authorize_effect=authorize,
        ),
        effects=None, lineage=None, plan=None, gaps=_Gaps(),
        gap_need="", deadline=RunDeadline(30), run_timeout_s=30,
        max_tool_calls=None, tool_timeout_ms=5_000, allowed=None,
        guard=ToolGuardrail(mode="off"), hook=hook,
        write_checkpoint=noop, emit_step_completed=noop,
    )
    messages = [AIMessage(content="", tool_calls=[{
        "name": "show_metrics",
        "args": {"title": "Snapshot", "metrics": [{"label": "P/E", "value": 31.4}]},
        "id": "call_ui",
    }])]
    asyncio.run(ToolTurn(deps).run({"messages": messages, "step": 1}))
    names = [name for name, _ in emitter.events]
    assert names.index("tool.call.start") < names.index("tool.call.args")
    assert names.index("tool.call.args") < names.index("tool.call.end")
    assert names.index("tool.call.end") < names.index("tool.call.result")
    result_events = [p for n, p in emitter.events if n == "tool.call.result"]
    assert result_events[0]["status"] == "completed"
    args_events = [p for n, p in emitter.events if n == "tool.call.args"]
    assert "Snapshot" in args_events[0]["delta"]
