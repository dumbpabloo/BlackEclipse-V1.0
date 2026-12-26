"""Round 4 (W8.2): durable-by-default in the chat path.

A durable chat request creates a goal task and the run becomes its first
attempt; the run itself is unchanged. Settlement verifies through the task-type
verifier — verified completion, or a bounded repair attempt re-queued for the
scheduler. A task-dispatched run is never wrapped again (no recursion).
"""

from __future__ import annotations

import asyncio
import types

import pytest

from harness import model_credentials
from harness.goal_runtime import (
    is_chat_run,
    maybe_start_goal,
    settle_goal,
    wrap_service_for_goals,
)
from harness.persistence import AgentMemoryStore
from harness.schemas import ModelSettings, RunInput, RunRequest
from harness.tasks.bootstrap import _task_model_settings
from harness.tasks.manager import TaskManager
from harness.tasks.model import (
    CreatePlanInput,
    CreateTaskInput,
    CriterionState,
    TaskStatus,
    TaskType,
)
from harness.tasks.store import TaskStore


@pytest.fixture()
def service(tmp_path):
    store = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    manager = TaskManager(TaskStore(store))
    return types.SimpleNamespace(tasks=manager, artifacts=None)


def _request(query: str, *, run_id="run_chat_1", context=None) -> RunRequest:
    return RunRequest(
        runId=run_id,
        input=RunInput(query=query, context=dict(context or {})),
        modelSettings=ModelSettings(provider="ollama", model="test"),
        callbackBaseUrl="http://localhost:3000",
    )


def _result(dumped: dict) -> types.SimpleNamespace:
    return types.SimpleNamespace(
        status=dumped.get("status", "completed"),
        model_dump=lambda: dict(dumped),
    )


def _passing_code_dump() -> dict:
    return {
        "status": "completed", "runId": "run_chat_1", "output": "built it",
        "toolCalls": 3, "totalTokens": 100, "modelSteps": 4,
        "codeVerification": {
            "records": [{"commandClass": "python_test", "exitCode": 0,
                         "outputDigest": "d" * 16}],
            "artifacts": [{"artifactName": "greeting.py", "passed": True}],
        },
    }


def test_chat_run_detection():
    assert is_chat_run(_request("hi")) is True
    assert is_chat_run(_request("hi", context={"source": "task-scheduler"})) is False
    assert is_chat_run(_request("hi", context={"taskId": "task_x"})) is False


def test_durable_request_creates_a_goal_task_bound_to_the_run(service):
    request = _request("build a small greeting app with tests")
    started = maybe_start_goal(service, request)
    assert started is not None
    assert started["taskType"] == TaskType.CODE.value

    task = service.tasks.get_task(started["taskId"])
    assert task.status == TaskStatus.IN_PROGRESS  # the chat run IS the attempt
    assert task.assigned_run_id == "run_chat_1"
    assert task.goal_contract is not None
    assert task.goal_contract.deliverables == ["greeting app"]
    # The request context now names the task, so settlement knows what to close.
    assert request.input.context["goalTaskId"] == task.id
    # Idempotent: a second intake on the same request is a no-op.
    assert maybe_start_goal(service, request) is None


def test_durable_request_pins_the_chat_model_without_persisting_the_key(service, monkeypatch):
    monkeypatch.setenv("OPENCODE_GO_API_KEY", "resolved-from-env")
    request = _request("build a small greeting app with tests")
    request.modelSettings = ModelSettings(
        provider="opencode-go", model="deepseek-v4.1-flash",
        base_url=_GO_BASE, api_key="should-never-be-persisted",
    )
    started = maybe_start_goal(service, request)
    plan = service.tasks._store.get_plan(started["planId"])  # noqa: SLF001
    pinned = (plan.metadata or {}).get("modelSettings")
    assert pinned == {
        "provider": "opencode-go", "model": "deepseek-v4.1-flash", "baseUrl": _GO_BASE,
    }
    assert "apiKey" not in pinned
    task = service.tasks.get_task(started["taskId"])
    settings = _task_model_settings(service.tasks, task)
    assert settings.provider == "opencode-go"
    assert settings.model == "deepseek-v4.1-flash"
    assert settings.base_url == _GO_BASE


def test_non_durable_request_stays_a_single_turn(service):
    assert maybe_start_goal(service, _request("what is the weather?")) is None
    assert service.tasks.list_tasks(limit=10) == []


def test_task_dispatched_runs_are_never_wrapped_again(service):
    assert maybe_start_goal(
        service, _request("build an app", context={"source": "task-scheduler"})
    ) is None
    assert service.tasks.list_tasks(limit=10) == []


def test_inline_visual_authoring_stays_a_single_chat_turn(service):
    # Published inline visuals are thread artifacts, not workspace code
    # deliverables: the CODE goal verifier can never see them, so wrapping the
    # turn only spawned failing/blocked duplicate task runs.
    for prompt in (
        "Build an interactive HTML dashboard comparing NVDA and AMD",
        "Use visual_preview then visual_render to publish a card",
        "Create a small interactive HTML Position Size Calculator",
        "build a dashboard comparing NVDA vs AMD",
        "make an interactive position-size calculator",
        "show a mermaid sequence diagram of the flow",
    ):
        assert maybe_start_goal(service, _request(prompt)) is None
    assert service.tasks.list_tasks(limit=10) == []
    # A real code deliverable still becomes a durable CODE task.
    assert maybe_start_goal(
        service, _request("build an interactive dashboard app in the repo with tests")
    ) is not None


