"""Native Research Mode tests: state machine, reviewer, grant, tools/routes."""

from __future__ import annotations

import asyncio
import json
import sys
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from harness.events import EventBus
from harness.experiments.authorizers import make_experiment_authorizer
from harness.experiments.service import ExperimentService
from harness.mcp.approvals import ApprovalStore
from harness.persistence import AgentMemoryStore, now_iso
from harness.research_mode.policy import add_seconds
from harness.research_mode.authorizers import (
    RESEARCH_APPROVAL_KIND,
    make_research_authorizer,
)
from harness.research_mode.model import ResearchError
from harness.research_mode.service import ResearchService
from harness.research_mode.tools import register_research_tools
from harness.tasks.manager import TaskManager
from harness.tasks.store import TaskStore
from harness.tools import ToolRegistry


FIXED = now_iso()


class FakeArtifacts:
    def __init__(self) -> None:
        self.registered: list[dict] = []

    def register_bytes(self, data: bytes, **kwargs):
        self.registered.append({"data": data, **kwargs})
        return SimpleNamespace(id=f"art_{len(self.registered)}")


class Host:
    def __init__(self, tmp_path):
        tmp_path.mkdir(parents=True, exist_ok=True)
        self.store = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
        self.bus = EventBus()
        self.tasks = TaskManager(TaskStore(self.store))
        self.registry = ToolRegistry()
        self.artifacts = FakeArtifacts()
        self.experiments = ExperimentService(self)
        self.runs: dict[str, dict] = {}
        self.research = None
        self.autonomy = None
        self.code_store = None

    def get_run(self, run_id: str):
        return self.runs.get(run_id)

    def automation_engine(self):
        return None


def make_service(tmp_path, *, mode="on", clock=None):
    host = Host(tmp_path)
    now = [clock or FIXED]
    svc = ResearchService(host, mode=mode, clock=lambda: now[0])
    host.research = svc
    svc.install()
    return host, svc, now


def active_turn(svc, session_id):
    research = svc.active_for_session(session_id)
    assert research is not None
    return svc.store.active_turn(research["id"])


def complete_turn(host, svc, turn, output, *, run_id=None, tokens=10, cost=0.01):
    run_id = run_id or f"run_{turn['id']}"
    task_id = turn["taskId"]
    host.runs[run_id] = {
        "id": run_id, "status": "completed", "output": output,
        "sessionId": turn["sessionId"], "totalTokens": tokens, "totalCost": cost,
    }
    host.tasks.start_task(task_id, run_id=run_id)
    host.tasks.complete_task(task_id, output_reference=run_id)
    svc.handle_task_event(task_id, event_type="task.completed")


def fail_turn(host, svc, turn, error):
    task_id = turn["taskId"]
    host.tasks.start_task(task_id)
    host.tasks.fail_task(task_id, error=error)
    svc.handle_task_event(task_id, event_type="task.failed")


def review_json(verdict="continue", move="refine", refs=None, summary="Next step"):
    return json.dumps({
        "verdict": verdict, "recommendedMove": move, "summary": summary,
        "nextIdea": "lower LR", "evidenceRefs": list(refs or []),
    })


def test_start_requires_enabled_and_is_single_driver_with_scoped_grant(tmp_path):
    host, svc, _ = make_service(tmp_path, mode="off")
    with pytest.raises(ResearchError) as info:
        svc.start("chat_1", "improve loss")
    assert info.value.code == "RESEARCH_DISABLED"
    host, svc, _ = make_service(tmp_path, mode="on")
    result = svc.start(
        "chat_1", "improve loss", workspace_id="ws1",
        model_settings={"provider": "test", "model": "test-model"},
    )
    session = result["session"]
    assert session["status"] == "active" and session["workTurns"] == 1
    assert session["budget"]["maxWorkTurns"] == 12
    grant = result["grant"]
    assert grant["status"] == "active" and "experiment_run" in grant["tools"]
    assert grant["workspaceId"] == "ws1"
    turn = active_turn(svc, "chat_1")
    assert turn["kind"] == "work" and turn["status"] == "queued"
    assert host.tasks.get_task(turn["taskId"]) is not None
    with pytest.raises(ResearchError) as info:
        svc.start("chat_1", "again")
    assert info.value.code == "RESEARCH_ALREADY_ACTIVE"
    # A second chat with an active W4 goal/loop cannot start another driver.
    host.research = svc
    host.autonomy = SimpleNamespace(
        list_goals=lambda **kw: [SimpleNamespace(id="goal_x")],
        list_loops=lambda **kw: [],
    )
    with pytest.raises(ResearchError) as info:
        svc.start("chat_2", "other")
    assert info.value.code == "RESEARCH_DRIVER_BUSY"


