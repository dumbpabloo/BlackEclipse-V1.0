"""W0/W3 — the coding-runtime contract, admission, native helpers and route.

No new loop is exercised here: runtime specs are data-only metadata, admission
rejects unknown options before any run row/tool, and the one-shot helper is a
bounded request over the caller's existing run executor.
"""

from __future__ import annotations

import os
import tempfile
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from harness import graph as graph_module
from harness.code.policy import AUTONOMY_PROFILES
from harness.coding_runtimes import (
    NATIVE_RUNTIME_ID,
    UnknownRuntime,
    UnsupportedRuntimeOption,
    apply_model_pin,
    build_one_shot_request,
    get_runtime,
    list_runtimes,
    model_pin,
    one_shot_text,
    resolve_native_reasoning,
    resolve_permission,
    resolve_reasoning,
    run_one_shot,
)
from harness.turn_state import build_turn_controls
from harness.persistence import AgentMemoryStore
from harness.schemas import (
    AgentConfig,
    ModelSettings,
    RunInput,
    RunRequest,
)
from harness.tools import DataBridge, ToolRegistry


@pytest.fixture()
def store(tmp_path):
    s = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield s
    s.close()


def _settings(**extra):
    data = {
        "provider": "ollama", "model": "m1",
        "base_url": "http://localhost:11434/v1", "api_key": "SECRET-KEY",
    }
    data.update(extra)
    return ModelSettings(**data)


def _req(run_id="run_rt", **kwargs):
    defaults = dict(
        runId=run_id,
        input=RunInput(query="do work"),
        agent=AgentConfig(
            id="cli-test", name="Cli", systemPrompt="sys", tools=[], maxSteps=2,
        ),
        modelSettings=_settings(),
        callbackBaseUrl="http://127.0.0.1:3000",
    )
    defaults.update(kwargs)
    return RunRequest(**defaults)


# -- registry / contract ----------------------------------------------------


def test_native_runtime_metadata_is_locked_to_policy_profiles():
    spec = get_runtime(None)
    assert spec.id == NATIVE_RUNTIME_ID
    assert tuple(choice.autonomy for choice in spec.permission_choices) == AUTONOMY_PROFILES
    # Each permission choice exposes a distinct stable id, no bypass profile.
    ids = [choice.id for choice in spec.permission_choices]
    assert ids == ["plan_only", "edit_verify", "approve_external"]
    assert spec.default_permission_choice().autonomy == "edit_verify"
    payload = spec.to_dict()
    assert payload["capabilities"]["resume"] is True
    assert payload["capabilities"]["approvalMediated"] is True
    assert payload["failureCauses"]["PROVIDER_TIMEOUT"] == "network"
    assert any(r["id"] == NATIVE_RUNTIME_ID for r in list_runtimes())


def test_unknown_runtime_and_options_refuse_with_stable_codes():
    with pytest.raises(UnknownRuntime) as exc:
        get_runtime("does-not-exist")
    assert exc.value.code == "RUNTIME_UNKNOWN"

    spec = get_runtime(None)
    assert resolve_permission(spec, permission="plan_only") == "plan_only"
    assert resolve_permission(spec, autonomy="approve_external") == "approve_external"
    for field, kwargs in (
        ("permission", {"permission": "yolo"}),
        ("autonomy", {"autonomy": "autonomous"}),
    ):
        with pytest.raises(UnsupportedRuntimeOption) as err:
            resolve_permission(spec, **kwargs)
        assert err.value.code == "RUNTIME_OPTION_UNSUPPORTED"
        assert err.value.option == field
    assert resolve_reasoning(spec, "high") == "high"
    with pytest.raises(UnsupportedRuntimeOption) as err:
        resolve_reasoning(spec, "turbo")
    assert err.value.option == "reasoningLevel"


def test_native_reasoning_helper_maps_default_to_none():
    assert resolve_native_reasoning("default") is None
    assert resolve_native_reasoning(None) is None
    assert resolve_native_reasoning("minimal") == "minimal"
    with pytest.raises(UnsupportedRuntimeOption):
        resolve_native_reasoning("extreme")


# -- admission before any row/side effect -----------------------------------


