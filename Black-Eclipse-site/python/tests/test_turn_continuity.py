"""W1 — turn continuity: frozen controls, delivery state, checkpoint routing.

Covers the checkpoint boundary that owns pending tool calls (`agent_step`
resumes at `tools`, never re-calling the model for a new decision), frozen
turn controls surviving a resume, delivery/recovery classification, bounded
pending-control descriptors and the read-only approval-pending view.
"""

from __future__ import annotations

import os
import tempfile

import pytest
from langchain_core.messages import AIMessage

from harness import graph as graph_module
from harness.coding_runtimes import model_pin
from harness.mcp.approvals import ApprovalStore
from harness.persistence import AgentMemoryStore
from harness.run_lineage import RunLineage
from harness.schemas import AgentConfig, ModelSettings, RunInput, RunRequest
from harness.tools import DataBridge, ToolRegistry, ToolDefinition
from harness.turn_state import (
    TurnControls,
    classify_delivery_state,
    controls_from_checkpoints,
    latest_pending_controls,
    pending_approval_controls,
    pending_controls_from_tool_calls,
)


class ProcessKilled(BaseException):
    """A hard kill, like a signal/interpreter death."""


@pytest.fixture()
def store(tmp_path):
    s = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield s
    s.close()


def _settings(model="m1"):
    return ModelSettings(
        provider="ollama", model=model, base_url="http://localhost:11434/v1",
        api_key="SECRET",
    )


def _req(run_id="run_turn", **kwargs):
    defaults = dict(
        runId=run_id,
        runtimeId="eclipse-native",
        permission="plan_only",
        autonomy="plan_only",
        settingsRevision=7,
        input=RunInput(query="call the tool"),
        agent=AgentConfig(
            id="turn-test", name="Turn", systemPrompt="sys",
            tools=["counting_tool"], maxSteps=4,
        ),
        modelSettings=_settings(),
        callbackBaseUrl="http://127.0.0.1:3000",
    )
    defaults.update(kwargs)
    return RunRequest(**defaults)


def _registry(counter):
    reg = ToolRegistry()

    async def handler(_args, _ctx):
        counter["attempts"] += 1
        if counter["attempts"] == 1:
            raise ProcessKilled("killed during tool")
        counter["completed"] += 1
        return "counted", {"status": "OK"}

    reg.register(ToolDefinition(
        name="counting_tool", description="counts",
        input_schema={"type": "object", "properties": {"x": {"type": "integer"}}},
        handler=handler, permission="read", risk="low",
    ))
    return reg


class FirstCallModel:
    def __init__(self):
        self.calls = 0

    def bind_tools(self, tools):
        return self

    async def ainvoke(self, messages):
        self.calls += 1
        return AIMessage(
            content="",
            tool_calls=[{"id": "c1", "name": "counting_tool", "args": {"x": 1}}],
        )

    async def astream(self, messages):
        yield await self.ainvoke(messages)


class AnswerModel:
    def __init__(self):
        self.calls = 0

    def bind_tools(self, tools):
        return self

    async def ainvoke(self, messages):
        self.calls += 1
        return AIMessage(content="resumed answer")

    async def astream(self, messages):
        yield await self.ainvoke(messages)


# -- pure classification / descriptors --------------------------------------


def test_delivery_state_classification_is_conservative():
    accepted = {"kind": "agent_step", "payload": {"deliveryState": "accepted"}}
    not_sent = {"kind": "agent_step", "payload": {"deliveryState": "not_sent"}}
    assert classify_delivery_state(status="completed", error=None, latest=None) == (
        "accepted", "none",
    )
    assert classify_delivery_state(
        status="failed", error={"code": "INVALID_INPUT"}, latest=None,
    ) == ("not_sent", "none")
    assert classify_delivery_state(
        status="failed", error={"code": "RESUME_CONFLICT"}, latest=None,
    ) == ("not_sent", "none")
    assert classify_delivery_state(
        status="failed", error={"code": "PROVIDER_ERROR"}, latest=accepted,
        saw_agent_step=True,
    ) == ("accepted", "continue")
    assert classify_delivery_state(
        status="failed", error={"code": "PROVIDER_ERROR"}, latest=not_sent,
        saw_agent_step=False,
    ) == ("not_sent", "retry")
    # Failed before any persisted boundary: never claim it was never sent.
    assert classify_delivery_state(
        status="failed", error={"code": "INTERNAL_ERROR"}, latest=None,
    ) == ("unknown", "continue")


