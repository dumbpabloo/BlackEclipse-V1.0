"""Coding-runtime admission (W0) — validate options before any side effect.

Kept outside `graph.py` so the execution loop stays under its size ratchet. The
helper only validates/maps a request's runtime, permission and reasoning option;
it never grants a tool, path or effect. Unknown runtime/options return a
structured `HarnessError(code="INVALID_INPUT")` and the caller must not create
a run row, emit an event or call a tool.
"""

from __future__ import annotations

from typing import Any, Optional

from .contract import (
    UnsupportedRuntimeOption,
    UnknownRuntime,
    get_runtime,
    resolve_permission,
    resolve_reasoning,
)


def admit_runtime(request: Any) -> Optional[Any]:
    """Resolve runtime/permission/reasoning on `request`; return an error or None.

    On success the request carries the canonical native runtime id, the mapped
    autonomy profile and the matching permission choice id. On failure the
    request is left for the caller's honest `not_sent` failure result.
    """
    from ..schemas import HarnessError  # noqa: PLC0415 - keep module light at boot

    try:
        runtime = get_runtime(getattr(request, "runtimeId", None))
        permission = getattr(request, "permission", None)
        autonomy = getattr(request, "autonomy", None)
        if permission is not None:
            chosen = resolve_permission(runtime, permission=permission)
            if (
                autonomy is not None
                and str(autonomy).strip()
                and str(autonomy).strip() != chosen
            ):
                raise UnsupportedRuntimeOption(runtime.id, "autonomy", autonomy)
            request.autonomy = chosen
        elif autonomy is not None:
            resolve_permission(runtime, autonomy=autonomy)
        elif runtime.permission_choices and getattr(request, "runtimeId", None) is not None:
            # An explicitly selected runtime without a profile gets its declared
            # default. A legacy run with no runtimeId/autonomy stays unset.
            default = runtime.default_permission_choice()
            if default is not None:
                request.autonomy = default.autonomy
        request.runtimeId = runtime.id
        if getattr(request, "permission", None) is None:
            request.permission = next(
                (
                    choice.id for choice in runtime.permission_choices
                    if choice.autonomy == getattr(request, "autonomy", None)
                ),
                None,
            )
        settings = getattr(request, "modelSettings", None)
        resolve_reasoning(
            runtime, getattr(settings, "reasoning_effort", None)
        )
    except (UnknownRuntime, UnsupportedRuntimeOption) as exc:
        return HarnessError(code="INVALID_INPUT", message=str(exc))
    return None


__all__ = ["admit_runtime"]
