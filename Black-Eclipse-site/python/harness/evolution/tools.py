"""Agent-callable Tier 1 declarative self-repair tools.

Bridges the gap between read-only `harness_inspect` and the existing
`AssetEvolution` service:
  - `harness_diagnose_fault`: inspect live kernel composition, evolution status,
    pending journal intents, and recent candidates. Read-only.
  - `harness_rsl_status`: inspect live RSL mode (including runtime overrides),
    kill-switch state, and evolution inbox counts. Read-only.
  - `harness_propose_asset_fix`: propose and admit a declarative asset mutation
    (prompt_section, skill, tool_policy, hook, agent_preset, composition_row,
    plugin_bundle, memory_policy, model_route). Never applies it.
  - `harness_request_asset_apply`: create a single-use, digest-bound approval
    card (`kind="evolution_asset_apply"`) consumed by
    `POST /evolution/assets/{id}/apply-approved`.
  - `harness_rollback_asset`: create a single-use, digest-bound approval card
    (`kind="evolution_asset_rollback"`) consumed by
    `POST /evolution/assets/{id}/rollback-approved`. Never rolls back directly.

Security invariant: Eclipse never widens its own permissions, never applies a
candidate, and never rolls back an operator-applied asset without an operator
decision.
"""

from __future__ import annotations

import hashlib
import json
import os
from typing import Any

from ..tools import ToolDefinition, ToolRegistry
from .assets import AssetError, AssetKind, CandidateStatus
from .runtime import asset_evolution

APPROVAL_KIND = "evolution_asset_apply"
ROLLBACK_APPROVAL_KIND = "evolution_asset_rollback"

DIAGNOSE_TOOL_NAME = "harness_diagnose_fault"
PROPOSE_TOOL_NAME = "harness_propose_asset_fix"
REQUEST_APPLY_TOOL_NAME = "harness_request_asset_apply"
ROLLBACK_TOOL_NAME = "harness_rollback_asset"
RSL_STATUS_TOOL_NAME = "harness_rsl_status"

EVOLUTION_READ_TOOL_NAMES: tuple[str, ...] = (
    DIAGNOSE_TOOL_NAME,
    RSL_STATUS_TOOL_NAME,
)
EVOLUTION_WRITE_TOOL_NAMES: tuple[str, ...] = (
    PROPOSE_TOOL_NAME,
    REQUEST_APPLY_TOOL_NAME,
    ROLLBACK_TOOL_NAME,
)
EVOLUTION_TOOL_NAMES: tuple[str, ...] = (
    *EVOLUTION_READ_TOOL_NAMES,
    *EVOLUTION_WRITE_TOOL_NAMES,
)


