"""Turn control / delivery state for the native coding runtime.

Adapted from OpenResearch's `turns` contract: a turn freezes the controls it
started under (runtime, autonomy/permission, plan mode, model settings
revision), records whether the prompt was accepted, and names the recovery
action for a failed turn. Checkpoints stay on the ONE `RunLineage` store.

These helpers are pure serialization/derivation; they never grant anything.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Optional

from .coding_runtimes import (
    RuntimeSpec,
    get_runtime,
    resolve_permission,
    resolve_reasoning,
)


class TurnDeliveryState(str, Enum):
    NOT_SENT = "not_sent"
    REJECTED = "rejected"
    ACCEPTED = "accepted"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class TurnControls:
    """The controls a run froze at admission."""

    runtimeId: str = "eclipse-native"  # noqa: N815
    autonomy: Optional[str] = None
    permission: Optional[str] = None
    planMode: bool = False  # noqa: N815
    model: Optional[str] = None
    provider: Optional[str] = None
    reasoningLevel: Optional[str] = None  # noqa: N815
    settingsRevision: Optional[int] = None  # noqa: N815
    workspaceId: Optional[str] = None  # noqa: N815
    allowlistHash: Optional[str] = None  # noqa: N815

    def to_dict(self) -> dict[str, Any]:
        return {
            "runtimeId": self.runtimeId,
            "autonomy": self.autonomy,
            "permission": self.permission,
            "planMode": self.planMode,
            "model": self.model,
            "provider": self.provider,
            "reasoningLevel": self.reasoningLevel,
            "settingsRevision": self.settingsRevision,
            "workspaceId": self.workspaceId,
            "allowlistHash": self.allowlistHash,
        }

    @classmethod
    def from_dict(cls, data: Optional[dict[str, Any]]) -> "TurnControls":
        value = data if isinstance(data, dict) else {}
        return cls(
            runtimeId=str(value.get("runtimeId") or "eclipse-native"),
            autonomy=value.get("autonomy"),
            permission=value.get("permission"),
            planMode=bool(value.get("planMode")),
            model=value.get("model"),
            provider=value.get("provider"),
            reasoningLevel=value.get("reasoningLevel"),
            settingsRevision=(
                int(value["settingsRevision"])
                if isinstance(value.get("settingsRevision"), int)
                else None
            ),
            workspaceId=value.get("workspaceId"),
            allowlistHash=value.get("allowlistHash"),
        )


@dataclass(frozen=True)
class PendingControl:
    """A tool call waiting for an operator approval/clarification at a boundary."""

    kind: str = "tool"
    stepIndex: int = 0  # noqa: N815
    toolCallId: str = ""  # noqa: N815
    name: str = ""
    argsDigest: Optional[str] = None  # noqa: N815
    approvalId: Optional[str] = None  # noqa: N815

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "kind": self.kind,
            "stepIndex": self.stepIndex,
            "toolCallId": self.toolCallId,
            "name": self.name,
        }
        if self.argsDigest:
            data["argsDigest"] = self.argsDigest
        if self.approvalId:
            data["approvalId"] = self.approvalId
        return data

    @classmethod
    def from_dict(cls, data: Optional[dict[str, Any]]) -> Optional["PendingControl"]:
        if not isinstance(data, dict):
            return None
        return cls(
            kind=str(data.get("kind") or "tool"),
            stepIndex=int(data.get("stepIndex") or 0),
            toolCallId=str(data.get("toolCallId") or ""),
            name=str(data.get("name") or ""),
            argsDigest=data.get("argsDigest"),
            approvalId=data.get("approvalId"),
        )


def plan_mode_enabled(request: Any) -> bool:
    context = getattr(getattr(request, "input", None), "context", None)
    return isinstance(context, dict) and context.get("planMode") == "on"


def resolve_turn_runtime(request: Any) -> tuple[RuntimeSpec, Optional[str]]:
    """Resolve the request's runtime + permission choice to an autonomy profile.

    Returns `(spec, permission_id)`. Unknown runtime/option raises the contract
    errors; callers map them to an INVALID_INPUT failure before any run row or
    tool side effect starts.
    """
    spec = get_runtime(getattr(request, "runtimeId", None))
    autonomy = getattr(request, "autonomy", None)
    permission = getattr(request, "permission", None)
    resolved = resolve_permission(spec, permission=permission, autonomy=autonomy)
    if permission is None:
        permission = next(
            (c.id for c in spec.permission_choices if c.autonomy == resolved), None
        )
    return spec, permission


def build_turn_controls(
    request: Any, *, allowlist: Optional[set[str]] = None,
) -> TurnControls:
    """Freeze the controls for a run; never mutates the request."""
    try:
        spec, permission = resolve_turn_runtime(request)
        runtime_id = spec.id
    except Exception:  # noqa: BLE001 - invalid runtime is refused before this path
        runtime_id = str(getattr(request, "runtimeId", None) or "eclipse-native")
        permission = getattr(request, "permission", None)
    settings = getattr(request, "modelSettings", None)
    reasoning = getattr(settings, "reasoning_effort", None)
    try:
        resolve_reasoning(get_runtime(runtime_id), reasoning)
    except Exception:  # noqa: BLE001 - invalid reasoning is refused at admission
        pass
    allow_hash = None
    if allowlist is not None:
        import hashlib
        import json as _json

        raw = _json.dumps(sorted(allowlist), separators=(",", ":"))
        allow_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
    return TurnControls(
        runtimeId=runtime_id,
        autonomy=getattr(request, "autonomy", None),
        permission=permission,
        planMode=plan_mode_enabled(request),
        model=getattr(settings, "model", None),
        provider=getattr(settings, "provider", None),
        reasoningLevel=reasoning,
        settingsRevision=getattr(request, "settingsRevision", None),
        workspaceId=getattr(request, "workspaceId", None),
        allowlistHash=allow_hash,
    )


def pending_controls_from_tool_calls(message: Any, step: int) -> list[dict[str, Any]]:
    """Bound pending tool-call descriptors from one AI message for checkpoints.

    These are descriptors only (no arguments), bounded by count/string length,
    so an approval-pending tool call is visible after a restart without storing
    payloads or secrets. The approval store remains the decision authority.
    """
    calls = getattr(message, "tool_calls", None) or []
    out: list[dict[str, Any]] = []
    for call in list(calls)[:50]:
        if not isinstance(call, dict):
            continue
        out.append({
            "kind": "tool",
            "stepIndex": int(step),
            "toolCallId": str(call.get("id") or "")[:120],
            "name": str(call.get("name") or "")[:120],
        })
    return out


def recovery_action(delivery_state: str) -> str:
    """`retry` only when the prompt was never accepted; else `continue`/none."""
    state = str(delivery_state or "").strip().lower()
    if state in (TurnDeliveryState.NOT_SENT.value, TurnDeliveryState.REJECTED.value):
        return "retry"
    if state in (TurnDeliveryState.ACCEPTED.value, TurnDeliveryState.UNKNOWN.value):
        return "continue"
    return "none"


def classify_delivery_state(
    *, status: str, error: Optional[dict[str, Any]],
    latest: Optional[dict[str, Any]], saw_agent_step: bool = False,
) -> tuple[str, str]:
    """Derive terminal delivery state + recovery action for a run result.

    - completed -> accepted / none
    - invalid-input / resume conflict -> not_sent / none
    - failed with an accepted agent step -> accepted / continue
    - failed before any accepted step -> unknown / continue (prompt may have
      left the host; resuming continues from the checkpoint instead of claiming
      it was never sent)
    """
    if status == "completed":
        return TurnDeliveryState.ACCEPTED.value, "none"
    code = str((error or {}).get("code") or "")
    if code in ("INVALID_INPUT", "RESUME_CONFLICT"):
        return TurnDeliveryState.NOT_SENT.value, "none"
    payload = latest.get("payload") if isinstance(latest, dict) else {}
    stored = str((payload or {}).get("deliveryState") or "").strip().lower()
    if stored in {s.value for s in TurnDeliveryState} and stored != TurnDeliveryState.NOT_SENT.value:
        return stored, recovery_action(stored)
    if stored == TurnDeliveryState.NOT_SENT.value and not saw_agent_step:
        return stored, recovery_action(stored)
    # Failed/timed-out/cancelled after dispatch: conservative unknown -> continue.
    state = TurnDeliveryState.UNKNOWN.value
    return state, recovery_action(state)


def controls_from_checkpoints(
    checkpoints: list[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    """The latest turnControls payload recorded on a run's checkpoints."""
    for checkpoint in reversed(checkpoints or []):
        payload = checkpoint.get("payload") if isinstance(checkpoint, dict) else None
        if isinstance(payload, dict) and isinstance(payload.get("turnControls"), dict):
            return payload["turnControls"]
    return None


def latest_pending_controls(checkpoints: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Pending tool descriptors from the latest checkpoint, if still pending."""
    for checkpoint in reversed(checkpoints or []):
        payload = checkpoint.get("payload") if isinstance(checkpoint, dict) else None
        if isinstance(payload, dict):
            pending = payload.get("pendingControls")
            if isinstance(pending, list) and pending:
                return pending
            if checkpoint.get("kind") in ("tool_results", "terminal_completed", "terminal"):
                return []
    return []


__all__ = [
    "PendingControl",
    "TurnControls",
    "TurnDeliveryState",
    "build_turn_controls",
    "classify_delivery_state",
    "controls_from_checkpoints",
    "latest_pending_controls",
    "pending_controls_from_tool_calls",
    "plan_mode_enabled",
    "recovery_action",
    "resolve_turn_runtime",
]