def test_controls_roundtrip_and_pending_descriptors_are_bounded():
    controls = TurnControls(
        runtimeId="eclipse-native", autonomy="plan_only", permission="plan_only",
        planMode=True, model="m1", provider="ollama", reasoningLevel="low",
        settingsRevision=3, modelPin="abc", workspaceId="ws_1",
        allowlistHash="h",
    )
    restored = TurnControls.from_dict(controls.to_dict())
    assert restored == controls
    checkpoints = [{"kind": "agent_step", "payload": {"turnControls": controls.to_dict()}}]
    assert controls_from_checkpoints(checkpoints)["permission"] == "plan_only"

    calls = [{"id": f"c{i}", "name": "t", "args": {"secret": "x" * 500}}
             for i in range(80)]
    message = AIMessage(content="", tool_calls=calls)
    pending = pending_controls_from_tool_calls(message, 4)
    assert len(pending) == 50
    assert pending[0]["stepIndex"] == 4
    assert "args" not in pending[0]
    assert "secret" not in repr(pending)
    long_call = AIMessage(content="", tool_calls=[
        {"id": "i" * 300, "name": "n" * 300, "args": {}},
    ])
    long_pending = pending_controls_from_tool_calls(long_call, 1)
    assert len(long_pending[0]["toolCallId"]) == 120
    assert len(long_pending[0]["name"]) == 120


def test_latest_pending_controls_does_not_resurface_stale_agent_step(store):
    store.create_run("run_pending", "code-agent", {"query": "q"})
    lineage = RunLineage(store)
    pending = [{"kind": "tool", "stepIndex": 1, "toolCallId": "c1", "name": "t"}]
    lineage.save_checkpoint("run_pending", "agent_step", {
        "step": 1, "pendingControls": pending, "turnControls": {"runtimeId": "eclipse-native"},
    })
    assert latest_pending_controls(lineage.list_checkpoints("run_pending")) == pending
    lineage.save_checkpoint("run_pending", "tool_results", {"step": 1})
    assert latest_pending_controls(lineage.list_checkpoints("run_pending")) == []
    lineage.save_checkpoint("run_pending", "replan", {"step": 1})
    assert latest_pending_controls(lineage.list_checkpoints("run_pending")) == []


def test_pending_approval_controls_reads_but_never_decides(store):
    store.create_run("run_appr", "code-agent", {"query": "q"})
    approvals = ApprovalStore(store)
    pending = approvals.request(
        server_id="srv", tool="write_thing", eclipse_tool="mcp__srv__write_thing",
        effect="write", args={"a": 1}, run_id="run_appr",
    )
    items = pending_approval_controls(approvals, "run_appr", step_index=2)
    assert len(items) == 1
    assert items[0]["kind"] == "approval"
    assert items[0]["approvalId"] == pending["id"]
    assert items[0]["name"] == "mcp__srv__write_thing"
    # Still pending: the descriptor is a view, never a decision/consume.
    assert approvals.get(pending["id"])["status"] == "pending"
    assert pending_approval_controls(approvals, "other_run") == []
    assert pending_approval_controls(None, "run_appr") == []


# -- graph resume routing + frozen controls ---------------------------------


@pytest.mark.asyncio
async def test_agent_step_resumes_at_tools_not_agent(store, monkeypatch):
    counter = {"attempts": 0, "completed": 0}
    registry = _registry(counter)
    first_model = FirstCallModel()
    monkeypatch.setattr(graph_module, "build_chat_model", lambda _s: first_model)
    with pytest.raises(ProcessKilled):
        await graph_module.execute_run(
            _req("run_crash_tool"), registry, DataBridge(), store,
        )
    assert first_model.calls == 1
    lineage = RunLineage(store)
    checkpoint = lineage.latest_checkpoint("run_crash_tool")
    assert checkpoint is not None and checkpoint["kind"] == "agent_step"
    assert checkpoint["payload"]["pendingControls"][0]["toolCallId"] == "c1"
    pending_checkpoint_id = checkpoint["id"]

    resumed_model = AnswerModel()
    seen_models = []

    def build(settings):
        seen_models.append(settings.model)
        return resumed_model

    monkeypatch.setattr(graph_module, "build_chat_model", build)
    resumed = await graph_module.execute_run(
        _req("run_crash_tool", resumeFrom=pending_checkpoint_id),
        registry, DataBridge(), store,
    )
    assert resumed.status == "completed", resumed.error
    assert resumed.output == "resumed answer"
    # The model was called ONCE (after tools), not before replaying the tool.
    assert resumed_model.calls == 1
    assert counter["attempts"] == 2 and counter["completed"] == 1


