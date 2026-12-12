"""One read-only answer to "what happened to run X?" (2026-12-12).

Operators could not tell a still-running goal from a crashed, truncated or
genuinely finished one: `bot_inspect_run` and `get_experiment_status` are
different subsystems, and `list_tasks` returns unrelated work. This module
derives a bounded status report from records the runtime already wrote:

* the run row (status, terminal error, steps, tokens, wall clock),
* the run's events (an explicit `answer.truncated` marker),
* the durable task/goal that owns the run (turn, verdict, report artifact),
* the Artifact Center entries tagged with the run id.

Nothing here is guessed: a fact that was never recorded is `null`.
"""

from __future__ import annotations

import datetime as _dt
from typing import Any, Optional

from .answer_truncation import looks_truncated_text
from .goals.store import GoalStore
from .tasks.store import TaskStore

#: Bounded so one report cannot flood a chat turn or an HTTP response.
MAX_ARTIFACTS = 50
MAX_REASON_CHARS = 800
MAX_TAIL_CHARS = 600


def _events(store: Any, run_id: str) -> list[dict[str, Any]]:
    try:
        return list(store.list_events(run_id) or [])
    except Exception:  # noqa: BLE001 - a missing event log is no events
        return []


def _event_data(event: Any) -> dict[str, Any]:
    data = event.get("data") if isinstance(event, dict) else None
    return data if isinstance(data, dict) else {}


