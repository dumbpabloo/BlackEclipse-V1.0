"""TaskScheduler — claim runnable tasks, run them, retry, and recover.

One lifespan task, started beside the job scheduler from `AgenticService`. One
tick at a time; bounded in-flight work (this is a desktop app, not a server).

Execution goes through the EXISTING runtime: the injected `executor` runs a task
by calling `service.run` (a normal run with its own trace, events, tool
executions and verification). The scheduler owns only:
  * discovery of runnable tasks (via `TaskManager`);
  * ATOMIC claiming with a lease (`TaskStore.claim_task`);
  * lease heartbeats while a run is in flight;
  * retry with exponential backoff for RETRYABLE errors only;
  * recovery of an expired lease (a crashed worker) — never leaving a task stuck
    in IN_PROGRESS.

Time is injected (`clock`) so tests advance a fake clock and assert exact
decisions without sleeping.
"""

from __future__ import annotations

import asyncio
import datetime as _dt
import logging
import os
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from .context import build_task_context
from .goal import budget_violations
from .manager import TaskManager
from .model import (
    BlockedReason,
    DEFAULT_BACKOFF_MS,
    DEFAULT_LEASE_SECONDS,
    ExecutionStatus,
    MAX_MAX_RETRIES,
    NON_RETRYABLE_ERRORS,
    PlanStatus,
    RETRYABLE_ERRORS,
    Task,
    TaskStatus,
)
from .verification import TaskVerification, verify_task

log = logging.getLogger("harness.tasks.scheduler")

TICK_SECONDS = 15.0
DEFAULT_MAX_IN_FLIGHT = 2
DEFAULT_RUN_TIMEOUT_S = 900
#: 0 = no per-agent cap (only the global in-flight cap applies). A positive value
#: bounds how many tasks for the SAME assigned agent run at once, so one bot
#: cannot occupy every worker slot in a team.
DEFAULT_MAX_PER_AGENT = 0


def _default_clock() -> _dt.datetime:
    return _dt.datetime.now(_dt.timezone.utc)


@dataclass
class TaskRunOutcome:
    """What an executor reports back about one task run."""

    status: str = "failed"          # completed | failed | timed_out | cancelled | refused
    output: str = ""
    error: str = ""
    error_class: str = ""
    run_id: str = ""
    artifacts: list[dict[str, Any]] = field(default_factory=list)
    criteria: list[dict[str, Any]] = field(default_factory=list)
    metrics: dict[str, Any] = field(default_factory=dict)
    #: Round 4 (W8.4): bounded evidence blobs from the run result (the code
    #: verification ledger, research sources/claims, documents, images). The
    #: task-type verifier reads THESE, never the model's prose.
    evidence: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status, "output": self.output, "error": self.error,
            "errorClass": self.error_class, "runId": self.run_id,
            "artifacts": self.artifacts, "criteria": self.criteria,
            "metrics": self.metrics, "evidence": self.evidence,
        }


