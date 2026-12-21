"""The native Eclipse coding runtime descriptor.

Native capabilities mirror what the one LangGraph loop and the code subsystem
already provide. Read this as a capability map, not a promise of a new tool or
permission path.
"""

from __future__ import annotations

from .contract import (
    PermissionChoice,
    ReasoningChoice,
    RuntimeCaps,
    RuntimeSpec,
    register_runtime,
)
from ..code.policy import AUTONOMY_PROFILES

NATIVE_RUNTIME_ID = "eclipse-native"

# The three policy profiles are the authority. Their labels are the user-facing
# choices; an external runtime adapter must map onto these, never invent a
# bypass mode of its own.
_PERMISSION_CHOICES: tuple[PermissionChoice, ...] = (
    PermissionChoice(
        id="plan_only",
        label="Plan only",
        description="Read and plan; write/execute/external tools are not bound or callable.",
        autonomy="plan_only",
    ),
    PermissionChoice(
        id="edit_verify",
        label="Edit and verify",
        description="Edit the workspace, run checks, repair; external actions stay gated.",
        autonomy="edit_verify",
    ),
    PermissionChoice(
        id="approve_external",
        label="Approve external",
        description="Also allows external actions after a single-use operator approval.",
        autonomy="approve_external",
    ),
)

_REASONING_CHOICES: tuple[ReasoningChoice, ...] = (
    ReasoningChoice("default", "Default"),
    ReasoningChoice("minimal", "Minimal"),
    ReasoningChoice("low", "Low"),
    ReasoningChoice("medium", "Medium"),
    ReasoningChoice("high", "High"),
)

NATIVE_CODING_RUNTIME = RuntimeSpec(
    id=NATIVE_RUNTIME_ID,
    name="Eclipse Code Agent",
    implementation="native",
    caps=RuntimeCaps(
        steering=True,
        resume=True,
        checkpoints=True,
        compaction=True,
        parallel_reads=True,
        background_notices=True,
        plan_mode=True,
        checkpoint_undo=True,
        code_mode=True,
        delegation=True,
        model_pinning=True,
        requires_model=False,
        approval_mediated=True,
    ),
    permission_choices=_PERMISSION_CHOICES,
    default_permission="edit_verify",
    plan_activation="command",
    reasoning_choices=_REASONING_CHOICES,
    default_reasoning="default",
    one_shot_helper=True,
    failure_causes={
        "PROVIDER_AUTH": "sign_in",
        "PROVIDER_TIMEOUT": "network",
        "PROVIDER_ERROR": "provider",
        "CONTEXT_OVERFLOW": "context_full",
        "MAX_STEPS_EXCEEDED": "budget",
        "RUN_TIMEOUT": "budget",
        "TOOL_BUDGET_EXCEEDED": "budget",
    },
)

# Register at import time. The three autonomy profiles must stay in lockstep
# with code/policy.py; a mismatch is a programming error and fails loudly at
# import instead of silently exposing a dead choice.
if tuple(choice.autonomy for choice in _PERMISSION_CHOICES) != AUTONOMY_PROFILES:
    raise RuntimeError(
        "native runtime permission choices drifted from code.policy.AUTONOMY_PROFILES"
    )

register_runtime(NATIVE_CODING_RUNTIME)

__all__ = ["NATIVE_CODING_RUNTIME", "NATIVE_RUNTIME_ID"]