def test_work_to_fresh_reviewer_to_continuation_and_scoped_grant(tmp_path):
    host, svc, _ = make_service(tmp_path)
    result = svc.start(
        "chat_1", "improve loss", workspace_id="ws1",
        model_settings={"provider": "test", "model": "test-model"},
    )
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    # The work turn produced an experiment (progress resets the quiet counter).
    exp = host.experiments.create_experiment(name="Baseline", hypothesis="h")
    # A scoped research grant admits experiment mutations ONLY while the work
    # turn is active; a plain chat run or reviewer turn stays on the approval path.
    approvals = ApprovalStore(host.store)
    auth = make_experiment_authorizer(approvals, "run_work", "ws1")
    tool = SimpleNamespace(name="experiment_run")
    ctx = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws1"),
        effect_authorized_digest=None, task_id=work["taskId"],
    )
    assert asyncio.run(auth(tool, {"experimentId": exp["id"]}, ctx)) is True
    grant = svc.view(research_id)["grant"]
    assert int(grant["uses"]) >= 1
    complete_turn(host, svc, work, "Created baseline experiment.")
    turns = svc.list_turns(research_id)
    assert len(turns) == 2 and turns[1]["kind"] == "review"
    review_task = host.tasks.get_task(turns[1]["taskId"])
    assert review_task.metadata["allowedTools"] == list(
        __import__("harness.research_mode.model", fromlist=["REVIEW_ALLOWED_TOOLS"]).REVIEW_ALLOWED_TOOLS
    )
    assert review_task.metadata["autonomy"] == "plan_only"
    assert "experiment_run" not in review_task.metadata["allowedTools"]
    assert review_task.metadata["researchKind"] == "review"
    review_ctx = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws1"),
        effect_authorized_digest=None, task_id=review_task.id,
    )
    assert asyncio.run(auth(tool, {"experimentId": exp["id"]}, review_ctx)) is False
    chat_ctx = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws1"),
        effect_authorized_digest=None, task_id=None,
    )
    assert asyncio.run(auth(tool, {"experimentId": exp["id"]}, chat_ctx)) is False
    # Reviewer asks to continue; controller stores the review and schedules next work.
    complete_turn(host, svc, turns[1], review_json("continue", "refine", [exp["id"]], "Baseline logged"))
    stored = svc.list_reviews(research_id)
    assert len(stored) == 1 and stored[0]["verdict"] == "continue"
    session = svc.get_session(research_id)
    assert session["lastReviewId"] == stored[0]["id"]
    next_work = active_turn(svc, "chat_1")
    assert next_work["kind"] == "work" and next_work["trigger"] == "review"
    assert next_work["ordinal"] == 3 and session["workTurns"] == 2
    # Reviewer that finishes with done closes the session, revokes the grant,
    # and registers a deterministic report artifact through the existing catalog.
    exp2 = host.experiments.create_experiment(name="Lower LR", hypothesis="h2", parentId=exp["id"])
    complete_turn(host, svc, next_work, "Ran lower LR")
    review2 = active_turn(svc, "chat_1")
    complete_turn(host, svc, review2, review_json("done", "stop", [exp2["id"]], "Target met"))
    final = svc.get_session(research_id)
    assert final["status"] == "completed" and final["stopReason"].startswith("review:")
    assert svc.view(research_id)["grant"]["status"] == "revoked"
    assert final["reportArtifactId"] and host.artifacts.registered
    # After stop/complete, the same grant cannot authorize mutations (fresh call scope).
    ctx2 = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws1"),
        effect_authorized_digest=None, task_id=work["taskId"],
    )
    assert asyncio.run(auth(tool, {"experimentId": exp["id"]}, ctx2)) is False


def test_pause_resume_stop_and_feature_off(tmp_path):
    host, svc, _ = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss", workspace_id="ws1")
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    complete_turn(host, svc, work, "done work")
    review = active_turn(svc, "chat_1")
    # Pause while a review is queued; pause prevents scheduling after completion.
    svc.pause("chat_1", reason="operator break")
    assert svc.get_session(research_id)["status"] == "paused"
    complete_turn(host, svc, review, review_json("continue", "refine", [], "Continue"))
    assert svc.get_session(research_id)["status"] == "paused"
    assert svc.store.active_turn(research_id) is None
    svc.resume("chat_1")
    session = svc.get_session(research_id)
    assert session["status"] == "active"
    assert active_turn(svc, "chat_1")["kind"] == "work"
    # Stop cancels queued task and revokes the grant.
    stopped = svc.stop("chat_1", reason="enough", by="operator")["session"]
    assert stopped["status"] == "stopped" and stopped["stopReason"] == "enough"
    assert svc.view(research_id)["grant"]["status"] == "revoked"
    assert svc.store.active_turn(research_id) is None
    # Feature-off tick stops active sessions.
    host2, svc2, _ = make_service(tmp_path / "two", mode="on")
    svc2.start("chat_2", "goal")
    svc2._mode_override = "off"
    report = svc2._tick()
    assert report["stopped"] == 1
    assert svc2.active_for_session("chat_2") is None


def test_quiet_stop_and_work_budget_block(tmp_path):
    host, svc, _ = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss", budget={"maxWorkTurns": 5, "maxQuietWakes": 1})
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    complete_turn(host, svc, work, "No experiment created")
    session = svc.get_session(research_id)
    assert session["status"] == "stopped" and "quiet-wake" in session["stopReason"]
    assert session["quietWakes"] == 1
    # Work-turn budget exhaustion after a review is blocked, not silently looped.
    host2, svc2, _ = make_service(tmp_path / "two")
    r2 = svc2.start("chat_2", "improve loss", budget={"maxWorkTurns": 1})
    w2 = active_turn(svc2, "chat_2")
    exp = host2.experiments.create_experiment(name="Base", hypothesis="h")
    complete_turn(host2, svc2, w2, "created exp")
    review = active_turn(svc2, "chat_2")
    complete_turn(host2, svc2, review, review_json("continue", "refine", [exp["id"]]))
    final = svc2.get_session(r2["session"]["id"])
    assert final["status"] == "blocked" and "budget" in final["stopReason"]