def _truncation_event(events: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    for event in reversed(events):
        if isinstance(event, dict) and event.get("type") == "answer.truncated":
            return _event_data(event)
    return None


def _error_of(run: dict[str, Any]) -> tuple[str, str]:
    raw = run.get("error")
    if isinstance(raw, dict):
        return str(raw.get("code") or ""), str(raw.get("message") or raw.get("detail") or "")
    if isinstance(raw, str) and raw.strip():
        return "", raw.strip()
    return "", ""


def _stop_reason(
    run: dict[str, Any], events: list[dict[str, Any]],
) -> dict[str, Any]:
    """The most specific recorded reason this run stopped, or None."""
    code, message = _error_of(run)
    if code or message:
        return {
            "code": (code or "FAILED")[:120],
            "message": message[:MAX_REASON_CHARS],
            "source": "run.error",
        }
    truncated = _truncation_event(events)
    if truncated:
        return {
            "code": "TRUNCATED",
            "message": str(truncated.get("reason") or "the final answer was cut off")[:MAX_REASON_CHARS],
            "source": "answer.truncated",
        }
    status = str(run.get("status") or "").lower()
    mapping = {
        "created": ("QUEUED", "the run has been created but not started"),
        "running": ("IN_PROGRESS", "the run is still executing"),
        "completed": ("COMPLETED", "the run reported completion"),
        "cancelled": ("CANCELLED", "the run was cancelled"),
        "interrupted": ("INTERRUPTED", "the run was interrupted"),
    }
    if status in mapping:
        stop_code, note = mapping[status]
        return {"code": stop_code, "message": note, "source": "run.status"}
    return None


def _parse_iso(value: Any) -> Optional[_dt.datetime]:
    if not isinstance(value, str) or not value:
        return None
    try:
        return _dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _wall_clock_ms(run: dict[str, Any]) -> Optional[int]:
    start = _parse_iso(run.get("startedAt") or run.get("createdAt"))
    end = _parse_iso(run.get("finishedAt"))
    if start is None or end is None:
        return None
    try:
        return max(0, int((end - start).total_seconds() * 1000))
    except TypeError:  # one is naive, one aware
        return None


def _artifacts(
    run: dict[str, Any], run_id: str, artifacts_service: Any,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(item: dict[str, Any]) -> None:
        key = str(item.get("id") or item.get("uri") or item.get("path") or "")
        if key and key not in seen:
            seen.add(key)
            out.append(item)

    verification = run.get("codeVerification")
    if isinstance(verification, dict):
        for item in (verification.get("artifacts") or [])[:MAX_ARTIFACTS]:
            if isinstance(item, dict):
                add({
                    "id": item.get("id"),
                    "uri": item.get("uri") or item.get("path"),
                    "label": item.get("label"),
                    "kind": item.get("kind"),
                })
    if artifacts_service is not None and run_id:
        try:
            from .artifacts.model import ListArtifactsQuery  # noqa: PLC0415

            page = artifacts_service.list(
                ListArtifactsQuery(run_id=run_id, limit=MAX_ARTIFACTS)
            )
            for artifact in getattr(page, "artifacts", []) or []:
                add({
                    "id": getattr(artifact, "id", None),
                    "name": getattr(artifact, "name", None),
                    "category": getattr(
                        getattr(artifact, "category", None), "value", None
                    ),
                    "sizeBytes": getattr(artifact, "size_bytes", None),
                })
        except Exception:  # noqa: BLE001 - a catalog miss is no artifacts
            pass
    return out[:MAX_ARTIFACTS]


def _task_info(task_manager: Any, task_id: Optional[str]) -> Optional[dict[str, Any]]:
    if task_manager is None or not task_id:
        return None
    try:
        task = task_manager.get_task(task_id)
    except Exception:  # noqa: BLE001 - a missing task is not a failure of the report
        return None
    if task is None:
        return None
    return {
        "taskId": task.id,
        "status": task.status.value,
        "error": str(task.error or "")[:MAX_REASON_CHARS] or None,
        "errorClass": task.error_class,
        "attempts": int(getattr(task, "retry_count", 0) or 0),
        "progress": int(getattr(task, "progress", 0) or 0),
    }


def _goal_info(store: Any, task_id: Optional[str], run_id: str) -> Optional[dict[str, Any]]:
    try:
        goals = GoalStore(store)
        goal = goals.goal_for_task(task_id) if task_id else None
        if goal is None:
            # C4 goals map a run directly; W4 goals map through their task.
            block = goals.goal_for_run(run_id)
            return block
    except Exception:  # noqa: BLE001 - no goal record is None, not an error
        return None
    if goal is None:
        return None
    verdict = goal.last_verdict if isinstance(goal.last_verdict, dict) else {}
    return {
        "goalId": goal.id,
        "status": goal.status,
        "objective": str(goal.objective or "")[:300],
        "turn": int(goal.used_turns or 0),
        "maxTurns": int(goal.max_turns or 0),
        "verdict": verdict.get("verdict"),
        "reason": str(verdict.get("reason") or "")[:MAX_REASON_CHARS] or None,
        "reportArtifact": verdict.get("reportArtifact"),
    }


def build_run_report(
    run_id: str,
    store: Any,
    *,
    run: Optional[dict[str, Any]] = None,
    events: Optional[list[dict[str, Any]]] = None,
    task_manager: Any = None,
    artifacts_service: Any = None,
) -> Optional[dict[str, Any]]:
    """The bounded status report for one run, or None when the run is unknown."""
    if store is None or not run_id:
        return None
    run = run if isinstance(run, dict) else store.get_run(run_id)
    if not run:
        return None
    events = list(events) if events is not None else _events(store, run_id)
    output = str(run.get("output") or "")
    truncation = _truncation_event(events)
    error_code, _error_message = _error_of(run)
    answer_truncated = bool(truncation) or error_code == "TRUNCATED" or looks_truncated_text(output)
    task_id: Optional[str] = None
    task_store = getattr(task_manager, "_store", None)
    if task_store is None and hasattr(task_manager, "task_id_for_run"):
        task_store = task_manager
    if task_store is not None:
        try:
            task_id = task_store.task_id_for_run(run_id)
        except Exception:  # noqa: BLE001 - no task is None
            task_id = None
    context = run.get("context") if isinstance(run.get("context"), dict) else {}
    return {
        "runId": run_id,
        "status": run.get("status"),
        "stopReason": _stop_reason(run, events),
        "answer": {
            "present": bool(output.strip()),
            # A run can be completed yet carry a cut-off answer written before
            # this detector existed; report both facts honestly.
            "truncated": answer_truncated,
            "chars": len(output),
            "tail": output[-MAX_TAIL_CHARS:] if output else "",
        },
        "usage": {
            "modelSteps": int(run.get("modelSteps") or 0),
            "toolCalls": int(run.get("toolCalls") or 0),
            "toolErrors": int(run.get("toolErrors") or 0),
            "promptTokens": int(run.get("promptTokens") or 0),
            "completionTokens": int(run.get("completionTokens") or 0),
            "totalTokens": int(run.get("totalTokens") or 0),
            "wallClockMs": _wall_clock_ms(run),
        },
        "outputBudget": {
            "outputChars": len(output),
            "completionTokens": int(run.get("completionTokens") or 0),
            "maxOutputTokens": context.get("maxOutputTokens") or context.get("max_tokens"),
        },
        "task": _task_info(task_manager, task_id),
        "goal": _goal_info(store, task_id, run_id),
        "artifacts": _artifacts(run, run_id, artifacts_service),
        "createdAt": run.get("createdAt"),
        "startedAt": run.get("startedAt"),
        "finishedAt": run.get("finishedAt"),
    }


async def run_inspect_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    """The `run_inspect` tool handler."""
    import json  # noqa: PLC0415

    run_id = str((args or {}).get("runId") or "").strip()
    store = getattr(ctx, "memory_store", None)
    if store is None or not run_id:
        return (
            "UNAVAILABLE: a run id and the harness store are required.",
            {"status": "UNAVAILABLE", "runId": run_id or None},
        )
    manager = None
    try:
        from .tasks.manager import TaskManager  # noqa: PLC0415

        manager = TaskManager(TaskStore(store))
    except Exception:  # noqa: BLE001 - task/goal blocks are optional
        manager = None
    report = build_run_report(
        run_id, store, task_manager=manager,
        artifacts_service=getattr(ctx, "artifact_service", None),
    )
    if report is None:
        return (
            f"NOT FOUND: no run with id {run_id!r}.",
            {"status": "NOT_FOUND", "runId": run_id},
        )
    stop = report.get("stopReason") or {}
    text = (
        f"Run {run_id}: {report.get('status')} "
        f"(stop: {stop.get('code') or 'unknown'}). "
        f"Steps {report['usage']['modelSteps']}, "
        f"tools {report['usage']['toolCalls']}, "
        f"tokens {report['usage']['totalTokens']}, "
        f"answer {report['answer']['chars']} chars"
        f"{' (TRUNCATED)' if report['answer']['truncated'] else ''}."
    )
    return text, {"status": "OK", **report}


def register_run_inspect_tool(registry: Any) -> None:
    """Register the read-only `run_inspect` tool on the ONE registry."""
    from .tools import ToolDefinition  # noqa: PLC0415 - avoid a module cycle

    if registry.get("run_inspect") is not None:
        return
    registry.register(ToolDefinition(
        name="run_inspect",
        description=(
            "Inspect one run by id: status, stop reason, steps/tokens/tool calls, "
            "wall clock, output size + truncation flag, the owning task/goal "
            "verdict and the artifacts it produced. Read-only."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "runId": {"type": "string", "description": "The run id to inspect."},
            },
            "required": ["runId"],
        },
        handler=run_inspect_tool,
        permission="read",
        risk="none",
        timeout_ms=5_000,
    ))


__all__ = [
    "build_run_report",
    "register_run_inspect_tool",
    "run_inspect_tool",
]
