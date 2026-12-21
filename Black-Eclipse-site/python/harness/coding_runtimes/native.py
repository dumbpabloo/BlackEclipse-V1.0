"""The native Eclipse coding runtime descriptor.

Native capabilities mirror what the one LangGraph loop and the code subsystem
already provide. Read this as a capability map, not a promise of a new tool or
permission path.
"""

from __future__ import annotations

import asyncio
import hashlib
from dataclasses import dataclass
from typing import Any, Optional

from .contract import (
    PermissionChoice,
    ReasoningChoice,
    RuntimeCaps,
    RuntimeSpec,
    UnsupportedRuntimeOption,
    register_runtime,
    resolve_reasoning,
)
from ..code.policy import AUTONOMY_PROFILES

NATIVE_RUNTIME_ID = "eclipse-native"
MAX_ONE_SHOT_PROMPT_CHARS = 12_000
ONE_SHOT_SYSTEM_PROMPT = (
    "You are a concise one-shot Eclipse helper. Return only the requested "
    "short text. You have no tools."
)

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


def resolve_native_reasoning(level: Optional[str]) -> Optional[str]:
    """Validate a native reasoning-level id and map `default` to no override.

    `ModelSettings.reasoning_effort` accepts only concrete levels; the runtime
    menu keeps `default` as the explicit "use provider default" choice.
    """
    resolved = resolve_reasoning(NATIVE_CODING_RUNTIME, level)
    if resolved in (None, "default"):
        return None
    return resolved


def model_pin(
    settings: Any, *, settings_revision: Optional[int] = None,
) -> dict[str, Any]:
    """A bounded, secret-free pin of the selected provider/model.

    `base_url`, credentials and headers are deliberately excluded: the pin is a
    provenance/settings-revision witness stored on checkpoints, never a secret
    or a second model client configuration.
    """
    provider = str(getattr(settings, "provider", "") or "").strip()
    model = str(getattr(settings, "model", "") or "").strip()
    if not provider or not model:
        raise ValueError("a model pin needs both provider and model")
    revision = int(settings_revision) if settings_revision is not None else None
    raw = f"{provider}|{model}|{revision if revision is not None else ''}"
    return {
        "provider": provider,
        "model": model,
        "settingsRevision": revision,
        "digest": hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16],
    }


def apply_model_pin(settings: Any, pin: Optional[dict[str, Any]]) -> Any:
    """Re-pin provider/model on a copy of `ModelSettings` (never mutates it)."""
    if not isinstance(pin, dict):
        return settings
    provider = str(pin.get("provider") or "").strip()
    model = str(pin.get("model") or "").strip()
    if not provider or not model:
        return settings
    return settings.model_copy(update={"provider": provider, "model": model})


@dataclass(frozen=True)
class OneShotResult:
    """The plain outcome of a one-shot helper turn over the existing runtime."""

    runId: str  # noqa: N815
    status: str
    output: Optional[str] = None
    errorCode: Optional[str] = None  # noqa: N815
    runtimeId: str = NATIVE_RUNTIME_ID  # noqa: N815
    deliveryState: Optional[str] = None  # noqa: N815
    recoveryAction: Optional[str] = None  # noqa: N815

    def to_dict(self) -> dict[str, Any]:
        return {
            "runId": self.runId,
            "status": self.status,
            "output": self.output,
            "errorCode": self.errorCode,
            "runtimeId": self.runtimeId,
            "deliveryState": self.deliveryState,
            "recoveryAction": self.recoveryAction,
        }


