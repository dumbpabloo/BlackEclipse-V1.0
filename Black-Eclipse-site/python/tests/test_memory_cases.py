"""Case-based memory — verified tool trajectories reused as worked shapes.

Synthetic only: a case stores tool NAMES and success flags, never a value, so
these tests assert the gate (clean completed run), the dedupe, the deterministic
ranking and the closed-loop success accounting.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
import types

import pytest
from langchain_core.messages import AIMessage

from harness import graph as graph_module
from harness.eclipse_memory.cases import (
    MemoryCaseStore,
    case_signature,
    clean_tools,
    deterministic_critique,
    render_case_block,
)
from harness.eclipse_memory.schema import SCHEMA_VERSION
from harness.eclipse_memory.store import EclipseMemoryStore
from harness.evaluation import runner as eval_runner
from harness.graph_context import _case_context, capture_verified_case
from harness.persistence import AgentMemoryStore
from harness.schemas import AgentConfig, ModelSettings, RunInput, RunRequest
from harness.tool_surface import register_tool_surface_tools
from harness.tools import ToolContext, ToolDefinition, ToolRegistry

CLEAN = [
    {"name": "market_get_company_profile", "ok": True},
    {"name": "market_get_prices", "ok": True},
    {"name": "finance_calc", "ok": True},
]


@pytest.fixture(autouse=True)
def _case_memory_on(monkeypatch):
    # Production defaults the flag OFF; these tests exercise the feature.
    monkeypatch.setenv("HARNESS_CASE_MEMORY", "on")


def _cases(tmp_path):
    store = EclipseMemoryStore(str(tmp_path / "eclipse-memory.db"))
    return store, MemoryCaseStore(store)


def _request(query: str, ticker: str = "", run_id: str = "run_1"):
    return types.SimpleNamespace(
        runId=run_id,
        input=types.SimpleNamespace(query=query, ticker=ticker),
        command=None,
    )


class _Policy:
    def get(self, key, default=None):
        return True if key == "memory_enabled" else default

    def get_all(self):
        return {"memory_enabled": True}


class _Service:
    def __init__(self, store):
        self.store = store
        self.policy = _Policy()


class _Emitter:
    def __init__(self):
        self.events = []

    async def emit(self, name, data=None):
        self.events.append((name, data or {}))


class _RunStore:
    def __init__(self, status, executions, events=None):
        self.status = status
        self.executions = executions
        self.events = events or []

    def get_run(self, run_id):
        return {"id": run_id, "status": self.status}

    def list_tool_executions(self, run_id):
        return self.executions

    def list_events(self, run_id):
        return self.events


def test_schema_creates_the_case_tables(tmp_path):
    store, _ = _cases(tmp_path)
    tables = {
        row[0]
        for row in store.db.connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
    }
    assert "MemoryCase" in tables
    assert "MemoryCaseUse" in tables
    assert SCHEMA_VERSION >= 38


def test_signature_is_order_insensitive():
    assert case_signature("AAPL price history") == case_signature("price history AAPL")
    assert case_signature("AAPL price", "AAPL") != case_signature("MSFT price", "MSFT")
    assert case_signature("AAPL price", "AAPL", "alice") != case_signature(
        "AAPL price", "AAPL", "bob"
    )


def test_cases_are_scoped_to_their_owner(tmp_path):
    _, cases = _cases(tmp_path)
    cases.capture(
        query="AAPL price history", entity="AAPL", tools=CLEAN,
        run_id="r_alice", owner_id="alice",
    )
    cases.capture(
        query="AAPL price history", entity="AAPL", tools=CLEAN,
        run_id="r_bob", owner_id="bob",
    )
    assert cases.count() == 2  # same task, two owners, no overwrite
    assert len(cases.retrieve("AAPL price history", owner_id="alice")) == 1
    assert len(cases.retrieve("AAPL price history", owner_id="bob")) == 1
    assert cases.retrieve("AAPL price history", owner_id="carol") == []
    # Anonymous cases never leak into a signed-in user's recall, or vice versa.
    cases.capture(query="AAPL price history", entity="AAPL", tools=CLEAN, run_id="r_anon")
    assert len(cases.retrieve("AAPL price history", owner_id=None)) == 1
    assert len(cases.retrieve("AAPL price history", owner_id="alice")) == 1


def test_clean_tools_collapses_repeats_and_keeps_order():
    cleaned = clean_tools([
        {"name": "a", "ok": True},
        {"name": "a", "ok": True},
        {"name": "b", "ok": False},
        {"name": "", "ok": True},
    ])
    assert cleaned == [{"name": "a", "ok": True}, {"name": "b", "ok": False}]


def test_critique_is_factual_and_never_invents():
    text = deterministic_critique(clean_tools(CLEAN), "verified")
    assert "market_get_company_profile -> market_get_prices" in text
    assert "All recorded calls succeeded" in text
    failed = clean_tools([{"name": "a", "ok": True}, {"name": "b", "ok": False}])
    assert "Failed calls: b" in deterministic_critique(failed, "verified")


def test_capture_stores_a_clean_verified_trajectory(tmp_path):
    _, cases = _cases(tmp_path)
    stored = cases.capture(query="AAPL price history", tools=CLEAN, run_id="run_1")
    assert stored is not None
    assert stored["created"] is True
    assert stored["outcome"] == "verified"
    assert stored["uses"] == 0 and stored["successes"] == 0
    assert cases.count() == 1


def test_capture_rejects_short_or_failed_trajectories(tmp_path):
    _, cases = _cases(tmp_path)
    assert cases.capture(query="one tool", tools=CLEAN[:1]) is None
    failed = CLEAN[:2] + [{"name": "finance_calc", "ok": False}]
    assert cases.capture(query="failed call", tools=failed) is None
    assert cases.capture(query="not verified", tools=CLEAN, outcome="unverified") is None
    assert cases.count() == 0


def test_capture_dedupes_the_same_task_class(tmp_path):
    _, cases = _cases(tmp_path)
    first = cases.capture(query="AAPL price history", tools=CLEAN, run_id="run_1")
    second = cases.capture(query="price history for AAPL", tools=CLEAN, run_id="run_2")
    assert first["created"] is True
    assert second["created"] is False and second["updated"] is True
    assert cases.count() == 1
    assert cases.get(first["id"]).runId == "run_2"


def test_capture_redacts_secrets_from_the_task_text(tmp_path):
    _, cases = _cases(tmp_path)
    stored = cases.capture(
        query="api_key=supersecret123 analyze AAPL price history",
        tools=CLEAN, run_id="r1",
    )
    assert "supersecret123" not in stored["query"]
    assert "[redacted]" in stored["query"]


def test_retrieve_prefers_the_matching_case(tmp_path):
    _, cases = _cases(tmp_path)
    cases.capture(
        query="What was AAPL's price in March 2024?", entity="AAPL",
        tools=CLEAN, run_id="run_1",
    )
    cases.capture(
        query="What was MSFT revenue in 2024?", entity="MSFT",
        tools=CLEAN, run_id="run_2",
    )
    rows = cases.retrieve("AAPL price history 2024", entity="AAPL", limit=2)
    assert rows
    assert rows[0]["entity"] == "AAPL"


def test_retrieve_drops_unrelated_cases(tmp_path):
    _, cases = _cases(tmp_path)
    cases.capture(query="What was AAPL's price?", entity="AAPL", tools=CLEAN, run_id="r1")
    assert cases.retrieve("Explain the yield curve", entity=None) == []


def test_retrieve_drops_a_weakly_similar_case(tmp_path):
    # One shared token out of five is not enough to spend prompt/exploration
    # budget on a procedure hint.
    _, cases = _cases(tmp_path)
    cases.capture(query="AAPL price history", entity="AAPL", tools=CLEAN, run_id="r1")
    assert cases.retrieve("AAPL revenue growth outlook for 2025", entity="AAPL") == []
    assert cases.retrieve("AAPL price history 2024", entity="AAPL")


def test_use_is_idempotent_per_run_and_success_is_measured(tmp_path):
    _, cases = _cases(tmp_path)
    stored = cases.capture(query="AAPL price history", tools=CLEAN, run_id="run_1")
    case_id = stored["id"]
    assert cases.record_use(case_id, "run_2") is True
    assert cases.record_use(case_id, "run_2") is False
    assert cases.get(case_id).uses == 1
    assert cases.record_outcome_for_run("run_2", ok=True) == 1
    case = cases.get(case_id)
    assert case.successes == 1
    assert case.to_dict()["successRate"] == 1.0
    # A second terminal event must not double-count.
    assert cases.record_outcome_for_run("run_2", ok=True) == 0


def test_failed_reuse_lowers_the_rate_without_a_success(tmp_path):
    _, cases = _cases(tmp_path)
    case_id = cases.capture(query="AAPL price history", tools=CLEAN, run_id="r1")["id"]
    cases.record_use(case_id, "r2")
    assert cases.record_outcome_for_run("r2", ok=False) == 1
    case = cases.get(case_id)
    assert case.uses == 1 and case.successes == 0
    assert case.to_dict()["successRate"] == 0.0


def test_render_block_is_labelled_and_bounded(tmp_path):
    _, cases = _cases(tmp_path)
    stored = cases.capture(query="AAPL price history", tools=CLEAN, run_id="r1")
    block = render_case_block([stored], max_chars=1200)
    assert "Prior worked cases" in block
    assert "unverified context" in block.lower()
    assert "market_get_company_profile" in block

    many = [
        {**stored, "id": f"case_{i}", "query": "AAPL " + ("price history " * 20)}
        for i in range(6)
    ]
    bounded = render_case_block(many, max_chars=220)
    assert len(bounded) <= 220


def test_capture_verified_case_only_for_a_clean_completed_run(tmp_path):
    store, cases = _cases(tmp_path)
    service = _Service(store)
    executions = [
        {"name": "market_get_prices", "ok": True},
        {"name": "finance_calc", "ok": True},
    ]
    request = _request("AAPL price history")
    stored = capture_verified_case(
        request, _RunStore("completed", executions), service, "the answer",
    )
    assert stored is not None and stored["created"] is True
    assert cases.count() == 1

    # A failed run captures nothing and settles uses as failed.
    failed = capture_verified_case(
        _request("MSFT revenue", run_id="run_2"),
        _RunStore("failed", executions), service, "",
    )
    assert failed is None
    assert cases.count() == 1


def test_a_case_carries_the_argument_convention_not_just_tool_names(tmp_path):
    _, cases = _cases(tmp_path)
    stored = cases.capture(query="Sortino ratio for returns", tools=[
        {"name": "finance_metric_catalog", "ok": True},
        {"name": "finance_series", "ok": True,
         "argumentKeys": ["input", "metric", "observations", "options"]},
    ], run_id="r1")
    assert stored["tools"][1]["argumentKeys"] == [
        "input", "metric", "observations", "options",
    ]
    block = render_case_block([stored])
    assert "finance_series(input, metric, observations, options)" in block


def test_capture_reads_argument_keys_from_the_run_events(tmp_path):
    store, cases = _cases(tmp_path)
    executions = [
        {"name": "finance_calc", "ok": True, "toolCallId": "c1"},
        {"name": "finance_metrics", "ok": True, "toolCallId": "c2"},
    ]
    events = [
        {"type": "tool.requested", "data": {
            "toolCallId": "c1", "argumentKeys": ["inputs", "metric"],
        }},
        {"type": "tool.requested", "data": {
            "toolCallId": "c2", "argumentKeys": ["metric", "inputs"],
        }},
    ]
    stored = capture_verified_case(
        _request("Margins for revenue 1000"),
        _RunStore("completed", executions, events), _Service(store), "answer",
    )
    assert stored is not None
    assert stored["tools"][0]["argumentKeys"] == ["inputs", "metric"]
    assert stored["tools"][1]["argumentKeys"] == ["inputs", "metric"]
    assert cases.count() == 1


def test_capture_resolves_a_lazy_tool_invoke_to_the_inner_tool(tmp_path):
    store, cases = _cases(tmp_path)
    executions = [
        {"name": "tool_invoke", "ok": True, "toolCallId": "c1"},
        {"name": "tool_invoke", "ok": True, "toolCallId": "c2"},
    ]
    events = [
        {"type": "tool.requested", "data": {
            "toolCallId": "c1", "name": "tool_invoke",
            "invokedTool": "finance_metric_catalog", "invokedArgumentKeys": [],
        }},
        {"type": "tool.requested", "data": {
            "toolCallId": "c2", "name": "tool_invoke",
            "invokedTool": "finance_series",
            "invokedArgumentKeys": ["input", "metric", "observations"],
        }},
    ]
    stored = capture_verified_case(
        _request("Sortino ratio for returns"),
        _RunStore("completed", executions, events), _Service(store), "answer",
    )
    assert stored is not None
    assert stored["tools"][0]["name"] == "finance_metric_catalog"
    assert stored["tools"][1]["name"] == "finance_series"
    assert stored["tools"][1]["argumentKeys"] == ["input", "metric", "observations"]


def test_capture_and_recall_respect_a_disabled_store(tmp_path):
    store, cases = _cases(tmp_path)

    class _OffPolicy(_Policy):
        def get(self, key, default=None):
            return False if key == "memory_enabled" else default

    service = _Service(store)
    service.policy = _OffPolicy()
    executions = [
        {"name": "market_get_prices", "ok": True},
        {"name": "finance_calc", "ok": True},
    ]
    stored = capture_verified_case(
        _request("AAPL price history"), _RunStore("completed", executions), service, "answer",
    )
    assert stored is None
    assert cases.count() == 0


def test_case_memory_flag_is_a_kill_switch(tmp_path, monkeypatch):
    store, cases = _cases(tmp_path)
    cases.capture(query="AAPL price history", entity="AAPL", tools=CLEAN, run_id="r1")
    monkeypatch.setenv("HARNESS_CASE_MEMORY", "off")
    import asyncio

    block = asyncio.run(
        _case_context(_request("AAPL price history 2024", "AAPL", "run_2"), _Service(store), _Emitter())
    )
    assert block == ""
    stored = capture_verified_case(
        _request("AAPL price history"),
        _RunStore("completed", [
            {"name": "market_get_prices", "ok": True},
            {"name": "finance_calc", "ok": True},
        ]),
        _Service(store), "answer",
    )
    assert stored is None


class _ScriptModel:
    """Emit each pre-scripted lazy `tool_invoke` call, then a final answer."""

    def __init__(self, script):
        self.script = script
        self.index = 0

    def bind_tools(self, tools):
        return self

    async def ainvoke(self, messages):
        if self.index >= len(self.script):
            return AIMessage(content="done")
        name, args = self.script[self.index]
        self.index += 1
        return AIMessage(content="", tool_calls=[{
            "id": f"call_{self.index}", "name": name, "args": args,
        }])

    async def astream(self, messages):
        yield await self.ainvoke(messages)


def test_execute_run_captures_the_inner_lazy_tool_and_keys(tmp_path):
    mem_store = EclipseMemoryStore(str(tmp_path / "eclipse-memory.db"))
    service = _Service(mem_store)
    registry = ToolRegistry()

    async def _fetch(_args, _ctx):
        return "fetched", {"ok": True}

    async def _calc(_args, _ctx):
        return "computed", {"ok": True}

    registry.register(ToolDefinition(
        name="bench_fetch", description="Fetch.", permission="read", risk="low",
        input_schema={"type": "object", "properties": {}}, handler=_fetch,
    ))
    registry.register(ToolDefinition(
        name="bench_calc", description="Compute.", permission="read", risk="low",
        input_schema={"type": "object", "properties": {}}, handler=_calc,
    ))
    register_tool_surface_tools(registry)
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent.", tools=list(registry.names()),
        maxSteps=8, maxToolCalls=20,
    )
    request = RunRequest(
        runId="e2e_case_capture",
        input=RunInput(query="Fetch and compute for AAPL"),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model="benchmark", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
    )
    run_store = AgentMemoryStore(
        os.path.join(tempfile.mkdtemp(prefix="be-case-e2e-"), "agent-memory.db")
    )
    model = _ScriptModel([
        ("tool_invoke", {"name": "bench_fetch", "arguments": {"symbol": "AAPL", "days": 5}}),
        ("tool_invoke", {"name": "bench_calc", "arguments": {"metric": "pe", "inputs": {"price": 100}}}),
    ])
    eval_runner.install_model_seam()
    token = eval_runner._MODEL_OVERRIDE.set(model)  # noqa: SLF001
    try:
        asyncio.run(graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), run_store,
            memory_service=service,
        ))
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001

    cases = MemoryCaseStore(mem_store)
    rows = cases.retrieve("Fetch and compute for AAPL")
    assert rows, "the completed run should have produced a case"
    tools = rows[0]["tools"]
    assert [entry["name"] for entry in tools] == ["bench_fetch", "bench_calc"]
    assert tools[0]["argumentKeys"] == ["days", "symbol"]
    assert tools[1]["argumentKeys"] == ["inputs", "metric"]


def test_case_context_injects_and_records_use(tmp_path):
    store, cases = _cases(tmp_path)
    cases.capture(query="AAPL price history", entity="AAPL", tools=CLEAN, run_id="r1")
    emitter = _Emitter()
    import asyncio

    block = asyncio.run(
        _case_context(_request("AAPL price history 2024", "AAPL", "run_2"), _Service(store), emitter)
    )
    assert "Prior worked cases" in block
    assert any(name == "case.retrieved" for name, _ in emitter.events)
    case = cases.get(cases.retrieve("AAPL price history", entity="AAPL")[0]["id"])
    assert case.uses == 1
