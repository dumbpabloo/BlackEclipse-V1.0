"""The `workspace_patch_apply` approval seam.

A patch apply is a per-call, SINGLE-USE approval keyed to the exact changed paths,
OR a workspace-wide "always allow code writes" standing grant. This module owns
that decision so `code/tools.py` stays under its size ratchet; the write itself is
still re-checked by `patch.apply` → `policy.decide_write` (protected paths, the
workspace binding and the autonomy profile), so a grant only removes the ASKING,
never an authority check.

The grant is `(kind="code_write_session", scope=<workspaceId>,
pattern="workspace")`: one grant covers every patch in one workspace and never
leaks into another. It is created by the shared `remember_grant` path from the
pending row's own grant columns and is revocable in Settings.
"""

from __future__ import annotations

import hashlib
from typing import Any

from ..mcp.approvals import pause_for_decision
from .events import emit_code_event

CODE_WRITE_KIND = "code_write"
CODE_WRITE_SESSION_KIND = "code_write_session"
# The grant pattern is a constant and the workspace is the grant SCOPE, so one
# grant covers a whole workspace without naming every path.
CODE_WRITE_GRANT_PATTERN = "workspace"


def _paths_and_digest(args: dict[str, Any]) -> tuple[list[str], str]:
    try:
        ops = (args or {}).get("operations") or []
        paths = sorted(str(op.get("path", "")) for op in ops if isinstance(op, dict))
    except Exception:  # noqa: BLE001 - a malformed payload is an empty path set
        paths = []
    digest = hashlib.sha256(("\x00".join(paths)).encode("utf-8")).hexdigest()
    return paths, digest


async def authorize_code_write(approvals: Any, ctx: Any, args: dict[str, Any], workspace: Any) -> bool:
    """Admit one patch apply: grant, then single-use claim, then create + pause."""
    ws_id = str(getattr(workspace, "id", ""))
    paths, digest = _paths_and_digest(args)

    # 1) An operator "always allow code writes in this workspace" grant. Checked
    #    FIRST so a repeat write neither asks again nor consumes a single-use
    #    approval. Revocable in Settings.
    grants = getattr(approvals, "grants", None)
    if grants is not None and grants.matches(
        CODE_WRITE_SESSION_KIND, ws_id, CODE_WRITE_GRANT_PATTERN
    ) is not None:
        try:
            await emit_code_event(ctx, "approval.granted", {
                "kind": CODE_WRITE_KIND, "workspaceId": ws_id, "grant": True,
            })
        except Exception:  # noqa: BLE001 - an event must not break a call
            pass
        return True

    # 2) A single-use approval already granted for this exact path set.
    if approvals.consume_kind(
        kind=CODE_WRITE_KIND, request_key=ws_id, digest=digest, workspace_id=ws_id,
    ) is not None:
        return True
    if approvals.find_active_kind(
        kind=CODE_WRITE_SESSION_KIND, request_key=ws_id, digest=ws_id,
    ) is not None:
        return True

    # 3) No claimable approval: create/refresh the pending request (so an operator
    #    can decide) and, in pause mode, block for the decision then re-claim.
    pending = None
    try:
        pending = approvals.request_kind(
            kind=CODE_WRITE_KIND, request_key=ws_id, digest=digest,
            effect="write",
            run_id=str(getattr(ctx, "run_id", "")),
            workspace_id=ws_id,
            action_summary=f"Apply code changes to: {', '.join(paths)[:180]}",
            risk="medium",
            # "Always allow" builds this exact grant; the decide route reads these
            # columns, never a caller-supplied pattern.
            grant_kind=CODE_WRITE_SESSION_KIND,
            grant_pattern=CODE_WRITE_GRANT_PATTERN,
            grant_scope=ws_id,
        )
    except Exception:  # noqa: BLE001 - a store failure must never authorize
        pass
    try:
        await emit_code_event(ctx, "approval.requested", {
            "approvalId": (pending or {}).get("id"),
            "kind": CODE_WRITE_KIND,
            "title": "Approve writing code",
            "summary": f"Apply code changes to: {', '.join(paths)[:180]}",
            "effect": "write",
            "risk": "medium",
            "paths": paths,
            "workspaceId": ws_id,
            "grantPattern": CODE_WRITE_GRANT_PATTERN,
            "grantLabel": "Always allow code writes in this workspace",
        })
    except Exception:  # noqa: BLE001 - an event must not break a call
        pass
    if pending is not None:
        if await pause_for_decision(
            approvals, ctx, pending.get("id"),
            lambda: approvals.consume_kind(
                kind=CODE_WRITE_KIND, request_key=ws_id, digest=digest, workspace_id=ws_id,
            ),
            emitter=getattr(ctx, "emitter", None), digest=digest,
            event_type="code.write.approved",
            approved_payload={"kind": CODE_WRITE_KIND, "paths": paths},
        ):
            return True
    return False


__all__ = [
    "CODE_WRITE_GRANT_PATTERN",
    "CODE_WRITE_KIND",
    "CODE_WRITE_SESSION_KIND",
    "authorize_code_write",
]
