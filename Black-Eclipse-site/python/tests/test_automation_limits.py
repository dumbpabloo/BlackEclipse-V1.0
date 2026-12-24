"""Automation resource limits are enforced, not just stored."""

from __future__ import annotations

import asyncio
import datetime as _dt
from types import SimpleNamespace

import pytest

from harness.automation.dispatcher import Dispatcher, DispatchResult
from harness.automation.engine import AutomationEngine
from harness.automation.facts import StaticFactProvider
from harness.automation.model import AutomationDefinition
from harness.automation.store import AutomationStore
from harness.persistence import AgentMemoryStore
from harness.schemas import ModelSettings


def _definition(**overrides) -> AutomationDefinition:
    base = dict(
        id="auto_limits",
        name="Limited bot",
        state="active",
        trigger={"type": "interval", "interval_seconds": 3600, "timezone": "UTC"},
        action={"type": "run_agent", "objective": "brief"},
        limits={"maxToolCalls": 12},
        created_at="2026-11-26T00:00:00Z",
        updated_at="2026-11-26T00:00:00Z",
    )
    base.update(overrides)
    return AutomationDefinition(**base)


def test_dispatcher_caps_the_agent_tool_budget_from_limits():
    dispatcher = Dispatcher(
        SimpleNamespace(),
        model_settings_factory=lambda: ModelSettings(provider="ollama", model="m"),
    )
    request = dispatcher._run_request(_definition(), "run_1", "brief")
    assert request.agent is not None
    assert request.agent.id == "eclipse-agent"
    assert request.agent.maxToolCalls == 12
    # The rest of the preset survives the cap; bots keep a multi-step floor
    # (the preset's 8-step default is for interactive tool selection).
    assert request.agent.maxSteps == 24
    assert request.agent.tools


def test_dispatcher_never_widens_a_preset_smaller_than_limit():
    dispatcher = Dispatcher(
        SimpleNamespace(),
        model_settings_factory=lambda: ModelSettings(provider="ollama", model="m"),
    )
    request = dispatcher._run_request(
        _definition(limits={"maxToolCalls": 500}), "run_1", "brief",
    )
    assert request.agent is not None
    assert request.agent.maxToolCalls == 48  # preset ceiling stays the bound


def test_dispatcher_leaves_agent_preset_alone_without_a_limit():
    dispatcher = Dispatcher(
        SimpleNamespace(),
        model_settings_factory=lambda: ModelSettings(provider="ollama", model="m"),
    )
    request = dispatcher._run_request(_definition(limits={}), "run_1", "brief")
    assert request.agent is None


class _Clock:
    def __init__(self):
        self.now = _dt.datetime(2026, 10, 8, 6, 0, tzinfo=_dt.timezone.utc)

    def __call__(self):
        return self.now


class _Dispatcher:
    def __init__(self, result: DispatchResult):
        self.result = result

    async def check_approval(self, definition):
        return True, None

    async def dispatch(self, definition, *, execution_id, run_id, dry_run=False):
        return self.result


async def _run_once(tmp_path, definition: AutomationDefinition, result: DispatchResult):
    ams = AgentMemoryStore(str(tmp_path / "limits.db"))
    try:
        store = AutomationStore(ams)
        clock = _Clock()
        engine = AutomationEngine(
            SimpleNamespace(store=ams, bus=None), store, clock=clock,
            dispatcher=_Dispatcher(result), fact_provider=StaticFactProvider({}),
            tick_seconds=10_000,
        )
        definition = definition.model_copy(update={
            "created_at": clock.now.isoformat(), "updated_at": clock.now.isoformat(),
        })
        store.save_automation(definition)
        engine.refresh_schedule(definition.id)
        clock.now = clock.now + _dt.timedelta(seconds=3601)
        await engine._tick()
        await engine.wait_idle()
        return store.list_executions(definition.id)[0]
    finally:
        ams.close()


@pytest.mark.asyncio
async def test_tool_call_limit_is_enforced_after_the_run(tmp_path):
    execution = await _run_once(
        tmp_path, _definition(),
        DispatchResult(state="completed", run_id="autorun_x", output="ok", tool_calls=13),
    )
    assert execution["state"] == "failed"
    assert execution["errorClass"] == "RESOURCE_LIMIT_EXCEEDED"
    assert "13 tool calls" in execution["outcomeReason"]
    assert "12" in execution["outcomeReason"]


