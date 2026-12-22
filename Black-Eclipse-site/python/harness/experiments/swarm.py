"""Gated research swarm sessions over the existing A2A / task / Fabric substrate.

A session is inert until explicitly approved. Once active it enforces a frozen
envelope (max consecutive dispatches, spend/time caps) for Director actions and
member dispatches. Claims live in the additive SwarmClaim table; no work starts
implicitly and nothing is auto-merged.
"""

from __future__ import annotations

import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from ..persistence import now_iso
from .store import ExperimentStore


class SwarmError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _now_ts() -> float:
    return time.time()


_ENVELOPE_LIMITS = {
    "maxConcurrentRuns": (1, 32),
    "spendLimitUsd": (0, 1e9),
    "computeSpendLimitUsd": (0, 1e9),
    "timeLimitMinutes": (1, 7 * 24 * 60),
}


def normalize_envelope(raw: Any) -> dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    out: dict[str, Any] = {}
    for key, (low, high) in _ENVELOPE_LIMITS.items():
        if key not in raw or raw.get(key) is None:
            continue
        try:
            val = float(raw[key]) if key.endswith("Usd") else int(raw[key])
        except (TypeError, ValueError) as exc:
            raise SwarmError("SWARM_ENVELOPE_INVALID", f"{key} must be numeric") from exc
        if key == "spendLimitUsd" or key == "computeSpendLimitUsd":
            if val < low or val > high:
                raise SwarmError("SWARM_ENVELOPE_INVALID", f"{key} out of range")
            out[key] = val
        else:
            val = int(val)
            if val < low or val > high:
                raise SwarmError("SWARM_ENVELOPE_INVALID", f"{key} out of range")
            out[key] = val
    # Unknown keys are rejected rather than silently ignored.
    unknown = sorted(set(raw) - set(_ENVELOPE_LIMITS))
    if unknown:
        raise SwarmError("SWARM_ENVELOPE_INVALID", f"unknown envelope key(s): {unknown}")
    out.setdefault("maxConcurrentRuns", 2)
    return out