def candidate_digest(candidate_dict: dict[str, Any]) -> str:
    """Canonical SHA-256 digest binding an approval card to exact mutations."""
    canonical = json.dumps(
        {
            "id": candidate_dict.get("id"),
            "kind": candidate_dict.get("kind"),
            "target": candidate_dict.get("target"),
            "mutations": candidate_dict.get("mutations"),
        },
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def _diagnose_handler(args: dict[str, Any], ctx: Any) -> str:
    from ..kernel.services.runtime import kernel_runtime  # noqa: PLC0415

    symptom = str((args or {}).get("symptom") or "").strip()
    evolution = asset_evolution()
    status = evolution.status()
    recent = [c.to_dict() for c in evolution.list()[-10:]]
    inspected = kernel_runtime.inspect()
    services = inspected.get("services") if isinstance(inspected, dict) else None
    payload: dict[str, Any] = {
        "symptom": symptom or None,
        "kernelEnabled": kernel_runtime.enabled,
        "kernelMode": kernel_runtime.mode,
        "kernelActive": kernel_runtime.active,
        "evolution": status,
        "recentCandidates": recent,
        "services": sorted(services.keys()) if isinstance(services, dict) else [],
        "writePath": (
            "tier1_approval_required"
            if kernel_runtime.active
            else "read_only_kernel_inactive"
        ),
    }
    return json.dumps(payload, indent=2, default=str, sort_keys=True)


async def _propose_handler(args: dict[str, Any], ctx: Any) -> str:
    raw_kind = str((args or {}).get("kind") or "").strip()
    target = str((args or {}).get("target") or "").strip()
    mutations = (args or {}).get("mutations") or []
    rationale = str((args or {}).get("rationale") or "").strip()
    evidence_refs = [str(r) for r in ((args or {}).get("evidence_refs") or []) if r]

    if not isinstance(mutations, list) or not mutations:
        return json.dumps({
            "ok": False,
            "code": "EVOLUTION_MUTATION_INVALID",
            "message": "mutations must be a non-empty list",
        })

    normalized: list[dict[str, Any]] = []
    for item in mutations:
        if not isinstance(item, dict):
            return json.dumps({
                "ok": False,
                "code": "EVOLUTION_MUTATION_INVALID",
                "message": "each mutation must be an object",
            })
        normalized.append({
            "op": item.get("op", "patch"),
            "kind": item.get("kind", raw_kind),
            "target": item.get("target", target),
            "content": item.get("content") if isinstance(item.get("content"), dict) else {},
            "rationale": item.get("rationale") or rationale,
            "expectedEffect": item.get("expectedEffect") or item.get("expected_effect") or "",
        })

    try:
        kind = AssetKind(raw_kind)
    except ValueError:
        return json.dumps({
            "ok": False,
            "code": "EVOLUTION_KIND_INVALID",
            "message": f"unknown asset kind {raw_kind!r}",
            "allowedKinds": [k.value for k in AssetKind],
        })

    evolution = asset_evolution()
    try:
        candidate = evolution.propose(
            kind=kind,
            target=target,
            mutations=normalized,
            evidence_refs=evidence_refs,
        )
        admitted = evolution.admit(candidate.id)
    except AssetError as exc:
        return json.dumps({
            "ok": False,
            "code": exc.code,
            "message": exc.message,
        })

    data = admitted.to_dict()
    return json.dumps({
        "ok": True,
        "candidate": data,
        "digest": candidate_digest(data),
        "requiresOperatorApproval": True,
        "applied": False,
        "nextStep": f"Call {REQUEST_APPLY_TOOL_NAME} with candidate_id={admitted.id!r} to request operator approval.",
    }, indent=2, default=str, sort_keys=True)


async def _request_apply_handler(args: dict[str, Any], ctx: Any) -> str:
    from ..deps import service as _service  # noqa: PLC0415

    candidate_id = str((args or {}).get("candidate_id") or "").strip()
    if not candidate_id:
        return json.dumps({"ok": False, "code": "CANDIDATE_ID_REQUIRED"})

    evolution = asset_evolution()
    try:
        candidate = evolution.get(candidate_id)
    except AssetError as exc:
        return json.dumps({"ok": False, "code": exc.code, "message": exc.message})

    if candidate.status not in (CandidateStatus.ADMITTED, CandidateStatus.MEASURED_OK):
        return json.dumps({
            "ok": False,
            "code": "EVOLUTION_NOT_ADMITTED",
            "message": f"candidate {candidate_id!r} has status {candidate.status.value!r}; must be admitted or measured_ok",
        })

    approvals = getattr(_service, "approvals", None)
    if approvals is None:
        return json.dumps({
            "ok": False,
            "code": "APPROVALS_UNAVAILABLE",
            "message": "approval store unavailable; cannot request apply",
        })

    data = candidate.to_dict()
    digest = candidate_digest(data)
    run_id = getattr(ctx, "run_id", None) if ctx is not None else None
    approval = approvals.request_kind(
        kind=APPROVAL_KIND,
        request_key=candidate_id,
        digest=digest,
        effect="external_action",
        run_id=run_id,
        action_summary=(
            f"Apply declarative harness fix to {candidate.kind.value} "
            f"{candidate.target!r} (candidate {candidate_id})"
        ),
        risk="high" if candidate.kind is AssetKind.TOOL_POLICY else "medium",
    )
    return json.dumps({
        "ok": True,
        "candidateId": candidate_id,
        "digest": digest,
        "approval": approval,
        "applyEndpoint": f"/evolution/assets/{candidate_id}/apply-approved",
        "status": "awaiting_operator_approval",
    }, indent=2, default=str, sort_keys=True)


async def _rollback_handler(args: dict[str, Any], ctx: Any) -> str:
    from ..deps import service as _service  # noqa: PLC0415
    from ..kernel.services.runtime import kernel_runtime  # noqa: PLC0415

    candidate_id = str((args or {}).get("candidate_id") or "").strip()
    if not candidate_id:
        return json.dumps({"ok": False, "code": "CANDIDATE_ID_REQUIRED"})
    if not kernel_runtime.enabled or not kernel_runtime.active:
        return json.dumps({
            "ok": False,
            "code": "ECLIPSE_KERNEL_OFF" if not kernel_runtime.enabled else "KERNEL_SHADOW_READONLY",
            "message": "kernel must be active to roll back a live declarative asset",
        })

    evolution = asset_evolution()
    try:
        candidate = evolution.get(candidate_id)
    except AssetError as exc:
        return json.dumps({"ok": False, "code": exc.code, "message": exc.message})

    if candidate.status not in (CandidateStatus.APPLIED, CandidateStatus.MEASURED_OK):
        return json.dumps({
            "ok": False,
            "code": "EVOLUTION_STATE",
            "message": f"cannot roll back a {candidate.status.value!r} candidate",
        })

    approvals = getattr(_service, "approvals", None)
    if approvals is None:
        return json.dumps({
            "ok": False,
            "code": "APPROVALS_UNAVAILABLE",
            "message": "approval store unavailable; cannot request rollback",
        })

    data = candidate.to_dict()
    digest = candidate_digest(data)
    run_id = getattr(ctx, "run_id", None) if ctx is not None else None
    approval = approvals.request_kind(
        kind=ROLLBACK_APPROVAL_KIND,
        request_key=candidate_id,
        digest=digest,
        effect="external_action",
        run_id=run_id,
        action_summary=(
            f"Roll back declarative harness fix on {candidate.kind.value} "
            f"{candidate.target!r} (candidate {candidate_id})"
        ),
        risk="medium",
    )
    return json.dumps({
        "ok": True,
        "candidateId": candidate_id,
        "digest": digest,
        "approval": approval,
        "rollbackEndpoint": f"/evolution/assets/{candidate_id}/rollback-approved",
        "status": "awaiting_operator_approval",
    }, indent=2, default=str, sort_keys=True)


async def _rsl_status_handler(args: dict[str, Any], ctx: Any) -> str:
    from ..deps import service as _service  # noqa: PLC0415

    rsl_loop = getattr(_service, "rsl_loop", None)
    rsl_config = getattr(rsl_loop, "config", None) if rsl_loop is not None else None
    rsl_mode = (
        str(getattr(rsl_config, "mode", "") or "").strip().lower()
        or os.environ.get("HARNESS_RSL_MODE", "off").strip().lower()
        or "off"
    )
    rsl_source = getattr(rsl_loop, "_config_source", "env") if rsl_loop is not None else "env"

    kill_switch: dict[str, Any] = {"available": False, "killed": None}
    store = getattr(_service, "store", None)
    if store is not None:
        try:
            from ..self_improvement.autonomy import AutonomyKillSwitch  # noqa: PLC0415

            ks = AutonomyKillSwitch(store)
            status = ks.status()
            kill_switch = {
                "available": True,
                "killed": bool(status.get("paused")),
                "reason": str(status.get("reason") or ""),
            }
        except Exception:  # noqa: BLE001 - honest degradation
            kill_switch = {"available": False, "killed": None}

    evolution = asset_evolution()
    return json.dumps({
        "ok": True,
        "rslMode": rsl_mode,
        "configSource": rsl_source,
        "killSwitch": kill_switch,
        "evolution": evolution.status(),
        "totalCandidates": len(evolution.list()),
    }, indent=2, default=str, sort_keys=True)


_DIAGNOSE_TOOL = ToolDefinition(
    name=DIAGNOSE_TOOL_NAME,
    description=(
        "Diagnose a harness fault by inspecting live kernel status, active services, "
        "evolution status, pending journal intents, and recent asset candidates. Read-only."
    ),
    input_schema={
        "type": "object",
        "properties": {
            "symptom": {"type": "string", "description": "Optional fault symptom description"},
        },
    },
    handler=_diagnose_handler,
    permission="read",
    risk="low",
    timeout_ms=5_000,
    version="1.0.0",
)

_PROPOSE_TOOL = ToolDefinition(
    name=PROPOSE_TOOL_NAME,
    description=(
        "Propose and admit a declarative harness asset mutation (prompt_section, skill, "
        "tool_policy, hook, agent_preset, composition_row, plugin_bundle, memory_policy, "
        "model_route). Validates the schema without applying it live."
    ),
    input_schema={
        "type": "object",
        "required": ["kind", "target", "mutations", "rationale"],
        "properties": {
            "kind": {"type": "string", "description": "Asset kind (e.g. prompt_section, skill, agent_preset, model_route)"},
            "target": {"type": "string", "description": "Target asset id"},
            "mutations": {"type": "array", "description": "List of mutation objects ({op, content, rationale?})"},
            "rationale": {"type": "string", "description": "Why this mutation fixes the diagnosed fault"},
            "evidence_refs": {"type": "array", "items": {"type": "string"}, "description": "Supporting run/span/error ids"},
        },
    },
    handler=_propose_handler,
    permission="write",
    risk="medium",
    effect="write",
    timeout_ms=10_000,
    version="1.0.0",
)

_REQUEST_APPLY_TOOL = ToolDefinition(
    name=REQUEST_APPLY_TOOL_NAME,
    description=(
        "Create a single-use, digest-bound operator approval card to apply an admitted "
        "declarative harness asset candidate. Never applies without operator approval."
    ),
    input_schema={
        "type": "object",
        "required": ["candidate_id"],
        "properties": {
            "candidate_id": {"type": "string", "description": "Admitted or measured_ok candidate id"},
        },
    },
    handler=_request_apply_handler,
    permission="write",
    risk="medium",
    effect="write",
    timeout_ms=5_000,
    version="1.0.0",
)

_ROLLBACK_TOOL = ToolDefinition(
    name=ROLLBACK_TOOL_NAME,
    description=(
        "Create a single-use, digest-bound operator approval card to roll back an applied "
        "declarative harness asset candidate. Never rolls back without operator approval."
    ),
    input_schema={
        "type": "object",
        "required": ["candidate_id"],
        "properties": {
            "candidate_id": {"type": "string", "description": "Applied candidate id to roll back"},
        },
    },
    handler=_rollback_handler,
    permission="write",
    risk="medium",
    effect="write",
    timeout_ms=5_000,
    version="1.0.0",
)

_RSL_STATUS_TOOL = ToolDefinition(
    name=RSL_STATUS_TOOL_NAME,
    description=(
        "Read the live Recursive Self-Improvement Loop (RSL) mode, kill-switch state, "
        "and declarative asset evolution inbox counts. Read-only."
    ),
    input_schema={"type": "object", "properties": {}},
    handler=_rsl_status_handler,
    permission="read",
    risk="low",
    timeout_ms=5_000,
    version="1.0.0",
)


def register_evolution_tools(registry: ToolRegistry) -> None:
    """Register Tier 1 self-repair tools on the shared ToolRegistry (idempotent)."""
    for tool in (_DIAGNOSE_TOOL, _PROPOSE_TOOL, _REQUEST_APPLY_TOOL, _ROLLBACK_TOOL, _RSL_STATUS_TOOL):
        if registry.get(tool.name) is None:
            registry.register(tool)


__all__ = [
    "APPROVAL_KIND",
    "DIAGNOSE_TOOL_NAME",
    "EVOLUTION_READ_TOOL_NAMES",
    "EVOLUTION_TOOL_NAMES",
    "EVOLUTION_WRITE_TOOL_NAMES",
    "PROPOSE_TOOL_NAME",
    "REQUEST_APPLY_TOOL_NAME",
    "ROLLBACK_APPROVAL_KIND",
    "ROLLBACK_TOOL_NAME",
    "RSL_STATUS_TOOL_NAME",
    "candidate_digest",
    "register_evolution_tools",
]