@pytest.mark.asyncio
async def test_tool_calls_within_limit_stay_completed(tmp_path):
    execution = await _run_once(
        tmp_path, _definition(),
        DispatchResult(state="completed", run_id="autorun_x", output="ok", tool_calls=12),
    )
    assert execution["state"] == "completed"


def test_effective_timeout_uses_the_tightest_cap():
    definition = _definition(
        execution={"maxRuntimeS": 900, "timeoutS": 600, "misfire": "skip"},
        limits={"maxRuntimeS": 120},
    )
    assert AutomationEngine._effective_timeout(definition) == 120
    definition2 = _definition(
        execution={"maxRuntimeS": 900, "timeoutS": None, "misfire": "skip"},
        limits={"maxRuntimeS": 3600},
    )
    assert AutomationEngine._effective_timeout(definition2) == 900


def test_dispatcher_marks_the_run_as_an_automation_with_its_runtime_cap():
    dispatcher = Dispatcher(
        SimpleNamespace(),
        model_settings_factory=lambda: ModelSettings(provider="ollama", model="m"),
    )
    request = dispatcher._run_request(_definition(
        execution={"maxRuntimeS": 900, "timeoutS": 600, "misfire": "skip"},
        limits={"maxToolCalls": 12, "maxRuntimeS": 120},
    ), "run_1", "brief")
    ctx = request.input.context or {}
    assert ctx["automationRun"] is True
    assert ctx["automationId"] == "auto_limits"
    assert ctx["automationVersion"] == 1
    assert ctx["automationMaxRuntimeS"] == 120


def _bot_request(query: str):
    from harness.schemas import RunInput, RunRequest

    return RunRequest(
        runId="run_1",
        input=RunInput(query=query, context={"automationRun": True}),
        agentId="eclipse-agent",
        modelSettings=ModelSettings(provider="ollama", model="m"),
        callbackBaseUrl="http://127.0.0.1:3100",
    )


def test_automation_runs_keep_their_full_surface_not_the_chat_quant_subset():
    from harness.quant_intent import apply_intent_surfaces
    from harness.surface import SurfaceResolution

    query = (
        "GX-1 Scalp Signal. BUY when EMA9 crosses above EMA21, target 1.5R. "
        "Never place an order. Post one line to Eclipse-Gold-Room. "
        "run_backtest the strategy."
    )
    allowed = {"broker_bars", "order_submit", "conversation_post", "send_message",
               "run_backtest", "list_strategies"}
    resolution = SurfaceResolution(
        agentId="eclipse-agent", autonomy=None, surfaceId="base",
        allowed=frozenset(allowed), base=frozenset(allowed), surface=frozenset(allowed),
    )
    chat_request = _bot_request(query)
    chat_request.input.context = None
    chat_kept, _ = apply_intent_surfaces(chat_request, set(allowed), resolution)
    assert "conversation_post" not in chat_kept  # chat classifier still narrows

    bot_kept, _ = apply_intent_surfaces(_bot_request(query), set(allowed), resolution)
    assert bot_kept == allowed


def test_automation_authoring_chat_keeps_bot_and_conversation_tools():
    from harness.quant_intent import apply_intent_surfaces
    from harness.surface import SurfaceResolution

    query = (
        "Please convert our strategy into a team of bots in eclipse to execute "
        "the strategy and add them in a group chat"
    )
    allowed = {"bot_create", "bot_list", "conversation_create", "conversation_set_members",
               "run_backtest", "list_strategies", "order_preview"}
    resolution = SurfaceResolution(
        agentId="eclipse-agent", autonomy=None, surfaceId="base",
        allowed=frozenset(allowed), base=frozenset(allowed), surface=frozenset(allowed),
    )
    request = _bot_request(query)
    request.input.context = None
    kept, _ = apply_intent_surfaces(request, set(allowed), resolution)
    assert kept == allowed


@pytest.mark.asyncio
async def test_automation_runs_skip_the_chat_quant_protocol_context():
    from harness.quant_intent import apply_quant_context

    class _Emitter:
        def __init__(self):
            self.events = []

        async def emit(self, name, data):
            self.events.append((name, data))

    emitter = _Emitter()
    result = await apply_quant_context(
        _bot_request("build a quant strategy backtest for gold"), {
            "broker_bars", "run_backtest", "create_strategy", "validate_strategy",
        }, "base-context", emitter,
    )
    assert result == "base-context"
    assert emitter.events == []