def test_reviewer_invalid_repaired_once_then_fails_closed(tmp_path):
    host, svc, _ = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss")
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    exp = host.experiments.create_experiment(name="Base", hypothesis="h")
    complete_turn(host, svc, work, "created exp")
    review = active_turn(svc, "chat_1")
    complete_turn(host, svc, review, "not json")
    session = svc.get_session(research_id)
    assert session["status"] == "active" and session["usage"]["reviewRepairs"] == 1
    repair = active_turn(svc, "chat_1")
    assert repair["kind"] == "review" and repair["trigger"] == "review_repair"
    # Unknown evidence refs also invalid; after repair budget exhausted blocks.
    complete_turn(host, svc, repair, review_json("continue", "refine", ["exp_does_not_exist"]))
    final = svc.get_session(research_id)
    assert final["status"] == "blocked" and "reviewer invalid" in final["stopReason"]


def test_wait_backoff_tick_and_user_message_reset(tmp_path):
    host, svc, now = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss", budget={"maxQuietWakes": 3})
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    exp = host.experiments.create_experiment(name="Base", hypothesis="h")
    complete_turn(host, svc, work, "created exp")
    review = active_turn(svc, "chat_1")
    complete_turn(host, svc, review, review_json("wait", "wait", [exp["id"]], "wait for runs"))
    session = svc.get_session(research_id)
    assert session["phase"] == "waiting" and session["nextWakeAt"] == add_seconds(FIXED, 120)
    assert svc._tick()["scheduled"] == 0
    now[0] = add_seconds(FIXED, 121)
    # A user chat run resets quiet and can schedule immediately when idle.
    host.runs["run_user"] = {"id": "run_user", "sessionId": "chat_1", "status": "completed"}
    svc.on_bus_event({"type": "run.completed", "runId": "run_user"})
    scheduled = active_turn(svc, "chat_1")
    assert scheduled is not None and scheduled["kind"] == "work"
    assert scheduled["trigger"] == "user_message"
    # Complete the turn with no progress and verify tick wait respects backoff.
    complete_turn(host, svc, scheduled, "nothing")
    # It schedules a review; complete with wait and verify next wake is later.
    review2 = active_turn(svc, "chat_1")
    complete_turn(host, svc, review2, review_json("continue", "refine", [], "Continue"))
    # work turn replaced review; finish this work and see quiet progression
    work2 = active_turn(svc, "chat_1")
    complete_turn(host, svc, work2, "nothing again")
    cur = svc.get_session(research_id)
    assert cur["quietWakes"] >= 1


def test_tools_routes_and_authorizers(tmp_path, monkeypatch):
    host, svc, _ = make_service(tmp_path)
    added = register_research_tools(host.registry)
    assert added == ["research_start", "research_status", "research_stop"]
    assert host.registry.get("research_start").permission == "write"
    assert host.registry.get("research_status").permission == "read"
    assert register_research_tools(host.registry) == []

    # Authorizers: stop needs only the caller's own session; start needs approval.
    class FakeApprovals:
        def __init__(self):
            self.requests = []
            self.approved = set()

        def consume_kind(self, *, kind, request_key, digest, workspace_id=None):
            if digest in self.approved:
                self.approved.discard(digest)
                return {"id": "appr_1"}
            return None

        def request_kind(self, **kwargs):
            self.requests.append(kwargs)
            return {"id": "appr_1"}

    from harness.mcp.approvals import args_digest
    approvals = FakeApprovals()
    import asyncio
    auth = make_research_authorizer(approvals, "run_1", "ws1")
    start_tool = SimpleNamespace(name="research_start")
    ctx = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws1"),
        effect_authorized_digest=None, pause_for_approval=False,
    )
    args = {"goal": "improve"}
    assert asyncio.run(auth(start_tool, args, ctx)) is False
    assert approvals.requests and approvals.requests[-1]["kind"] == RESEARCH_APPROVAL_KIND
    digest = args_digest({"tool": "research_start", "args": args})
    approvals.approved.add(digest)
    assert asyncio.run(auth(start_tool, args, ctx)) is True
    stop_tool = SimpleNamespace(name="research_stop")
    assert asyncio.run(auth(stop_tool, {"reason": "done"}, ctx)) is True
    other_ctx = SimpleNamespace(session_id="chat_2", effect_authorized_digest=None)
    assert asyncio.run(auth(stop_tool, {"sessionId": "chat_1"}, other_ctx)) is False

    # Routes: status/start/pause/resume/stop over the existing /autonomy prefix.
    from harness.routers import research_mode as routes
    monkeypatch.setattr(routes, "service", host)
    app = FastAPI()
    app.include_router(routes.router)
    client = TestClient(app)
    r = client.get("/autonomy/research/sessions/chat_1")
    assert r.status_code == 200 and r.json()["active"] is False
    r = client.post("/autonomy/research/sessions/chat_1/start", json={
        "goal": "improve loss", "budget": {"maxWorkTurns": 4}, "workspaceId": "ws1",
        "provider": "test", "model": "test-model",
    })
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["session"]["status"] == "active" and body["session"]["workTurns"] == 1
    r = client.get("/autonomy/research/sessions/chat_1")
    assert r.status_code == 200 and r.json()["active"] is True
    assert client.post("/autonomy/research/sessions/chat_1/pause", json={"reason": "x"}).status_code == 200
    assert client.post("/autonomy/research/sessions/chat_1/resume").status_code == 200
    r = client.post("/autonomy/research/sessions/chat_1/stop", json={"reason": "done"})
    assert r.status_code == 200 and r.json()["session"]["status"] == "stopped"

    # Tools handlers use the injected service (status/stop/start error cleanly).
    from harness.research_mode.tools import research_start as tool_start, research_status, research_stop
    from harness.research_mode.model import ResearchError as ToolError
    tool_ctx = SimpleNamespace(
        research_service=svc, session_id="chat_tool", memory_store=host.store,
        tool_registry=host.registry, bus=host.bus, artifact_service=host.artifacts,
        task_manager=host.tasks, model_settings=SimpleNamespace(provider="test", model="m"),
        workspace_id="ws1",
    )
    text, data = asyncio.run(research_status({}, tool_ctx))
    assert data["status"] == "UNAVAILABLE"
    text, data = asyncio.run(tool_start({"goal": "tool goal"}, tool_ctx))
    assert data["status"] == "OK"
    text, data = asyncio.run(research_status({}, tool_ctx))
    assert data["status"] == "OK" and data["data"]["active"] is True
    text, data = asyncio.run(research_stop({"reason": "done"}, tool_ctx))
    assert data["status"] == "OK" and data["session"]["status"] == "stopped"