def test_settlement_completes_only_with_passing_evidence(service):
    request = _request("build a small greeting app with tests")
    started = maybe_start_goal(service, request)
    settled = settle_goal(service, request, _result(_passing_code_dump()))
    assert settled["ok"] is True
    assert settled["settled"] == "COMPLETED"
    task = service.tasks.get_task(started["taskId"])
    assert task.status == TaskStatus.COMPLETED
    assert task.output_reference == "run_chat_1"
    assert all(c.state == CriterionState.PASSED for c in service.tasks.list_criteria(task.id))


def test_settlement_requeues_when_the_verifier_refuses(service):
    request = _request("build a small greeting app with tests")
    started = maybe_start_goal(service, request)
    failing = _passing_code_dump()
    failing["codeVerification"] = {
        "records": [{"commandClass": "python_test", "exitCode": 1,
                     "outputDigest": "d" * 16}],
        "artifacts": [],
    }
    settled = settle_goal(service, request, _result(failing))
    assert settled["ok"] is False
    assert settled["requeued"] is True
    assert settled["errorClass"] == "VERIFICATION_FAILED"
    task = service.tasks.get_task(started["taskId"])
    assert task.status == TaskStatus.TODO  # the scheduler continues the loop
    assert "no successful tests run was recorded" in (task.error or "")
    assert task.retry_count == 1


def test_settlement_requeues_a_failed_run(service):
    request = _request("build a small greeting app with tests")
    started = maybe_start_goal(service, request)
    settled = settle_goal(
        service, request,
        _result({"status": "failed", "error": {"code": "PROVIDER_ERROR", "message": "model down"}}),
    )
    assert settled["requeued"] is True
    assert settled["errorClass"] == "RUN_FAILED"
    task = service.tasks.get_task(started["taskId"])
    assert task.status == TaskStatus.TODO
    assert "model down" in (task.error or "")


def test_settlement_without_a_goal_is_a_noop(service):
    assert settle_goal(service, _request("hi"), _result({"status": "completed"})) is None


@pytest.mark.asyncio
async def test_the_wrapper_decides_before_and_settles_after(service):
    calls: list[str] = []

    async def run(request):
        calls.append(request.runId)
        return _result(_passing_code_dump())

    service.run = run
    assert wrap_service_for_goals(service) is True
    assert wrap_service_for_goals(service) is False  # idempotent

    request = _request("build a small greeting app with tests")
    result = await service.run(request)
    assert result.status == "completed"
    assert calls == ["run_chat_1"]
    goal_task_id = request.input.context.get("goalTaskId")
    assert goal_task_id
    assert service.tasks.get_task(goal_task_id).status == TaskStatus.COMPLETED


@pytest.mark.asyncio
async def test_background_goal_settles_after_the_run_finishes_not_before(service):
    """run_background returns None immediately; that is not a failed run."""
    release = asyncio.Event()

    async def background_work():
        await release.wait()

    async def run_background(request):
        task = asyncio.create_task(background_work())
        service._active[request.runId] = task
        service._store_row = None
        task.add_done_callback(
            lambda _t: service._active.pop(request.runId, None)
        )
        return None

    class Store:
        def get_run(self, run_id):
            return dict(service._store_row or {})

    service._active = {}
    service.store = Store()
    service.run_background = run_background
    assert wrap_service_for_goals(service) is True

    request = _request("build a small greeting app with tests", run_id="run_bg_1")
    await service.run_background(request)
    goal_task_id = request.input.context["goalTaskId"]
    # The chat turn is still running: the goal task must NOT be requeued.
    assert service.tasks.get_task(goal_task_id).status == TaskStatus.IN_PROGRESS
    assert service.tasks.list_executions(goal_task_id) == []

    result = _passing_code_dump()
    result["runId"] = "run_bg_1"
    service._store_row = result
    release.set()
    for _ in range(100):
        if service.tasks.get_task(goal_task_id).status == TaskStatus.COMPLETED:
            break
        await asyncio.sleep(0.01)
    task = service.tasks.get_task(goal_task_id)
    assert task.status == TaskStatus.COMPLETED
    assert task.output_reference == "run_bg_1"


@pytest.mark.asyncio
async def test_the_wrapper_never_breaks_the_run_on_bookkeeping_failure(service):
    class Boom:
        def get_task(self, task_id):
            raise RuntimeError("store exploded")

    async def run(request):
        return _result(_passing_code_dump())

    service.run = run
    service.tasks = Boom()
    wrap_service_for_goals(service)
    result = await service.run(_request("build a small greeting app with tests"))
    assert result.status == "completed"  # the chat turn survived