def test_dispatcher_passes_stop_after_tools_to_the_run_context():
    dispatcher = Dispatcher(
        SimpleNamespace(),
        model_settings_factory=lambda: ModelSettings(provider="ollama", model="m"),
    )
    definition = _definition(
        action={"type": "run_agent", "objective": "post",
                "config": {"stopAfterTools": ["conversation_post"]}},
    )
    request = dispatcher._run_request(definition, "run_1", "post")
    assert (request.input.context or {}).get("stopAfterTools") == ["conversation_post"]


def test_bot_can_disable_the_prior_run_handoff_digest():
    class _History:
        def history(self, _id, limit=3):
            return [{
                "state": "completed", "finishedAt": "2026-01-01T00:00:00Z",
                "output": "PRIOR REGISTRY/ BACKTEST DRIFT REPORT",
            }]

    dispatcher = Dispatcher(
        _History(),
        model_settings_factory=lambda: ModelSettings(provider="ollama", model="m"),
    )
    base = _definition(
        trigger={"type": "interval", "interval_seconds": 300, "timezone": "UTC"},
        action={"type": "run_agent", "objective": "Post one GX signal line.",
                "config": {"handoffDigest": False}},
    )
    request = dispatcher._run_request(base, "run_1", "Post one GX signal line.")
    assert "PRIOR REGISTRY" not in request.input.query
    assert "Post one GX signal line." in request.input.query

    with_digest = dispatcher._run_request(
        base.model_copy(update={"action": base.action.model_copy(update={"config": {}})}),
        "run_2", "Post one GX signal line.",
    )
    assert "PRIOR REGISTRY" in with_digest.input.query


@pytest.mark.asyncio
async def test_limits_max_runtime_s_times_out_the_dispatch(tmp_path):
    class _Hang:
        async def check_approval(self, definition):
            return True, None

        async def dispatch(self, definition, *, execution_id, run_id, dry_run=False):
            await asyncio.Event().wait()

    ams = AgentMemoryStore(str(tmp_path / "limits-timeout.db"))
    try:
        store = AutomationStore(ams)
        clock = _Clock()
        engine = AutomationEngine(
            SimpleNamespace(store=ams, bus=None), store, clock=clock,
            dispatcher=_Hang(), fact_provider=StaticFactProvider({}),
            tick_seconds=10_000,
        )
        definition = _definition(
            execution={"maxRuntimeS": 30, "timeoutS": None, "misfire": "skip"},
            limits={"maxRuntimeS": 1},
        ).model_copy(update={
            "created_at": clock.now.isoformat(), "updated_at": clock.now.isoformat(),
        })
        store.save_automation(definition)
        engine.refresh_schedule(definition.id)
        clock.now = clock.now + _dt.timedelta(seconds=3601)
        await engine._tick()
        await engine.wait_idle()
        execution = store.list_executions(definition.id)[0]
    finally:
        ams.close()
    assert execution["state"] == "timed_out"
    assert execution["errorClass"] == "PROVIDER_TIMEOUT"

def test_scheduled_bots_use_the_selected_default_model_not_ollama(monkeypatch):
    from harness import model_credentials
    from harness.automation import dispatcher as dispatcher_mod

    model_credentials.reset_cache()
    monkeypatch.setattr(
        model_credentials, "_fetch_from_front_door",
        lambda provider, model, base_url: {
            "provider": "opencode-go", "model": "deepseek-v4.1-flash",
            "baseUrl": "https://opencode.ai/inference/go/openai/v1",
            "apiKey": "sk-test", "vaultConfigured": True, "vaultError": False,
        },
    )
    active = model_credentials.resolve_active_model_settings()
    assert active is not None
    assert (active.provider, active.model) == ("opencode-go", "deepseek-v4.1-flash")
    settings = dispatcher_mod._default_model_settings()
    assert settings.provider == "opencode-go"
    assert settings.model == "deepseek-v4.1-flash"
    assert settings.api_key == "sk-test"
    # Fabric jobs (group-chat room bots, agent workers) must use the SAME
    # selected default, not the old ollama/llama3.1 fallback.
    from harness.fabric import builtin_workers

    fabric_settings = builtin_workers._default_model_settings()
    assert fabric_settings.provider == "opencode-go"
    assert fabric_settings.model == "deepseek-v4.1-flash"
    assert fabric_settings.api_key == "sk-test"
    model_credentials.reset_cache()