@pytest.mark.asyncio
async def test_resume_keeps_frozen_controls_and_model_pin(store, monkeypatch):
    counter = {"attempts": 0, "completed": 0}
    registry = _registry(counter)
    monkeypatch.setattr(graph_module, "build_chat_model", lambda _s: FirstCallModel())
    with pytest.raises(ProcessKilled):
        await graph_module.execute_run(
            _req("run_frozen", modelSettings=_settings("frozen-model")),
            registry, DataBridge(), store,
        )
    lineage = RunLineage(store)
    checkpoint = lineage.latest_checkpoint("run_frozen")
    stored = checkpoint["payload"]["turnControls"]
    assert stored["permission"] == "plan_only"
    assert stored["autonomy"] == "plan_only"
    assert stored["model"] == "frozen-model"
    assert stored["modelPin"] == model_pin(
        _settings("frozen-model"), settings_revision=7,
    )["digest"]

    resumed_model = AnswerModel()
    seen = []

    def build(settings):
        seen.append(settings.model)
        return resumed_model

    monkeypatch.setattr(graph_module, "build_chat_model", build)
    # The caller tries to widen controls and swap the model at the same revision.
    resumed = await graph_module.execute_run(
        _req(
            "run_frozen", resumeFrom=checkpoint["id"],
            permission="edit_verify", autonomy="edit_verify",
            modelSettings=_settings("changed-model"),
        ),
        registry, DataBridge(), store,
    )
    assert resumed.status == "completed", resumed.error
    assert resumed.runtimeId == "eclipse-native"
    assert resumed.permission == "plan_only"
    assert resumed.settingsRevision == 7
    assert resumed.deliveryState == "accepted"
    assert resumed.recoveryAction == "none"
    assert seen == ["frozen-model"]
    frozen = controls_from_checkpoints(lineage.list_checkpoints("run_frozen"))
    assert frozen is not None
    assert frozen["permission"] == "plan_only"
    assert frozen["autonomy"] == "plan_only"
    assert frozen["model"] == "frozen-model"
    assert frozen["modelPin"] == model_pin(
        _settings("frozen-model"), settings_revision=7,
    )["digest"]


@pytest.mark.asyncio
async def test_changed_settings_revision_allows_model_repin(store, monkeypatch):
    counter = {"attempts": 0, "completed": 0}
    registry = _registry(counter)
    monkeypatch.setattr(graph_module, "build_chat_model", lambda _s: FirstCallModel())
    with pytest.raises(ProcessKilled):
        await graph_module.execute_run(
            _req("run_repin", modelSettings=_settings("old-model")),
            registry, DataBridge(), store,
        )
    checkpoint = RunLineage(store).latest_checkpoint("run_repin")
    seen = []
    monkeypatch.setattr(
        graph_module, "build_chat_model",
        lambda settings: (seen.append(settings.model), AnswerModel())[1],
    )
    resumed = await graph_module.execute_run(
        _req(
            "run_repin", resumeFrom=checkpoint["id"],
            modelSettings=_settings("new-model"), settingsRevision=8,
        ),
        registry, DataBridge(), store,
    )
    assert resumed.status == "completed", resumed.error
    assert seen == ["new-model"]


@pytest.mark.asyncio
async def test_failed_run_exposes_accepted_delivery_and_continue_recovery(store, monkeypatch):
    class FailAfterTool:
        def __init__(self):
            self.calls = 0

        def bind_tools(self, tools):
            return self

        async def ainvoke(self, messages):
            self.calls += 1
            if self.calls == 1:
                return AIMessage(
                    content="",
                    tool_calls=[{"id": "c1", "name": "counting_tool", "args": {}}],
                )
            raise RuntimeError("provider dropped")

        async def astream(self, messages):
            yield await self.ainvoke(messages)

    from harness.tools import ToolDefinition

    reg = ToolRegistry()

    async def ok(_args, _ctx):
        return "counted", {"status": "OK"}

    reg.register(ToolDefinition(
        name="counting_tool", description="counts",
        input_schema={"type": "object", "properties": {}},
        handler=ok, permission="read", risk="low",
    ))
    monkeypatch.setattr(graph_module, "build_chat_model", lambda _s: FailAfterTool())
    result = await graph_module.execute_run(
        _req("run_fail_delivery"), reg, DataBridge(), store,
    )
    assert result.status == "failed"
    assert result.deliveryState == "accepted"
    assert result.recoveryAction == "continue"
    assert result.runtimeId == "eclipse-native"
    assert result.permission == "plan_only"
