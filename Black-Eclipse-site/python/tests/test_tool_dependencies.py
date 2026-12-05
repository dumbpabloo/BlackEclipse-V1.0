"""Dependency preflight — an unmet prerequisite is refused before dispatch.

Two explicit signals only: a declared `requires` or a literal `$tool:<name>`
argument reference. The preflight must block compute-before-fetch, allow a
satisfied dependency (prior turn OR earlier in the same turn), and never guess a
dependency from an ordinary argument.
"""

from __future__ import annotations

import asyncio
import os
import tempfile

from langchain_core.messages import AIMessage

from harness import graph as graph_module
from harness.evaluation import runner as eval_runner
from harness.events import EventBus
from harness.persistence import AgentMemoryStore
from harness.schemas import AgentConfig, ModelSettings, RunInput, RunRequest
from harness.tool_dependencies import (
    preflight_message,
    referenced_tools,
    unmet_requirements,
)
from harness.tool_turn import invoked_call
from harness.tools import ToolContext, ToolDefinition, ToolRegistry


class _FakeRegistry:
    def __init__(self, requires=()):
        self._tool = type("T", (), {"requires": requires})()

    def get(self, name):
        return self._tool


def test_referenced_tools_finds_nested_explicit_references():
    args = {
        "a": "$tool:market_get_prices",
        "b": ["@tool:finance_calc", {"c": "tool://get_quote"}],
        "d": "not a $tool reference",
    }
    assert referenced_tools(args) == {"market_get_prices", "finance_calc", "get_quote"}


def test_unmet_requirements_uses_declared_prerequisites():
    registry = _FakeRegistry(requires=("bench_fetch",))
    assert unmet_requirements(registry, "bench_compute", {}, set()) == ["bench_fetch"]
    assert unmet_requirements(registry, "bench_compute", {}, {"bench_fetch"}) == []


def test_a_single_string_requirement_is_accepted():
    registry = _FakeRegistry(requires="bench_fetch")
    assert unmet_requirements(registry, "bench_compute", {}, set()) == ["bench_fetch"]


def test_unmet_requirements_honors_explicit_references_without_a_declaration():
    registry = _FakeRegistry()
    args = {"series": "$tool:bench_fetch"}
    assert unmet_requirements(registry, "bench_compute", args, set()) == ["bench_fetch"]
    assert unmet_requirements(registry, "bench_compute", args, {"bench_fetch"}) == []


def test_unmet_requirements_ignores_self_and_ordinary_arguments():
    registry = _FakeRegistry()
    assert unmet_requirements(registry, "bench_fetch", {"symbol": "AAPL"}, set()) == []
    assert unmet_requirements(_FakeRegistry(("bench_fetch",)), "bench_fetch", {}, set()) == []


def test_invoked_call_resolves_the_inner_tool_and_argument_keys():
    assert invoked_call("tool_invoke", {
        "name": "finance_series",
        "arguments": {"metric": "sortino", "observations": []},
    }) == ("finance_series", ["metric", "observations"])
    assert invoked_call("tool_invoke", {
        "name": "finance_series", "arguments": "{\"b\": 1, \"a\": 2}",
    }) == ("finance_series", ["a", "b"])
    assert invoked_call("finance_calc", {"metric": "pe"}) is None
    assert invoked_call("tool_invoke", {"name": "tool_invoke"}) is None


def test_preflight_message_names_the_missing_prerequisite():
    text = preflight_message("bench_compute", ["bench_fetch"])
    assert "NOT run" in text
    assert "`bench_fetch`" in text
    assert "Do not invent" in text


# ── End-to-end: the REAL execute_run tool turn ─────────────────────────────


class _Model:
    """Emit each pre-scripted group of tool calls, then a final answer."""

    def __init__(self, script):
        self.script = script
        self.index = 0

    def bind_tools(self, tools):
        return self

    async def ainvoke(self, messages):
        if self.index >= len(self.script):
            return AIMessage(content="done")
        group = self.script[self.index]
        self.index += 1
        return AIMessage(content="", tool_calls=[
            {"id": f"call_{self.index}_{i}", "name": name, "args": args}
            for i, (name, args) in enumerate(group)
        ])

    async def astream(self, messages):
        yield await self.ainvoke(messages)