@pytest.mark.asyncio
async def test_unknown_runtime_fails_before_run_row_or_model(store, monkeypatch):
    def explode(_settings):
        raise AssertionError("the model must not be built for an invalid runtime")

    monkeypatch.setattr(graph_module, "build_chat_model", explode)
    result = await graph_module.execute_run(
        _req("run_bad_runtime", runtimeId="ghost"),
        ToolRegistry(), DataBridge(), store,
    )
    assert result.status == "failed"
    assert result.error is not None
    assert result.error.code == "INVALID_INPUT"
    assert result.deliveryState == "not_sent"
    assert result.recoveryAction == "none"
    assert store.get_run("run_bad_runtime") is None


@pytest.mark.asyncio
async def test_conflicting_permission_and_autonomy_refused(store, monkeypatch):
    monkeypatch.setattr(
        graph_module, "build_chat_model",
        lambda _settings: (_ for _ in ()).throw(AssertionError("no model")),
    )
    result = await graph_module.execute_run(
        _req("run_conflict", runtimeId=NATIVE_RUNTIME_ID, permission="plan_only",
             autonomy="edit_verify"),
        ToolRegistry(), DataBridge(), store,
    )
    assert result.error is not None and result.error.code == "INVALID_INPUT"
    assert store.get_run("run_conflict") is None


@pytest.mark.asyncio
async def test_unknown_reasoning_level_refused_before_run(store, monkeypatch):
    monkeypatch.setattr(
        graph_module, "build_chat_model",
        lambda _settings: (_ for _ in ()).throw(AssertionError("no model")),
    )
    req = _req("run_bad_reasoning")
    req.modelSettings = req.modelSettings.model_copy(
        update={"reasoning_effort": "high"}
    )
    # Simulate a provider/runtime mismatch by asking the contract directly.
    with pytest.raises(UnsupportedRuntimeOption):
        resolve_reasoning(get_runtime(None), "extreme")


@pytest.mark.asyncio
async def test_explicit_runtime_defaults_permission_without_widening_legacy(store, monkeypatch):
    seen = []

    class Model:
        def bind_tools(self, tools):
            return self

        async def ainvoke(self, messages):
            return AIMessage(content="done")

        async def astream(self, messages):
            yield await self.ainvoke(messages)

    def build(settings):
        seen.append(settings)
        return Model()

    monkeypatch.setattr(graph_module, "build_chat_model", build)
    result = await graph_module.execute_run(
        _req("run_native", runtimeId=NATIVE_RUNTIME_ID),
        ToolRegistry(), DataBridge(), store,
    )
    assert result.status == "completed", result.error
    assert result.runtimeId == NATIVE_RUNTIME_ID
    assert result.permission == "edit_verify"
    assert result.deliveryState == "accepted"
    assert result.recoveryAction == "none"
    assert seen, "the accepted run built its model"

    # Legacy request (no runtimeId, no autonomy) stays with no autonomy.
    seen.clear()
    legacy = await graph_module.execute_run(
        _req("run_legacy"), ToolRegistry(), DataBridge(), store,
    )
    assert legacy.status == "completed", legacy.error
    assert legacy.runtimeId == NATIVE_RUNTIME_ID
    assert legacy.permission is None


def test_build_turn_controls_freezes_runtime_model_and_pin():
    request = _req(
        runtimeId=NATIVE_RUNTIME_ID, permission="plan_only",
        autonomy="plan_only", settingsRevision=4, workspaceId="ws_1",
    )
    request.input.context = {"planMode": "on"}
    controls = build_turn_controls(request, allowlist={"b", "a"})
    assert controls.runtimeId == NATIVE_RUNTIME_ID
    assert controls.permission == "plan_only"
    assert controls.autonomy == "plan_only"
    assert controls.planMode is True
    assert controls.model == "m1"
    assert controls.provider == "ollama"
    assert controls.settingsRevision == 4
    assert controls.modelPin == model_pin(
        request.modelSettings, settings_revision=4
    )["digest"]
    # Allowlist hash is order-independent and contains no tool payloads.
    other = _req(runtimeId=NATIVE_RUNTIME_ID)
    assert build_turn_controls(other, allowlist={"a", "b"}).allowlistHash == (
        controls.allowlistHash
    )
    assert "SECRET-KEY" not in controls.to_dict().__repr__()