# -- Scheduled turns resolve the vault key at turn time ----------------------
# The runtime's env is a SPAWN-TIME snapshot. A key saved in Settings after the
# runtime started never reached HARNESS_*_API_KEY, so every goal turn after the
# first failed with "Provider ... is not configured". These tests pin the fix:
# a scheduled run asks the front door's vault for the PINNED provider's key.

_GO_BASE = "https://opencode.ai/inference/go/openai/v1"


def _pinned_task(service, *, provider="opencode-go", model="deepseek-v4.1-flash"):
    pinned = {"provider": provider, "model": model, "baseUrl": _GO_BASE}
    plan = service.tasks.create_plan(CreatePlanInput(
        name="goal", objective="do the work", description="",
        metadata={"modelSettings": dict(pinned)},
    ))
    return service.tasks.create_task(CreateTaskInput(
        title="turn", plan_id=plan.id, objective="do the work", description="",
        metadata={"modelSettings": dict(pinned)},
    ))


def _clear_key_env(monkeypatch):
    for name in ("OPENCODE_GO_API_KEY", "HARNESS_TASK_API_KEY", "HARNESS_JOB_API_KEY"):
        monkeypatch.delenv(name, raising=False)


def test_scheduled_run_resolves_the_vault_key_when_the_env_snapshot_lacks_it(service, monkeypatch):
    _clear_key_env(monkeypatch)
    model_credentials.reset_cache()
    calls = []

    def fake_fetch(provider, model, base_url):
        calls.append((provider, model, base_url))
        return {
            "provider": provider, "model": model, "baseUrl": base_url,
            "apiKey": "vault-key", "vaultConfigured": True, "vaultError": False,
        }

    monkeypatch.setattr(model_credentials, "_fetch_from_front_door", fake_fetch)
    settings = _task_model_settings(service.tasks, _pinned_task(service))
    assert settings.api_key == "vault-key"
    assert settings.base_url == _GO_BASE
    assert calls and calls[0][0] == "opencode-go"


def test_the_vault_lookup_is_cached_between_turns(service, monkeypatch):
    _clear_key_env(monkeypatch)
    model_credentials.reset_cache()
    calls = []

    def fake_fetch(provider, model, base_url):
        calls.append(provider)
        return {"apiKey": "vault-key", "vaultConfigured": True, "vaultError": False}

    monkeypatch.setattr(model_credentials, "_fetch_from_front_door", fake_fetch)
    task = _pinned_task(service)
    assert _task_model_settings(service.tasks, task).api_key == "vault-key"
    assert _task_model_settings(service.tasks, task).api_key == "vault-key"
    assert calls == ["opencode-go"]


def test_no_key_in_the_vault_is_reported_as_absent(service, monkeypatch):
    _clear_key_env(monkeypatch)
    model_credentials.reset_cache()
    monkeypatch.setattr(
        model_credentials, "_fetch_from_front_door",
        lambda provider, model, base_url: {
            "apiKey": None, "vaultConfigured": False, "vaultError": False,
        },
    )
    settings = _task_model_settings(service.tasks, _pinned_task(service))
    assert not settings.api_key
    assert settings.key_status == "absent"


def test_a_stored_but_unreadable_key_is_reported_as_undelivered(service, monkeypatch):
    _clear_key_env(monkeypatch)
    model_credentials.reset_cache()
    monkeypatch.setattr(
        model_credentials, "_fetch_from_front_door",
        lambda provider, model, base_url: {
            "apiKey": None, "vaultConfigured": True, "vaultError": True,
        },
    )
    settings = _task_model_settings(service.tasks, _pinned_task(service))
    assert not settings.api_key
    assert settings.key_status == "undelivered"


def test_an_unreachable_front_door_is_undelivered_not_absent(service, monkeypatch):
    _clear_key_env(monkeypatch)
    model_credentials.reset_cache()

    def boom(provider, model, base_url):
        raise RuntimeError("front door down")

    monkeypatch.setattr(model_credentials, "_fetch_from_front_door", boom)
    settings = _task_model_settings(service.tasks, _pinned_task(service))
    assert settings.key_status == "undelivered"


def test_missing_key_messages_are_distinct_and_both_non_retryable(monkeypatch):
    from harness.goals.goal_runtime import _is_non_retryable_failure
    from harness.models import build_chat_model

    _clear_key_env(monkeypatch)

    with pytest.raises(ValueError, match="not delivered to the agent runtime"):
        build_chat_model(ModelSettings(
            provider="opencode-go", model="deepseek-v4.1-flash",
            base_url=_GO_BASE, api_key=None, key_status="undelivered",
        ))
    with pytest.raises(ValueError, match="is not configured \\(missing API key\\)"):
        build_chat_model(ModelSettings(
            provider="opencode-go", model="deepseek-v4.1-flash",
            base_url=_GO_BASE, api_key=None, key_status="absent",
        ))

    delivered_vs_absent = (
        {"error": {"message": "Provider 'opencode-go' has a key saved in Settings "
                              "but it was not delivered to the agent runtime."}},
        {"error": {"message": "Provider 'opencode-go' is not configured (missing API key)"}},
    )
    for summary in delivered_vs_absent:
        assert _is_non_retryable_failure(summary) is True