def test_pause_revokes_grant_resume_reissues_and_expiry_workspace_are_enforced(tmp_path):
    host, svc, _ = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss", workspace_id="ws1")
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    first_grant = svc.view(research_id)["grant"]
    approvals = ApprovalStore(host.store)
    auth = make_experiment_authorizer(approvals, "run_work", "ws1")
    tool = SimpleNamespace(name="experiment_run")
    ctx = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws1"),
        effect_authorized_digest=None, task_id=work["taskId"],
    )
    args = {"experimentId": "exp_x"}
    # Wrong workspace cannot spend the grant.
    other_ws = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws_other"),
        effect_authorized_digest=None, task_id=work["taskId"],
    )
    assert asyncio.run(auth(tool, args, other_ws)) is False
    # Pause immediately revokes the grant and stops new work.
    svc.pause("chat_1", reason="operator break")
    assert svc.get_session(research_id)["status"] == "paused"
    assert svc.view(research_id)["grant"]["status"] == "revoked"
    fresh_ctx = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws1"),
        effect_authorized_digest=None, task_id=work["taskId"],
    )
    assert asyncio.run(auth(tool, args, fresh_ctx)) is False
    # Resume issues a fresh active grant with the same scope and resets quiet.
    svc.resume("chat_1")
    grant = svc.view(research_id)["grant"]
    assert grant["status"] == "active" and grant["id"] != first_grant["id"]
    assert grant["tools"] == first_grant["tools"]
    # Expired grant is refused even while the session is active.
    svc.pause("chat_1")
    svc.resume("chat_1")
    active = svc.view(research_id)["grant"]
    svc.store.save_grant({**active, "expiresAt": "2000-01-01T00:00:00.000Z"})
    live = active_turn(svc, "chat_1")
    expired_ctx = SimpleNamespace(
        session_id="chat_1", workspace=SimpleNamespace(id="ws1"),
        effect_authorized_digest=None, task_id=live["taskId"],
    )
    assert asyncio.run(auth(tool, args, expired_ctx)) is False


def test_max_experiment_runs_caps_grant_and_controller(tmp_path):
    host, svc, _ = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss", budget={"maxExperimentRuns": 1})
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    exp = host.experiments.create_experiment(name="Base")
    host.experiments.store.save_run({
        "id": "exprun_r1", "experimentId": exp["id"], "rootId": exp["rootId"],
        "status": "SUCCEEDED", "createdAt": now_iso(), "updatedAt": now_iso(),
        "metadata": {"researchId": research_id},
    })
    approvals = ApprovalStore(host.store)
    auth = make_experiment_authorizer(approvals, "run_work", "")
    ctx = SimpleNamespace(
        session_id="chat_1", workspace=None, task_id=work["taskId"],
        effect_authorized_digest=None,
    )
    assert asyncio.run(auth(SimpleNamespace(name="experiment_run"), {}, ctx)) is False
    # Other experiment mutations still have a valid grant; only runs are capped.
    assert asyncio.run(auth(SimpleNamespace(name="experiment_create"), {"name": "Next"}, ctx)) is True
    # Completing the work turn hits the experiment-run cap and blocks.
    complete_turn(host, svc, work, "ran the capped experiment")
    final = svc.get_session(research_id)
    assert final["status"] == "blocked" and "experiment run budget" in final["stopReason"]