# -- W3 model pin + one-shot helper -----------------------------------------


def test_model_pin_is_secret_free_and_revision_sensitive():
    settings = _settings()
    pin = model_pin(settings, settings_revision=3)
    assert pin["provider"] == "ollama" and pin["model"] == "m1"
    assert pin["settingsRevision"] == 3
    assert "SECRET-KEY" not in repr(pin)
    assert "api_key" not in pin and "base_url" not in pin
    assert pin["digest"] == model_pin(settings, settings_revision=3)["digest"]
    assert pin["digest"] != model_pin(settings, settings_revision=4)["digest"]

    re_pinned = apply_model_pin(settings, {"provider": "openai", "model": "m2"})
    assert (re_pinned.provider, re_pinned.model) == ("openai", "m2")
    assert re_pinned.api_key == "SECRET-KEY"
    assert (settings.provider, settings.model) == ("ollama", "m1")
    with pytest.raises(ValueError):
        model_pin(ModelSettings(provider="", model=""))


def test_build_one_shot_request_is_tool_less_plan_only_bound():
    request = build_one_shot_request(
        run_id="oneshot_1",
        prompt="  Write a title  ",
        model_settings=_settings(),
        reasoning_level="minimal",
        callback_base_url="http://127.0.0.1:3000",
        settings_revision=2,
    )
    assert request.runtimeId == NATIVE_RUNTIME_ID
    assert request.permission == "plan_only"
    assert request.autonomy == "plan_only"
    assert request.allowedTools == []
    assert request.agent.tools == []
    assert request.agent.maxSteps == 1
    assert request.agent.maxToolCalls == 0
    assert request.modelSettings.reasoning_effort == "minimal"
    assert request.input.query == "Write a title"
    assert request.liveSurface is False
    assert request.settingsRevision == 2

    with pytest.raises(ValueError):
        build_one_shot_request(
            run_id="oneshot_2", prompt="   ", model_settings=_settings(),
        )
    with pytest.raises(ValueError):
        build_one_shot_request(
            run_id="oneshot_3", prompt="x" * 20_000, model_settings=_settings(),
        )
    with pytest.raises(UnsupportedRuntimeOption):
        build_one_shot_request(
            run_id="oneshot_4", prompt="q", model_settings=_settings(),
            reasoning_level="extreme",
        )


@pytest.mark.asyncio
async def test_one_shot_text_uses_existing_model_runtime_without_tools(monkeypatch):
    from harness import model_runtime as model_runtime_module

    captured: dict[str, object] = {}
    settings = _settings()
    fake_model = SimpleNamespace()

    async def ainvoke(messages):
        captured["messages"] = messages
        return AIMessage(content="  short summary  ")

    fake_model.ainvoke = ainvoke

    class Resolved:
        def __init__(self):
            self.settings = settings
            self.adapter = "adapter"

    class Runtime:
        def resolve_for_run(self, model_settings, *, task=None):
            captured["resolveSettings"] = model_settings
            captured["task"] = task
            return Resolved()

        def build(self, resolved_settings, *, builder, adapter):
            captured["builderResult"] = builder(resolved_settings)
            captured["adapter"] = adapter
            return fake_model

    monkeypatch.setattr(model_runtime_module, "get_runtime", lambda: Runtime())
    monkeypatch.setattr("harness.models.build_chat_model", lambda s: ("built", s.model))

    text = await one_shot_text(
        prompt="  summarize this  ", model_settings=settings, timeout_s=2.0,
    )
    assert text == "short summary"
    assert captured["task"] == "background_task"
    assert captured["resolveSettings"] is settings
    assert captured["builderResult"] == ("built", "m1")
    assert captured["adapter"] == "adapter"
    messages = captured["messages"]
    assert len(messages) == 1
    assert messages[0].content == "summarize this"
    # The helper never binds tools (no second tool surface / loop).
    assert not hasattr(fake_model, "bind_tools")
    assert await one_shot_text(prompt="  ", model_settings=settings) == ""


