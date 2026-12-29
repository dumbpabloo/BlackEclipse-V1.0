"""Startup reconciliation for interrupted Fabric-backed experiment runs."""

from __future__ import annotations

import json
import sys
from types import SimpleNamespace

import pytest

from harness.events import EventBus
from harness.experiments.service import ExperimentService
from harness.fabric import ExecutionManager, FabricConfig, FabricStore, Job, JobState
from harness.persistence import AgentMemoryStore, now_iso
from harness.tools import ToolRegistry


def _setup(tmp_path):
    store = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    bus = EventBus()
    events: list[dict] = []
    bus.subscribe(lambda event: events.append(event) if str(event.get("type") or "").startswith("experiment.run.") else None)
    host = SimpleNamespace(store=store, bus=bus, artifacts=None, registry=ToolRegistry(), fabric=None)
    svc = ExperimentService(host)
    cfg = FabricConfig(poll_seconds=0.02, lease_seconds=5, max_attempts=3,
                       job_timeout_ms=5000, shutdown_timeout_s=2)
    manager = ExecutionManager(FabricStore(store), config=cfg, service=host)
    host.fabric = manager
    exp = svc.create_experiment(
        name="Recovery", metadata={"root": str(tmp_path)},
        runCommand=[sys.executable, "-c", "print('ok')"],
    )
    return host, svc, manager, events, exp


async def _job(manager, job_id: str, state: str, *, error: str = "") -> None:
    manager._store.create_job(Job(
        id=job_id, type="experiment", queue="code", status=state,
        input={"runId": "exprun_x"}, error=error or None,
    ))


def _active_run(svc, exp, *, run_id: str = "exprun_interrupted", status: str,
                job_id: str | None, payload: dict | None = None, research_id: str | None = None):
    return svc.store.save_run({
        "id": run_id, "experimentId": exp["id"], "rootId": exp["rootId"],
        "backend": "local", "status": status, "jobId": job_id,
        "command": [sys.executable, "-c", "print('ok')"],
        "createdAt": now_iso(), "updatedAt": now_iso(),
        "metadata": {
            "queued": True,
            "fabricPayload": payload or {"runId": run_id, "experimentId": exp["id"]},
            **({"researchId": research_id} if research_id else {}),
        },
    })


@pytest.mark.asyncio
async def test_dead_lettered_running_job_fails_run_honestly_and_emits_once(tmp_path):
    _, svc, manager, events, exp = _setup(tmp_path)
    run = _active_run(svc, exp, status="RUNNING", job_id="job_dead", research_id="research_1")
    await _job(manager, "job_dead", JobState.DEAD_LETTER.value, error="worker lease expired")

    report = await svc.reconcile_queued_runs()
    assert report["failed"] == 1 and report["replayed"] == 0
    current = svc.store.get_run(run["id"])
    assert current["status"] == "FAILED" and current["finishedAt"]
    assert "DEAD_LETTER" in current["error"] and "worker lease expired" in current["error"]
    assert current["logPath"] is None
    assert svc.store.get_experiment(exp["id"])["status"] == "FAILED"
    failed = [e for e in events if e["type"] == "experiment.run.failed"]
    assert len(failed) == 1
    assert failed[0]["data"]["runId"] == run["id"]
    assert failed[0]["data"]["researchId"] == "research_1"
    # Reconciliation is idempotent: a second pass emits no duplicate terminal event.
    assert await svc.reconcile_queued_runs() == {
        "checked": 0, "failed": 0, "cancelled": 0, "replayed": 0, "skipped": 0,
    }
    assert len([e for e in events if e["type"] == "experiment.run.failed"]) == 1


@pytest.mark.asyncio
async def test_missing_or_cancelled_fabric_job_reconciles_without_fabricating_receipts(tmp_path):
    _, svc, manager, events, exp = _setup(tmp_path)
    missing = _active_run(svc, exp, run_id="exprun_missing", status="RUNNING", job_id="job_missing")
    cancelled = _active_run(svc, exp, run_id="exprun_cancelled", status="QUEUED", job_id="job_cancelled")
    await _job(manager, "job_cancelled", JobState.CANCELLED.value)

    report = await svc.reconcile_queued_runs()
    assert report["failed"] == 1 and report["cancelled"] == 1
    assert svc.store.get_run(missing["id"])["status"] == "FAILED"
    assert "missing" in svc.store.get_run(missing["id"])["error"]
    cancelled_run = svc.store.get_run(cancelled["id"])
    assert cancelled_run["status"] == "CANCELLED" and cancelled_run["cancelVerifiedAt"]
    assert [e["type"] for e in events].count("experiment.run.cancelled") == 1


@pytest.mark.asyncio
async def test_never_started_queued_run_is_replayed_with_frozen_payload_and_idempotency(tmp_path):
    _, svc, manager, events, exp = _setup(tmp_path)
    run = await svc.run_experiment(
        exp["id"], backend="local", queued=True,
        command=[sys.executable, "-c", "print('replay')"],
        extra_metadata={"researchId": "research_2"},
    )
    original_job_id = run["jobId"]
    assert original_job_id and run["metadata"]["queued"] is True
    frozen = dict(run["metadata"]["fabricPayload"])
    # Simulate a crash after save_run/submit but before jobId was persisted.
    run["jobId"] = None
    svc.store.save_run(run)
    calls: list[dict] = []
    real_submit = manager.submit

    async def tracking_submit(job_type, payload, **kwargs):
        calls.append({"type": job_type, "payload": payload, **kwargs})
        return await real_submit(job_type, payload, **kwargs)

    manager.submit = tracking_submit
    try:
        report = await svc.reconcile_queued_runs()
    finally:
        manager.submit = real_submit
    assert report["replayed"] == 1 and report["failed"] == 0
    assert len(calls) == 1
    assert calls[0]["type"] == "experiment"
    assert calls[0]["payload"] == frozen
    assert calls[0]["idempotency_key"] == f"experiment-run:{run['id']}"
    replayed = svc.store.get_run(run["id"])
    assert replayed["jobId"] == original_job_id
    assert manager.get(original_job_id)["status"] == JobState.QUEUED.value
    assert [e["type"] for e in events] == ["experiment.run.queued"]  # no fabricated terminal event


@pytest.mark.asyncio
async def test_replay_refusal_and_manual_execute_false_queue_are_honest(tmp_path):
    _, svc, manager, events, exp = _setup(tmp_path)
    manual = await svc.run_experiment(exp["id"], backend="local", execute=False)
    assert manual["status"] == "QUEUED" and manual.get("jobId") is None

    replay = _active_run(svc, exp, status="QUEUED", job_id=None,
                         payload={"runId": "exprun_interrupted", "experimentId": exp["id"], "command": ["python", "-c", "print('x')"]})

    async def refuse(*_args, **_kwargs):
        raise RuntimeError("fabric disabled")

    manager.submit = refuse
    report = await svc.reconcile_queued_runs()
    assert report["checked"] == 1 and report["failed"] == 1
    current = svc.store.get_run(replay["id"])
    assert current["status"] == "FAILED" and "recovery replay refused" in current["error"]
    # Manual execute=False queue is not a Fabric run and was left untouched.
    assert svc.store.get_run(manual["id"])["status"] == "QUEUED"
    assert len([e for e in events if e["type"] == "experiment.run.failed"]) == 1
