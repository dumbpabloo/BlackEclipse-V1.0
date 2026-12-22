"""Effect authorizer for experiment and swarm mutations.

Every `experiment_*` / `swarm_*` mutation is registered non-read, so the ONE
registry routes it through the run's effect-authorizer chain. Without a branch
here they would fall through to the MCP authorizer and be refused as
advertised-but-dead; returning True unconditionally would bypass operator
consent. This layer admits them ONLY with a single-use, digest-bound approval
(kind `experiment_action`) bound to the exact tool + arguments. Reads never
reach an authorizer (the registry skips `permission="read"`).

Why the handler is not enough: `experiment_run` executes a command through
`code.sandbox` and swarm start/dispatch changes durable governance state. The
service keeps its own invariants, but the effect gate is the operator's consent
checkpoint for the call itself.
"""

from __future__ import annotations

from typing import Any, Optional

from ..code import policy
from ..mcp.approvals import _await_then_reclaim, _mark_authorized, _pause_requested, args_digest

EXPERIMENT_APPROVAL_KIND = "experiment_action"


def owns(tool_name: str) -> bool:
    return tool_name in policy.EXPERIMENT_WRITE_TOOLS


def _summary(tool_name: str, args: dict[str, Any]) -> str:
    label = tool_name.replace("_", " ")
    target = (
        args.get("experimentId") or args.get("sessionId") or args.get("runId")
        or args.get("claimId") or args.get("name") or ""
    )
    if tool_name == "experiment_run":
        cmd = args.get("command") or []
        shape = " ".join(str(x) for x in cmd[:3]) if isinstance(cmd, list) else ""
        return f"Run experiment {target or '(new)'} with command `{shape}`." if shape else f"Run experiment {target or '(new)'}."
    if tool_name == "swarm_dispatch":
        return f"Dispatch member {args.get('agentId') or '?'} in swarm {target}."
    if tool_name == "swarm_approve":
        verb = "Approve" if args.get("approve", True) else "Revoke approval for"
        return f"{verb} swarm {target} (approvedBy={args.get('approvedBy') or '?'})."
    if target:
        return f"Experiment/swarm change: {label} ({target})."
    return f"Experiment/swarm change: {label}."



def _research_grant_allows(
    approvals: Any, ctx: Any, tool_name: str, workspace_id: str,
) -> Optional[dict[str, Any]]:
    """Return the active ResearchGrant for this caller/tool/workspace, if any.

    The grant is created only by an operator-approved Research Mode start and is
    revoked on stop/feature-off; every use is counted in the SAME agent-memory.db.
    Reviewer runs are `plan_only` and do not carry experiment write tools, so they
    can never satisfy this path.
    """
    if approvals is None or ctx is None:
        return None
    memory = getattr(approvals, "_store", None)
    if memory is None:
        return None
    session_id = str(getattr(ctx, "session_id", "") or "")
    # Only a task-scheduled research WORK turn may spend the session grant:
    # ordinary chat runs, reviewer turns and any other chat in the same store
    # remain on the normal single-use approval path.
    task_id = str(getattr(ctx, "task_id", "") or "")
    if not session_id or not task_id:
        return None
    try:
        from ..persistence import now_iso  # noqa: PLC0415
        from ..research_mode.store import ResearchStore  # noqa: PLC0415

        grants = ResearchStore(memory)
        turn = grants.find_turn_by_task(task_id)
        if (
            turn is None
            or str(turn.get("kind") or "") != "work"
            or str(turn.get("status") or "") not in ("queued", "running")
        ):
            return None
        grant = grants.find_active_grant(
            session_id, tool=tool_name, workspace_id=workspace_id or None,
        )
        if grant is None:
            return None
        if str(turn.get("researchId") or "") != str(grant.get("researchId") or ""):
            return None
        ctx_ws = str(getattr(getattr(ctx, "workspace", None), "id", "") or "")
        if grant.get("workspaceId") and ctx_ws and ctx_ws != grant.get("workspaceId"):
            return None
        expires = str(grant.get("expiresAt") or "")
        if expires and str(now_iso()) > expires:
            return None
        research_id = str(grant.get("researchId") or "")
        research = grants.get_session(research_id)
        if research is None or research.get("status") != "active":
            return None
        limits = grant.get("limits") if isinstance(grant.get("limits"), dict) else {}
        max_runs = int(limits.get("maxExperimentRuns") or 0)
        if tool_name == "experiment_run" and max_runs > 0:
            if grants.count_research_runs(research_id) >= max_runs:
                return None
        grants.record_grant_use(grant["id"])
        return grant
    except Exception:  # noqa: BLE001 - a broken grant store must never authorize
        return None

