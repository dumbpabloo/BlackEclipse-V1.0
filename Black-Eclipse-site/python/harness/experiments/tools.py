"""Agent tools for experiments, verified metrics/views and gated research swarms."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from ..code import policy
from ..tools import ToolDefinition, ToolRegistry
from .compute import ComputeError
from .metrics import MetricError
from .service import ExperimentError, ExperimentService
from .swarm import SwarmError, SwarmService
from .views import ViewError


def _services(ctx: Any) -> tuple[ExperimentService, SwarmService]:
    memory = getattr(ctx, "memory_store", None)
    if memory is None:
        raise ExperimentError("EXPERIMENT_STORE_UNAVAILABLE", "no agent-memory store is bound")
    host = SimpleNamespace(
        store=memory,
        artifacts=getattr(ctx, "artifact_service", None),
        registry=getattr(ctx, "tool_registry", None),
    )
    svc = ExperimentService(host)
    return svc, SwarmService(host, store=svc.store)


def _err(exc: Exception) -> tuple[str, dict[str, Any]]:
    code = getattr(exc, "code", "ERROR")
    msg = getattr(exc, "message", str(exc))
    return (f"REFUSED: {code}: {msg}", {"status": "REFUSED", "code": code, "error": msg})


async def experiment_create(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    try:
        exp = svc.create_experiment(
            name=str(args.get("name") or ""),
            hypothesis=str(args.get("hypothesis") or ""),
            parentId=args.get("parentId"),
            branch=args.get("branch"),
            commit=args.get("commit"),
            runCommand=args.get("runCommand") if isinstance(args.get("runCommand"), list) else None,
            workspaceId=args.get("workspaceId"),
            workspaceRootId=args.get("workspaceRootId"),
            description=str(args.get("description") or ""),
            tags=args.get("tags") if isinstance(args.get("tags"), list) else None,
            metadata=args.get("metadata") if isinstance(args.get("metadata"), dict) else None,
        )
    except ExperimentError as exc:
        return _err(exc)
    return f"Experiment {exp['id']} created on branch {exp['branch']}.", {"status": "OK", "experiment": exp}


async def experiment_get(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    exp_id = str(args.get("experimentId") or "")
    exp = svc.get_experiment(exp_id)
    if exp is None:
        return f"Experiment {exp_id!r} not found.", {"status": "UNAVAILABLE"}
    runs = svc.list_runs(exp_id, limit=20)
    metrics = svc.list_metrics(exp_id, ok_only=True)
    return (
        f"Experiment {exp['name']} [{exp['status']}] branch={exp['branch']} runs={len(runs)} metrics={len(metrics)}.",
        {"status": "OK", "experiment": exp, "runs": runs, "metrics": metrics, "events": svc.store.list_events(exp_id, limit=50)},
    )


async def experiment_tree(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    tree = svc.tree(args.get("rootId"), include_archived=bool(args.get("includeArchived", False)))
    return f"Experiment tree: {tree['count']} node(s).", {"status": "OK", "tree": tree}


def _research_metadata(ctx: Any) -> dict[str, Any]:
    """Tag runs launched by a Research Mode work turn on the same DB."""
    memory = getattr(ctx, "memory_store", None)
    task_id = str(getattr(ctx, "task_id", "") or "")
    if memory is None or not task_id:
        return {}
    try:
        from ..research_mode.store import ResearchStore  # noqa: PLC0415

        turn = ResearchStore(memory).find_turn_by_task(task_id)
        if turn is None or turn.get("kind") != "work":
            return {}
        if str(turn.get("status") or "") not in ("queued", "running"):
            return {}
        return {
            "researchId": turn["researchId"], "researchTurnId": turn["id"],
            "sessionId": turn.get("sessionId"),
        }
    except Exception:  # noqa: BLE001 - provenance must never break the tool
        return {}


async def experiment_run(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    command = args.get("command")
    queued = bool(args.get("queued") or args.get("async") or args.get("asyncRun"))
    try:
        run = await svc.run_experiment(
            str(args.get("experimentId") or ""),
            command=[str(x) for x in command] if isinstance(command, list) else None,
            root=args.get("root"),
            commit=args.get("commit"),
            snapshot_files=args.get("snapshotFiles") if isinstance(args.get("snapshotFiles"), list) else None,
            backend=str(args.get("backend") or "local"),
            timeout_s=max(1, min(3600, int(args.get("timeoutSeconds") or 300))),
            force=bool(args.get("force", False)),
            execute=bool(args.get("execute", True)),
            queued=queued,
            extra_metadata=_research_metadata(ctx),
        )
    except ExperimentError as exc:
        return _err(exc)
    suffix = f" job={run.get('jobId')}" if queued else ""
    return (
        f"Experiment run {run['id']} [{run['status']}] exit={run.get('exitCode')} snapshot={run.get('snapshotId') or 'none'}{suffix}.",
        {"status": "OK", "run": run, **({"queued": True, "jobId": run.get("jobId")} if queued else {})},
    )


async def experiment_run_cancel(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    try:
        run = svc.cancel_run(str(args.get("runId") or ""), reason=str(args.get("reason") or "operator cancelled"))
    except ExperimentError as exc:
        return _err(exc)
    verified = bool(run.get("cancelVerifiedAt"))
    return (
        f"Run {run['id']} cancellation {'verified' if verified else 'requested'} (status {run['status']}).",
        {"status": "OK", "run": run, "verified": verified},
    )


async def experiment_metric_record(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    try:
        metric = svc.record_metric(
            experiment_id=str(args.get("experimentId") or ""),
            run_id=str(args.get("runId") or ""),
            name=str(args.get("name") or ""),
            value=args.get("value"),
            locator=args.get("locator"),
            unit=args.get("unit"),
            step=int(args["step"]) if args.get("step") is not None else None,
            epoch=int(args["epoch"]) if args.get("epoch") is not None else None,
            root=args.get("root"),
            direction=str(args.get("direction") or "higher"),
        )
    except ExperimentError as exc:
        return _err(exc)
    comp = metric.get("comparison") or {}
    return (
        f"Metric {metric['name']} = {metric['value']}{(' ' + metric['unit']) if metric.get('unit') else ''} "
        f"verified from {metric['locator'].get('path')}:{metric['locator'].get('line')} "
        f"({comp.get('outcome') or comp.get('status')}).",
        {"status": "OK", "metric": metric},
    )


async def experiment_metrics(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    metrics = svc.list_metrics(str(args.get("experimentId") or ""), name=args.get("name"), ok_only=bool(args.get("okOnly", True)))
    return f"{len(metrics)} verified metric(s).", {"status": "OK", "metrics": metrics}


async def experiment_view_set(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    try:
        view = svc.set_view(
            str(args.get("experimentId") or ""), name=str(args.get("name") or ""),
            kind=str(args.get("kind") or "table"),
            spec=args.get("spec") if isinstance(args.get("spec"), dict) else {},
        )
    except ExperimentError as exc:
        return _err(exc)
    return f"View {view['name']} published (v{view['version']}).", {"status": "OK", "view": view}


async def experiment_view_get(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    view = svc.get_view(str(args.get("experimentId") or ""), str(args.get("name") or ""))
    if view is None:
        return "View not found.", {"status": "UNAVAILABLE"}
    if args.get("renderMarkdown"):
        return f"View {view['name']}", {"status": "OK", "view": view}
    return f"View {view['name']} ({view['kind']}) compiled.", {"status": "OK", "view": view}


async def experiment_report(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    svc, _ = _services(ctx)
    exp_id = str(args.get("experimentId") or "")
    try:
        markdown = svc.report_markdown(exp_id)
    except ExperimentError as exc:
        return _err(exc)
    artifact = svc.register_report_artifact(exp_id) if args.get("registerArtifact", True) else None
    return markdown, {"status": "OK", "markdown": markdown, "artifact": getattr(artifact, "id", None)}


async def swarm_create(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        s = sw.create_session(
            name=str(args.get("name") or ""), objective=str(args.get("objective") or ""),
            roster=args.get("roster") if isinstance(args.get("roster"), list) else [],
            envelope=args.get("envelope") if isinstance(args.get("envelope"), dict) else {},
            rootRunId=args.get("rootRunId"),
            metadata=args.get("metadata") if isinstance(args.get("metadata"), dict) else None,
        )
    except SwarmError as exc:
        return _err(exc)
    return (
        f"Swarm session {s['id']} created in DRAFT; nothing starts until approved and started.",
        {"status": "OK", "session": s},
    )


async def swarm_approve(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        s = sw.approve_session(
            str(args.get("sessionId") or ""), approved_by=str(args.get("approvedBy") or ""),
            approve=bool(args.get("approve", True)),
        )
    except SwarmError as exc:
        return _err(exc)
    return f"Swarm {s['id']} is {s['status']}.", {"status": "OK", "session": s}


async def swarm_start(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        s = sw.start_session(str(args.get("sessionId") or ""))
    except SwarmError as exc:
        return _err(exc)
    return f"Swarm {s['id']} started inside its frozen envelope.", {"status": "OK", "session": s}


async def swarm_dispatch(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        s = sw.dispatch_member(
            str(args.get("sessionId") or ""), agent_id=str(args.get("agentId") or ""),
            objective=str(args.get("objective") or ""), task_id=args.get("taskId"),
            spend_usd=float(args.get("spendUsd") or 0.0),
        )
    except SwarmError as exc:
        return _err(exc)
    return f"Member dispatched in swarm {s['id']}.", {"status": "OK", "session": s}


async def swarm_complete(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        s = sw.complete_member(
            str(args.get("sessionId") or ""), str(args.get("dispatchId") or ""),
            status=str(args.get("status") or "COMPLETED"),
            compute_spend_usd=float(args.get("computeSpendUsd") or 0.0),
        )
    except SwarmError as exc:
        return _err(exc)
    return f"Dispatch completed in swarm {s['id']}.", {"status": "OK", "session": s}


async def swarm_director(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        s = sw.director_action(
            str(args.get("sessionId") or ""), action=str(args.get("action") or ""),
            reason=str(args.get("reason") or ""), agent_id=args.get("agentId"),
            task_id=args.get("taskId"), spend_usd=float(args.get("spendUsd") or 0.0),
        )
    except SwarmError as exc:
        return _err(exc)
    return f"Director action recorded for swarm {s['id']}.", {"status": "OK", "session": s}


async def swarm_claim(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        c = sw.add_claim(
            str(args.get("sessionId") or ""), agent_id=str(args.get("agentId") or ""),
            text=str(args.get("text") or ""),
            evidence_refs=args.get("evidenceRefs") if isinstance(args.get("evidenceRefs"), list) else [],
            run_id=args.get("runId"),
        )
    except SwarmError as exc:
        return _err(exc)
    return f"Swarm claim {c['id']} posted.", {"status": "OK", "claim": c}


async def swarm_review(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        c = sw.review_claim(
            str(args.get("sessionId") or ""), str(args.get("claimId") or ""),
            reviewer_agent_id=str(args.get("reviewerAgentId") or ""),
            decision=str(args.get("decision") or ""), note=str(args.get("note") or ""),
        )
    except SwarmError as exc:
        return _err(exc)
    return f"Claim {c['id']} reviewed as {c['status']}.", {"status": "OK", "claim": c}


async def swarm_stop(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    try:
        s = sw.stop_session(
            str(args.get("sessionId") or ""), reason=str(args.get("reason") or "operator stopped"),
            cancel=bool(args.get("cancel", False)),
        )
    except SwarmError as exc:
        return _err(exc)
    return f"Swarm {s['id']} is {s['status']}.", {"status": "OK", "session": s}


async def swarm_get(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    _, sw = _services(ctx)
    sid = str(args.get("sessionId") or "")
    s = sw.get_session(sid)
    if s is None:
        return f"Swarm session {sid!r} not found.", {"status": "UNAVAILABLE"}
    return f"Swarm {s['id']} [{s['status']}].", {"status": "OK", "session": s, "claims": sw.list_claims(sid)}


_SCHEMA_TYPES = {
    "string": {"type": "string"}, "integer": {"type": "integer"},
    "number": {"type": "number"}, "boolean": {"type": "boolean"},
    "string_array": {"type": "array", "items": {"type": "string"}},
    "object": {"type": "object"},
}


def _schema(props: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required or []}


_S = {"type": "string"}
_I = {"type": "integer"}
_N = {"type": "number"}
_B = {"type": "boolean"}
_L = {"type": "array", "items": {"type": "string"}}
_O = {"type": "object"}


def register_experiment_tools(registry: ToolRegistry) -> list[str]:
    specs = [
        ("experiment_create", "Create an experiment node (root or child) in the durable experiment tree. Hypothesis/branch/command are recorded; no command runs.", experiment_create, _schema({"name": _S, "hypothesis": _S, "parentId": _S, "branch": _S, "commit": _S, "runCommand": _L, "workspaceId": _S, "workspaceRootId": _S, "description": _S, "tags": _L, "metadata": _O}, ["name"])),
        ("experiment_get", "Read one experiment with its runs, verified metrics and recent events.", experiment_get, _schema({"experimentId": _S}, ["experimentId"])),
        ("experiment_tree", "Read the experiment tree (root + parent/child nodes).", experiment_tree, _schema({"rootId": _S, "includeArchived": _B})),
        ("experiment_run", "Run an experiment command via the local sandbox or a configured compute backend, recording the exact commit/snapshot, logs, cost quote and receipt. One in-flight run per experiment unless force=true. queued=true (alias async) launches a durable Fabric-backed run and returns immediately with a jobId; the run row is terminal only when the worker finishes.", experiment_run, _schema({"experimentId": _S, "command": _L, "root": _S, "commit": _S, "snapshotFiles": _L, "backend": _S, "timeoutSeconds": _I, "force": _B, "execute": _B, "queued": _B, "async": _B}, ["experimentId"])),
        ("experiment_run_cancel", "Request cancellation of an experiment run; verified only for not-started or backend-confirmed stops.", experiment_run_cancel, _schema({"runId": _S, "reason": _S}, ["runId"])),
        ("experiment_metric_record", "Record a metric ONLY when the cited log line contains the value; compare against the parent experiment metric and flag regressions. Missing/mismatched proof is refused.", experiment_metric_record, _schema({"experimentId": _S, "runId": _S, "name": _S, "value": _N, "locator": _O, "unit": _S, "step": _I, "epoch": _I, "root": _S, "direction": _S}, ["experimentId", "runId", "name", "locator"])),
        ("experiment_metrics", "List verified metrics recorded for an experiment.", experiment_metrics, _schema({"experimentId": _S, "name": _S, "okOnly": _B}, ["experimentId"])),
        ("experiment_view_set", "Publish a bounded, data-only experiment view (table/stats/signal/diff) over verified metrics.", experiment_view_set, _schema({"experimentId": _S, "name": _S, "kind": _S, "spec": _O}, ["experimentId", "name", "kind"])),
        ("experiment_view_get", "Compile/read a published experiment view from current verified metrics.", experiment_view_get, _schema({"experimentId": _S, "name": _S, "renderMarkdown": _B}, ["experimentId", "name"])),
        ("experiment_report", "Render the deterministic experiment report (runs, verified metrics, comparisons, costs) and optionally register it as an artifact.", experiment_report, _schema({"experimentId": _S, "registerArtifact": _B}, ["experimentId"])),
        ("swarm_create", "Create a gated research swarm session (roster + frozen concurrency/spend/time envelope). It stays DRAFT and runs nothing until approved and started.", swarm_create, _schema({"name": _S, "objective": _S, "roster": _L, "envelope": _O, "rootRunId": _S, "metadata": _O}, ["name", "objective", "roster"])),
        ("swarm_approve", "Approve or revoke approval for a swarm session (operator checkpoint before anything runs).", swarm_approve, _schema({"sessionId": _S, "approvedBy": _S, "approve": _B}, ["sessionId", "approvedBy"])),
        ("swarm_start", "Activate an approved swarm session inside its frozen envelope.", swarm_start, _schema({"sessionId": _S}, ["sessionId"])),
        ("swarm_dispatch", "Dispatch an approved roster member if the concurrency/time/spend envelope allows it.", swarm_dispatch, _schema({"sessionId": _S, "agentId": _S, "objective": _S, "taskId": _S, "spendUsd": _N}, ["sessionId", "agentId", "objective"])),
        ("swarm_complete", "Complete/cancel a dispatched swarm member and account compute spend.", swarm_complete, _schema({"sessionId": _S, "dispatchId": _S, "status": _S, "computeSpendUsd": _N}, ["sessionId", "dispatchId"])),
        ("swarm_director", "Record an envelope-constrained Director action: steer | cancel | ask | triage_question | assign_reviewer.", swarm_director, _schema({"sessionId": _S, "action": _S, "reason": _S, "agentId": _S, "taskId": _S, "spendUsd": _N}, ["sessionId", "action"])),
        ("swarm_claim", "Post a claim/result to the swarm board for cross-review.", swarm_claim, _schema({"sessionId": _S, "agentId": _S, "text": _S, "evidenceRefs": _L, "runId": _S}, ["sessionId", "agentId", "text"])),
        ("swarm_review", "Review another member's claim (no self-review) as SUPPORTED/REFUTED/NEEDS_EVIDENCE.", swarm_review, _schema({"sessionId": _S, "claimId": _S, "reviewerAgentId": _S, "decision": _S, "note": _S}, ["sessionId", "claimId", "reviewerAgentId", "decision"])),
        ("swarm_stop", "Stop or cancel a swarm session; stopped sessions accept no further dispatches.", swarm_stop, _schema({"sessionId": _S, "reason": _S, "cancel": _B}, ["sessionId"])),
        ("swarm_get", "Read a swarm session with its claims.", swarm_get, _schema({"sessionId": _S}, ["sessionId"])),
    ]
    added: list[str] = []
    for name, description, handler, schema in specs:
        if registry.get(name) is not None:
            continue
        mutation = name in policy.EXPERIMENT_WRITE_TOOLS
        registry.register(ToolDefinition(
            name=name, description=description, input_schema=schema, handler=handler,
            timeout_ms=360_000 if name == "experiment_run" else 30_000,
            permission="write" if mutation else "read",
            risk=("high" if name in ("experiment_run", "swarm_approve") else "medium") if mutation else "low",
            effect="write" if mutation else None,
        ))
        added.append(name)
    return added


__all__ = ["register_experiment_tools"]