class TaskScheduler:
    def __init__(
        self,
        manager: TaskManager,
        *,
        executor: Optional[Callable[[Task, Any, str], Any]] = None,
        clock: Optional[Callable[[], _dt.datetime]] = None,
        max_in_flight: int = DEFAULT_MAX_IN_FLIGHT,
        tick_seconds: float = TICK_SECONDS,
        lease_seconds: int = DEFAULT_LEASE_SECONDS,
        run_timeout_s: int = DEFAULT_RUN_TIMEOUT_S,
        worker_id: Optional[str] = None,
        auto_verify_criteria: bool = True,
        max_per_agent: int = DEFAULT_MAX_PER_AGENT,
        agent_limits: Optional[dict[str, int]] = None,
        fabric: Any = None,
    ) -> None:
        self._manager = manager
        self._executor = executor
        # Round 5 / C2: when the Execution Fabric is bound, the task's RUN
        # executes as a Fabric job. The scheduler keeps its claim/lease/verify
        # loop (it is the producer); the Fabric is the one executor.
        self._fabric = fabric
        self._clock = clock or _default_clock
        self._max_in_flight = max(1, int(max_in_flight))
        self._tick_seconds = tick_seconds
        self._lease_seconds = max(10, int(lease_seconds))
        self._run_timeout_s = max(30, int(run_timeout_s))
        self._worker_id = worker_id or f"worker:{uuid.uuid4().hex[:8]}"
        self._auto_verify_criteria = auto_verify_criteria
        # Per-agent concurrency: a positive default caps every agent; a task may
        # override it with `metadata.maxConcurrency`, and `agent_limits` pins a
        # specific agent (e.g. one bot that must never run twice at once).
        self._max_per_agent = max(0, int(max_per_agent))
        self._agent_limits = {str(k): max(0, int(v)) for k, v in (agent_limits or {}).items()}
        self._task: Optional[asyncio.Task[Any]] = None
        self._active: dict[str, asyncio.Task[Any]] = {}
        self._active_by_agent: dict[str, int] = {}
        self._active_by_plan: dict[str, int] = {}
        self._claimed: dict[str, str] = {}  # task_id -> claim_token
        self._last_prune = 0.0
        # An immediate-wake channel: enqueueing a task (`/goal`, a manual task)
        # should not wait for the periodic tick. Created on `start()` because an
        # Event belongs to the running loop.
        self._wake: Optional[asyncio.Event] = None
        self._loop_ref: Optional[asyncio.AbstractEventLoop] = None

    def set_fabric(self, fabric: Any) -> None:
        """Bind (or clear) the Execution Fabric after boot wiring."""
        self._fabric = fabric

    def wake(self) -> None:
        """Request an immediate scheduling pass (safe from any thread)."""
        loop = self._loop_ref
        event = self._wake
        if loop is None or event is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(event.set)
        except RuntimeError:
            # The loop shut down between the check and the call.
            pass

    # ── Lifecycle ────────────────────────────────────────────────────────────
    async def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._loop_ref = asyncio.get_running_loop()
        self._wake = asyncio.Event()
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        task, self._task = self._task, None
        self._wake = None
        self._loop_ref = None
        if task is not None:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
        for running in list(self._active.values()):
            running.cancel()
        self._active.clear()
        self._active_by_agent.clear()
        self._active_by_plan.clear()
        for task_id, token in list(self._claimed.items()):
            try:
                self._manager._store.release_claim(task_id, claim_token=token)  # noqa: SLF001
                self._manager._store.update_task_fields(task_id, {"status": "TODO"})  # noqa: SLF001
            except Exception:  # noqa: BLE001
                pass
        self._claimed.clear()

    async def wait_idle(self) -> None:
        while self._active:
            await asyncio.gather(*list(self._active.values()), return_exceptions=True)

    async def _loop(self) -> None:
        while True:
            # Clear BEFORE the pass, so a wake requested DURING a pass (a task
            # enqueued while we are claiming) runs the next pass immediately.
            if self._wake is not None:
                self._wake.clear()
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - a tick failure must not kill the loop
                log.warning("task tick failed", exc_info=True)
            wake = self._wake
            if wake is None:
                await asyncio.sleep(self._tick_seconds)
                continue
            try:
                await asyncio.wait_for(wake.wait(), timeout=self._tick_seconds)
            except asyncio.TimeoutError:
                pass

    def _now(self) -> _dt.datetime:
        moment = self._clock()
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=_dt.timezone.utc)
        return moment

    # ── Tick ─────────────────────────────────────────────────────────────────
    async def tick(self) -> dict[str, int]:
        """One scheduling pass. Returns a small report for tests/observability."""
        moment_iso = self._now().isoformat()
        recovered = await self.recover_expired_leases(now=moment_iso)
        await self._maybe_prune()
        started = 0
        for task in self._manager.runnable_tasks(limit=500, now=moment_iso):
            if len(self._active) >= self._max_in_flight:
                break
            if self._plan_status(task) not in (PlanStatus.RUNNING, None):
                continue
            if not self._has_agent_capacity(task):
                continue
            if not self._has_plan_capacity(task):
                continue
            if await self._claim_and_launch(task):
                started += 1
        return {"recovered": recovered, "started": started, "inFlight": len(self._active)}

    def _agent_limit(self, task: Task) -> int:
        """The effective per-agent concurrency cap for a task (0 = unlimited)."""
        agent = task.assigned_agent_id or ""
        pinned = self._agent_limits.get(agent)
        if pinned is not None:
            return pinned
        override = (task.metadata or {}).get("maxConcurrency")
        try:
            if override is not None:
                return max(0, int(override))
        except (TypeError, ValueError):
            pass
        return self._max_per_agent

    def _has_agent_capacity(self, task: Task) -> bool:
        limit = self._agent_limit(task)
        if limit <= 0:
            return True
        return self._active_by_agent.get(task.assigned_agent_id or "", 0) < limit

    def _plan_limit(self, task: Task) -> int:
        """An optional per-plan (per-team-run) in-flight cap from plan metadata."""
        if not task.plan_id:
            return 0
        plan = self._manager._store.get_plan(task.plan_id)  # noqa: SLF001
        if plan is None:
            return 0
        try:
            return max(0, int((plan.metadata or {}).get("maxConcurrency") or 0))
        except (TypeError, ValueError):
            return 0

    def _has_plan_capacity(self, task: Task) -> bool:
        limit = self._plan_limit(task)
        if limit <= 0:
            return True
        return self._active_by_plan.get(task.plan_id or "", 0) < limit

    def _plan_status(self, task: Task) -> Optional[PlanStatus]:
        if not task.plan_id:
            return None
        plan = self._manager._store.get_plan(task.plan_id)  # noqa: SLF001
        return plan.status if plan is not None else None

    async def run_plan_once(self) -> dict[str, int]:
        """Drain a plan synchronously for tests / a manual 'run now'."""
        report = await self.tick()
        await self.wait_idle()
        return report

    async def _maybe_prune(self) -> None:
        """Apply retention at most once an hour, off the event loop. Best-effort."""
        import time as _time  # noqa: PLC0415

        now = _time.monotonic()
        if now - self._last_prune < 3600:
            return
        self._last_prune = now
        try:
            days = int(os.environ.get("HARNESS_TASK_RETENTION_DAYS", "90"))
        except ValueError:
            days = 90
        if days <= 0:
            return
        try:
            await asyncio.to_thread(self._manager.prune, retention_days=days)
        except Exception:  # noqa: BLE001 - retention must never break scheduling
            log.warning("task retention prune failed", exc_info=True)

    # ── Claim + launch ───────────────────────────────────────────────────────
    async def _claim_and_launch(self, task: Task) -> bool:
        token = uuid.uuid4().hex
        claimed = self._manager._store.claim_task(  # noqa: SLF001
            task.id, worker_id=self._worker_id, claim_token=token,
            lease_seconds=self._lease_seconds, now=self._now().isoformat(),
        )
        if not claimed:
            return False
        self._claimed[task.id] = token
        fresh = self._manager.get_task(task.id)
        self._manager._emit(  # noqa: SLF001
            "TASK_ASSIGNED", task=fresh,
            data={"workerId": self._worker_id, "agentId": fresh.assigned_agent_id},
        )
        execution = self._manager._store.start_execution(  # noqa: SLF001
            task_id=fresh.id, agent_id=fresh.assigned_agent_id, run_id=None
        )
        run_id = f"taskrun_{fresh.id}_{execution.attempt}"
        # A durable resume boundary at dispatch: if the process dies mid-run the
        # task can be restored to this point (run id + attempt) instead of being
        # a black box.
        try:
            self._manager.save_checkpoint(
                fresh.id, label="run_start", execution_id=execution.id,
                payload={"runId": run_id, "planId": fresh.plan_id,
                         "attempt": execution.attempt, "progress": fresh.progress},
            )
        except Exception:  # noqa: BLE001 - a checkpoint must never block dispatch
            log.warning("failed to write run_start checkpoint", exc_info=True)
        agent_key = fresh.assigned_agent_id or ""
        plan_key = fresh.plan_id or ""
        running = asyncio.create_task(self._execute(fresh, token, execution.id, run_id))
        self._active[fresh.id] = running
        self._active_by_agent[agent_key] = self._active_by_agent.get(agent_key, 0) + 1
        if plan_key:
            self._active_by_plan[plan_key] = self._active_by_plan.get(plan_key, 0) + 1

        def _done(_t: asyncio.Task[Any], task_id: str = fresh.id, key: str = agent_key,
                  pkey: str = plan_key) -> None:
            self._active.pop(task_id, None)
            self._claimed.pop(task_id, None)
            remaining = self._active_by_agent.get(key, 0) - 1
            if remaining > 0:
                self._active_by_agent[key] = remaining
            else:
                self._active_by_agent.pop(key, None)
            if pkey:
                premain = self._active_by_plan.get(pkey, 0) - 1
                if premain > 0:
                    self._active_by_plan[pkey] = premain
                else:
                    self._active_by_plan.pop(pkey, None)

        running.add_done_callback(_done)
        return True

    async def _execute(
        self, task: Task, claim_token: str, execution_id: str, run_id: str
    ) -> None:
        heartbeat = asyncio.create_task(self._heartbeat(task.id, claim_token))
        try:
            outcome = await self._run(task, run_id)
        except asyncio.TimeoutError:
            outcome = TaskRunOutcome(
                status="timed_out", run_id=run_id, error_class="TIMEOUT",
                error="This task took too long and was stopped.",
            )
        except asyncio.CancelledError:
            outcome = TaskRunOutcome(
                status="cancelled", run_id=run_id, error_class="CANCELLED",
                error="This task was stopped.",
            )
        except Exception as exc:  # noqa: BLE001 - a task failure is data
            outcome = TaskRunOutcome(
                status="failed", run_id=run_id, error=str(exc), error_class="RUNTIME_ERROR",
            )
        finally:
            heartbeat.cancel()
            try:
                await heartbeat
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

        live = self._manager._store.get_task(task.id)  # noqa: SLF001
        if live is None or live.status == TaskStatus.CANCELLED:
            self._manager._store.finish_execution(  # noqa: SLF001
                execution_id, status=ExecutionStatus.CANCELLED, error="cancelled",
                error_class="CANCELLED", run_id=outcome.run_id or run_id,
            )
            return
        if str(outcome.status) == "waiting":
            # The executor deliberately PARKED the task (e.g. an acquisition was
            # routed to a dependency, or an operator decision is pending). The
            # run did not fail — never retry or fail a task someone is waiting on.
            self._manager._store.finish_execution(  # noqa: SLF001
                execution_id, status=ExecutionStatus.FAILED,
                error=outcome.error or "the task is parked, awaiting an external step",
                error_class=outcome.error_class or "WAITING_ON_EXTERNAL",
                run_id=outcome.run_id or None, metrics=outcome.metrics,
            )
            return
        if live.status != TaskStatus.IN_PROGRESS:
            self._manager._store.finish_execution(  # noqa: SLF001
                execution_id, status=ExecutionStatus.CANCELLED,
                error="task state changed during execution", error_class="STATE_CHANGED",
                run_id=outcome.run_id or run_id,
            )
            return

        if str(outcome.status) == "completed":
            self._on_success(task, execution_id, outcome)
        else:
            self._on_failure(task, execution_id, outcome)

    async def _run(self, task: Task, run_id: str) -> TaskRunOutcome:
        # Round 5 / C2: the Fabric owns the execution attempt when it is bound.
        # A submit failure falls back to the inline executor (the pre-C2 path);
        # a submitted job's failure is REPORTED, never silently re-run.
        if self._fabric is not None:
            via_fabric = await self._run_via_fabric(task, run_id)
            if via_fabric is not None:
                return via_fabric
        context = build_task_context(
            self._manager, task, constraints={"leaseSeconds": self._lease_seconds}
        )
        if self._executor is None:
            return TaskRunOutcome(
                status="failed", run_id=run_id, error_class="RUNTIME_UNAVAILABLE",
                error="No task executor is configured.",
            )
        raw = await asyncio.wait_for(
            self._executor(task, context, run_id), timeout=self._run_timeout_s
        )
        return _coerce_outcome(raw, run_id)

    async def _run_via_fabric(self, task: Task, run_id: str) -> Optional[TaskRunOutcome]:
        """Submit the task's run as one Fabric job and map its outcome.

        Returns None only when the submit itself failed (so the caller can use
        the inline path). Once a job exists, its result is authoritative.
        """
        try:
            result = await self._fabric.submit(
                "task",
                {"taskId": task.id, "runId": run_id, "leaseSeconds": self._lease_seconds},
                worker_kind="task",
                task_id=task.id,
                correlation_id=run_id,
                idempotency_key=f"task:{task.id}:{run_id}",
                await_result=True,
            )
        except Exception:  # noqa: BLE001 - fall back to the in-process executor
            log.warning("fabric task submit failed; using the inline executor", exc_info=True)
            return None
        if not isinstance(result, dict):
            return None
        status = str(result.get("status") or "").upper()
        payload = result.get("outcome") or {}
        output = payload.get("output") if isinstance(payload, dict) else None
        if output is None and isinstance(result.get("output"), dict):
            # A deduplicated submit returns the stored job row, not an outcome.
            output = result["output"]
        if status in ("SUCCEEDED", "COMPLETED"):
            if isinstance(output, dict):
                return _coerce_outcome(output, run_id)
            return TaskRunOutcome(status="completed", run_id=run_id, output=str(output or ""))
        if status in ("CANCELLED", "CANCELED"):
            return TaskRunOutcome(status="cancelled", run_id=run_id,
                                  error_class="CANCELLED",
                                  error=str(result.get("error") or "task cancelled"))
        if status in ("TIMED_OUT", "TIMEOUT"):
            return TaskRunOutcome(status="timed_out", run_id=run_id,
                                  error_class="TIMEOUT",
                                  error=str(result.get("error") or "task timed out"))
        return TaskRunOutcome(
            status="failed", run_id=run_id,
            error=str(result.get("error") or "the task job did not complete"),
            error_class=str(result.get("errorClass") or "TASK_JOB_FAILED"),
        )

    async def _heartbeat(self, task_id: str, claim_token: str) -> None:
        # Renew well inside the lease and never die on one transient store
        # error: a dead heartbeat lets the lease expire while the run is still
        # alive, which recovers the task and starts a duplicate taskrun.
        interval = max(5.0, self._lease_seconds / 4.0)
        try:
            while True:
                await asyncio.sleep(interval)
                try:
                    ok = self._manager._store.heartbeat_task(  # noqa: SLF001
                        task_id, claim_token=claim_token, lease_seconds=self._lease_seconds,
                        now=self._now().isoformat(),
                    )
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001 - retry next tick, keep the lease
                    log.warning("task %s lease heartbeat failed", task_id, exc_info=True)
                    continue
                if not ok:
                    return
        except asyncio.CancelledError:
            raise

    # ── Success / failure ────────────────────────────────────────────────────
    def _on_success(
        self, task: Task, execution_id: str, outcome: TaskRunOutcome
    ) -> None:
        for artifact in outcome.artifacts:
            try:
                self._manager.attach_artifact(
                    task.id, uri=str(artifact.get("uri") or artifact.get("path") or ""),
                    kind=str(artifact.get("kind") or "file"), digest=artifact.get("digest"),
                    size_bytes=artifact.get("sizeBytes"), label=artifact.get("label"),
                    execution_id=execution_id, metadata=artifact.get("metadata") or {},
                )
            except Exception:  # noqa: BLE001 - an artifact must not fail the task
                log.warning("failed to attach task artifact", exc_info=True)
        # Mirror the task's artifacts into the Artifact Center so the produced
        # files are cataloged and discoverable, with task/run provenance.
        try:
            from ..artifacts.producers import register_reference_dicts  # noqa: PLC0415

            register_reference_dicts(
                outcome.artifacts, source_tool="task",
                run_id=outcome.run_id, task_id=task.id,
                agent_id=getattr(task, "assigned_agent_id", None),
            )
        except Exception:  # noqa: BLE001 - never fail the task over registration
            log.warning("failed to register task artifacts in the catalog", exc_info=True)
        # The run finished; the task now enters the authoritative VERIFYING state
        # while its acceptance criteria and completion contract are evaluated.
        try:
            self._manager.begin_verification(task.id, actor_id=self._worker_id)
        except Exception:  # noqa: BLE001 - a status race must not crash the tick
            log.warning("begin_verification refused for task %s", task.id, exc_info=True)
        # Round 4 (W8.6): a goal-contract budget exceeded by THIS run is a BLOCKED
        # outcome with the violated cap named — never a silent truncation and
        # never a retry that burns more of the same budget.
        violations = budget_violations(
            task.goal_contract.budgets if task.goal_contract else None,
            elapsed_ms=self._elapsed_ms(task),
            tool_calls=int(outcome.metrics.get("toolCalls") or 0),
            tokens=int(outcome.metrics.get("totalTokens") or 0),
            model_steps=int(outcome.metrics.get("modelSteps") or 0),
        )
        if violations:
            self._on_budget_exceeded(task, execution_id, outcome, violations)
            return
        # Round 4 (W8.4): a task that declares a taskType must ALSO pass its
        # type's verifier — evidence the run actually produced, never prose.
        verification = verify_task(
            task, status=outcome.status, evidence=outcome.evidence,
            artifacts=outcome.artifacts, metrics=outcome.metrics,
        )
        if verification is not None and not verification.ok:
            self._on_verification_failure(task, execution_id, outcome, verification)
            return
        self._apply_criteria(task, outcome)
        try:
            self._manager.complete_task(
                task.id, output_reference=outcome.run_id or outcome.output[:2000] or None,
            )
        except Exception as exc:  # noqa: BLE001 - a rejected completion is a failure
            log.warning("task %s completion rejected: %s", task.id, exc, exc_info=True)
            self._manager._store.finish_execution(  # noqa: SLF001
                execution_id, status=ExecutionStatus.FAILED, error=str(exc),
                error_class="COMPLETION_REJECTED", run_id=outcome.run_id or None,
                metrics=outcome.metrics,
            )
            self._fail_or_retry(task, error=str(exc), error_class="COMPLETION_REJECTED")
            return
        self._manager._store.finish_execution(  # noqa: SLF001
            execution_id, status=ExecutionStatus.COMPLETED, run_id=outcome.run_id or None,
            metrics=outcome.metrics,
        )
        checkpoint_payload: dict[str, Any] = {
            "runId": outcome.run_id, "progress": 100,
            "outputReference": outcome.run_id,
        }
        if verification is not None:
            # Completion is evidence: the verified verdict rides the durable
            # resume boundary, so a resumed/audited task shows WHAT proved it.
            checkpoint_payload["verification"] = verification.to_dict()
        try:
            self._manager.save_checkpoint(
                task.id, label="run_complete", execution_id=execution_id,
                payload=checkpoint_payload,
            )
        except Exception:  # noqa: BLE001 - a checkpoint must never fail a task
            log.warning("failed to write run_complete checkpoint", exc_info=True)

    def _elapsed_ms(self, task: Task) -> Optional[int]:
        """Wall-clock since the task first started, when it can be compared."""
        started = task.started_at
        if not started:
            return None
        try:
            started_at = _dt.datetime.fromisoformat(str(started).replace("Z", "+00:00"))
        except ValueError:
            return None
        if started_at.tzinfo is None:
            started_at = started_at.replace(tzinfo=_dt.timezone.utc)
        return max(0, int((self._now() - started_at).total_seconds() * 1000))

    def _on_budget_exceeded(
        self, task: Task, execution_id: str, outcome: TaskRunOutcome,
        violations: list[str],
    ) -> None:
        """A contract budget was exceeded: record the real usage and end BLOCKED.

        Blames the RESOURCE, not the goal: the work is inspectable and resumable
        (fix the cap or the approach), and retrying cannot help — it spends more.
        """
        error = "budget exceeded — " + "; ".join(violations)
        log.warning("task %s budget exceeded: %s", task.id, error)
        self._manager._store.finish_execution(  # noqa: SLF001
            execution_id, status=ExecutionStatus.FAILED, error=error,
            error_class="BUDGET_EXCEEDED", run_id=outcome.run_id or None,
            metrics=outcome.metrics,
        )
        self._manager._emit(  # noqa: SLF001
            "TASK_COMPLETION_REJECTED", task=task,
            data={"reasons": violations, "reason": "budget"},
        )
        try:
            self._manager.escalate_task(
                task.id, target=TaskStatus.BLOCKED, error=error,
                error_class="BUDGET_EXCEEDED", actor_id=self._worker_id,
                blocked_reason=BlockedReason.RESOURCE,
            )
            return
        except Exception:  # noqa: BLE001 - fall back to an honest failure
            log.warning("budget escalation refused for task %s", task.id, exc_info=True)
        self._manager.fail_task(task.id, error=error, error_class="BUDGET_EXCEEDED",
                                actor_id=self._worker_id)

    def _on_verification_failure(
        self, task: Task, execution_id: str, outcome: TaskRunOutcome,
        verification: TaskVerification,
    ) -> None:
        """The task-type verifier refused completion (W8.4/W8.5).

        A failed verification with retry budget left is retried WITH the missing
        evidence named (the next attempt is told what proof it must produce). An
        exhausted budget ends the task BLOCKED with `BlockedReason.VERIFICATION`
        and the exact missing evidence — a non-terminal, inspectable dead end,
        never a confident "done" and never an infinite repair loop.
        """
        summary = verification.summary()
        log.warning("task %s verification failed: %s", task.id, summary)
        self._manager._store.finish_execution(  # noqa: SLF001
            execution_id, status=ExecutionStatus.FAILED, error=summary,
            error_class="VERIFICATION_FAILED", run_id=outcome.run_id or None,
            metrics=outcome.metrics,
        )
        self._manager._emit(  # noqa: SLF001
            "TASK_COMPLETION_REJECTED", task=task,
            data={"reasons": verification.missing, "verification": verification.to_dict()},
        )
        live = self._manager._store.get_task(task.id)  # noqa: SLF001
        if (live is not None
                and live.status in (TaskStatus.IN_PROGRESS, TaskStatus.VERIFYING)
                and live.retry_count < min(live.max_retries, MAX_MAX_RETRIES)):
            self._schedule_retry(live, error=summary, error_class="VERIFICATION_FAILED")
            return
        try:
            self._manager.escalate_task(
                task.id, target=TaskStatus.BLOCKED, error=summary,
                error_class="VERIFICATION_FAILED", actor_id=self._worker_id,
                blocked_reason=BlockedReason.VERIFICATION,
            )
            return
        except Exception:  # noqa: BLE001 - fall back to an honest failure
            log.warning("verification escalation refused for task %s", task.id, exc_info=True)
        self._manager.fail_task(task.id, error=summary, error_class="VERIFICATION_FAILED",
                                actor_id=self._worker_id)

    def _apply_criteria(self, task: Task, outcome: TaskRunOutcome) -> None:
        criteria = self._manager.list_criteria(task.id)
        if not criteria:
            return
        by_id = {c.id: c for c in criteria}
        by_text = {c.text: c for c in criteria}
        applied = False
        for result in outcome.criteria:
            criterion = by_id.get(result.get("id")) or by_text.get(result.get("text"))
            if criterion is None:
                continue
            try:
                self._manager.set_criterion(
                    criterion.id, str(result.get("state") or "PASSED"),
                    evidence=result.get("evidence"),
                )
                applied = True
            except Exception:  # noqa: BLE001
                pass
        # Default: a run that completed satisfies the criteria the task declared,
        # with the run as evidence. This is not "the agent said so" — the RUN must
        # have completed through the real runtime. Configurable off per task.
        if (self._auto_verify_criteria and not applied
                and not (task.metadata or {}).get("criteriaRequireExplicit")):
            for criterion in criteria:
                if criterion.state.value == "PENDING":
                    self._manager.set_criterion(
                        criterion.id, "PASSED", evidence=f"run:{outcome.run_id}"
                    )

    def _on_failure(
        self, task: Task, execution_id: str, outcome: TaskRunOutcome
    ) -> None:
        status = {
            "timed_out": ExecutionStatus.TIMED_OUT,
            "cancelled": ExecutionStatus.CANCELLED,
            "refused": ExecutionStatus.REFUSED,
        }.get(outcome.status, ExecutionStatus.FAILED)
        self._manager._store.finish_execution(  # noqa: SLF001
            execution_id, status=status, error=outcome.error, error_class=outcome.error_class,
            run_id=outcome.run_id or None, metrics=outcome.metrics,
        )
        self._fail_or_retry(task, error=outcome.error, error_class=outcome.error_class)

    def _fail_or_retry(self, task: Task, *, error: str, error_class: str) -> None:
        """Retry a RETRYABLE failure with backoff; otherwise fail (or escalate)."""
        live = self._manager._store.get_task(task.id)  # noqa: SLF001
        if live is None or live.status not in (TaskStatus.IN_PROGRESS, TaskStatus.VERIFYING):
            return
        # Round 4 (W10): no progress is a first-class blocker. Two consecutive
        # IDENTICAL failures mean the repair attempt changed nothing — do not
        # spend another retry on the same outcome; escalate with the actual one.
        streak, streak_class = self._identical_failure_streak(task.id)
        if streak >= 2 and streak_class:
            error = (
                f"no progress: the same failure ({streak_class}) recurred {streak} "
                f"times unchanged; the actual blocker: {error}"
            )
            error_class = streak_class
        elif (self._is_retryable(error_class)
                and live.retry_count < min(live.max_retries, MAX_MAX_RETRIES)):
            self._schedule_retry(live, error=error, error_class=error_class)
            return
        # Retries are exhausted (or the error is non-retryable). A task may opt
        # into ESCALATION (metadata.escalateOnExhaustion = "BLOCKED" |
        # "ASKING_USER") instead of a plain FAILED, so a resource/permission dead
        # end or a human-only decision stays visible and resumable. Default is
        # still FAILED.
        escalate = (live.metadata or {}).get("escalateOnExhaustion")
        if escalate in ("BLOCKED", "ASKING_USER"):
            try:
                self._manager.escalate_task(
                    task.id, target=escalate, error=error, error_class=error_class,
                    actor_id=self._worker_id,
                )
                return
            except Exception:  # noqa: BLE001 - fall back to an honest failure
                log.warning("escalation refused for task %s", task.id, exc_info=True)
        self._manager.fail_task(task.id, error=error, error_class=error_class,
                                actor_id=self._worker_id)

    def _is_retryable(self, error_class: str) -> bool:
        if not error_class or error_class in NON_RETRYABLE_ERRORS:
            return False
        return error_class in RETRYABLE_ERRORS

    def _identical_failure_streak(self, task_id: str) -> tuple[int, str]:
        """How many consecutive finished attempts share the same error class."""
        streak = 0
        error_class: Optional[str] = None
        finished = {
            ExecutionStatus.FAILED, ExecutionStatus.TIMED_OUT,
            ExecutionStatus.REFUSED, ExecutionStatus.CANCELLED,
        }
        for execution in reversed(self._manager.list_executions(task_id)):
            if execution.status not in finished:
                break
            current = execution.error_class or ""
            if error_class is None:
                error_class = current
            if current != error_class or not current:
                break
            streak += 1
        return streak, error_class or ""

    def _schedule_retry(self, task: Task, *, error: str, error_class: str) -> None:
        """Move a task back to TODO with the failure NAMED and a backoff gate.

        The recorded error is what the next attempt's context quotes, so a retry
        addresses the cause instead of repeating it blindly.
        """
        delay = self._backoff_seconds(task.retry_count + 1, task.backoff_ms)
        self._manager.retry_task(task.id, actor_id=self._worker_id)
        available_at = (self._now() + _dt.timedelta(seconds=delay)).isoformat()
        self._manager._store.update_task_fields(  # noqa: SLF001
            task.id, {"availableAt": available_at, "error": error[:2000],
                      "errorClass": error_class}
        )

    def _backoff_seconds(self, attempt: int, base_ms: int) -> float:
        base = max(0.1, base_ms / 1000.0)
        return min(300.0, base * (2 ** max(0, attempt - 1)))

    # ── Lease recovery ───────────────────────────────────────────────────────
    async def recover_expired_leases(self, *, now: Optional[str] = None) -> int:
        """Detect IN_PROGRESS tasks whose lease lapsed and recover them.

        A crashed worker leaves a task IN_PROGRESS with an expired lease. This is
        never left stuck: the stale execution is closed as TIMED_OUT and, per
        policy, the task is retried (with backoff) or failed.
        """
        moment = now or self._now().isoformat()
        expired = self._manager._store.expired_leases(now=moment)
        recovered = 0
        for task in expired:
            for execution in reversed(self._manager.list_executions(task.id)):
                if execution.status == ExecutionStatus.RUNNING:
                    self._manager._store.finish_execution(  # noqa: SLF001
                        execution.id, status=ExecutionStatus.TIMED_OUT,
                        error="worker lease expired", error_class="LEASE_EXPIRED",
                    )
                    break
            self._manager._store.release_claim(task.id)  # noqa: SLF001
            self._manager._emit(  # noqa: SLF001
                "TASK_RECOVERED", task=task,
                data={"reason": "lease_expired", "retryCount": task.retry_count},
            )
            self._fail_or_retry(task, error="worker lease expired", error_class="LEASE_EXPIRED")
            recovered += 1
        return recovered


def _coerce_outcome(raw: Any, run_id: str) -> TaskRunOutcome:
    if isinstance(raw, TaskRunOutcome):
        if not raw.run_id:
            raw.run_id = run_id
        return raw
    if isinstance(raw, dict):
        return TaskRunOutcome(
            status=str(raw.get("status") or "failed"),
            output=str(raw.get("output") or ""),
            error=str(raw.get("error") or ""),
            error_class=str(raw.get("errorClass") or raw.get("error_class") or ""),
            run_id=str(raw.get("runId") or raw.get("run_id") or run_id),
            artifacts=list(raw.get("artifacts") or []),
            criteria=list(raw.get("criteria") or []),
            metrics=dict(raw.get("metrics") or {}),
            evidence=dict(raw.get("evidence") or {}),
        )
    return TaskRunOutcome(
        status="failed", run_id=run_id, error_class="RUNTIME_ERROR",
        error="The task returned no result.",
    )


__all__ = [
    "DEFAULT_MAX_IN_FLIGHT",
    "DEFAULT_RUN_TIMEOUT_S",
    "TICK_SECONDS",
    "TaskRunOutcome",
    "TaskScheduler",
]