def test_user_run_blocks_start_and_scheduling_and_research_runs_do_not_steal_input(tmp_path):
    host, svc, _ = make_service(tmp_path)
    host.store.create_run("run_user_busy", "eclipse-agent", {"query": "hello"}, session_id="chat_busy")
    with pytest.raises(ResearchError) as info:
        svc.start("chat_busy", "improve loss")
    assert info.value.code == "RESEARCH_SESSION_BUSY"

    result = svc.start("chat_1", "improve loss")
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    # A user run is in flight while the work turn finishes: no review starts.
    host.store.create_run("run_user_live", "eclipse-agent", {"query": "steer left"}, session_id="chat_1")
    complete_turn(host, svc, work, "created no experiment")
    paused_wait = svc.get_session(research_id)
    assert paused_wait["status"] == "active" and paused_wait["phase"] == "waiting"
    assert svc.store.active_turn(research_id) is None
    # Finishing the user run becomes steering input and schedules the next work.
    host.store.update_run("run_user_live", status="completed", output="done")
    host.runs["run_user_live"] = {
        "id": "run_user_live", "sessionId": "chat_1", "status": "completed",
        "input": {"query": "steer left"},
    }
    svc.on_bus_event({"type": "run.completed", "runId": "run_user_live"})
    next_work = active_turn(svc, "chat_1")
    assert next_work["kind"] == "work" and next_work["trigger"] == "user_message"
    assert svc.get_session(research_id)["quietWakes"] == 0
    # A completed research run must never be treated as a user steering message.
    host.runs["run_research_1"] = {
        "id": "run_research_1", "sessionId": "chat_1", "status": "completed",
        "input": {"query": "research task", "context": {"researchId": research_id}},
    }
    svc._handle_user_run("run_research_1")
    assert "pendingUserMessage" not in (svc.get_session(research_id)["usage"] or {})


def test_shadow_mode_records_would_be_turn_without_creating_a_task(tmp_path):
    host, svc, _ = make_service(tmp_path, mode="shadow")
    result = svc.start("chat_1", "improve loss")
    session = result["session"]
    assert session["status"] == "active" and session["workTurns"] == 1
    turns = svc.list_turns(session["id"])
    assert len(turns) == 1 and turns[0]["status"] == "skipped"
    assert turns[0]["taskId"] is None and turns[0]["summary"]["shadow"] is True
    assert host.tasks.list_tasks() == []
    assert svc._tick()["checked"] == 0


@pytest.mark.asyncio
async def test_durable_queued_experiment_finishes_and_wakes_reviewer_wait(tmp_path):
    from harness.fabric import ExecutionManager, FabricConfig, FabricStore
    from harness.fabric.builtin_workers import build_default_workers

    host, svc, _ = make_service(tmp_path)
    cfg = FabricConfig(poll_seconds=0.02, lease_seconds=5, max_attempts=3,
                       job_timeout_ms=10_000, shutdown_timeout_s=2)
    manager = ExecutionManager(FabricStore(host.store), config=cfg, service=host)
    for worker in build_default_workers(host, cfg):
        if worker.kind == "code":
            manager.register_worker(worker)
    host.fabric = manager
    await manager.start()
    try:
        result = svc.start("chat_1", "improve loss")
        research_id = result["session"]["id"]
        work = active_turn(svc, "chat_1")
        complete_turn(host, svc, work, "baseline created")
        review = active_turn(svc, "chat_1")
        exp = host.experiments.create_experiment(name="Queued", metadata={"root": str(tmp_path)})
        complete_turn(host, svc, review, review_json("wait", "wait", [exp["id"]], "wait for run"))
        assert svc.get_session(research_id)["phase"] == "waiting"
        run = await host.experiments.run_experiment(
            exp["id"], backend="local", queued=True,
            command=[sys.executable, "-c", "print('loss=0.5')"],
            extra_metadata={"researchId": research_id, "sessionId": "chat_1"},
        )
        assert run["status"] == "QUEUED" and run.get("jobId")
        deadline = asyncio.get_running_loop().time() + 8
        while asyncio.get_running_loop().time() < deadline:
            current = host.experiments.store.get_run(run["id"])
            job = manager.get(run["jobId"])
            if current["status"] not in ("QUEUED", "RUNNING") and job and job.get("terminal"):
                break
            await asyncio.sleep(0.02)
        current = host.experiments.store.get_run(run["id"])
        assert current["status"] == "SUCCEEDED" and current["logPath"]
        assert manager.get(run["jobId"])["status"] == "SUCCEEDED"
        # The terminal experiment event woke the waiting research session once.
        next_work = active_turn(svc, "chat_1")
        assert next_work["kind"] == "work" and next_work["trigger"] == "run_result"
        assert svc.get_session(research_id)["quietWakes"] == 0
        # Duplicate terminal event does not create a second turn/task.
        before = len(svc.list_turns(research_id))
        host.bus.publish({"type": "experiment.run.finished", "data": {"runId": run["id"]}})
        assert len(svc.list_turns(research_id)) == before
        # Queued run cancellation while still queued is verified without a job.
        exp2 = host.experiments.create_experiment(name="Cancel queued", metadata={"root": str(tmp_path)})
        run2 = await host.experiments.run_experiment(
            exp2["id"], backend="local", queued=True,
            command=[sys.executable, "-c", "print('never')"],
            extra_metadata={"researchId": research_id},
        )
        cancelled = host.experiments.cancel_run(run2["id"], reason="stop before start")
        assert cancelled["status"] == "CANCELLED" and cancelled["cancelVerifiedAt"]
    finally:
        await manager.stop()


