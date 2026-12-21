"""Coding-runtime registry and contracts (native runtime foundation)."""

from . import native as _native  # noqa: F401 - registers the native runtime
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
