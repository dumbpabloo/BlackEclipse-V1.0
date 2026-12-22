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