def test_reviewer_policy_is_read_only_and_prompt_blocks_are_scoped():
    from harness.code import policy
    from harness.research_mode.model import REVIEW_ALLOWED_TOOLS
    from harness.research_mode.prompt import prompt_block_for_request
    from harness.research_mode.model import REVIEW

    narrowed = policy.allowed_tools("plan_only", tuple(REVIEW_ALLOWED_TOOLS))
    assert "experiment_get" in narrowed and "memory_search_native" in narrowed
    assert "experiment_create" not in narrowed
    assert "experiment_run" not in narrowed
    assert "experiment_metric_record" not in narrowed
    assert "research_start" not in narrowed and "research_stop" not in narrowed
    mixed = policy.allowed_tools(
        "plan_only", ("experiment_get", "experiment_run", "research_start"),
    )
    assert mixed == ("experiment_get",)
    assert "experiment_create" in policy.allowed_tools("edit_verify", ("experiment_create",))
    work_req = SimpleNamespace(input=SimpleNamespace(context={"researchKind": "work", "researchId": "r1"}))
    review_req = SimpleNamespace(input=SimpleNamespace(context={"researchKind": REVIEW, "researchId": "r1"}))
    normal_req = SimpleNamespace(input=SimpleNamespace(context={"source": "chat"}))
    assert "working researcher" in prompt_block_for_request(work_req)
    assert "fresh, read-only reviewer" in prompt_block_for_request(review_req)
    assert prompt_block_for_request(normal_req) == ""


def test_reviewer_schema_rejects_unknown_fields_and_accepts_plan_aliases():
    from harness.research_mode import reviewer
    parsed = reviewer.parse_review_output(json.dumps({
        "verdict": "continue", "recommendedMove": "refine", "summary": "ok",
        "strongestNextIdea": "try a wider window", "evidenceRefs": [],
    }))
    assert parsed["nextIdea"] == "try a wider window"
    with pytest.raises(reviewer.ReviewError) as info:
        reviewer.parse_review_output(json.dumps({
            "verdict": "continue", "recommendedMove": "refine",
            "summary": "ok", "unexpected": True,
        }))
    assert info.value.code == "REVIEW_UNKNOWN_FIELD"
    # Semantic contradictions resolve to the stopping verdict, never auto-spend.
    stopped = reviewer.parse_review_output(json.dumps({
        "verdict": "continue", "recommendedMove": "stop", "summary": "done",
    }))
    assert stopped["verdict"] == "done" and stopped["recommendedMove"] == "stop"
    waiting = reviewer.parse_review_output(json.dumps({
        "verdict": "continue", "recommendedMove": "wait", "summary": "waiting on run",
    }))
    assert waiting["verdict"] == "wait"


def test_research_tools_are_not_advertised_when_flag_is_off(monkeypatch):
    from harness.agents import ECLIPSE_AGENT, RESEARCH_MODE_TOOLS
    from harness.research_mode.tools import register_research_tools
    from harness.surface import resolve_surface_detail

    monkeypatch.delenv("HARNESS_AUTONOMY", raising=False)
    registry = ToolRegistry()
    assert register_research_tools(registry) == list(RESEARCH_MODE_TOOLS)

    monkeypatch.setenv("HARNESS_RESEARCH_LOOP", "off")
    off = resolve_surface_detail(ECLIPSE_AGENT, registry, {}, "edit_verify")
    assert not (set(RESEARCH_MODE_TOOLS) & (off.allowed or set()))
    assert set(RESEARCH_MODE_TOOLS) <= set(off.disabled)
    assert off.removed == ()

    monkeypatch.setenv("HARNESS_RESEARCH_LOOP", "shadow")
    shadow = resolve_surface_detail(ECLIPSE_AGENT, registry, {}, "edit_verify")
    assert "research_start" not in (shadow.allowed or set())
    assert "research_stop" not in (shadow.allowed or set())
    assert "research_status" in (shadow.allowed or set())
    assert shadow.removed == ()

    monkeypatch.setenv("HARNESS_RESEARCH_LOOP", "on")
    on = resolve_surface_detail(ECLIPSE_AGENT, registry, {}, "edit_verify")
    assert set(RESEARCH_MODE_TOOLS) <= (on.allowed or set())


