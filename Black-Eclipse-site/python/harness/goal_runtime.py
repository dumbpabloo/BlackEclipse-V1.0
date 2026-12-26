"""Durable-by-default goal runtime (round 4, W8.2).

The chat path no longer leaves "is this a durable task?" to the model's
discretion. Before a chat run executes, a deterministic intake (`tasks/goal.py`)
decides: a long-horizon, multi-deliverable or resumable request is turned into a
durable goal task and THIS run becomes its first attempt; a single short result
stays a single turn. After the run, the task-type verifier settles the durable
task — verified completion, or a bounded repair attempt re-queued for the
scheduler (the product loop continues beyond the chat turn).

One runtime, no second loop: the run itself is unchanged (`service.run` /
`run_background`), the task is created and settled through the EXISTING
`TaskManager`/verifier, and a task-dispatched run (source `task-scheduler`) is
never wrapped again — that would recurse.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional

from .tasks.goal import intake_goal
from .tasks.model import (
    CreatePlanInput,
    CreateTaskInput,
    CriterionState,
    TaskStatus,
)
from .tasks.verification import verify_task

log = logging.getLogger("harness.goal_runtime")

#: Run-result blobs the verifier may read as evidence (mirrors the task
#: executor's set — the same evidence, whichever path ran the work).
_EVIDENCE_KEYS: tuple[str, ...] = (
    "codeVerification", "research", "documents", "images", "vision", "capability",
)


def is_chat_run(request: Any) -> bool:
    """Whether this request is an ordinary chat turn (not a task dispatch)."""
    ctx = getattr(getattr(request, "input", None), "context", None) or {}
    if str(ctx.get("source") or "") == "task-scheduler":
        return False
    return not ctx.get("taskId")


def _model_settings_snapshot(request: Any) -> dict[str, Any]:
    """The request's provider/model routing, WITHOUT the credential.

    A chat turn runs with the operator's configured model; the queued repair
    attempts the scheduler runs later must use the same route instead of the
    env default (ollama/llama3.1 on a desktop with no local model running).
    The key is never persisted; `_task_model_settings` resolves it from the
    provider env or the front door vault at run time.
    """
    settings = getattr(request, "modelSettings", None) or getattr(
        request, "model_settings", None
    )
    if settings is None:
        return {}
    if hasattr(settings, "model_dump"):
        data = settings.model_dump(by_alias=True)
    elif isinstance(settings, dict):
        data = dict(settings)
    else:
        data = {
            "provider": getattr(settings, "provider", None),
            "model": getattr(settings, "model", None),
            "baseUrl": getattr(settings, "base_url", None),
        }
    snapshot: dict[str, Any] = {}
    for key in ("provider", "model", "baseUrl"):
        value = data.get(key)
        if value:
            snapshot[key] = value
    if not (snapshot.get("provider") and snapshot.get("model")):
        return {}
    return snapshot


def maybe_start_goal(service: Any, request: Any) -> Optional[dict[str, Any]]:
    """Create the durable goal task for a durable chat request, or return None.

    The run itself becomes the task's first attempt (`start_task(run_id=…)`), so
    nothing executes twice. Returns `{"taskId", "planId", "taskType",
    "durableReason"}` and records `goalTaskId` on the request context so the
    settlement step knows what to close.
    """
    manager = getattr(service, "tasks", None)
    if manager is None or not is_chat_run(request):
        return None
    query = str(getattr(getattr(request, "input", None), "query", "") or "").strip()
    if not query:
        return None
    context = getattr(getattr(request, "input", None), "context", None)
    if isinstance(context, dict) and context.get("goalTaskId"):
        return None
    # Creating/configuring bots, rooms or schedules is a single action, not a
    # durable finance research goal. Wrapping it as a goal made the verifier
    # demand provenance evidence the bot-creation result cannot carry, so the
    # scheduler retried the same prompt in the background and emitted duplicate
    # approval cards long after the chat turn finished.
    from .quant_intent import is_automation_authoring_turn, is_visual_authoring_turn  # noqa: PLC0415

    if is_automation_authoring_turn(query) or is_visual_authoring_turn(query):
        return None
    try:
        intake = intake_goal(query)
        if not intake.durable:
            return None
        plan_metadata: dict[str, Any] = {"source": "chat-goal"}
        pinned = _model_settings_snapshot(request)
        if pinned:
            plan_metadata["modelSettings"] = pinned
        plan = manager.create_plan(CreatePlanInput(
            name=intake.title, objective=intake.contract.objective,
            description=intake.contract.objective, metadata=plan_metadata,
        ))
        task = manager.create_task(CreateTaskInput(
            title=intake.title, plan_id=plan.id,
            objective=intake.contract.objective,
            description=intake.contract.objective,
            task_type=intake.task_type, goal_contract=intake.contract,
        ))
        manager.start_plan(plan.id)
        manager.start_task(task.id, run_id=str(getattr(request, "runId", "") or "") or None)
        if isinstance(context, dict):
            context["goalTaskId"] = task.id
        return {
            "taskId": task.id, "planId": plan.id,
            "taskType": intake.task_type.value,
            "durableReason": intake.durable_reason,
        }
    except Exception:  # noqa: BLE001 - goal tracking must never block the run
        log.warning("goal task creation failed", exc_info=True)
        return None


def _dumped(result: Any) -> dict[str, Any]:
    if hasattr(result, "model_dump"):
        return result.model_dump()
    if isinstance(result, dict):
        return dict(result)
    return {}


def settle_goal(service: Any, request: Any, result: Any) -> Optional[dict[str, Any]]:
    """Settle the durable goal task after the chat run finished.

    Verified completion only when the task-type verifier passes; otherwise the
    task is re-queued (TODO) with the missing evidence named, so the EXISTING
    scheduler continues the product loop with a bounded repair attempt.
    """
    manager = getattr(service, "tasks", None)
    if manager is None:
        return None
    context = getattr(getattr(request, "input", None), "context", None) or {}
    task_id = context.get("goalTaskId") if isinstance(context, dict) else None
    if not task_id:
        return None
    try:
        task = manager.get_task(str(task_id))
    except Exception:  # noqa: BLE001 - a vanished task is reported, never invented
        return None
    if task.status in (TaskStatus.COMPLETED, TaskStatus.CANCELLED):
        return {"ok": True, "taskId": task.id, "settled": task.status.value}

    dumped = _dumped(result)
    run_status = str(dumped.get("status") or "failed")
    try:
        from .tasks.bootstrap import _extract_artifacts  # noqa: PLC0415

        artifacts = _extract_artifacts(dumped, service)
    except Exception:  # noqa: BLE001
        artifacts = []
    evidence = {k: dumped.get(k) for k in _EVIDENCE_KEYS if dumped.get(k)}
    metrics = {
        "toolCalls": dumped.get("toolCalls", 0),
        "totalTokens": dumped.get("totalTokens", 0),
        "modelSteps": dumped.get("modelSteps", 0),
    }

    if task.status == TaskStatus.IN_PROGRESS:
        try:
            manager.begin_verification(task.id)
        except Exception:  # noqa: BLE001 - a status race is not fatal
            pass

    def _requeue(reason: str, error_class: str) -> dict[str, Any]:
        try:
            manager.retry_task(task.id)
            manager._store.update_task_fields(  # noqa: SLF001 - the manager is the writer
                task.id, {"error": reason[:2000], "errorClass": error_class},
            )
            return {"ok": False, "taskId": task.id, "requeued": True,
                    "reason": reason, "errorClass": error_class}
        except Exception as exc:  # noqa: BLE001 - an unqueueable task stays inspectable
            return {"ok": False, "taskId": task.id, "requeued": False, "reason": str(exc)}

    if run_status != "completed":
        error = dumped.get("error")
        message = (error.get("message") if isinstance(error, dict) else None) or "the run did not complete"
        return _requeue(str(message), "RUN_FAILED")

    # A completed row is not a delivered answer. A cut-off or empty final reply
    # is re-queued with the delivery failure named, never settled as done.
    from .goals.delivery import answer_delivery_issue  # noqa: PLC0415

    delivery_issue = answer_delivery_issue(
        str(dumped.get("output") or ""), truncated=bool(dumped.get("truncated")),
    )
    if delivery_issue:
        return _requeue(delivery_issue, "TRUNCATED" if "truncated" in delivery_issue else "DELIVERY_MISSING")

    verification = verify_task(
        task, status="completed", evidence=evidence,
        artifacts=artifacts, metrics=metrics,
    )
    if verification is not None and not verification.ok:
        return _requeue(verification.summary(), "VERIFICATION_FAILED")

    # Verified: satisfy the contract's criteria with the run as evidence, then
    # complete through the SAME structural contract the scheduler uses.
    try:
        for criterion in manager.list_criteria(task.id):
            if criterion.state == CriterionState.PENDING:
                manager.set_criterion(
                    criterion.id, CriterionState.PASSED,
                    evidence=f"run:{getattr(request, 'runId', '') or ''}",
                )
        manager.complete_task(
            task.id, output_reference=str(getattr(request, "runId", "") or "") or None,
        )
        return {"ok": True, "taskId": task.id, "settled": "COMPLETED",
                "verification": verification.to_dict() if verification else None}
    except Exception as exc:  # noqa: BLE001 - a refused completion re-queues for repair
        return _requeue(str(exc), "COMPLETION_REJECTED")


_SETTLEMENT_TASKS: set[asyncio.Task[Any]] = set()


def _settle_quietly(service: Any, request: Any, result: Any) -> None:
    try:
        settle_goal(service, request, result)
    except Exception:  # noqa: BLE001 - goal bookkeeping must not break a run
        log.warning("goal settlement failed", exc_info=True)


async def _settle_when_background_finishes(service: Any, request: Any, task: Any) -> None:
    try:
        await task
    except BaseException:  # noqa: BLE001 - the supervisor wrote the terminal row
        pass
    run_id = str(getattr(request, "runId", "") or "")
    run = None
    try:
        store = getattr(service, "store", None)
        if store is not None and hasattr(store, "get_run"):
            run = store.get_run(run_id)
        elif hasattr(service, "get_run"):
            run = service.get_run(run_id)
    except Exception:  # noqa: BLE001 - fall through to an honest failure
        log.warning("goal settlement could not read run %s", run_id, exc_info=True)
    if run is None:
        run = {"status": "failed", "error": {"message": "the run did not complete"}}
    _settle_quietly(service, request, run)


def _schedule_settlement(service: Any, request: Any, task: Any) -> None:
    settle_task = asyncio.create_task(_settle_when_background_finishes(service, request, task))
    _SETTLEMENT_TASKS.add(settle_task)
    settle_task.add_done_callback(_SETTLEMENT_TASKS.discard)


def wrap_service_for_goals(service: Any) -> bool:
    """Wrap `service.run` / `run_background` with the goal lifecycle. Idempotent.

    A no-op when the service has no task manager or the methods are not async.
    The wrapper never changes the run: it decides before, settles after, and a
    failure in either step is logged and swallowed — a chat turn must never
    break over goal bookkeeping. A background run returns no result (it only
    schedules work), so its settlement waits for the background task instead of
    reading that `None` as a failed run.
    """
    if getattr(service, "_goal_runtime_wrapped", False):
        return False
    tasks = getattr(service, "tasks", None)
    if tasks is None:
        return False
    wrapped_any = False
    for method_name in ("run", "run_background"):
        original = getattr(service, method_name, None)
        if original is None or not callable(original):
            continue

        def _make(original=original, background=method_name == "run_background"):
            async def _run_with_goal(request: Any) -> Any:
                started = None
                try:
                    started = maybe_start_goal(service, request)
                except Exception:  # noqa: BLE001
                    log.warning("goal intake failed", exc_info=True)
                try:
                    result = await original(request)
                except BaseException:
                    if started is not None:
                        _settle_quietly(service, request, {"status": "failed"})
                    raise
                if started is not None:
                    if not background:
                        _settle_quietly(service, request, result)
                    elif result is not None:
                        _settle_quietly(service, request, result)
                    else:
                        active = getattr(service, "_active", None)
                        run_id = str(getattr(request, "runId", "") or "")
                        task = active.get(run_id) if isinstance(active, dict) else None
                        if task is not None:
                            _schedule_settlement(service, request, task)
                        else:
                            # An implementation that returns None without an
                            # awaitable handle cannot be settled yet; do NOT
                            # misread the missing result as a failed run.
                            log.debug(
                                "goal task %s left pending: background run %s has no handle",
                                started.get("taskId"), run_id,
                            )
                return result

            return _run_with_goal

        try:
            setattr(service, method_name, _make())
            wrapped_any = True
        except Exception:  # noqa: BLE001 - an unwrappable service stays unchanged
            log.warning("could not wrap %s for goals", method_name, exc_info=True)
    if wrapped_any:
        try:
            service._goal_runtime_wrapped = True  # noqa: SLF001
        except Exception:  # noqa: BLE001
            pass
    return wrapped_any


__all__ = [
    "is_chat_run",
    "maybe_start_goal",
    "settle_goal",
    "wrap_service_for_goals",
]
