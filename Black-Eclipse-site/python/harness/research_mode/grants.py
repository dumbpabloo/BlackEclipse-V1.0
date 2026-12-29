"""Scoped ResearchGrant payload and issuance helpers.

Only the controller mints a grant; the experiment authorizer checks it before
creating any per-call approval card. Pause/stop/feature-off revoke the row in
the same `agent-memory.db`.
"""

from __future__ import annotations

import uuid
from typing import Any, Callable, Optional

from .model import ResearchError

from . import policy

def _id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"

GRANT_TOOLS: tuple[str, ...] = (
    "experiment_create", "experiment_run", "experiment_run_cancel",
    "experiment_metric_record", "experiment_view_set", "experiment_report",
)


def grant_payload(
    research: dict[str, Any], *, now: str, prior: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    budget = research.get("budget") if isinstance(research.get("budget"), dict) else {}
    if prior is not None:
        tools = list(prior.get("tools") or GRANT_TOOLS)
        limits = dict(prior.get("limits") or {})
        expires = prior.get("expiresAt") or policy.add_seconds(
            str(research.get("startedAt") or now),
            float(budget.get("maxWallMinutes") or 120) * 60,
        )
        approval = prior.get("approvalId") or research.get("approvalId")
    else:
        tools = list(GRANT_TOOLS)
        limits = {k: budget.get(k) for k in (
            "maxWorkTurns", "maxReviews", "maxWallMinutes", "maxQuietWakes",
            "maxExperimentRuns", "maxTokens", "maxCostUsd",
        )}
        expires = policy.add_seconds(
            now, float(budget.get("maxWallMinutes") or 120) * 60,
        )
        approval = research.get("approvalId")
    return {
        "id": _id("resgrant"), "researchId": research["id"],
        "sessionId": research["sessionId"], "workspaceId": research.get("workspaceId"),
        "tools": tools, "limits": limits, "status": "active",
        "approvalId": approval, "createdAt": now, "expiresAt": expires,
    }


def ensure_grant(
    store: Any, publish: Callable[[str, dict[str, Any]], None],
    research: dict[str, Any], *, now: str, grants: list[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    """Return the active grant, or reissue a bounded one after pause."""
    active = next((g for g in grants if g.get("status") == "active"), None)
    if active is not None:
        return active
    prior = grants[-1] if grants else None
    grant = store.save_grant(grant_payload(research, now=now, prior=prior))
    publish("research.grant.issued", {
        "researchId": research["id"], "sessionId": research["sessionId"],
        "grantId": grant["id"], "tools": grant["tools"],
        "expiresAt": grant["expiresAt"],
    })
    return grant



def grants_view(store: Any, *, limit: int = 50) -> dict[str, Any]:
    """Active scoped grants for the permissions UI (no credentials, no secrets)."""
    out: list[dict[str, Any]] = []
    for grant in store.list_active_grants(limit=limit):
        research = store.get_session(str(grant.get("researchId") or "")) or {}
        out.append({
            **grant,
            "goal": research.get("goal"),
            "sessionStatus": research.get("status"),
            "stopReason": research.get("stopReason"),
        })
    return {"grants": out}


def revoke_grant(
    store: Any, publish: Callable[[str, dict[str, Any]], None], finish: Callable[..., dict[str, Any]],
    grant_id: str, *, by: str = "operator",
    reason: str = "operator revoked grant from permissions UI",
) -> dict[str, Any]:
    """Revoke one active grant and stop its session so no zombie loop remains."""
    grant = store.get_grant(grant_id)
    if grant is None:
        raise ResearchError("RESEARCH_GRANT_NOT_FOUND", f"no research grant {grant_id!r}")
    revoked = store.revoke_grant_by_id(grant_id, by=by, reason=reason)
    research = None
    if revoked:
        research = store.get_session(str(grant.get("researchId") or ""))
        if research is not None and research.get("status") in ("active", "paused"):
            research = finish(research, "stopped", reason, by=by)["session"]
        else:
            publish("research.grant.revoked", {
                "researchId": grant.get("researchId"), "sessionId": grant.get("sessionId"),
                "grantId": grant_id, "by": by, "reason": reason, "count": revoked,
            })
    return {"revoked": revoked, "grant": store.get_grant(grant_id), "session": research}


__all__ = ["GRANT_TOOLS", "ensure_grant", "grant_payload", "grants_view", "revoke_grant"]
