"""Run-deadline settlement helpers (kept out of `graph.py`'s size budget).

The agent loop stays wiring-only: these helpers compute reserve-aware model
budgets, settle a timeout with a deterministic partial answer, attach that
partial answer when finalization fails, inject durable background-job notices,
and persist a failed run's outcome (including its partial output).
"""

from __future__ import annotations

from typing import Any, Optional

from .history import _context_budget_blob
from .persistence import now_iso
from .run_flags import with_flags
from .run_lease import fenced_update_run
from .run_result import result_from_store
from .turn_finalization import FINAL_GRACE_S, build_timeout_partial_answer


def model_call_timeout(
    *, deadline: Any, finalizing: bool, model_timeout_s: float, reserve_s: float,
) -> float:
    """Timeout for one model call: reserve-aware, grace-aware when finalizing."""
    if finalizing:
        return max(0.1, float(deadline.final_budget(FINAL_GRACE_S)))
    return min(
        float(model_timeout_s),
        max(0.1, float(deadline.work_budget(reserve_s))),
    )


async def settle_timeout(
    *,
    request: Any,
    state: dict[str, Any],
    step: int,
    emitter: Any,
    emit_step_completed: Any,
    code: str,
    message: str,
    reason: str,
) -> dict[str, Any]:
    """Terminal timeout state with a deterministic non-empty partial answer."""
    error = {"code": code, "message": message}
    partial = build_timeout_partial_answer(request, state)
    await emit_step_completed(step, status="failed", error=error)
    await emitter.emit("run.partial", {
        "reason": reason, "error": error, "outputChars": len(partial),
    })
    await emitter.emit("run.failed", {"error": error, "partial": partial})
    return {
        **state, "step": step, "error": error, "timeout_partial": partial,
    }


async def attach_finalization_partial(
    *, request: Any, settled: Any, emitter: Any,
) -> Any:
    """If the forced final turn failed, attach a deterministic partial answer."""
    if not isinstance(settled, dict) or not settled.get("error"):
        return settled
    error = dict(settled.get("error") or {})
    partial = build_timeout_partial_answer(request, settled)
    await emitter.emit("run.partial", {
        "reason": "finalization_failed", "error": error,
        "outputChars": len(partial),
    })
    return {**settled, "timeout_partial": partial}


def partial_output(final_state: dict[str, Any]) -> Optional[str]:
    value = final_state.get("timeout_partial")
    if isinstance(value, str) and value.strip():
        return value
    return None


def inject_notices(state: dict[str, Any], store: Any, request: Any) -> dict[str, Any]:
    """Inject pending session-linked background job notices at a step boundary."""
    try:
        from .session_job_notices import inject_into_state  # noqa: PLC0415

        return inject_into_state(state, store, getattr(request, "sessionId", None))
    except Exception:  # noqa: BLE001 - a notice is additive, never fatal
        return state


async def settle_failed_run(
    *,
    request: Any,
    store: Any,
    runtime_id: Optional[str],
    final_state: dict[str, Any],
    plan_runtime: Any,
    emitter: Any,
    memory_service: Any,
    skill_registry: Any,
    budget: Any,
    retry_budget: Any,
    flags_snapshot: Any,
    post_run_analysis: Any,
    log: Any,
):
    """Persist a failed run, including any deterministic timeout partial."""
    from .graph_context import close_case_uses  # noqa: PLC0415
    from .models import context_overflow_error  # noqa: PLC0415
    from .run_recovery import is_context_overflow  # noqa: PLC0415

    if plan_runtime is not None:
        try:
            plan_runtime.settle(request.runId, ok=False)
        except Exception as _exc:  # noqa: BLE001
            log.debug("suppressed non-fatal error at graph.py:%d: %s", 2387, _exc)
    err = dict(final_state["error"])
    partial = partial_output(final_state)
    context_blob = _context_budget_blob(
        retry_budget or budget, request, kind="overflow",
        retried=retry_budget is not None,
    )
    context_blob = with_flags(context_blob, flags_snapshot)
    if is_context_overflow(err):
        window = getattr(retry_budget or budget, "window", None)
        _code, message = context_overflow_error(
            request.modelSettings.provider, request.modelSettings.model,
            window, retried=retry_budget is not None,
        )
        err["message"] = message
        fenced_update_run(
            store, request.runId, runtime_id=runtime_id, status="failed",
            error=err, finishedAt=now_iso(), context=context_blob,
            **({"output": partial} if partial else {}),
        )
        await emitter.emit("run.failed", {"error": err})
    else:
        fenced_update_run(
            store, request.runId, runtime_id=runtime_id, status="failed",
            error=err, finishedAt=now_iso(),
            **({"output": partial} if partial else {}),
        )
    try:
        close_case_uses(request, memory_service, ok=False)
    except Exception as _exc:  # noqa: BLE001 - settling must never break the terminal path
        log.debug("suppressed non-fatal error at graph.py:%d: %s", 2419, _exc)
    await post_run_analysis(request.runId, store, memory_service, skill_registry)
    result = result_from_store(request.runId, "failed", store, err, partial)
    result.context = context_blob
    return result


__all__ = [
    "attach_finalization_partial",
    "inject_notices",
    "model_call_timeout",
    "partial_output",
    "settle_failed_run",
    "settle_timeout",
]
