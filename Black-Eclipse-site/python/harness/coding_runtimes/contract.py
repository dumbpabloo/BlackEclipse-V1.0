"""Coding-runtime contracts for the Eclipse harness.

This module is the native-runtime foundation adapted from OpenResearch's
`agents-contract` shape. It is deliberately small and data-only: a runtime
describes its capabilities and the options a caller may select; it grants
nothing. Every permission, path and effect decision still goes through
`code/policy.py` and `security/gateway.py`.

Adding a runtime (for example a future external CLI adapter) is adding one
`RuntimeSpec` to the registry. The graph remains the ONE agent loop; a runtime
spec never starts a second loop, scheduler or approval path.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Optional


@dataclass(frozen=True)
class PermissionChoice:
    """One selectable permission profile, mapped 1:1 to an autonomy profile."""

    id: str
    label: str
    description: str
    autonomy: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "description": self.description,
            "autonomy": self.autonomy,
        }


@dataclass(frozen=True)
class ReasoningChoice:
    """One reasoning-level choice exposed by the runtime."""

    id: str
    label: str
    description: Optional[str] = None

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {"id": self.id, "label": self.label}
        if self.description:
            data["description"] = self.description
        return data


@dataclass(frozen=True)
class RuntimeCaps:
    """Capabilities the runtime actually provides.

    These flags are descriptive facts for callers/UI; they are not a grant.
    """

    steering: bool = True
    resume: bool = True
    checkpoints: bool = True
    compaction: bool = True
    parallel_reads: bool = True
    background_notices: bool = True
    plan_mode: bool = True
    checkpoint_undo: bool = True
    code_mode: bool = True
    delegation: bool = True
    model_pinning: bool = True
    requires_model: bool = False
    approval_mediated: bool = True

    def to_dict(self) -> dict[str, bool]:
        return {
            "steering": self.steering,
            "resume": self.resume,
            "checkpoints": self.checkpoints,
            "compaction": self.compaction,
            "parallelReads": self.parallel_reads,
            "backgroundNotices": self.background_notices,
            "planMode": self.plan_mode,
            "checkpointUndo": self.checkpoint_undo,
            "codeMode": self.code_mode,
            "delegation": self.delegation,
            "modelPinning": self.model_pinning,
            "requiresModel": self.requires_model,
            "approvalMediated": self.approval_mediated,
        }


@dataclass(frozen=True)
class RuntimeSpec:
    """One coding runtime's declared identity, capabilities and option menu."""

    id: str
    name: str
    caps: RuntimeCaps = field(default_factory=RuntimeCaps)
    permission_choices: tuple[PermissionChoice, ...] = ()
    default_permission: str = "edit_verify"
    plan_activation: str = "command"  # "command" | "permission"
    reasoning_choices: tuple[ReasoningChoice, ...] = ()
    default_reasoning: str = "default"
    one_shot_helper: bool = True
    failure_causes: Mapping[str, str] = field(default_factory=dict)
    implementation: str = "native"  # which adapter owns it; only "native" ships today

    def permission(self, choice_id: Optional[str]) -> Optional[PermissionChoice]:
        if not choice_id:
            return None
        for choice in self.permission_choices:
            if choice.id == choice_id:
                return choice
        return None

    def default_permission_choice(self) -> Optional[PermissionChoice]:
        return self.permission(self.default_permission)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "implementation": self.implementation,
            "capabilities": self.caps.to_dict(),
            "permissions": [choice.to_dict() for choice in self.permission_choices],
            "defaultPermission": self.default_permission,
            "planActivation": self.plan_activation,
            "reasoningLevels": [choice.to_dict() for choice in self.reasoning_choices],
            "defaultReasoning": self.default_reasoning,
            "oneShotHelper": self.one_shot_helper,
            "failureCauses": dict(self.failure_causes),
        }


class UnknownRuntime(ValueError):
    """A requested runtime id is not registered."""

    code = "RUNTIME_UNKNOWN"

    def __init__(self, runtime_id: str) -> None:
        super().__init__(f"unknown coding runtime {runtime_id!r}")
        self.runtime_id = runtime_id


class UnsupportedRuntimeOption(ValueError):
    """A runtime was selected with an option it does not offer."""

    code = "RUNTIME_OPTION_UNSUPPORTED"

    def __init__(self, runtime_id: str, option: str, value: Any) -> None:
        super().__init__(
            f"runtime {runtime_id!r} does not support {option}={value!r}"
        )
        self.runtime_id = runtime_id
        self.option = option
        self.value = value


# Registry is populated by `native.py` at import time and can be extended by a
# future adapter without touching the graph.
RUNTIMES: dict[str, RuntimeSpec] = {}


def register_runtime(spec: RuntimeSpec) -> RuntimeSpec:
    if not spec.id or spec.id in RUNTIMES:
        raise ValueError(f"invalid or duplicate runtime id {spec.id!r}")
    RUNTIMES[spec.id] = spec
    return spec


def get_runtime(runtime_id: Optional[str]) -> RuntimeSpec:
    key = str(runtime_id or "eclipse-native").strip() or "eclipse-native"
    spec = RUNTIMES.get(key)
    if spec is None:
        raise UnknownRuntime(key)
    return spec


def list_runtimes() -> list[dict[str, Any]]:
    return [spec.to_dict() for spec in RUNTIMES.values()]


def validate_runtime_id(runtime_id: Optional[str]) -> str:
    """Return the canonical runtime id or raise `UnknownRuntime`."""
    return get_runtime(runtime_id).id


def resolve_permission(
    spec: RuntimeSpec, *, permission: Optional[str] = None,
    autonomy: Optional[str] = None,
) -> str:
    """Resolve one permission choice to an Eclipse autonomy profile.

    `autonomy` is the internal, authoritative profile used by `code/policy.py`.
    A caller may name a runtime permission choice; an unknown value is refused
    rather than silently falling back. A bare `autonomy` is accepted only when
    the runtime offers a choice that maps to it.
    """
    known_autonomies = {choice.autonomy for choice in spec.permission_choices}
    if permission is not None and str(permission).strip():
        choice = spec.permission(str(permission).strip())
        if choice is None:
            raise UnsupportedRuntimeOption(spec.id, "permission", permission)
        return choice.autonomy
    if autonomy is not None and str(autonomy).strip():
        value = str(autonomy).strip()
        if value not in known_autonomies:
            raise UnsupportedRuntimeOption(spec.id, "autonomy", value)
        return value
    default = spec.default_permission_choice()
    return default.autonomy if default is not None else "edit_verify"


def resolve_reasoning(spec: RuntimeSpec, reasoning: Optional[str]) -> Optional[str]:
    """Validate a reasoning-level id against the runtime's options."""
    value = str(reasoning or "").strip()
    if not value:
        return None
    allowed = {choice.id for choice in spec.reasoning_choices}
    if allowed and value not in allowed:
        raise UnsupportedRuntimeOption(spec.id, "reasoningLevel", value)
    return value


__all__ = [
    "PermissionChoice",
    "ReasoningChoice",
    "RuntimeCaps",
    "RuntimeSpec",
    "RUNTIMES",
    "UnknownRuntime",
    "UnsupportedRuntimeOption",
    "get_runtime",
    "list_runtimes",
    "register_runtime",
    "resolve_permission",
    "resolve_reasoning",
    "validate_runtime_id",
]
