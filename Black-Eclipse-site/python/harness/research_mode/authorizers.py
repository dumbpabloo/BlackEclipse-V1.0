"""Effect authorizer for native Research Mode tools.

`research_start` is a write/autonomy mutation: it requires a single-use,
digest-bound operator approval (kind `research_action`) just like experiment
mutations. `research_stop` is a safe de-escalation and is admitted only for the
caller's own chat session. Read/status tools never reach an authorizer.
"""

from __future__ import annotations

from typing import Any, Optional

from ..code import policy
from ..mcp.approvals import _await_then_reclaim, _mark_authorized, _pause_requested, args_digest

RESEARCH_APPROVAL_KIND = "research_action"


def owns(tool_name: str) -> bool:
    return tool_name in policy.RESEARCH_WRITE_TOOLS


def _summary(tool_name: str, args: dict[str, Any]) -> str:
    if tool_name == "research_start":
        goal = str(args.get("goal") or "")[:160]
        budget = args.get("budget") if isinstance(args.get("budget"), dict) else {}
        cap = ""
        if budget.get("maxWorkTurns"):
            cap = f" (maxWorkTurns={budget.get('maxWorkTurns')})"
        return f"Start autonomous Research Mode: {goal!r}{cap}. Experiments will run in the approved workspace under a bounded grant."
    return f"Research Mode change: {tool_name}."


def make_research_authorizer(
    approvals: Optional[Any], run_id: str, workspace_id: str = "",
    emitter: Any = None, inner: Any = None,
):
    async def authorize(tool: Any, args: dict[str, Any], ctx: Any = None) -> bool:
        name = str(getattr(tool, "name", ""))
        if not owns(name):
            if inner is not None:
                return bool(await inner(tool, args, ctx))
            return False
        args = args or {}
        if name == "research_stop":
            # Safe de-escalation: admitted only for the caller's OWN chat, and
            # only while that chat actually has a paused/active research session.
            caller_session = str(getattr(ctx, "session_id", "") or "") if ctx is not None else ""
            target = str(args.get("sessionId") or caller_session or "")
            if not caller_session:
                # A context with no chat cannot name/stop a session (the handler
                # also refuses an empty sessionId). Never admit a targeted stop.
                return not target
            if not target or target != caller_session:
                return False
            memory = getattr(approvals, "_store", None)
            if memory is not None:
                try:
                    from ..research_mode.store import ResearchStore  # noqa: PLC0415

                    if ResearchStore(memory).active_session_for_chat(target) is None:
                        return False
                except Exception:  # noqa: BLE001 - a broken store must fail closed
                    return False
            return True
        if approvals is None:
            return False
        digest = args_digest({"tool": name, "args": args})
        request_key = f"research:{name}"
        ws_id = str(workspace_id or getattr(getattr(ctx, "workspace", None), "id", "") or "")
        if ctx is not None and getattr(ctx, "effect_authorized_digest", None) == digest:
            return True
        claimed = approvals.consume_kind(
            kind=RESEARCH_APPROVAL_KIND, request_key=request_key, digest=digest,
            workspace_id=ws_id or None,
        )
        if claimed is not None:
            _mark_authorized(ctx, digest)
            try:
                if ctx is not None:
                    ctx.research_approval_id = claimed.get("id")
            except Exception:  # noqa: BLE001
                pass
            if emitter is not None:
                await emitter.emit("research.action.approved", {
                    "tool": name, "approvalId": claimed.get("id"), "singleUse": True,
                })
            return True
        summary = _summary(name, args)
        pending = None
        try:
            pending = approvals.request_kind(
                kind=RESEARCH_APPROVAL_KIND, request_key=request_key, digest=digest,
                effect="write", run_id=run_id, workspace_id=ws_id or None,
                action_summary=summary, risk="medium",
            )
            try:
                if pending is not None and ctx is not None:
                    ctx.research_approval_id = pending.get("id")
            except Exception:  # noqa: BLE001
                pass
            if emitter is not None:
                await emitter.emit("approval.requested", {
                    "approvalId": (pending or {}).get("id"),
                    "kind": RESEARCH_APPROVAL_KIND,
                    "title": "Approve research start",
                    "summary": summary,
                    "effect": "write", "risk": "medium", "tool": name,
                })
        except Exception:  # noqa: BLE001 - a store failure must never authorize
            pending = None
        if pending is not None and ctx is not None and _pause_requested(ctx):
            await _await_then_reclaim(
                approvals, pending.get("id"),
                lambda: approvals.consume_kind(
                    kind=RESEARCH_APPROVAL_KIND, request_key=request_key,
                    digest=digest, workspace_id=ws_id or None,
                ),
                emitter, ctx, digest, {"tool": name},
                event_type="research.action.approved",
            )
            if ctx is not None and getattr(ctx, "effect_authorized_digest", None) == digest:
                return True
        return False

    return authorize


__all__ = ["RESEARCH_APPROVAL_KIND", "make_research_authorizer", "owns"]