def build_one_shot_request(
    *,
    run_id: str,
    prompt: str,
    model_settings: Any,
    callback_base_url: str = "",
    callback_token: Optional[str] = None,
    system_prompt: str = ONE_SHOT_SYSTEM_PROMPT,
    reasoning_level: Optional[str] = None,
    max_steps: int = 1,
    session_id: Optional[str] = None,
    parent_run_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    settings_revision: Optional[int] = None,
    runtime_id: str = NATIVE_RUNTIME_ID,
) -> Any:
    """Build a bounded, tool-less helper turn for the EXISTING graph.

    Titles, watcher looks and compaction summaries use this instead of a second
    model client or agent loop. The request is plan-only with an explicit empty
    tool surface; it cannot read files, call tools or widen autonomy.
    """
    from ..schemas import AgentConfig, RunInput, RunRequest  # noqa: PLC0415

    text = str(prompt or "").strip()
    if not text:
        raise ValueError("one-shot prompt must not be blank")
    if len(text) > MAX_ONE_SHOT_PROMPT_CHARS:
        raise ValueError(
            f"one-shot prompt exceeds {MAX_ONE_SHOT_PROMPT_CHARS} characters"
        )
    from .contract import get_runtime  # noqa: PLC0415

    spec = get_runtime(runtime_id)
    level = resolve_reasoning(spec, reasoning_level)
    effort = None if level in (None, "default") else level
    settings = model_settings
    if effort is not None:
        settings = settings.model_copy(update={"reasoning_effort": effort})
    steps = max(1, min(int(max_steps), 2))
    return RunRequest(
        runId=run_id,
        runtimeId=spec.id,
        permission="plan_only",
        settingsRevision=settings_revision,
        input=RunInput(query=text),
        agent=AgentConfig(
            id="one-shot-helper",
            name="One-shot helper",
            systemPrompt=system_prompt or ONE_SHOT_SYSTEM_PROMPT,
            tools=[],
            maxSteps=steps,
            maxToolCalls=0,
        ),
        modelSettings=settings,
        allowedTools=[],
        autonomy="plan_only",
        callbackBaseUrl=callback_base_url,
        callbackToken=callback_token,
        sessionId=session_id,
        parentRunId=parent_run_id,
        workflowId=workflow_id,
        liveSurface=False,
    )


async def one_shot_text(
    *, prompt: str, model_settings: Any, timeout_s: float = 20.0,
    task: str = "background_task",
) -> str:
    """One bounded, tool-less text completion over the existing ModelRuntime.

    Used by compaction summaries (and available to watcher looks) instead of a
    second model client. The model is never bound to tools; any error propagates
    to the caller, which fails closed to its deterministic skeleton.
    """
    text = str(prompt or "").strip()
    if not text:
        return ""
    from langchain_core.messages import HumanMessage  # noqa: PLC0415

    from ..model_runtime import get_runtime  # noqa: PLC0415
    from ..model_stream import message_text  # noqa: PLC0415
    from ..models import build_chat_model  # noqa: PLC0415

    runtime = get_runtime()
    resolution = runtime.resolve_for_run(model_settings, task=task)
    model = runtime.build(
        resolution.settings, builder=build_chat_model, adapter=resolution.adapter,
    )
    response = await asyncio.wait_for(
        model.ainvoke([HumanMessage(content=text)]),
        timeout=max(1.0, float(timeout_s)),
    )
    return message_text(response).strip()


async def run_one_shot(
    runner: Any,
    *,
    run_id: str,
    prompt: str,
    model_settings: Any,
    **kwargs: Any,
) -> OneShotResult:
    """Execute a one-shot helper through the caller's existing run executor.

    `runner` is the service's `run(RunRequest) -> RunResult` callable. This
    module never instantiates a provider or starts a loop of its own.
    """
    request = build_one_shot_request(
        run_id=run_id, prompt=prompt, model_settings=model_settings, **kwargs,
    )
    result = await runner(request)
    error = getattr(result, "error", None)
    return OneShotResult(
        runId=getattr(result, "runId", run_id),
        status=str(getattr(result, "status", "failed") or "failed"),
        output=getattr(result, "output", None),
        errorCode=getattr(error, "code", None) if error is not None else None,
        runtimeId=str(getattr(result, "runtimeId", None) or NATIVE_RUNTIME_ID),
        deliveryState=getattr(result, "deliveryState", None),
        recoveryAction=getattr(result, "recoveryAction", None),
    )


__all__ = [
    "MAX_ONE_SHOT_PROMPT_CHARS",
    "NATIVE_CODING_RUNTIME",
    "NATIVE_RUNTIME_ID",
    "ONE_SHOT_SYSTEM_PROMPT",
    "OneShotResult",
    "apply_model_pin",
    "build_one_shot_request",
    "model_pin",
    "one_shot_text",
    "resolve_native_reasoning",
    "run_one_shot",
]
