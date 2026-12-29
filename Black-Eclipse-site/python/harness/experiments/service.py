"""Experiment service: tree, lineage, verified runs/metrics/views and reports."""

from __future__ import annotations

import asyncio
import re
import uuid
from dataclasses import asdict, fields
from pathlib import Path
from typing import Any, Optional

from ..persistence import now_iso
from .compute import ComputeError, ComputeQuote, ComputeReceipt, SnapshotRef, get_backend
from .metrics import MetricError, compare_metric_values, verify_metric_line
from .model import ExperimentStatus, RunStatus
from .store import ExperimentStore
from .views import ViewError, compile_view, validate_view_spec


class ExperimentError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _slug(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (text or "exp").lower()).strip("-")
    return slug[:40] or "exp"


class ExperimentService:
    def __init__(self, host: Any, *, store: Optional[ExperimentStore] = None, backend: Any = None) -> None:
        self.host = host
        self.store = store or ExperimentStore(getattr(host, "store", host))
        self._backend_override = backend
        self._running: dict[str, Any] = {}

    def _event(self, exp: dict[str, Any], event_type: str, data: dict[str, Any]) -> None:
        try:
            self.store.append_event({
                "id": _id("expevt"), "experimentId": exp["id"],
                "rootId": exp["rootId"], "eventType": event_type,
                "data": data, "createdAt": now_iso(),
            })
        except Exception:  # noqa: BLE001 - telemetry never breaks a run
            pass
        bus = getattr(self.host, "bus", None)
        if bus is not None:
            try:
                bus.publish({
                    "type": event_type, "at": now_iso(),
                    "data": {"experimentId": exp["id"], "rootId": exp["rootId"], **(data or {})},
                })
            except Exception:  # noqa: BLE001 - live notification never breaks a run
                pass

    def create_experiment(
        self,
        *,
        name: str,
        hypothesis: str = "",
        parentId: Optional[str] = None,
        branch: Optional[str] = None,
        commit: Optional[str] = None,
        runCommand: Optional[list[str]] = None,
        workspaceId: Optional[str] = None,
        workspaceRootId: Optional[str] = None,
        description: str = "",
        tags: Optional[list[str]] = None,
        metadata: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        clean_name = " ".join(str(name or "").split())[:200]
        if not clean_name:
            raise ExperimentError("EXPERIMENT_NAME_REQUIRED", "experiment name is required")
        parent = self.store.get_experiment(parentId) if parentId else None
        if parentId and parent is None:
            raise ExperimentError("EXPERIMENT_PARENT_NOT_FOUND", f"parent {parentId!r} does not exist")
        root_id = parent["rootId"] if parent else _id("exp")
        exp_id = _id("exp") if parent else root_id
        existing_branches = {e["branch"] for e in self.store.list_experiments(root_id, include_archived=True)}
        branch_text = str(branch or "").strip()[:120] or f"orx/{_slug(clean_name)}"
        if branch_text in existing_branches:
            branch_text = f"{branch_text}-{exp_id[-4:]}"
        now = now_iso()
        exp = {
            "id": exp_id, "rootId": root_id, "parentId": parent["id"] if parent else None,
            "name": clean_name, "hypothesis": str(hypothesis or "")[:4000],
            "branch": branch_text, "commit": commit or (parent.get("commit") if parent else None),
            "baseCommit": parent.get("commit") if parent else None,
            "status": ExperimentStatus.PLANNED.value, "archived": False,
            "workspaceId": workspaceId or (parent.get("workspaceId") if parent else None),
            "workspaceRootId": workspaceRootId or (parent.get("workspaceRootId") if parent else None),
            "taskId": None, "runCommand": [str(x) for x in (runCommand or [])][:32],
            "description": str(description or "")[:2000],
            "tags": [str(t)[:40] for t in (tags or [])][:12],
            "metadata": metadata if isinstance(metadata, dict) else {},
            "createdAt": now, "updatedAt": now,
        }
        saved = self.store.save_experiment(exp)
        self._event(saved, "experiment.created", {"name": clean_name, "parentId": saved["parentId"]})
        return saved

    def get_experiment(self, experiment_id: str) -> Optional[dict[str, Any]]:
        return self.store.get_experiment(experiment_id)

    def tree(self, root_id: Optional[str] = None, *, include_archived: bool = False) -> dict[str, Any]:
        items = self.store.list_experiments(root_id, include_archived=include_archived)
        by_parent: dict[Optional[str], list[dict[str, Any]]] = {}
        for item in items:
            by_parent.setdefault(item.get("parentId"), []).append(item)
        roots = [i for i in items if i.get("parentId") is None] if not root_id else [
            i for i in items if i.get("id") == root_id or i.get("rootId") == root_id and i.get("parentId") is None
        ]

        def node(exp: dict[str, Any]) -> dict[str, Any]:
            return {**exp, "children": [node(c) for c in by_parent.get(exp["id"], [])]}

        return {"rootId": root_id, "tree": [node(r) for r in roots], "count": len(items)}

    def archive_experiment(self, experiment_id: str, *, archived: bool = True) -> dict[str, Any]:
        exp = self.store.get_experiment(experiment_id)
        if exp is None:
            raise ExperimentError("EXPERIMENT_NOT_FOUND", f"no experiment {experiment_id!r}")
        exp["archived"] = bool(archived)
        exp["status"] = ExperimentStatus.ARCHIVED.value if archived else ExperimentStatus.PLANNED.value
        exp["updatedAt"] = now_iso()
        saved = self.store.save_experiment(exp)
        self._event(saved, "experiment.archived" if archived else "experiment.unarchived", {})
        return saved

    def _active_run(self, experiment_id: str) -> Optional[dict[str, Any]]:
        for run in self.store.list_runs(experiment_id=experiment_id, limit=50):
            if run.get("status") in ("QUEUED", "RUNNING"):
                return run
        return None

    async def run_experiment(
        self,
        experiment_id: str,
        *,
        command: Optional[list[str]] = None,
        root: Optional[str] = None,
        commit: Optional[str] = None,
        snapshot_files: Optional[list[str]] = None,
        backend: Optional[str] = None,
        timeout_s: int = 300,
        force: bool = False,
        execute: bool = True,
        queued: bool = False,
        extra_metadata: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        exp = self.store.get_experiment(experiment_id)
        if exp is None:
            raise ExperimentError("EXPERIMENT_NOT_FOUND", f"no experiment {experiment_id!r}")
        if exp.get("archived"):
            raise ExperimentError("EXPERIMENT_ARCHIVED", "an archived experiment cannot run")
        if not force:
            active = self._active_run(experiment_id)
            if active is not None:
                raise ExperimentError("EXPERIMENT_RUN_IN_PROGRESS", f"run {active['id']} is still {active['status']}")
        argv = [str(x) for x in (command if command is not None else exp.get("runCommand") or [])][:32]
        if execute and not argv:
            raise ExperimentError("EXPERIMENT_COMMAND_REQUIRED", "no run command supplied")
        backend_name = str(backend or "local")
        fabric = getattr(self.host, "fabric", None) if queued else None
        if queued and (fabric is None or not callable(getattr(fabric, "submit", None))):
            raise ExperimentError(
                "EXPERIMENT_FABRIC_UNAVAILABLE",
                "durable queued experiment runs need the Execution Fabric",
            )
        try:
            compute = self._backend_override or get_backend(backend_name)
        except ComputeError as exc:
            raise ExperimentError(exc.code, exc.message) from exc
        try:
            quote: ComputeQuote = compute.quote(command=argv, timeout_s=timeout_s)
        except Exception:  # noqa: BLE001
            quote = ComputeQuote(backend=backend_name)
        meta = exp.get("metadata") if isinstance(exp.get("metadata"), dict) else {}
        root_dir = root or meta.get("root")
        snapshot: Optional[SnapshotRef] = None
        if root_dir and (snapshot_files or commit):
            try:
                snapshot = compute.stage_snapshot(root_dir, commit=commit or exp.get("commit"), files=snapshot_files)
            except ComputeError as exc:
                raise ExperimentError(exc.code, exc.message) from exc
        now = now_iso()
        run_id = _id("exprun")
        snapshot_dict = asdict(snapshot) if snapshot is not None else None
        payload: dict[str, Any] = {
            "runId": run_id, "experimentId": experiment_id, "backend": backend_name,
            "command": argv, "cwd": str(root_dir or "."), "timeoutS": timeout_s,
            "snapshot": snapshot_dict,
        }
        if isinstance(extra_metadata, dict):
            for key in ("researchId", "researchTurnId", "sessionId"):
                if extra_metadata.get(key):
                    payload[key] = extra_metadata[key]
        cost = {
            "modelSpendUsd": None,
            "computeSpendUsd": 0.0 if quote.pricingSource == "local_free" else quote.estimatedUsd,
            "computeQuoteUsd": quote.estimatedUsd,
            "pricingSource": quote.pricingSource,
            "currency": quote.currency,
        }
        run = {
            "id": run_id, "experimentId": experiment_id, "rootId": exp["rootId"],
            "backend": backend_name, "status": RunStatus.QUEUED.value,
            "command": argv, "cwd": root_dir, "commit": commit or exp.get("commit"),
            "snapshotId": snapshot.snapshotId if snapshot else None,
            "snapshotSha256": snapshot.sha256 if snapshot else None,
            "workspaceId": exp.get("workspaceId"), "taskId": exp.get("taskId"),
            "parentRunId": (self.store.list_runs(experiment_id=exp.get("parentId"), limit=1)[0]["id"]
                            if exp.get("parentId") and self.store.list_runs(experiment_id=exp.get("parentId"), limit=1) else None),
            "cost": cost,
            "metadata": {
                **(extra_metadata if isinstance(extra_metadata, dict) else {}),
                "quote": quote.to_dict(), "timeoutS": timeout_s,
                **({"queued": True, "fabricPayload": payload} if queued else {}),
            },
            "createdAt": now, "updatedAt": now,
        }
        self.store.save_run(run)
        if queued:
            try:
                submitted = await fabric.submit(
                    "experiment", payload, mode="DURABLE",
                    idempotency_key=f"experiment-run:{run_id}",
                    correlation_id=run_id,
                    session_id=str((extra_metadata or {}).get("sessionId") or "") or None,
                    workspace_id=exp.get("workspaceId"),
                    metadata={"source": "experiments", "experimentId": experiment_id},
                )
            except Exception as exc:  # noqa: BLE001 - failed submission is recorded truthfully
                run.update({
                    "status": RunStatus.FAILED.value, "error": f"queue submit failed: {exc}"[:2000],
                    "finishedAt": now_iso(), "updatedAt": now_iso(),
                })
                failed = self.store.save_run(run)
                exp["status"] = ExperimentStatus.FAILED.value
                exp["updatedAt"] = now_iso()
                self.store.save_experiment(exp)
                self._event(exp, "experiment.run.failed", {"runId": run_id, "error": run["error"]})
                raise ExperimentError("EXPERIMENT_QUEUE_FAILED", f"could not queue run {run_id}: {exc}") from exc
            current = self.store.get_run(run_id) or run
            current["jobId"] = str((submitted or {}).get("jobId") or "") or None
            current["updatedAt"] = now_iso()
            saved = self.store.save_run(current)
            self._event(exp, "experiment.run.queued", {
                "runId": run_id, "backend": backend_name, "jobId": current.get("jobId"),
                "queued": True, "researchId": (extra_metadata or {}).get("researchId"),
            })
            return saved
        self._event(exp, "experiment.run.queued", {"runId": run_id, "backend": backend_name})
        if not execute:
            return self.store.get_run(run_id) or run
        run["status"] = RunStatus.RUNNING.value
        run["startedAt"] = now_iso()
        run["updatedAt"] = run["startedAt"]
        self.store.save_run(run)
        exp["status"] = ExperimentStatus.RUNNING.value
        exp["updatedAt"] = now_iso()
        self.store.save_experiment(exp)
        self._running[run_id] = compute
        try:
            receipt: ComputeReceipt = await compute.execute(
                run_id=run_id, experiment_id=experiment_id, command=argv,
                cwd=str(root_dir or "."), timeout_s=timeout_s, snapshot=snapshot,
            )
        finally:
            self._running.pop(run_id, None)
        return self._finish_run(run, exp, receipt)

    def _finish_run(self, run: dict[str, Any], exp: dict[str, Any], receipt: ComputeReceipt) -> dict[str, Any]:
        cost = dict(run.get("cost") or {})
        pricing = str(cost.get("pricingSource") or "unavailable")
        run.update({
            "status": receipt.status.upper() if receipt.status in ("succeeded", "failed", "cancelled", "timed_out") else "FAILED",
            "stdout": receipt.stdout[:100_000], "stderr": receipt.stderr[:100_000],
            "exitCode": receipt.exitCode, "timedOut": bool(receipt.timedOut),
            "error": None if receipt.status == "succeeded" else (
                (receipt.detail or {}).get("error") or f"exit code {receipt.exitCode}"
            ),
            "logPath": self._write_log(run.get("cwd"), run["id"], receipt.stdout, receipt.stderr),
            "finishedAt": now_iso(), "updatedAt": now_iso(),
            "cost": {**cost, "computeSpendUsd": 0.0 if pricing == "local_free" else cost.get("computeQuoteUsd")},
        })
        if run["status"] == "TIMED_OUT":
            run["timedOut"] = True
        saved = self.store.save_run(run)
        exp["status"] = ExperimentStatus.COMPLETED.value if saved["status"] == "SUCCEEDED" else ExperimentStatus.FAILED.value
        exp["updatedAt"] = now_iso()
        self.store.save_experiment(exp)
        event = "experiment.run.finished" if saved["status"] != "CANCELLED" else "experiment.run.cancelled"
        self._event(exp, event, {
            "runId": run["id"], "status": saved["status"], "exitCode": saved.get("exitCode"),
            "verified": bool(saved.get("cancelVerifiedAt")) if saved["status"] == "CANCELLED" else None,
        })
        return saved

    async def execute_queued_run(self, run_id: str, payload: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        """Run a Fabric-claimed queued ExperimentRun through the same compute path."""
        payload = dict(payload or {})
        run = self.store.get_run(run_id)
        if run is None:
            raise ExperimentError("RUN_NOT_FOUND", f"no run {run_id!r}")
        if run.get("status") != "QUEUED":
            return run
        if run.get("cancelRequestedAt"):
            now = now_iso()
            run.update({"status": "CANCELLED", "cancelVerifiedAt": now, "finishedAt": now, "updatedAt": now})
            saved = self.store.save_run(run)
            exp = self.store.get_experiment(run["experimentId"])
            if exp:
                self._event(exp, "experiment.run.cancelled", {
                    "runId": run_id, "verified": True, "reason": run.get("cancelReason") or "cancelled before start",
                })
            return saved
        exp = self.store.get_experiment(run["experimentId"])
        if exp is None:
            raise ExperimentError("EXPERIMENT_NOT_FOUND", f"no experiment {run['experimentId']!r}")
        backend_name = str(run.get("backend") or "local")
        try:
            compute = self._backend_override or get_backend(backend_name)
        except ComputeError as exc:
            raise ExperimentError(exc.code, exc.message) from exc
        snap_data = payload.get("snapshot")
        snapshot = None
        if isinstance(snap_data, dict):
            allowed = {f.name for f in fields(SnapshotRef)}
            snapshot = SnapshotRef(**{k: v for k, v in snap_data.items() if k in allowed})
        started = now_iso()
        run.update({"status": "RUNNING", "startedAt": started, "updatedAt": started})
        self.store.save_run(run)
        exp["status"] = ExperimentStatus.RUNNING.value
        exp["updatedAt"] = started
        self.store.save_experiment(exp)
        self._running[run_id] = compute
        try:
            receipt = await compute.execute(
                run_id=run_id, experiment_id=run["experimentId"],
                command=[str(a) for a in run.get("command") or []],
                cwd=str(run.get("cwd") or "."),
                timeout_s=max(1, int(payload.get("timeoutS") or 300)), snapshot=snapshot,
            )
        except asyncio.CancelledError:
            now = now_iso()
            run.update({
                "status": "CANCELLED", "cancelVerifiedAt": now, "finishedAt": now,
                "updatedAt": now, "error": "run cancelled while executing",
            })
            saved = self.store.save_run(run)
            exp["status"] = ExperimentStatus.FAILED.value
            exp["updatedAt"] = now
            self.store.save_experiment(exp)
            self._event(exp, "experiment.run.cancelled", {"runId": run_id, "verified": True, "reason": "worker cancelled"})
            raise
        except Exception as exc:  # noqa: BLE001 - compute failure is an honest failed receipt
            receipt = ComputeReceipt(
                status="failed", backend=backend_name,
                detail={"error": f"{type(exc).__name__}: {exc}"[:2000]},
            )
        finally:
            self._running.pop(run_id, None)
        return self._finish_run(run, exp, receipt)

    async def reconcile_queued_runs(self, limit: int = 200) -> dict[str, int]:
        """Startup reconciliation for queued Fabric experiment runs."""
        from .recovery import reconcile_queued_runs  # noqa: PLC0415

        return await reconcile_queued_runs(self, limit=limit)

    def _request_fabric_cancel(self, job_id: Optional[str]) -> None:
        if not job_id:
            return
        manager = getattr(self.host, "fabric", None)
        if manager is None or not callable(getattr(manager, "cancel", None)):
            return
        try:
            loop = asyncio.get_running_loop()
            loop.create_task(manager.cancel(str(job_id)))
        except RuntimeError:
            pass

    def _write_log(self, root: Optional[str], run_id: str, stdout: str, stderr: str) -> Optional[str]:
        if not root:
            return None
        try:
            base = Path(root).resolve() / ".black-eclipse" / "experiment-logs"
            base.mkdir(parents=True, exist_ok=True)
            path = base / f"{run_id}.log"
            path.write_text((stdout or "") + (("\n[stderr]\n" + stderr) if stderr else ""), encoding="utf-8")
            return str(path)
        except Exception:  # noqa: BLE001 - log persistence is best-effort, never breaks the run
            return None

    def list_runs(self, experiment_id: Optional[str] = None, *, root_id: Optional[str] = None, limit: int = 100) -> list[dict[str, Any]]:
        return self.store.list_runs(experiment_id=experiment_id, root_id=root_id, limit=limit)

    def cancel_run(self, run_id: str, *, reason: str = "operator cancelled") -> dict[str, Any]:
        run = self.store.get_run(run_id)
        if run is None:
            raise ExperimentError("RUN_NOT_FOUND", f"no run {run_id!r}")
        if run["status"] in ("SUCCEEDED", "FAILED", "CANCELLED", "TIMED_OUT"):
            return run
        now = now_iso()
        run["cancelRequestedAt"] = now
        run["cancelReason"] = str(reason)[:400]
        if run["status"] == "QUEUED":
            self._request_fabric_cancel(run.get("jobId"))
            run["status"] = "CANCELLED"
            run["cancelVerifiedAt"] = now
            run["finishedAt"] = now
            run["updatedAt"] = now
            saved = self.store.save_run(run)
            exp = self.store.get_experiment(run["experimentId"])
            if exp:
                self._event(exp, "experiment.run.cancelled", {"runId": run_id, "verified": True, "reason": run["cancelReason"]})
            return saved
        self._request_fabric_cancel(run.get("jobId"))
        compute = self._running.get(run_id)
        outcome = compute.cancel(run_id) if compute is not None else {"verified": False}
        if outcome.get("verified"):
            run["status"] = "CANCELLED"
            run["cancelVerifiedAt"] = now
            run["finishedAt"] = now
        run["updatedAt"] = now
        return self.store.save_run(run)

    def record_metric(
        self,
        *,
        experiment_id: str,
        run_id: str,
        name: str,
        value: Optional[float],
        locator: Any,
        unit: Optional[str] = None,
        step: Optional[int] = None,
        epoch: Optional[int] = None,
        root: Optional[str] = None,
        direction: str = "higher",
    ) -> dict[str, Any]:
        exp = self.store.get_experiment(experiment_id)
        if exp is None:
            raise ExperimentError("EXPERIMENT_NOT_FOUND", f"no experiment {experiment_id!r}")
        run = self.store.get_run(run_id)
        if run is None or run.get("experimentId") != experiment_id:
            raise ExperimentError("RUN_NOT_FOUND", f"no run {run_id!r} for {experiment_id!r}")
        try:
            verified = verify_metric_line(locator=locator, name=name, value=value, root=root)
        except MetricError as exc:
            raise ExperimentError(exc.code, exc.message) from exc
        # Parent comparison: nearest ancestor with a verified OK metric of this name.
        parent_metric = None
        ancestor_id = exp.get("parentId")
        seen: set[str] = set()
        while ancestor_id and ancestor_id not in seen and parent_metric is None:
            seen.add(ancestor_id)
            metrics = self.store.list_metrics(ancestor_id, name=name, ok_only=True, limit=1)
            if metrics:
                parent_metric = metrics[0]
                break
            anc = self.store.get_experiment(ancestor_id)
            ancestor_id = anc.get("parentId") if anc else None
        if parent_metric is None and exp.get("parentId"):
            # Fallback: any verified metric on the root line of experiments.
            root_metrics = [
                m for e in self.store.list_experiments(exp["rootId"], include_archived=True)
                if e["id"] != experiment_id for m in self.store.list_metrics(e["id"], name=name, ok_only=True, limit=1)
            ]
            parent_metric = root_metrics[0] if root_metrics else None
        comparison = compare_metric_values(
            {"value": verified["value"], "unit": unit}, parent_metric, direction=direction,
        )
        now = now_iso()
        metric = {
            "id": _id("expmet"), "experimentId": experiment_id, "runId": run_id,
            "rootId": exp["rootId"], "name": str(name).strip()[:80], "value": verified["value"],
            "unit": unit, "step": step, "epoch": epoch, "status": "OK",
            "locator": verified["locator"], "rawLine": verified["rawLine"],
            "sourceHash": verified["sourceHash"], "parentMetricId": parent_metric["id"] if parent_metric else None,
            "comparison": comparison, "provenance": {"verified": True, "source": "run_log"},
            "createdAt": now,
        }
        saved = self.store.save_metric(metric)
        self._event(exp, "experiment.metric.recorded", {
            "metricId": saved["id"], "name": saved["name"], "value": saved["value"],
            "outcome": comparison.get("outcome"),
        })
        return saved

    def list_metrics(self, experiment_id: str, *, name: Optional[str] = None, ok_only: bool = False) -> list[dict[str, Any]]:
        return self.store.list_metrics(experiment_id, name=name, ok_only=ok_only)

    def set_view(self, experiment_id: str, *, name: str, kind: str = "table", spec: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        exp = self.store.get_experiment(experiment_id)
        if exp is None:
            raise ExperimentError("EXPERIMENT_NOT_FOUND", f"no experiment {experiment_id!r}")
        clean_name = " ".join(str(name or "").split())[:80]
        if not clean_name:
            raise ExperimentError("VIEW_NAME_REQUIRED", "view name is required")
        try:
            clean_spec = validate_view_spec(kind, spec or {})
        except ViewError as exc:
            raise ExperimentError(exc.code, exc.message) from exc
        view = self.store.save_view({
            "id": _id("expview"), "experimentId": experiment_id, "rootId": exp["rootId"],
            "name": clean_name, "kind": kind, "spec": clean_spec,
        })
        self._event(exp, "experiment.view.published", {"viewId": view["id"], "name": clean_name, "kind": kind})
        return view

    def get_view(self, experiment_id: str, name: str) -> Optional[dict[str, Any]]:
        view = self.store.get_view_by_name(experiment_id, name)
        if view is None:
            return None
        metrics = self.store.list_metrics(experiment_id, ok_only=True, limit=1000)
        return {**view, "compiled": compile_view(view, metrics)}

    def view_by_id(self, view_id: str) -> Optional[dict[str, Any]]:
        view = self.store.get_view(view_id)
        if view is None:
            return None
        metrics = self.store.list_metrics(view["experimentId"], ok_only=True, limit=1000)
        return {**view, "compiled": compile_view(view, metrics)}

    def report_markdown(self, experiment_id: str) -> str:
        exp = self.store.get_experiment(experiment_id)
        if exp is None:
            raise ExperimentError("EXPERIMENT_NOT_FOUND", f"no experiment {experiment_id!r}")
        runs = self.store.list_runs(experiment_id=experiment_id, limit=20)
        metrics = self.store.list_metrics(experiment_id, ok_only=True, limit=50)
        lines = [
            f"# Experiment — {exp['name']}", "",
            f"- id: `{exp['id']}`", f"- branch: `{exp['branch']}`",
            f"- status: `{exp['status']}`", f"- commit: `{exp.get('commit') or 'unavailable'}`",
            f"- parent: `{exp.get('parentId') or 'none (root)'}`", "",
            "## Hypothesis", exp.get("hypothesis") or "_not stated_", "",
            "## Runs",
        ]
        if not runs:
            lines.append("_No runs recorded._")
        for run in runs:
            lines.append(
                f"- `{run['id']}` [{run['status']}] backend={run.get('backend')} "
                f"exit={run.get('exitCode')} snapshot={run.get('snapshotId') or 'none'}"
            )
        lines += ["", "## Verified metrics"]
        if not metrics:
            lines.append("_No log-verified metrics recorded._")
        for m in metrics:
            comp = m.get("comparison") or {}
            suffix = ""
            if comp.get("status") == "OK":
                suffix = f" ({comp.get('outcome')}, delta {comp.get('deltaPct')}% vs parent)"
            lines.append(f"- **{m['name']}** = {m['value']}{(' ' + m['unit']) if m.get('unit') else ''}{suffix} — `{m.get('locator')}`")
        lines += ["", "## Cost"]
        for run in runs:
            c = run.get("cost") or {}
            lines.append(
                f"- `{run['id']}`: compute={c.get('computeSpendUsd')} quote={c.get('computeQuoteUsd')} "
                f"pricing={c.get('pricingSource')} model={c.get('modelSpendUsd')}"
            )
        return "\n".join(lines).strip() + "\n"

    def register_report_artifact(self, experiment_id: str, *, owner_id: str = "local") -> Optional[Any]:
        artifacts = getattr(self.host, "artifacts", None)
        if artifacts is None:
            return None
        exp = self.store.get_experiment(experiment_id)
        if exp is None:
            raise ExperimentError("EXPERIMENT_NOT_FOUND", f"no experiment {experiment_id!r}")
        markdown = self.report_markdown(experiment_id)
        try:
            return artifacts.register_bytes(
                markdown.encode("utf-8"), name=f"experiment-{_slug(exp['name'])}.md",
                owner_id=owner_id, description=f"Experiment report for {exp['name']}",
                source_tool="experiments", tags=["experiment", "research"],
                idempotency_key=f"experiment-report:{experiment_id}:{exp.get('updatedAt')}",
                metadata={"experimentId": experiment_id, "rootId": exp["rootId"], "branch": exp["branch"]},
            )
        except Exception:  # noqa: BLE001 - catalog registration is best-effort
            return None


__all__ = ["ExperimentError", "ExperimentService"]