class SwarmService:
    def __init__(self, host: Any, *, store: Optional[ExperimentStore] = None) -> None:
        self.host = host
        self.store = store or ExperimentStore(getattr(host, "store", host))

    def _session(self, session_id: str) -> dict[str, Any]:
        session = self.store.get_swarm(session_id)
        if session is None:
            raise SwarmError("SWARM_NOT_FOUND", f"no swarm session {session_id!r}")
        return session

    def create_session(
        self,
        *,
        name: str,
        objective: str,
        roster: list[str],
        envelope: Optional[dict[str, Any]] = None,
        rootRunId: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        clean_name = " ".join(str(name or "").split())[:160]
        clean_obj = str(objective or "").strip()[:4000]
        if not clean_name or not clean_obj:
            raise SwarmError("SWARM_INVALID", "name and objective are required")
        agents = [str(a).strip()[:80] for a in (roster or []) if str(a).strip()][:16]
        if not agents:
            raise SwarmError("SWARM_ROSTER_REQUIRED", "at least one roster agent is required")
        env = normalize_envelope(envelope or {})
        sid = _id("swarm")
        now = now_iso()
        return self.store.save_swarm({
            "id": sid, "name": clean_name, "objective": clean_obj,
            "rootRunId": rootRunId or f"swarm:{sid}", "status": "DRAFT",
            "roster": list(dict.fromkeys(agents)), "envelope": env,
            "metadata": {**(metadata if isinstance(metadata, dict) else {}),
                         "dispatched": [], "actions": []},
            "createdAt": now, "updatedAt": now,
        })

    def approve_session(self, session_id: str, *, approved_by: str = "operator", approve: bool = True) -> dict[str, Any]:
        session = self._session(session_id)
        if session["status"] == "ACTIVE":
            raise SwarmError("SWARM_ACTIVE", "session is already active")
        if not str(approved_by or "").strip():
            raise SwarmError("SWARM_APPROVER_REQUIRED", "approvedBy is required")
        now = now_iso()
        if approve:
            session["status"] = "APPROVED"
            session["approvedBy"] = str(approved_by)[:80]
            session["approvedAt"] = now
        else:
            session["status"] = "DRAFT"
            session["approvedBy"] = None
            session["approvedAt"] = None
            session["startedAt"] = None
        session["updatedAt"] = now
        return self.store.save_swarm(session)

    def start_session(self, session_id: str) -> dict[str, Any]:
        session = self._session(session_id)
        if session["status"] == "ACTIVE":
            return session
        if session["status"] != "APPROVED" or not session.get("approvedAt"):
            raise SwarmError("SWARM_APPROVAL_REQUIRED", "approve the session before starting it")
        now = now_iso()
        session["status"] = "ACTIVE"
        session["startedAt"] = now
        session["updatedAt"] = now
        if "startedTs" not in session["metadata"]:
            session["metadata"]["startedTs"] = _now_ts()
        return self.store.save_swarm(session)

    def stop_session(self, session_id: str, *, reason: str = "operator stopped", cancel: bool = False) -> dict[str, Any]:
        session = self._session(session_id)
        now = now_iso()
        session["status"] = "CANCELLED" if cancel else "STOPPED"
        session["endedAt"] = now
        session["updatedAt"] = now
        session["metadata"]["stopReason"] = str(reason)[:300]
        return self.store.save_swarm(session)

    def _check_limits(self, session: dict[str, Any], *, extra_spend: float = 0.0, extra_compute: float = 0.0) -> None:
        if session["status"] != "ACTIVE":
            raise SwarmError("SWARM_NOT_ACTIVE", "the swarm session is not active")
        env = session.get("envelope") or {}
        meta = session.get("metadata") or {}
        started_ts = meta.get("startedTs")
        limit_min = env.get("timeLimitMinutes")
        if limit_min and started_ts and (_now_ts() - float(started_ts)) > float(limit_min) * 60:
            raise SwarmError("SWARM_TIME_LIMIT", "the frozen time envelope is exhausted")
        spend = float(meta.get("spendUsd") or 0.0)
        compute = float(meta.get("computeSpendUsd") or 0.0)
        if env.get("spendLimitUsd") is not None and spend + extra_spend > float(env["spendLimitUsd"]):
            raise SwarmError("SWARM_SPEND_LIMIT", "the frozen model spend envelope would be exceeded")
        if env.get("computeSpendLimitUsd") is not None and compute + extra_compute > float(env["computeSpendLimitUsd"]):
            raise SwarmError("SWARM_COMPUTE_LIMIT", "the frozen compute spend envelope would be exceeded")

    def dispatch_member(
        self, session_id: str, *, agent_id: str, objective: str,
        task_id: Optional[str] = None, spend_usd: float = 0.0,
    ) -> dict[str, Any]:
        session = self._session(session_id)
        if agent_id not in session.get("roster", []):
            raise SwarmError("SWARM_NOT_IN_ROSTER", f"{agent_id!r} is not in the approved roster")
        self._check_limits(session, extra_spend=max(0.0, float(spend_usd or 0.0)))
        meta = session["metadata"]
        active = [d for d in meta.get("dispatched", []) if d.get("status") == "RUNNING"]
        cap = int((session.get("envelope") or {}).get("maxConcurrentRuns", 2))
        if len(active) >= cap:
            raise SwarmError("SWARM_CONCURRENCY_CAP", f"{cap} member(s) are already running")
        clean_obj = str(objective or "").strip()[:4000]
        if not clean_obj:
            raise SwarmError("SWARM_OBJECTIVE_REQUIRED", "objective is required")
        now = now_iso()
        row = {
            "id": _id("swarmrun"), "agentId": agent_id, "objective": clean_obj,
            "taskId": task_id, "status": "RUNNING", "spendUsd": max(0.0, float(spend_usd or 0.0)),
            "dispatchedAt": now,
        }
        meta.setdefault("dispatched", []).append(row)
        meta["spendUsd"] = float(meta.get("spendUsd") or 0.0) + row["spendUsd"]
        session["metadata"] = meta
        session["updatedAt"] = now
        return self.store.save_swarm(session)

    def complete_member(self, session_id: str, dispatch_id: str, *, status: str = "COMPLETED",
                        compute_spend_usd: float = 0.0) -> dict[str, Any]:
        session = self._session(session_id)
        if status not in ("COMPLETED", "FAILED", "CANCELLED"):
            raise SwarmError("SWARM_DISPATCH_STATUS_INVALID", "status must be COMPLETED, FAILED or CANCELLED")
        meta = session["metadata"]
        found = None
        for row in meta.get("dispatched", []):
            if row.get("id") == dispatch_id:
                row["status"] = status
                row["finishedAt"] = now_iso()
                found = row
                break
        if found is None:
            raise SwarmError("SWARM_DISPATCH_NOT_FOUND", f"no dispatch {dispatch_id!r}")
        meta["computeSpendUsd"] = float(meta.get("computeSpendUsd") or 0.0) + max(0.0, float(compute_spend_usd or 0.0))
        session["metadata"] = meta
        session["updatedAt"] = now_iso()
        return self.store.save_swarm(session)

    def director_action(
        self, session_id: str, *, action: str, reason: str = "",
        agent_id: Optional[str] = None, task_id: Optional[str] = None,
        spend_usd: float = 0.0,
    ) -> dict[str, Any]:
        """Director may steer/ask/cancel inside the frozen envelope only."""
        allowed = {"steer", "cancel", "ask", "triage_question", "assign_reviewer"}
        action = str(action or "").strip().lower()
        if action not in allowed:
            raise SwarmError("SWARM_ACTION_INVALID", f"unknown director action {action!r}")
        session = self._session(session_id)
        self._check_limits(session, extra_spend=max(0.0, float(spend_usd or 0.0)))
        meta = session["metadata"]
        record = {
            "id": _id("swarmact"), "action": action, "reason": str(reason or "")[:500],
            "agentId": agent_id, "taskId": task_id, "spendUsd": max(0.0, float(spend_usd or 0.0)),
            "at": now_iso(),
        }
        meta.setdefault("actions", []).append(record)
        if spend_usd:
            meta["spendUsd"] = float(meta.get("spendUsd") or 0.0) + record["spendUsd"]
        if action == "cancel" and task_id:
            for row in meta.get("dispatched", []):
                if row.get("taskId") == task_id and row.get("status") == "RUNNING":
                    row["status"] = "CANCELLED"
                    row["finishedAt"] = record["at"]
        session["metadata"] = meta
        session["updatedAt"] = record["at"]
        return self.store.save_swarm(session)

    def add_claim(self, session_id: str, *, agent_id: str, text: str,
                  evidence_refs: Optional[list[str]] = None, run_id: Optional[str] = None) -> dict[str, Any]:
        session = self._session(session_id)
        if agent_id not in session.get("roster", []):
            raise SwarmError("SWARM_NOT_IN_ROSTER", f"{agent_id!r} is not in the approved roster")
        clean = " ".join(str(text or "").split())[:4000]
        if not clean:
            raise SwarmError("SWARM_CLAIM_REQUIRED", "claim text is required")
        now = now_iso()
        return self.store.save_claim({
            "id": _id("swclaim"), "sessionId": session_id, "agentId": agent_id,
            "text": clean, "status": "PROPOSED",
            "evidenceRefs": [str(r)[:120] for r in (evidence_refs or [])][:20],
            "runId": run_id, "createdAt": now, "updatedAt": now,
        })

    def review_claim(self, session_id: str, claim_id: str, *, reviewer_agent_id: str,
                     decision: str, note: str = "") -> dict[str, Any]:
        session = self._session(session_id)
        if reviewer_agent_id not in session.get("roster", []):
            raise SwarmError("SWARM_NOT_IN_ROSTER", f"{reviewer_agent_id!r} is not in the approved roster")
        claim = self.store.get_claim(claim_id)
        if claim is None or claim.get("sessionId") != session_id:
            raise SwarmError("SWARM_CLAIM_NOT_FOUND", f"no claim {claim_id!r} in this session")
        normalized = str(decision or "").strip().upper()
        mapping = {"SUPPORTED": "SUPPORTED", "SUPPORT": "SUPPORTED", "REFUTED": "REFUTED",
                   "REJECT": "REFUTED", "NEEDS_EVIDENCE": "PROPOSED", "PROPOSED": "PROPOSED"}
        if normalized not in mapping:
            raise SwarmError("SWARM_REVIEW_INVALID", "decision must be SUPPORTED, REFUTED or NEEDS_EVIDENCE")
        if claim["agentId"] == reviewer_agent_id:
            raise SwarmError("SWARM_SELF_REVIEW", "a member cannot review its own claim")
        claim["status"] = mapping[normalized]
        claim["reviewerAgentId"] = reviewer_agent_id
        claim["reviewNote"] = str(note or "")[:1000]
        claim["updatedAt"] = now_iso()
        return self.store.save_claim(claim)

    def list_claims(self, session_id: str) -> list[dict[str, Any]]:
        return self.store.list_claims(session_id)

    def get_session(self, session_id: str) -> Optional[dict[str, Any]]:
        return self.store.get_swarm(session_id)


__all__ = ["SwarmError", "SwarmService", "normalize_envelope"]
