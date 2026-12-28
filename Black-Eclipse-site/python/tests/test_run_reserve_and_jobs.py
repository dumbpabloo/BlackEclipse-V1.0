"""Deadline-reserve, code-mode boundary, and background-job session notices."""

from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

import numpy as np
import pytest
from langchain_core.messages import AIMessage, ToolMessage

from harness.code_mode import register_code_mode_tool
from harness.fabric.models import Job
from harness.ml.adapters import RandomForestModel
from harness.retry_policy import RunDeadline
from harness.session_job_notices import (
    inject_into_state,
    pending_notices,
    record_terminal_notice,
)
from harness.tool_guardrails import ToolGuardrail
from harness.tool_turn import ToolTurn, ToolTurnDeps
from harness.tools import ToolContext, ToolDefinition, ToolRegistry
from harness.turn_finalization import (
    FINAL_ANSWER_RESERVE_S,
    build_timeout_partial_answer,
    reserve_for_run,
)
from harness.persistence import AgentMemoryStore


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


def _deps(reg: ToolRegistry, *, deadline: RunDeadline, run_timeout_s: float) -> ToolTurnDeps:
    async def hook(*args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def checkpoint(*args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def step_completed(*args, **kwargs):  # noqa: ANN002, ANN003
        return None

    async def authorize(_tool, _args, _ctx):  # noqa: ANN001
        return True

    return ToolTurnDeps(
        request=SimpleNamespace(runId="run-reserve", taskId=None),
        store=_Store(), emitter=_Emitter(), registry=reg,
        ctx=ToolContext(
            run_id="run-reserve", log=lambda *_: None, tool_registry=reg,
            authorize_effect=authorize, deadline=deadline,
            final_answer_reserve_s=reserve_for_run(run_timeout_s),
        ),
        effects=None, lineage=None, plan=None, gaps=_Gaps(),
        gap_need="", deadline=deadline, run_timeout_s=run_timeout_s,
        max_tool_calls=None, tool_timeout_ms=60_000, allowed=None,
        guard=ToolGuardrail(mode="off"), hook=hook,
        write_checkpoint=checkpoint, emit_step_completed=step_completed,
    )


def test_deadline_work_and_final_budgets_leave_the_reserve() -> None:
    deadline = RunDeadline(100.0)
    work = deadline.work_budget(20.0)
    final = deadline.final_budget(5.0)
    assert 78.0 <= work <= 80.0
    assert 93.0 <= final <= 95.0
    assert reserve_for_run(1200.0) == FINAL_ANSWER_RESERVE_S
    assert reserve_for_run(20.0) == 5.0


@pytest.mark.asyncio
async def test_tool_dispatch_is_clamped_before_the_run_deadline() -> None:
    reg = ToolRegistry()

    async def slow(_args, _ctx):  # noqa: ANN001
        await asyncio.sleep(30)
        return "too late", {"status": "ok"}

    reg.register(ToolDefinition(
        name="slow_tool", description="slow",
        input_schema={"type": "object", "properties": {}},
        handler=slow, permission="read",
    ))
    timeout_s = 2.0
    deadline = RunDeadline(timeout_s)
    deps = _deps(reg, deadline=deadline, run_timeout_s=timeout_s)
    started = time.monotonic()
    result = await ToolTurn(deps).run({
        "messages": [AIMessage(content="", tool_calls=[
            {"name": "slow_tool", "args": {}, "id": "c1"},
        ])],
        "step": 1,
    })
    elapsed = time.monotonic() - started
    # Reserve for a 2s run is 0.5s, so the tool is stopped around 1.5s, not at
    # the 2s hard deadline. The final-answer window remains.
    assert elapsed < timeout_s - 0.15
    assert deadline.remaining() >= 0.2
    tool_message = result["messages"][1]
    assert isinstance(tool_message, ToolMessage)
    assert "timed out" in str(tool_message.content).lower()
    assert any(name == "tool.budget_clamped" for name, _payload in deps.emitter.events)


def test_timeout_partial_answer_names_pending_jobs_and_progress() -> None:
    request = SimpleNamespace(input=SimpleNamespace(query="run ML and explain it"))
    state = {
        "messages": [
            AIMessage(content="I built two datasets and submitted the comparison."),
            ToolMessage(
                content='{"background": true, "job": {"jobId": "job_48b8793f487047e1"}}',
                tool_call_id="c1",
            ),
        ],
    }
    partial = build_timeout_partial_answer(request, state)
    assert "run ML and explain it" in partial
    assert "I built two datasets" in partial
    assert "job_48b8793f487047e1" in partial


@pytest.mark.asyncio
async def test_code_mode_rejects_long_running_tools(monkeypatch) -> None:
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    reg = ToolRegistry()
    called = {"n": 0}

    async def long_handler(_args, _ctx):  # noqa: ANN001
        called["n"] += 1
        return "done", {"status": "ok"}

    reg.register(ToolDefinition(
        name="ml_compare_models", description="long",
        input_schema={"type": "object", "properties": {}},
        handler=long_handler, permission="read", long_running=True,
    ))
    ctx = ToolContext(run_id="run_cm", log=lambda *_: None, tool_registry=reg)
    from harness.code_mode import run_code_mode

    result = await run_code_mode(
        "tools.call('ml_compare_models')\nresult = 1\n", ctx=ctx, timeout_s=10,
    )
    assert result.ok is False
    assert "long-running" in result.error.lower()
    assert "background=true" in result.error
    assert called["n"] == 0


@pytest.mark.asyncio
async def test_tool_code_handler_refuses_when_reserve_is_exhausted(monkeypatch) -> None:
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    reg = ToolRegistry()
    register_code_mode_tool(reg)
    tool = reg.get("tool_code")
    deadline = RunDeadline(0.02)
    deadline_ctx = ToolContext(
        run_id="run_cm", log=lambda *_: None, tool_registry=reg,
        deadline=deadline, final_answer_reserve_s=0.0,
        agent=SimpleNamespace(id="eclipse-agent"),
    )
    text, data = await tool.handler({"code": "result = 1"}, deadline_ctx)
    assert "reserve" in text.lower()
    assert data.get("ok") is False


@pytest.mark.asyncio
async def test_background_job_notice_is_persisted_and_injected_once(tmp_path) -> None:
    store = AgentMemoryStore(str(tmp_path / "am.db"))
    store.create_chat_session("chat_1", title="ML turn")
    job = Job(
        id="job_abc12345deadbeef", type="ml", session_id="chat_1",
        status="SUCCEEDED",
        output={"mode": "compare", "winner": {"modelFamily": "dummy"}},
    )
    notice_id = record_terminal_notice(store, job)
    assert notice_id
    pending = pending_notices(store, "chat_1")
    assert len(pending) == 1 and pending[0]["jobId"] == job.id

    state = {"messages": [AIMessage(content="hello")]}
    injected = inject_into_state(state, store, "chat_1")
    assert len(injected["messages"]) == 2
    text = str(injected["messages"][-1].content)
    assert "job_abc12345deadbeef" in text
    assert "kind=\"ml_job\"" in text
    assert "dummy" in text
    assert pending_notices(store, "chat_1") == []

    # A second step/run does not receive the same notice again.
    again = inject_into_state(injected, store, "chat_1")
    assert len(again["messages"]) == len(injected["messages"])


class _ScriptedModel:
    def __init__(self, responses):  # noqa: ANN001
        self._responses = list(responses)

    def bind_tools(self, _tools):  # noqa: ANN001
        return self

    async def astream(self, _messages):  # noqa: ANN001
        yield self._responses.pop(0)


@pytest.mark.asyncio
async def test_tool_timeout_keeps_reserve_and_completes_with_final_answer(
    tmp_path, monkeypatch,
) -> None:
    from harness import graph as graph_module
    from harness import run_timeout as run_timeout_module
    from harness.schemas import ModelSettings, RunInput, RunRequest
    from harness.tools import DataBridge, ToolRegistry

    class _Bridge(DataBridge):
        async def fetch(self, capability, params):  # noqa: ANN001, ARG002
            return {"status": "UNAVAILABLE"}

    reg = ToolRegistry()

    async def slow(_args, _ctx):  # noqa: ANN001
        await asyncio.sleep(30)
        return "too late", {"status": "ok"}

    reg.register(ToolDefinition(
        name="slow_tool", description="slow",
        input_schema={"type": "object", "properties": {}},
        handler=slow, permission="read", parallel_safe=False,
    ))
    model = _ScriptedModel([
        AIMessage(content="", tool_calls=[
            {"name": "slow_tool", "args": {}, "id": "call_slow"},
        ]),
        AIMessage(content="The background job is still running; here is where things stand."),
    ])
    monkeypatch.setattr(graph_module, "build_chat_model", lambda _settings: model)
    monkeypatch.setattr(graph_module, "chat_run_budget", lambda _agent, _req: 2.0)
    monkeypatch.setattr(run_timeout_module, "FINAL_GRACE_S", 0.05)
    store = AgentMemoryStore(str(tmp_path / "am.db"))
    req = RunRequest(
        runId="run_tool_reserve",
        input=RunInput(query="run a slow job"),
        agentId="eclipse-agent",
        modelSettings=ModelSettings(
            provider="ollama", model="llama3.1",
            base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000",
    )
    result = await graph_module.execute_run(req, reg, _Bridge(), store)
    assert result.status == "completed"
    assert result.error is None
    assert "still running" in (result.output or "").lower()
    events = store.list_events("run_tool_reserve")
    types = [event.get("type") for event in events]
    assert "tool.budget_clamped" in types
    assert "run.partial" not in types


class _ExpiredDeadline:
    def remaining(self) -> float:
        return 0.0

    def expired(self) -> bool:
        return True

    def work_budget(self, reserve_s: float = 0.0) -> float:
        return 0.0

    def final_budget(self, grace_s: float = 0.0) -> float:
        return 0.0


@pytest.mark.asyncio
async def test_expired_run_still_persists_a_nonempty_partial_answer(tmp_path, monkeypatch) -> None:
    from harness import graph as graph_module
    from harness.schemas import ModelSettings, RunInput, RunRequest
    from harness.tools import DataBridge

    class _Bridge(DataBridge):
        async def fetch(self, capability, params):  # noqa: ANN001, ARG002
            return {"status": "UNAVAILABLE"}

    store = AgentMemoryStore(str(tmp_path / "am.db"))
    monkeypatch.setattr(graph_module, "RunDeadline", lambda _seconds: _ExpiredDeadline())
    req = RunRequest(
        runId="run_expired_partial",
        input=RunInput(query="use pandas on AAPL"),
        agentId="eclipse-agent",
        modelSettings=ModelSettings(
            provider="ollama", model="llama3.1",
            base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000",
    )
    result = await graph_module.execute_run(req, ToolRegistry(), _Bridge(), store)
    assert result.status == "failed"
    assert result.error is not None and result.error.code == "RUN_TIMEOUT"
    assert isinstance(result.output, str) and "use pandas on AAPL" in result.output
    run_row = store.get_run("run_expired_partial")
    assert run_row is not None and run_row.get("output") == result.output


@pytest.mark.asyncio
async def test_ml_background_tool_forwards_session_and_run_links(monkeypatch) -> None:
    from harness.ml import service as ml_service
    from harness.ml import tools as ml_tools

    captured: dict = {}

    async def fake_submit(payload, *, owner=None, session_id=None, run_id=None):  # noqa: ANN001
        captured.update({
            "owner": owner, "session_id": session_id, "run_id": run_id,
        })
        return {"jobId": "job_abc12345deadbeef", "status": "QUEUED", "mode": "BACKGROUND"}

    monkeypatch.setattr(ml_service, "submit_compare_background", fake_submit)
    ctx = ToolContext(
        run_id="run_ml", session_id="chat_ml", log=lambda *_: None,
    )
    text, data = await ml_tools.ml_compare_models(
        {"background": True, "datasetId": "mld_1", "datasetVersion": "1.0.0",
         "families": ["dummy"]}, ctx,
    )
    assert captured == {
        "owner": None, "session_id": "chat_ml", "run_id": "run_ml",
    }
    assert data.get("background") is True
    assert "do not poll" in text.lower()


def test_random_forest_split_is_fast_on_the_incident_dataset_size() -> None:
    rng = np.random.default_rng(7)
    X = rng.normal(size=(227, 5))
    y = (X[:, 0] + 0.3 * X[:, 1] > 0).astype(float)
    started = time.monotonic()
    model = RandomForestModel(
        "classification", n_estimators=200, max_depth=6,
        min_samples_leaf=5, seed=7,
    ).fit(X, y)
    elapsed = time.monotonic() - started
    assert len(model.trees) == 200
    assert elapsed < 10.0, f"random_forest fit took {elapsed:.2f}s"
