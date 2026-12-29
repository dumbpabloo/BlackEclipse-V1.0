"""Startup reconciliation for durable Fabric-backed experiment runs.

A crash can leave an `ExperimentRun` in QUEUED/RUNNING while its Fabric job is
dead-lettered, missing, or was never submitted. Reconciliation never invents a
receipt: it either replays a never-started queued run with its exact frozen
payload/idempotency key, or marks the run with an honest terminal failure and
emits the normal terminal event so waiting research sessions wake.
"""

from __future__ import annotations

import logging
from typing import Any

from ..persistence import now_iso
from .model import ExperimentStatus

log = logging.getLogger("harness.experiments.recovery")

_TERMINAL_JOB_STATES = frozenset({"SUCCEEDED", "FAILED", "CANCELLED", "TIMED_OUT", "DEAD_LETTER"})


def _terminal(
    svc: Any, run: dict[str, Any], exp: dict[str, Any] | None, *,
    status: str, error: str,
) -> dict[str, Any]:
    now = now_iso()
    run.update({
        "status": status, "error": str(error)[:2000],
        "finishedAt": now, "updatedAt": now,
    })
    if status == "CANCELLED":
        run["cancelVerifiedAt"] = now
    saved = svc.store.save_run(run)
    if exp is not None:
        exp["status"] = ExperimentStatus.FAILED.value
        exp["updatedAt"] = now
        svc.store.save_experiment(exp)
    meta = run.get("metadata") if isinstance(run.get("metadata"), dict) else {}
    svc._event(exp or {"id": run["experimentId"], "rootId": run["rootId"]},
               "experiment.run.cancelled" if status == "CANCELLED" else "experiment.run.failed", {
                   "runId": run["id"],
                   "status": status,
                   "error": str(error)[:500],
                   "verified": bool(saved.get("cancelVerifiedAt")) if status == "CANCELLED" else None,
                   "researchId": meta.get("researchId"),
               })
    return saved


async def reconcile_queued_runs(svc: Any, *, limit: int = 200) -> dict[str, int]:
    report = {"checked": 0, "failed": 0, "cancelled": 0, "replayed": 0, "skipped": 0}
    fabric = getattr(svc.host, "fabric", None)
    for run in svc.store.list_runs(None, limit=limit):
        if run.get("status") not in ("QUEUED", "RUNNING"):
            continue
        meta = run.get("metadata") if isinstance(run.get("metadata"), dict) else {}
        job_id = str(run.get("jobId") or "")
        # Manual `execute=False` queues are intentionally waiting for an
        # operator/agent step; only Fabric-backed runs are reconciled.
        if not meta.get("queued") and not job_id:
            continue
        report["checked"] += 1
        exp = svc.store.get_experiment(run["experimentId"])
        if fabric is None or not callable(getattr(fabric, "submit", None)):
            _terminal(svc, run, exp, status="FAILED", error="Execution Fabric unavailable during recovery")
            report["failed"] += 1
            continue
        if not job_id:
            payload = meta.get("fabricPayload")
            if not isinstance(payload, dict) or payload.get("runId") != run["id"]:
                _terminal(svc, run, exp, status="FAILED", error="queued run has no frozen Fabric payload")
                report["failed"] += 1
                continue
            try:
                submitted = await fabric.submit(
                    "experiment", payload, mode="DURABLE",
                    idempotency_key=f"experiment-run:{run['id']}",
                    correlation_id=run["id"],
                    session_id=str(payload.get("sessionId") or "") or None,
                    workspace_id=run.get("workspaceId"),
                    metadata={"source": "experiments", "recovery": True,
                              "experimentId": run["experimentId"]},
                )
            except Exception as exc:  # noqa: BLE001 - replay refusal is a failed run, not a silent retry
                _terminal(svc, run, exp, status="FAILED", error=f"recovery replay refused: {exc}")
                report["failed"] += 1
                continue
            current = svc.store.get_run(run["id"]) or run
            current["jobId"] = str((submitted or {}).get("jobId") or "") or None
            current["updatedAt"] = now_iso()
            svc.store.save_run(current)
            report["replayed"] += 1
            continue
        job = fabric.get(job_id) if callable(getattr(fabric, "get", None)) else None
        if job is None:
            _terminal(svc, run, exp, status="FAILED", error=f"Fabric job {job_id} missing during recovery")
            report["failed"] += 1
            continue
        state = str(job.get("status") or "")
        if state not in _TERMINAL_JOB_STATES:
            report["skipped"] += 1
            continue
        detail = str(job.get("error") or "")
        error = f"interrupted Fabric job {state}" + (f": {detail[:1000]}" if detail else "")
        if state == "CANCELLED":
            _terminal(svc, run, exp, status="CANCELLED", error=error)
            report["cancelled"] += 1
        elif state == "TIMED_OUT":
            _terminal(svc, run, exp, status="TIMED_OUT", error=error)
            report["failed"] += 1
        else:
            _terminal(svc, run, exp, status="FAILED", error=error)
            report["failed"] += 1
    return report


__all__ = ["reconcile_queued_runs"]