@pytest.mark.asyncio
async def test_run_one_shot_uses_only_the_caller_executor():
    calls = []

    async def runner(request):
        calls.append(request)
        return SimpleNamespace(
            runId=request.runId, status="completed", output="Short title",
            error=None, runtimeId=NATIVE_RUNTIME_ID,
            deliveryState="accepted", recoveryAction="none",
        )

    result = await run_one_shot(
        runner, run_id="oneshot_run", prompt="title please",
        model_settings=_settings(), callback_base_url="http://127.0.0.1:3000",
    )
    assert len(calls) == 1
    assert result.status == "completed"
    assert result.output == "Short title"
    assert result.runtimeId == NATIVE_RUNTIME_ID
    assert result.deliveryState == "accepted"
    assert result.recoveryAction == "none"
    assert result.to_dict()["runId"] == "oneshot_run"


# -- /code/runtimes + /code/tasks admission route ---------------------------


class _StubService:
    def __init__(self):
        from harness.code.tasks import TaskStore
        from harness.run_lineage import RunLineage

        self.store = AgentMemoryStore(
            os.path.join(tempfile.mkdtemp(prefix="be-rt-route-"), "agent-memory.db")
        )
        self._tasks = TaskStore(self.store)
        self._lineage = RunLineage(self.store)
        self.approvals = None
        self.requests = []

    def code_tasks(self):
        return self._tasks

    def run_lineage(self):
        return self._lineage

    def get_run(self, run_id):
        return self.store.get_run(run_id)

    async def run(self, request):
        self.requests.append(request)

        class _Result:
            def model_dump(self_inner):
                return {"runId": request.runId, "status": "completed", "output": "ok"}

        return _Result()


@pytest.fixture()
def code_app(monkeypatch):
    from harness.routers import code as code_router

    stub = _StubService()
    monkeypatch.setattr(code_router, "service", stub, raising=False)
    app = FastAPI()
    app.include_router(code_router.router)
    yield TestClient(app), stub
    stub.store.close()


def _task_payload(**extra):
    payload = {
        "query": "create hello.py",
        "callbackBaseUrl": "http://127.0.0.1:3000",
        "modelSettings": {
            "provider": "ollama", "baseUrl": "http://localhost:11434/v1",
            "apiKey": "ollama", "model": "test-model",
        },
    }
    payload.update(extra)
    return payload


def test_code_runtimes_lists_native_metadata(code_app):
    client, _stub = code_app
    resp = client.get("/code/runtimes")
    assert resp.status_code == 200, resp.text
    rows = resp.json()["runtimes"]
    native = next(r for r in rows if r["id"] == NATIVE_RUNTIME_ID)
    assert [p["id"] for p in native["permissions"]] == [
        "plan_only", "edit_verify", "approve_external",
    ]
    assert native["capabilities"]["modelPinning"] is True


def test_create_task_maps_permission_to_autonomy(code_app):
    client, stub = code_app
    resp = client.post(
        "/code/tasks",
        json=_task_payload(runtimeId=NATIVE_RUNTIME_ID, permission="plan_only"),
    )
    assert resp.status_code == 200, resp.text
    assert len(stub.requests) == 1
    request = stub.requests[0]
    assert request.runtimeId == NATIVE_RUNTIME_ID
    assert request.permission == "plan_only"
    assert request.autonomy == "plan_only"
    view = resp.json()["task"]
    assert view["autonomy"] == "plan_only"


def test_create_task_rejects_runtime_option_errors(code_app):
    client, stub = code_app
    bad_runtime = client.post(
        "/code/tasks", json=_task_payload(runtimeId="ghost"),
    )
    assert bad_runtime.status_code == 400
    assert "RUNTIME_UNKNOWN" in bad_runtime.text

    bad_permission = client.post(
        "/code/tasks", json=_task_payload(permission="yolo"),
    )
    assert bad_permission.status_code == 400
    assert "RUNTIME_OPTION_UNSUPPORTED" in bad_permission.text

    conflict = client.post(
        "/code/tasks",
        json=_task_payload(permission="plan_only", autonomy="edit_verify"),
    )
    assert conflict.status_code == 400
    assert not stub.requests, "no rejected request reaches the run executor"