def _run(script, *, compute_requires=("bench_fetch",), pager=False, seed_output=False):
    calls: list[str] = []
    registry = ToolRegistry()

    async def _fetch(_args, _ctx):
        calls.append("bench_fetch")
        return "fetched", {"ok": True}

    async def _compute(_args, _ctx):
        calls.append("bench_compute")
        return "computed", {"ok": True}

    registry.register(ToolDefinition(
        name="bench_fetch", description="A deterministic fetch.",
        input_schema={"type": "object", "properties": {}},
        handler=_fetch, permission="read", risk="low", timeout_ms=5_000,
    ))
    registry.register(ToolDefinition(
        name="bench_compute", description="A deterministic compute.",
        input_schema={"type": "object", "properties": {}},
        handler=_compute, permission="read", risk="low", timeout_ms=5_000,
        requires=compute_requires,
    ))
    if pager:
        from harness.tool_outputs import register_tool_output_tools

        register_tool_output_tools(registry)
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent.", tools=list(registry.names()),
        maxSteps=10, maxToolCalls=20,
    )
    run_id = f"dep_{abs(hash(str(script)))}_{len(calls)}_{'p' if pager else 'b'}_{int(seed_output)}"
    request = RunRequest(
        runId=run_id,
        input=RunInput(query="Run the dependency benchmark."),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model="benchmark", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
    )
    store = AgentMemoryStore(os.path.join(tempfile.mkdtemp(prefix="be-dep-"), "agent-memory.db"))
    if seed_output:
        from harness.tool_outputs import ToolOutputStore

        ToolOutputStore(store._db).save(run_id, "bench_fetch", "x" * 100)
    bus = EventBus()
    events: list[dict] = []
    bus.subscribe(events.append)
    eval_runner.install_model_seam()
    token = eval_runner._MODEL_OVERRIDE.set(_Model(script))  # noqa: SLF001
    try:
        asyncio.run(graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), store, bus=bus,
        ))
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001
    blocked = [e for e in events if e.get("type") == "tool.preflight_blocked"]
    return calls, blocked, events


def test_compute_before_fetch_is_blocked_then_allowed_after_the_fetch():
    script = [
        [("bench_compute", {})],   # blocked: fetch has not run
        [("bench_fetch", {})],     # the prerequisite
        [("bench_compute", {})],   # now allowed
    ]
    calls, blocked, _ = _run(script)
    assert calls == ["bench_fetch", "bench_compute"]
    assert len(blocked) == 1
    assert blocked[0]["data"]["unmet"] == ["bench_fetch"]
    assert blocked[0]["data"]["code"] == "TOOL_DEPENDENCY_UNMET"


def test_a_satisfied_dependency_in_a_prior_turn_is_allowed():
    calls, blocked, _ = _run([
        [("bench_fetch", {})],
        [("bench_compute", {})],
    ])
    assert calls == ["bench_fetch", "bench_compute"]
    assert blocked == []


def test_an_earlier_sibling_in_the_same_turn_satisfies_the_dependency():
    calls, blocked, _ = _run([
        [("bench_fetch", {}), ("bench_compute", {})],
    ])
    assert calls == ["bench_fetch", "bench_compute"]
    assert blocked == []


def test_an_undeclared_dependency_needs_an_explicit_reference():
    # The tool declares nothing; only the `$tool:` argument reference is a signal.
    calls, blocked, _ = _run(
        [
            [("bench_compute", {"series": "$tool:bench_fetch"})],
            [("bench_fetch", {})],
            [("bench_compute", {"series": "$tool:bench_fetch"})],
        ],
        compute_requires=(),
    )
    assert calls == ["bench_fetch", "bench_compute"]
    assert len(blocked) == 1
    assert blocked[0]["data"]["unmet"] == ["bench_fetch"]


# ── The one production tool with a provably safe static prerequisite ───────


def test_read_tool_output_is_blocked_before_any_handle_exists():
    # A handle id is engine-generated: with no handle in this run, any call is
    # invalid, so the sentinel block is safe (no legitimate call can exist yet).
    _, blocked, events = _run(
        [[("read_tool_output", {"id": "tout_missing"})]], pager=True,
    )
    assert len(blocked) == 1
    assert blocked[0]["data"]["unmet"] == ["$tool_output"]
    assert not any(
        e.get("type") == "tool.completed"
        and e.get("data", {}).get("name") == "read_tool_output"
        for e in events
    )


def test_read_tool_output_is_allowed_once_a_handle_exists():
    # The specific id is still the handler's job; the preflight only proves that
    # an output was produced in this run.
    _, blocked, events = _run(
        [[("read_tool_output", {"id": "tout_missing"})]], pager=True, seed_output=True,
    )
    assert blocked == []
    assert any(
        e.get("type") == "tool.completed"
        and e.get("data", {}).get("name") == "read_tool_output"
        for e in events
    )