def make_experiment_authorizer(
    approvals: Optional[Any], run_id: str, workspace_id: str = "",
    emitter: Any = None, inner: Any = None,
):
    """Compose the experiment/swarm admission + approval layer over `inner`."""

    async def authorize(tool: Any, args: dict[str, Any], ctx: Any = None) -> bool:
        name = str(getattr(tool, "name", ""))
        if not owns(name):
            if inner is not None:
                return bool(await inner(tool, args, ctx))
            return False
        if approvals is None:
            return False
        args = args or {}
        digest = args_digest({"tool": name, "args": args})
        request_key = f"experiments:{name}"
        ws_id = str(workspace_id or getattr(getattr(ctx, "workspace", None), "id", "") or "")

        # A bounded operator-approved Research Grant admits experiment mutations
        # inside that research session/workspace (audited at each use).
        grant = _research_grant_allows(approvals, ctx, name, ws_id)
        if grant is not None:
            _mark_authorized(ctx, digest)
            if emitter is not None:
                await emitter.emit("experiment.grant.used", {
                    "tool": name, "grantId": grant.get("id"),
                    "researchId": grant.get("researchId"), "sessionId": grant.get("sessionId"),
                })
            return True

        # Already authorized at an earlier seam for THIS exact call.
        if ctx is not None and getattr(ctx, "effect_authorized_digest", None) == digest:
            return True

        # A single-use approval already granted for this exact digest.
        claimed = approvals.consume_kind(
            kind=EXPERIMENT_APPROVAL_KIND, request_key=request_key, digest=digest,
            workspace_id=ws_id or None,
        )
        if claimed is not None:
            _mark_authorized(ctx, digest)
            if emitter is not None:
                await emitter.emit("experiment.action.approved", {
                    "tool": name, "approvalId": claimed.get("id"), "singleUse": True,
                })
            return True

        # Create (or reuse) the pending card and, in pause mode, wait for it.
        summary = _summary(name, args)
        pending = None
        try:
            pending = approvals.request_kind(
                kind=EXPERIMENT_APPROVAL_KIND, request_key=request_key, digest=digest,
                effect="write", run_id=run_id, workspace_id=ws_id or None,
                action_summary=summary, risk="medium",
            )
            if emitter is not None:
                await emitter.emit("approval.requested", {
                    "approvalId": (pending or {}).get("id"),
                    "kind": EXPERIMENT_APPROVAL_KIND,
                    "title": f"Approve {name.replace('_', ' ')}",
                    "summary": summary,
                    "effect": "write", "risk": "medium", "tool": name,
                })
        except Exception:  # noqa: BLE001 - a store failure must never authorize
            pending = None
        if pending is not None and ctx is not None and _pause_requested(ctx):
            await _await_then_reclaim(
                approvals, pending.get("id"),
                lambda: approvals.consume_kind(
                    kind=EXPERIMENT_APPROVAL_KIND, request_key=request_key,
                    digest=digest, workspace_id=ws_id or None,
                ),
                emitter, ctx, digest, {"tool": name},
                event_type="experiment.action.approved",
            )
            if ctx is not None and getattr(ctx, "effect_authorized_digest", None) == digest:
                return True
        return False

    return authorize


__all__ = ["EXPERIMENT_APPROVAL_KIND", "make_experiment_authorizer", "owns"]