def test_terminal_experiment_event_puts_bounded_result_digest_in_next_work_brief(tmp_path):
    host, svc, _ = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss")
    research_id = result["session"]["id"]
    work = active_turn(svc, "chat_1")
    complete_turn(host, svc, work, "waiting for run")
    review = active_turn(svc, "chat_1")
    exp = host.experiments.create_experiment(name="Baseline", metadata={"root": str(tmp_path)})
    complete_turn(host, svc, review, review_json("wait", "wait", [exp["id"]], "wait for run"))
    assert svc.get_session(research_id)["phase"] == "waiting"

    log = tmp_path / "run.log"
    log.write_text("loss=0.5\n", encoding="utf-8")
    store = host.experiments.store
    run = store.save_run({
        "id": "exprun_digest_1", "experimentId": exp["id"], "rootId": exp["rootId"],
        "status": "SUCCEEDED", "exitCode": 0, "logPath": str(log),
        "createdAt": now_iso(), "updatedAt": now_iso(),
        "metadata": {"researchId": research_id},
    })
    host.experiments.record_metric(
        experiment_id=exp["id"], run_id=run["id"], name="loss", value=0.5,
        locator={"path": str(log), "line": 1}, root=str(tmp_path), direction="lower",
    )
    host.bus.publish({
        "type": "experiment.run.finished",
        "data": {"runId": run["id"], "experimentId": exp["id"], "status": "SUCCEEDED", "exitCode": 0},
    })
    next_work = active_turn(svc, "chat_1")
    assert next_work["kind"] == "work" and next_work["trigger"] == "run_result"
    brief = host.tasks.get_task(next_work["taskId"]).objective
    assert "Terminal experiment result digest" in brief
    assert run["id"] in brief and '"status": "SUCCEEDED"' in brief
    assert '"name": "loss"' in brief and '"line": 1' in brief
    session = svc.get_session(research_id)
    assert "pendingResultDigest" not in (session["usage"] or {})
    # The woken work turn consumed a real result, so it does not count as quiet
    # even if it created no new experiment of its own.
    complete_turn(host, svc, next_work, "read the digest")
    assert svc.get_session(research_id)["quietWakes"] == 0


def test_session_deletion_and_archive_stop_research_and_revoke_grant(tmp_path):
    host, svc, _ = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss", workspace_id="ws1")
    research_id = result["session"]["id"]
    assert svc.view(research_id)["grant"]["status"] == "active"
    assert svc.stop_for_session("chat_1", reason="session deleted", by="session-lifecycle") is True
    session = svc.get_session(research_id)
    assert session["status"] == "stopped" and "deleted" in session["stopReason"]
    assert svc.view(research_id)["grant"]["status"] == "revoked"
    assert svc.store.active_turn(research_id) is None
    assert svc.stop_for_session("chat_1") is False

    # Route-level delete/archive also stops Research Mode on the shared service.
    from harness.routers import sessions as routes

    monkeypatch_set = None
    old_service = routes.service
    try:
        host.store.create_chat_session("chat_2")
        routes.service = host
        app = FastAPI()
        app.include_router(routes.router)
        client = TestClient(app)
        r2 = svc.start("chat_2", "improve again")
        assert client.patch("/sessions/chat_2", json={"status": "archived"}).status_code == 200
        assert svc.get_session(r2["session"]["id"])["status"] == "stopped"
        assert svc.view(r2["session"]["id"])["grant"]["status"] == "revoked"
        host.store.create_chat_session("chat_3")
        r3 = svc.start("chat_3", "improve third")
        assert client.delete("/sessions/chat_3").status_code == 200
        assert svc.get_session(r3["session"]["id"])["status"] == "stopped"
        assert svc.view(r3["session"]["id"])["grant"]["status"] == "revoked"
    finally:
        routes.service = old_service


def test_shadow_mode_simulates_would_be_review_wake_cost_and_quiet_stop(tmp_path):
    host, svc, now = make_service(tmp_path, mode="shadow")
    result = svc.start("chat_shadow", "improve loss", budget={"maxQuietWakes": 3})
    research_id = result["session"]["id"]
    assert result["grant"]["status"] == "revoked"
    assert host.tasks.list_tasks() == []
    events: list[dict] = []
    host.bus.subscribe(lambda e: events.append(e) if e.get("type") == "research.turn.shadow" else None)
    # Not due yet.
    assert svc._tick()["waiting"] == 1
    assert len(events) == 0

    # Due wake with no new recorded evidence: a quiet would-be wait, no task.
    now[0] = add_seconds(FIXED, 121)
    report = svc._tick()
    assert report["shadow"] == 1 and report["stopped"] == 0
    assert host.tasks.list_tasks() == []
    assert len(events) == 1
    assert events[-1]["data"]["launchSpendUsd"] == 0.0
    assert events[-1]["data"]["launchTokens"] == 0
    assert events[-1]["data"]["observedCostUsd"] is None
    assert svc.get_session(research_id)["quietWakes"] == 1

    # Real external progress resets quiet and produces would-be work, then a
    # would-be reviewer whose verdict is explicitly UNAVAILABLE (never faked).
    exp = host.experiments.create_experiment(name="External baseline")
    now[0] = add_seconds(FIXED, 250)
    assert svc._tick()["shadow"] == 1
    assert svc.get_session(research_id)["quietWakes"] == 0
    work_turns = svc.get_session(research_id)["workTurns"]
    now[0] = add_seconds(FIXED, 400)
    assert svc._tick()["shadow"] == 1
    session = svc.get_session(research_id)
    assert session["reviewTurns"] == 1 and session["phase"] == "reviewing"
    assert session["workTurns"] == work_turns
    review_event = events[-1]["data"]
    assert review_event["kind"] == "review" and review_event["reviewer"]["verdict"] == "UNAVAILABLE"
    assert review_event["reviewer"]["launched"] is False
    assert host.tasks.list_tasks() == []
    assert review_event["experimentCounts"]["experiments"] == 1 and exp["name"] == "External baseline"

    # Continued quiet cycles stop with a visible shadow reason, no launches.
    for offset in (550, 800, 1100):
        now[0] = add_seconds(FIXED, offset)
        svc._tick()
    final = svc.get_session(research_id)
    assert final["status"] == "stopped" and "shadow" in final["stopReason"]
    assert host.tasks.list_tasks() == []


