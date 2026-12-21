"""Coding-runtime registry and contracts (native runtime foundation)."""

from . import native as _native  # noqa: F401 - registers the native runtime
from .admission import admit_runtime
from .native import (
    NATIVE_CODING_RUNTIME,
    NATIVE_RUNTIME_ID,
    OneShotResult,
    apply_model_pin,
    build_one_shot_request,
    model_pin,
    one_shot_text,
    resolve_native_reasoning,
    run_one_shot,
)
from .contract import (
    PermissionChoice,
    ReasoningChoice,
    RuntimeCaps,
    RuntimeSpec,
    RUNTIMES,
    UnknownRuntime,
    UnsupportedRuntimeOption,
    get_runtime,
    list_runtimes,
    register_runtime,
    resolve_permission,
    resolve_reasoning,
    validate_runtime_id,
)

__all__ = [
    "NATIVE_CODING_RUNTIME",
    "NATIVE_RUNTIME_ID",
    "OneShotResult",
    "PermissionChoice",
    "ReasoningChoice",
    "RuntimeCaps",
    "RuntimeSpec",
    "RUNTIMES",
    "UnknownRuntime",
    "UnsupportedRuntimeOption",
    "admit_runtime",
    "apply_model_pin",
    "build_one_shot_request",
    "get_runtime",
    "list_runtimes",
    "model_pin",
    "one_shot_text",
    "register_runtime",
    "resolve_native_reasoning",
    "resolve_permission",
    "resolve_reasoning",
    "run_one_shot",
    "validate_runtime_id",
]
