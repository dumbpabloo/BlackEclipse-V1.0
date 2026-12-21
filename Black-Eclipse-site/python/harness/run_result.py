"""Build a `RunResult` from persisted run rows + lineage checkpoints.

Extracted from `graph.py` so the execution loop stays under its size ratchet;
the runtime/permission/delivery fields come from `turn_state`.
"""

from __future__ import annotations

from typing import Any, Optional

from .schemas import HarnessError, RunResult
from .turn_state import result_contract_fields


def _capability_of(run: dict[str, Any]) -> Optional[dict[str, Any]]:
    from .code.capability import capability_from_verification  # noqa: PLC0415

    return capability_from_verification(run.get("codeVerification"))


def result_from_store(
    run_id: str, status: str, store: Any,
    error: Optional[dict[str, Any]], output: Optional[str] = None,
) -> RunResult:
    run = store.get_run(run_id) or {}
    try:
        from .run_lineage import RunLineage  # noqa: PLC0415

        lineage = RunLineage(store)
        children = lineage.list_child_runs(run_id)
        checkpoints = lineage.list_checkpoints(run_id)
    except Exception:  # noqa: BLE001 - lineage is additive
        children = []
        checkpoints = []
    contract = result_contract_fields(
        run, checkpoints, status=status, error=error,
    )
    return RunResult(
        runId=run_id,
        status=status,  # type: ignore[arg-type]
        output=output if output is not None else run.get("output"),
        error=HarnessError(**error) if error else None,
        parentRunId=run.get("parentRunId"),
        childRunIds=children,
        modelSteps=run.get("modelSteps", 0),
        toolCalls=run.get("toolCalls", 0),
        toolErrors=run.get("toolErrors", 0),
        promptTokens=run.get("promptTokens", 0),
        completionTokens=run.get("completionTokens", 0),
        totalTokens=run.get("totalTokens", 0),
        codeVerification=run.get("codeVerification"),
        autonomy=run.get("autonomy"),
        workspaceId=run.get("workspaceId"),
        capability=_capability_of(run),
        surface=run.get("surface"),
        **contract,
    )


def resume_error(
    run_id: str, code: str, message: str, store: Any, *,
    runtime_id: Optional[str] = None, permission: Optional[str] = None,
) -> RunResult:
    """A structured, non-fresh failure for a bad resume request (Phase 1).

    Never persists a terminal status onto the existing run and never starts a
    fresh run in its place.
    """
    error = HarnessError(code=code, message=message)  # type: ignore[arg-type]
    return RunResult(
        runId=run_id, status="failed", error=error,
        runtimeId=runtime_id or "eclipse-native", permission=permission,
        deliveryState="not_sent", recoveryAction="none",
    )


__all__ = ["result_from_store", "resume_error"]
