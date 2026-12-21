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
    apply_model_pin,
    get_runtime,
    model_pin,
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
    modelPin: Optional[str] = None  # noqa: N815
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
            "modelPin": self.modelPin,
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
            modelPin=value.get("modelPin"),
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
    if permission is None and not str(autonomy or "").strip():
        # A legacy run with neither a permission choice nor an autonomy profile
        # stays unset; never silently widen it to the runtime default here.
        return spec, None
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
    pin_digest = None
    try:
        pin_digest = model_pin(
            settings, settings_revision=getattr(request, "settingsRevision", None)
        )["digest"]
    except Exception:  # noqa: BLE001 - a partial settings object has no pin
        pin_digest = None
    return TurnControls(
        runtimeId=runtime_id,
        autonomy=getattr(request, "autonomy", None),
        permission=permission,
        planMode=plan_mode_enabled(request),
        model=getattr(settings, "model", None),
        provider=getattr(settings, "provider", None),
        reasoningLevel=reasoning,
        settingsRevision=getattr(request, "settingsRevision", None),
        modelPin=pin_digest,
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


def build_checkpoint_payload(
    state: dict[str, Any], *, controls: dict[str, Any],
    allowed: Optional[set[str]], plan: Any = None, serialize: Any = None,
) -> dict[str, Any]:
    """A bounded checkpoint reference — enough to resume, never a trace."""
    messages = state.get("messages") or []
    last = messages[-1] if messages else None
    pending = [
        {"id": c.get("id"), "name": c.get("name"), "args": c.get("args")}
        for c in (getattr(last, "tool_calls", None) or [])
    ]
    payload: dict[str, Any] = {
        "step": state.get("step", 0),
        "toolCalls": state.get("tool_calls", 0),
        "toolErrors": state.get("tool_errors", 0),
        "replans": state.get("replans", 0),
        "promptTokens": state.get("prompt_tokens", 0),
        "completionTokens": state.get("completion_tokens", 0),
        "pendingToolCalls": pending,
        "pendingControls": pending_controls_from_tool_calls(
            last, int(state.get("step", 0) or 0)
        ),
        "deliveryState": state.get("delivery_state") or "not_sent",
        "turnControls": controls,
        "allowlist": sorted(allowed) if allowed else None,
        "messages": serialize(messages) if serialize is not None else [],
    }
    if plan is not None:
        # C4: the checkpoint names the durable plan/step cursor. The plan itself
        # is durable; resume rehydrates the same step, not a new one.
        payload.update(plan.checkpoint_fields(state.get("plan_step_id")))
    return payload


def resume_state_from_checkpoint(
    checkpoint: dict[str, Any], messages: list[Any],
) -> dict[str, Any]:
    """Rebuild the graph state from a checkpoint; route `agent_step` to tools."""
    payload = (checkpoint or {}).get("payload") or {}
    state: dict[str, Any] = {
        "messages": messages,
        "step": int(payload.get("step", 0)),
        "tool_calls": int(payload.get("toolCalls", 0)),
        "tool_errors": int(payload.get("toolErrors", 0)),
        "prompt_tokens": int(payload.get("promptTokens", 0)),
        "completion_tokens": int(payload.get("completionTokens", 0)),
        "delivery_state": str(payload.get("deliveryState") or "not_sent"),
        "final": None,
    }
    last = (messages or [None])[-1]
    if (checkpoint or {}).get("kind") == "agent_step" and getattr(
        last, "tool_calls", None
    ):
        # The checkpoint is the completed model step BEFORE the tools node.
        # Re-enter at `tools` (idempotent replay / pending approval reattach)
        # instead of calling the model again for a new decision.
        state["resume_node"] = "tools"
    return state


def resume_entry_node(state: dict[str, Any]) -> str:
    """Graph START conditional edge: owner of the resumed boundary."""
    messages = state.get("messages") or []
    last = messages[-1] if messages else None
    if state.get("resume_node") == "tools" and getattr(last, "tool_calls", None):
        return "tools"
    return "agent"


def result_contract_fields(
    run: dict[str, Any], checkpoints: list[dict[str, Any]], *,
    status: str, error: Optional[dict[str, Any]],
) -> dict[str, Any]:
    """The runtime/permission/delivery fields a `RunResult` reports."""
    controls = controls_from_checkpoints(checkpoints) or {}
    latest = checkpoints[-1] if checkpoints else None
    saw_agent_step = any(
        c.get("kind") in ("agent_step", "tool_results", "replan")
        for c in checkpoints
    )
    delivery_state, recovery = classify_delivery_state(
        status=status, error=error, latest=latest, saw_agent_step=saw_agent_step,
    )
    return {
        "runtimeId": controls.get("runtimeId") or "eclipse-native",
        "permission": controls.get("permission"),
        "deliveryState": delivery_state,
        "recoveryAction": recovery,
        "settingsRevision": controls.get("settingsRevision"),
    }


def apply_frozen_controls(request: Any, checkpoint: dict[str, Any]) -> Optional[TurnControls]:
    """Keep a resumed turn under the controls it started with (W1/W3).

    Runtime/autonomy/permission/workspace are restored and the frozen model is
    re-pinned unless the caller explicitly changed `settingsRevision`. Never
    widens anything: a caller trying to change controls on resume is ignored.
    """
    stored = (checkpoint.get("payload") or {}).get("turnControls") if isinstance(
        checkpoint, dict
    ) else None
    if not isinstance(stored, dict):
        return None
    frozen = TurnControls.from_dict(stored)
    request.runtimeId = frozen.runtimeId
    request.permission = frozen.permission
    if frozen.autonomy is not None:
        request.autonomy = frozen.autonomy
    if frozen.workspaceId is not None:
        request.workspaceId = frozen.workspaceId
    if frozen.model and frozen.provider and (
        getattr(request, "settingsRevision", None) is None
        or frozen.settingsRevision is None
        or int(request.settingsRevision) == int(frozen.settingsRevision)
    ):
        request.modelSettings = apply_model_pin(request.modelSettings, {
            "provider": frozen.provider,
            "model": frozen.model,
        })
    return frozen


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
    """Pending tool descriptors from the latest checkpoint, if still pending.

    Only the latest boundary speaks for the current state: once a later
    checkpoint (tool_results, replan, terminal, ...) was written, an older
    `agent_step` descriptor is no longer pending and must not resurface.
    """
    if not checkpoints:
        return []
    latest = checkpoints[-1]
    payload = latest.get("payload") if isinstance(latest, dict) else None
    if not isinstance(payload, dict):
        return []
    if latest.get("kind") in ("tool_results", "terminal_completed", "terminal"):
        return []
    pending = payload.get("pendingControls")
    return pending if isinstance(pending, list) else []


def _pending_from_approval(approval: Any, step_index: int = 0) -> Optional[dict[str, Any]]:
    """A bounded descriptor for one pending approval/clarification row.

    The approval store remains the decision authority; this only lets a status
    view or a resumed turn name what the operator is expected to answer.
    """
    if not isinstance(approval, dict) or not approval.get("id"):
        return None
    kind = str(approval.get("kind") or approval.get("tool") or "approval")[:40]
    return {
        "kind": "clarification" if kind == "clarification" else "approval",
        "stepIndex": int(step_index or 0),
        "toolCallId": str(approval.get("toolCallId") or "")[:120],
        "name": str(
            approval.get("eclipseTool") or approval.get("tool") or kind
        )[:120],
        "approvalId": str(approval.get("id"))[:120],
    }


def pending_approval_controls(
    approvals_store: Any, run_id: str, *, step_index: int = 0, limit: int = 20,
) -> list[dict[str, Any]]:
    """Descriptors for the PENDING approval/clarification rows of a run.

    Fail-open: an unavailable approval store contributes nothing. This never
    creates, decides or consumes an approval.
    """
    if approvals_store is None or not run_id:
        return []
    out: list[dict[str, Any]] = []
    try:
        pending = approvals_store.list(status="pending", limit=max(limit * 4, limit))
    except Exception:  # noqa: BLE001 - status is additive
        return []
    for row in list(pending or []):
        if not isinstance(row, dict):
            continue
        row_run = row.get("requestedByRunId") or row.get("runId")
        if row_run != run_id:
            continue
        item = _pending_from_approval(row, step_index)
        if item is not None:
            out.append(item)
        if len(out) >= max(0, int(limit)):
            break
    return out


__all__ = [
    "PendingControl",
    "TurnControls",
    "TurnDeliveryState",
    "apply_frozen_controls",
    "build_checkpoint_payload",
    "build_turn_controls",
    "classify_delivery_state",
    "controls_from_checkpoints",
    "latest_pending_controls",
    "pending_approval_controls",
    "pending_controls_from_tool_calls",
    "plan_mode_enabled",
    "recovery_action",
    "resolve_turn_runtime",
    "result_contract_fields",
    "resume_entry_node",
    "resume_state_from_checkpoint",
]