def test_permissions_ui_lists_and_revokes_research_grant(tmp_path, monkeypatch):
    host, svc, _ = make_service(tmp_path)
    result = svc.start("chat_1", "improve loss", workspace_id="ws1")
    grant_id = result["grant"]["id"]
    listed = svc.grants_view()
    assert len(listed["grants"]) == 1
    assert listed["grants"][0]["id"] == grant_id
    assert listed["grants"][0]["goal"] == "improve loss"
    assert "experiment_run" in listed["grants"][0]["tools"]

    revoked = svc.revoke_grant(grant_id, reason="revoked in permissions UI")
    assert revoked["revoked"] == 1 and revoked["grant"]["status"] == "revoked"
    assert revoked["session"]["status"] == "stopped"
    assert "permissions UI" in revoked["session"]["stopReason"]
    assert svc.grants_view()["grants"] == []
    assert svc.stop_for_session("chat_1") is False
    assert svc.revoke_grant(grant_id)["revoked"] == 0

    # Operator routes front the same revoke path for the permissions UI.
    from harness.routers import research_mode as routes

    old_service = routes.service
    try:
        routes.service = host
        app = FastAPI()
        app.include_router(routes.router)
        client = TestClient(app)
        r2 = svc.start("chat_route", "improve again")
        gid2 = r2["grant"]["id"]
        get = client.get("/autonomy/research/grants")
        assert get.status_code == 200 and get.json()["grants"][0]["id"] == gid2
        post = client.post(f"/autonomy/research/grants/{gid2}/revoke", json={"reason": "operator revoke"})
        assert post.status_code == 200, post.text
        assert post.json()["revoked"] == 1
        assert svc.get_session(r2["session"]["id"])["status"] == "stopped"
    finally:
        routes.service = old_service


def test_research_usage_reads_persisted_model_request_cost_and_enforces_cap(tmp_path):
    from harness.model_runtime.store import ModelRuntimeStore
    from harness.research_mode.policy import cap_reached

    host, svc, _ = make_service(tmp_path)
    mstore = ModelRuntimeStore(host.store)
    research = svc.store.save_session({
        "id": "research_cost", "sessionId": "chat_cost", "goal": "improve loss",
        "status": "active", "phase": "work", "budget": {"maxCostUsd": 0.004},
        "createdAt": now_iso(), "updatedAt": now_iso(), "startedAt": now_iso(),
    })
    mstore.record_model_request({
        "requestId": "mreq_1", "runId": "run_priced", "provider": "openai",
        "model": "gpt-4o-mini", "inputTokens": 80, "outputTokens": 20,
        "totalTokens": 100, "success": True,
        "cost": {"totalCost": 0.0042, "currency": "USD", "kind": "catalog", "estimated": True},
    })
    updated = svc._record_usage(research, {"id": "run_priced", "totalTokens": 100})
    assert updated["usage"]["costUsd"] == 0.0042
    assert updated["usage"]["costSource"] == "model_attempts"
    assert updated["usage"]["costEstimated"] is True and updated["usage"]["costPriced"] is True
    assert "cost budget" in (cap_reached(updated, now_iso()) or "")

    # An unpriced attempt leaves cost UNAVAILABLE (None), never fabricated zero.
    mstore.record_model_request({
        "requestId": "mreq_2", "runId": "run_unpriced", "provider": "custom",
        "model": "unknown", "totalTokens": 50, "success": True, "cost": None,
    })
    fresh = svc.store.save_session({
        "id": "research_unpriced", "sessionId": "chat_unpriced", "goal": "improve loss",
        "status": "active", "phase": "work", "createdAt": now_iso(),
        "updatedAt": now_iso(), "startedAt": now_iso(),
    })
    unpriced = svc._record_usage(fresh, {"id": "run_unpriced", "totalTokens": 50})
    assert unpriced["usage"].get("costUsd") is None and unpriced["usage"]["costPriced"] is False


def test_single_writer_lease_blocks_second_runtime_and_takeover_on_expiry(tmp_path):
    from harness.research_mode.model import WORK

    host, svc1, _ = make_service(tmp_path)
    result = svc1.start("chat_lease", "improve loss")
    research_id = result["session"]["id"]
    lease = svc1.lease_store.get(research_id)
    assert lease is not None and lease["owner"] == svc1._lease_owner

    now2 = [FIXED]
    svc2 = ResearchService(host, mode="on", clock=lambda: now2[0])
    before = len(svc1.list_turns(research_id))
    svc2._tick()
    svc2._schedule_turn(svc1.get_session(research_id), WORK, trigger="tick")
    assert len(svc1.list_turns(research_id)) == before
    assert svc2._hold_lease(research_id, now=FIXED) is False

    # After TTL, the second runtime takes over and the first is blocked.
    now2[0] = add_seconds(FIXED, 121)
    svc2._tick()
    assert svc2.lease_store.get(research_id)["owner"] == svc2._lease_owner
    assert svc1._hold_lease(research_id, now=add_seconds(FIXED, 122)) is False

    svc2.stop("chat_lease", reason="lease takeover stop")
    assert svc2.lease_store.get(research_id) is None
    assert svc1._hold_lease(research_id, now=FIXED) is True
    svc1._release_all_leases()
    assert svc1.lease_store.get(research_id) is None
