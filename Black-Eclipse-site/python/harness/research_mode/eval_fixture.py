"""Deterministic offline end-to-end fixture for Native Autonomous Research Mode.

Exercises one scripted session over real SQLite/Fabric/TaskScheduler code on a
PRIVATE temp DB: work -> fresh read-only reviewer -> verified metric -> durable
queued experiment wake -> scoped grant + single-writer lease -> terminal report.
Also checks adversarial/honesty cases: reviewer write refusal, unknown evidence
refs fail closed, and unpriced cost stays `UNAVAILABLE` (never fabricated 0).

No live model, network, developer DB, or production secrets are used. Called by
`scripts/test-evals.js` as the `research_mode` gate.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from types import SimpleNamespace
from typing import Any

from ..events import EventBus
from ..experiments.authorizers import make_experiment_authorizer
from ..experiments.service import ExperimentService
from ..fabric import ExecutionManager, FabricConfig, FabricStore
from ..fabric.builtin_workers import build_default_workers
from ..mcp.approvals import ApprovalStore
from ..model_runtime.store import ModelRuntimeStore
from ..persistence import AgentMemoryStore, now_iso
from ..research_mode.policy import add_seconds
from ..research_mode.service import ResearchService
from ..tasks.manager import TaskManager
from ..tasks.store import TaskStore
from ..tools import ToolRegistry


class _Artifacts:
    def __init__(self) -> None:
        self.registered: list[dict[str, Any]] = []

    def register_bytes(self, data: bytes, **kwargs: Any):
        self.registered.append({"data": data, **kwargs})
        return SimpleNamespace(id=f"art_{len(self.registered)}")


class _Host:
    def __init__(self, directory: str) -> None:
        self.store = AgentMemoryStore(os.path.join(directory, "agent-memory.db"))
        self.bus = EventBus()
        self.tasks = TaskManager(TaskStore(self.store))
        self.registry = ToolRegistry()
        self.artifacts = _Artifacts()
        self.experiments = ExperimentService(self)
        self.runs: dict[str, dict[str, Any]] = {}
        self.research: Any = None
        self.fabric: Any = None
        self.autonomy: Any = None
        self.code_store: Any = None

    def get_run(self, run_id: str):
        return self.runs.get(run_id)


def _active_turn(svc: ResearchService, research_id: str) -> dict[str, Any]:
    turn = svc.store.active_turn(research_id)
    assert turn is not None, "no active research turn"
    return turn


def _complete_turn(host: _Host, svc: ResearchService, turn: dict[str, Any], output: str) -> str:
    run_id = f"run_{turn['id']}"
    host.runs[run_id] = {
        "id": run_id, "status": "completed", "output": output,
        "sessionId": turn["sessionId"], "totalTokens": 12,
    }
    host.tasks.start_task(turn["taskId"], run_id=run_id)
    host.tasks.complete_task(turn["taskId"], output_reference=run_id)
    svc.handle_task_event(turn["taskId"], event_type="task.completed")
    return run_id


async def _wait_run(host: _Host, manager: ExecutionManager, run_id: str) -> dict[str, Any]:
    deadline = asyncio.get_running_loop().time() + 10.0
    while asyncio.get_running_loop().time() < deadline:
        current = host.experiments.store.get_run(run_id)
        job = manager.get(str(current.get("jobId") or "")) if current and current.get("jobId") else None
        if current and current["status"] not in ("QUEUED", "RUNNING") and (job is None or job.get("terminal")):
            return current
        await asyncio.sleep(0.02)
    raise AssertionError(f"queued experiment run {run_id} did not finish")


async def _drive(directory: str, checks: dict[str, Any]) -> None:
    host = _Host(directory)
    cfg = FabricConfig(poll_seconds=0.02, lease_seconds=5, max_attempts=3,
                       job_timeout_ms=10_000, shutdown_timeout_s=2)
    manager = ExecutionManager(FabricStore(host.store), config=cfg, service=host)
    for worker in build_default_workers(host, cfg):
        if worker.kind == "code":
            manager.register_worker(worker)
    host.fabric = manager
    await manager.start()
    try:
        fixed = now_iso()
        svc = ResearchService(host, mode="on", clock=lambda: fixed)
        host.research = svc
        svc.install()
        approvals = ApprovalStore(host.store)
        auth = make_experiment_authorizer(approvals, "run_work", "ws_eval")

        result = svc.start(
            "chat_eval", "lower validation loss", workspace_id="ws_eval",
            budget={"maxWorkTurns": 4, "maxReviews": 4, "maxQuietWakes": 2},
        )
        rid = result["session"]["id"]
        checks["grant_created"] = result["grant"]["status"] == "active"
        checks["lease_held"] = (svc.lease_store.get(rid) or {}).get("owner") == svc._lease_owner
        other = ResearchService(host, mode="on", clock=lambda: fixed)
        checks["single_writer"] = other._hold_lease(rid, now=fixed) is False

        work1 = _active_turn(svc, rid)
        work_ctx = SimpleNamespace(
            session_id="chat_eval", workspace=SimpleNamespace(id="ws_eval"),
            task_id=work1["taskId"], effect_authorized_digest=None,
        )
        checks["grant_work_admitted"] = await auth(
            SimpleNamespace(name="experiment_create"), {"name": "Base"}, work_ctx
        )

        exp = host.experiments.create_experiment(
            name="Baseline", metadata={"root": directory},
            runCommand=[sys.executable, "-c", "print('loss=0.5')"],
        )
        run1 = await host.experiments.run_experiment(
            exp["id"], backend="local", queued=True,
            command=[sys.executable, "-c", "print('loss=0.5')"],
            extra_metadata={"researchId": rid, "sessionId": "chat_eval"},
        )
        done1 = await _wait_run(host, manager, run1["id"])
        checks["durable_job_succeeded"] = done1["status"] == "SUCCEEDED" and bool(done1["logPath"])
        metric = host.experiments.record_metric(
            experiment_id=exp["id"], run_id=done1["id"], name="loss", value=0.5,
            locator={"path": done1["logPath"], "line": 1}, root=directory, direction="lower",
        )
        checks["verified_metric"] = metric["status"] == "OK" and metric["comparison"]["status"] == "UNAVAILABLE"
        _complete_turn(host, svc, work1, "Created baseline and queued run.")

        review1 = _active_turn(svc, rid)
        rtask = host.tasks.get_task(review1["taskId"])
        checks["fresh_read_only_reviewer"] = (
            review1["kind"] == "review" and rtask.metadata["autonomy"] == "plan_only"
            and "experiment_run" not in rtask.metadata["allowedTools"]
        )
        review_ctx = SimpleNamespace(
            session_id="chat_eval", workspace=SimpleNamespace(id="ws_eval"),
            task_id=review1["taskId"], effect_authorized_digest=None,
        )
        checks["grant_reviewer_denied"] = not await auth(
            SimpleNamespace(name="experiment_run"), {"experimentId": exp["id"]}, review_ctx
        )
        rev_run_id = f"run_{review1['id']}"
        ModelRuntimeStore(host.store).record_model_request({
            "requestId": "mreq_eval_1", "runId": rev_run_id, "provider": "openai",
            "model": "gpt-4o-mini", "inputTokens": 80, "outputTokens": 20,
            "totalTokens": 100, "success": True,
            "cost": {"totalCost": 0.0012, "currency": "USD", "kind": "catalog", "estimated": True},
        })
        _complete_turn(host, svc, review1, json.dumps({
            "verdict": "continue", "recommendedMove": "refine",
            "summary": "Baseline metric has a log locator", "nextIdea": "lower LR",
            "evidenceRefs": [exp["id"], done1["id"], metric["id"]],
        }))
        checks["review_and_cost_recorded"] = (
            len(svc.list_reviews(rid)) == 1
            and svc.get_session(rid)["usage"].get("costUsd") == 0.0012
        )

        work2 = _active_turn(svc, rid)
        checks["review_advisory_only"] = "Baseline metric has a log locator" in host.tasks.get_task(work2["taskId"]).objective
        _complete_turn(host, svc, work2, "Prepared next round; waiting for results.")
        review2 = _active_turn(svc, rid)
        _complete_turn(host, svc, review2, json.dumps({
            "verdict": "wait", "recommendedMove": "wait", "summary": "await queued run",
            "evidenceRefs": [exp["id"]],
        }))
        checks["reviewer_wait_parked"] = svc.get_session(rid)["phase"] == "waiting"

        exp2 = host.experiments.create_experiment(name="Lower LR", parentId=exp["id"], metadata={"root": directory})
        run2 = await host.experiments.run_experiment(
            exp2["id"], backend="local", queued=True,
            command=[sys.executable, "-c", "print('loss=0.4')"],
            extra_metadata={"researchId": rid, "sessionId": "chat_eval"},
        )
        done2 = await _wait_run(host, manager, run2["id"])
        woken = _active_turn(svc, rid)
        brief = host.tasks.get_task(woken["taskId"]).objective
        checks["durable_result_wake_digest"] = (
            woken["trigger"] == "run_result" and done2["id"] in brief
            and '"status": "SUCCEEDED"' in brief
        )
        before = len(svc.list_turns(rid))
        host.bus.publish({"type": "experiment.run.finished", "data": {"runId": done2["id"]}})
        checks["no_double_wake"] = len(svc.list_turns(rid)) == before

        _complete_turn(host, svc, woken, "Read result digest.")
        review3 = _active_turn(svc, rid)
        _complete_turn(host, svc, review3, json.dumps({
            "verdict": "done", "recommendedMove": "stop", "summary": "Target met with verified loss",
            "evidenceRefs": [exp["id"], done2["id"], metric["id"]],
        }))
        final = svc.get_session(rid)
        report = svc.view(rid)
        checks["clean_stop"] = (
            final["status"] == "completed" and report["grant"]["status"] == "revoked"
            and svc.lease_store.get(rid) is None and bool(final.get("reportArtifactId"))
            and bool(host.artifacts.registered)
        )
        report_text = host.artifacts.registered[-1]["data"].decode("utf-8")
        checks["real_cost_in_report"] = "$0.0012" in report_text

        # Honest UNAVAILABLE + fail-closed invalid reviewer in a private second case.
        bad = svc.start("chat_bad", "improve unpriced", budget={"maxWorkTurns": 2, "maxReviews": 2})
        bad_id = bad["session"]["id"]
        _complete_turn(host, svc, _active_turn(svc, bad_id), "No experiment evidence.")
        bad_review = json.dumps({
            "verdict": "continue", "recommendedMove": "refine",
            "summary": "cites unknown id", "evidenceRefs": ["exp_nonexistent"],
        })
        _complete_turn(host, svc, _active_turn(svc, bad_id), bad_review)
        # One repair is allowed; a second invalid answer must block, not spend.
        _complete_turn(host, svc, _active_turn(svc, bad_id), bad_review)
        bad_final = svc.get_session(bad_id)
        bad_report = host.artifacts.registered[-1]["data"].decode("utf-8")
        checks["invalid_reviewer_fails_closed"] = (
            bad_final["status"] == "blocked" and "reviewer invalid" in (bad_final.get("stopReason") or "")
        )
        checks["unavailable_honest"] = "model cost: UNAVAILABLE" in bad_report and "tokens: 36" in bad_report
    finally:
        await manager.stop()
        host.store.close()


def run_offline_research_mode_gate() -> dict[str, Any]:
    """Deterministic offline Research Mode end-to-end gate."""
    checks: dict[str, Any] = {}
    failures: list[str] = []
    with tempfile.TemporaryDirectory(prefix="be-research-mode-gate-") as directory:
        try:
            asyncio.run(_drive(directory, checks))
        except Exception as exc:  # noqa: BLE001 - a gate failure must be reported, never silent
            failures.append(f"fixture error: {type(exc).__name__}: {exc}")
    for key, ok in checks.items():
        if not ok:
            failures.append(key)
    return {"passed": not failures, "failures": failures, "checks": checks}


def format_research_mode_gate_report(result: dict[str, Any]) -> str:
    checks = result.get("checks") or {}
    lines = [f"  research_mode gate: {'PASS' if result.get('passed') else 'FAIL'} checks={len(checks)}"]
    lines += [f"    {key}={'PASS' if ok else 'FAIL'}" for key, ok in sorted(checks.items())]
    if result.get("failures"):
        lines.append("    failures: " + ", ".join(result["failures"]))
    return "\n".join(lines)


__all__ = ["format_research_mode_gate_report", "run_offline_research_mode_gate"]
