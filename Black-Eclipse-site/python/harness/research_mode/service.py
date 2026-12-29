"""Native Research Mode controller: durable session state + scheduled turns.

The controller is a thin synchronous state machine over the ONE runtime:
- work/reviewer turns are durable TaskScheduler tasks (`service.run` under the hood);
- experiment evidence is read from ExperimentStore;
- events ride the ONE EventBus/Event System; tick rides the existing automation tick;
- grants/mutations stay in the same agent-memory.db and the ONE approval seam.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any, Optional

from ..config import flags
from ..goals.cooldown import cooldown_wait_seconds, is_transient_cooldown
from ..persistence import now_iso
from . import grants, policy, rd_context, reviewer, shadow
from .lease import ResearchLeaseMixin
from .model import (
    REVIEW,
    REVIEW_ALLOWED_TOOLS,
    WORK,
    ResearchError,
    clean_goal,
    model_snapshot,
    normalize_budget,
)
from .store import ResearchStore

log = logging.getLogger("harness.research_mode")

GRANT_TOOLS: tuple[str, ...] = grants.GRANT_TOOLS

TERMINAL_TASK_EVENTS = {
    "task.completed": "completed",
    "task.failed": "failed",
    "task.blocked": "failed",
    "task.cancelled": "cancelled",
    "task.canceled": "cancelled",
}
TERMINAL_RUN_EVENTS = {"run.completed", "run.failed", "run.cancelled"}


def _id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


class ResearchService(ResearchLeaseMixin):
    def __init__(
        self, host: Any, *, store: Optional[ResearchStore] = None,
        clock: Optional[Any] = None, mode: Optional[str] = None,
    ) -> None:
        self.host = host
        self.store = store or ResearchStore(getattr(host, "store", host))
        self.init_research_lease()
        self._clock = clock or now_iso
        self._mode_override = mode
        self._unsubscribe: Optional[Any] = None
        self._closed = False

    # -- lifecycle / wiring -------------------------------------------------
    def install(self) -> None:
        if getattr(self.host, "research", None) is None:
            self.host.research = self
        bus = getattr(self.host, "bus", None)
        if bus is not None and self._unsubscribe is None:
            try:
                self._unsubscribe = bus.subscribe(self.on_bus_event)
            except Exception:  # noqa: BLE001 - additive wiring never blocks boot
                log.warning("research bus subscription failed", exc_info=True)
        try:
            engine = self.host.automation_engine()
            if engine is not None:
                engine.add_tick_hook(self.tick)
        except Exception:  # noqa: BLE001 - test hosts may not have an automation engine
            pass

    def close(self) -> None:
        self._closed = True
        if self._unsubscribe is not None:
            try:
                self._unsubscribe()
            except Exception:  # noqa: BLE001
                pass
            self._unsubscribe = None

    # -- environment helpers ------------------------------------------------
    def _now(self) -> str:
        return str(self._clock())

    def _mode(self) -> str:
        if self._mode_override is not None:
            return self._mode_override
        return policy.research_mode()

    def _tasks(self) -> Any:
        return getattr(self.host, "tasks", None)

    def _wake_scheduler(self) -> None:
        scheduler = getattr(self.host, "task_scheduler", None)
        wake = getattr(scheduler, "wake", None)
        if callable(wake):
            try:
                wake()
            except Exception:  # noqa: BLE001
                log.debug("research scheduler wake failed", exc_info=True)

    def _run_for(self, run_id: str) -> Optional[dict[str, Any]]:
        if not run_id:
            return None
        get_run = getattr(self.host, "get_run", None)
        if callable(get_run):
            try:
                run = get_run(run_id)
                if isinstance(run, dict):
                    return run
            except Exception:  # noqa: BLE001
                pass
        store = getattr(self.host, "store", None)
        getter = getattr(store, "get_run", None)
        if callable(getter):
            try:
                run = getter(run_id)
                return run if isinstance(run, dict) else None
            except Exception:  # noqa: BLE001
                return None
        return None

    def _task_for(self, task_id: str) -> Optional[Any]:
        tasks = self._tasks()
        if tasks is None or not task_id:
            return None
        try:
            return tasks.get_task(task_id)
        except Exception:  # noqa: BLE001
            return None

    def _experiment_store(self) -> Any:
        experiments = getattr(self.host, "experiments", None)
        return getattr(experiments, "store", None)

    def _experiment_counts(self) -> dict[str, int]:
        db = getattr(self.store, "_db", None)
        out = {"experiments": 0, "runs": 0, "metrics": 0}
        if db is None:
            return out
        for key, table in (("experiments", "Experiment"), ("runs", "ExperimentRun"), ("metrics", "ExperimentMetric")):
            try:
                row = db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
                out[key] = int(row[0] if row else 0)
            except Exception:  # noqa: BLE001 - experiments layer may be absent in tests
                out[key] = 0
        return out

    def _publish(self, event_type: str, data: dict[str, Any]) -> None:
        bus = getattr(self.host, "bus", None)
        if bus is None:
            return
        try:
            bus.publish({"type": event_type, "at": self._now(), "data": data})
        except Exception:  # noqa: BLE001 - events never break state transitions
            pass

    def _default_budget(self, raw: Optional[dict[str, Any]]) -> dict[str, Any]:
        supplied = dict(raw or {})
        defaults = {
            "maxWorkTurns": flags.get_int("HARNESS_RESEARCH_MAX_WORK_TURNS"),
            "maxReviews": flags.get_int("HARNESS_RESEARCH_MAX_REVIEWS"),
            "maxWallMinutes": flags.get_int("HARNESS_RESEARCH_MAX_WALL_MINUTES"),
            "maxQuietWakes": flags.get_int("HARNESS_RESEARCH_MAX_QUIET_WAKES"),
            "maxTokens": flags.get_int("HARNESS_RESEARCH_MAX_TOKENS"),
            "maxCostUsd": flags.get_int("HARNESS_RESEARCH_MAX_COST_USD"),
        }
        merged = {**defaults, **supplied}
        return normalize_budget(merged)

    def _other_driver(self, session_id: str) -> Optional[str]:
        autonomy = getattr(self.host, "autonomy", None)
        if autonomy is None:
            return None
        try:
            goals = autonomy.list_goals(session_id=session_id, status="active")
            if goals:
                return f"active goal {goals[0].id}"
        except Exception:  # noqa: BLE001
            pass
        try:
            loops = autonomy.list_loops(session_id=session_id)
            for loop in loops:
                if str(getattr(loop, "status", "")) in ("active", "paused"):
                    return f"active loop {getattr(loop, 'id', '?')}"
        except Exception:  # noqa: BLE001
            pass
        return None

    def _active_user_run(self, session_id: str):
        store = getattr(self.host, "store", None)
        getter = getattr(store, "active_session_run", None)
        if not callable(getter):
            return None
        try:
            run = getter(session_id)
            if not isinstance(run, dict):
                return None
            if self._is_research_run(run):
                return None
            return run
        except Exception:  # noqa: BLE001
            return None

    def _is_research_run(self, run: dict[str, Any]) -> bool:
        run_id = str(run.get("id") or "")
        if run_id:
            try:
                if self.store.find_turn_by_run(run_id) is not None:
                    return True
            except Exception:  # noqa: BLE001
                pass
        for source in (
            (run.get("input") or {}).get("context") if isinstance(run.get("input"), dict) else None,
            run.get("context") if isinstance(run.get("context"), dict) else None,
        ):
            if not isinstance(source, dict):
                continue
            if source.get("researchId") or source.get("researchKind") or source.get("researchSource"):
                return True
            if source.get("taskRun") or str(source.get("source") or "") in ("research", "task-scheduler"):
                return True
        # Deterministic task-run ids carry the task id: `taskrun_<taskId>_<attempt>`.
        if run_id.startswith("taskrun_"):
            task_id = run_id[len("taskrun_"):].rsplit("_", 1)[0]
            try:
                if task_id and self.store.find_turn_by_task(task_id) is not None:
                    return True
            except Exception:  # noqa: BLE001
                pass
        return False

    def _cap_reason(
        self, research: dict[str, Any], now: str, *, kind: Optional[str] = None,
        counts: Optional[dict[str, int]] = None,
    ) -> Optional[str]:
        cap = policy.cap_reached(research, now, kind=kind)
        if cap:
            return cap
        budget = research.get("budget") if isinstance(research.get("budget"), dict) else {}
        max_runs = int(budget.get("maxExperimentRuns") or 0)
        if max_runs > 0:
            used = self.store.count_research_runs(research["id"])
            if used >= max_runs:
                return f"experiment run budget reached ({used} / {max_runs})"
        return None

    # -- public API ---------------------------------------------------------
    def start(
        self,
        session_id: str,
        goal: str,
        *,
        budget: Optional[dict[str, Any]] = None,
        workspace_id: Optional[str] = None,
        reviewer_model: Optional[str] = None,
        model_settings: Optional[Any] = None,
        started_by: str = "operator",
        approval_id: Optional[str] = None,
    ) -> dict[str, Any]:
        session_id = str(session_id or "").strip()
        if not session_id or len(session_id) > 200:
            raise ResearchError("RESEARCH_SESSION_REQUIRED", "a valid sessionId is required")
        if isinstance(budget, dict) and "sessionId" in budget:
            raise ResearchError("RESEARCH_SESSION_REQUIRED", "sessionId belongs in its own field")
        if self._mode() == "off":
            raise ResearchError("RESEARCH_DISABLED", "Research Mode is disabled (HARNESS_RESEARCH_LOOP=off)")
        goal_text = clean_goal(goal)
        active = self.store.active_session_for_chat(session_id)
        if active is not None:
            raise ResearchError(
                "RESEARCH_ALREADY_ACTIVE",
                f"session already has research session {active['id']} ({active['status']})",
            )
        other = self._other_driver(session_id)
        if other:
            raise ResearchError("RESEARCH_DRIVER_BUSY", f"session already has an autonomous driver ({other})")
        active_run = self._active_user_run(session_id)
        if active_run is not None:
            raise ResearchError(
                "RESEARCH_SESSION_BUSY",
                f"session has an active run {active_run.get('id') or ''}; wait for it to finish",
            )
        normalized = self._default_budget(budget)
        tasks = self._tasks()
        if tasks is None:
            raise ResearchError("RESEARCH_TASKS_UNAVAILABLE", "the task runtime is unavailable")
        now = self._now()
        research_id = _id("research")
        model = model_snapshot(model_settings)
        plan_meta: dict[str, Any] = {
            "source": "research", "researchId": research_id,
            "sessionId": session_id,
        }
        if workspace_id:
            plan_meta["workspaceId"] = workspace_id
        if model:
            plan_meta["modelSettings"] = model
        plan = None
        try:
            from ..tasks.model import CreatePlanInput  # noqa: PLC0415

            plan = tasks.create_plan(CreatePlanInput(
                name=f"Research: {goal_text[:100]}", objective=goal_text,
                metadata=plan_meta,
            ))
            tasks.start_plan(plan.id)
        except Exception as exc:  # noqa: BLE001
            raise ResearchError("RESEARCH_PLAN_FAILED", f"could not create research plan: {exc}") from exc
        usage = {"tokens": None, "costUsd": None, "reviewRepairs": 0}
        research = self.store.save_session({
            "id": research_id, "sessionId": session_id, "goal": goal_text,
            "status": "active", "phase": "idle", "startedBy": started_by,
            "approvalId": approval_id, "workspaceId": workspace_id,
            "reviewerModel": str(reviewer_model or "").strip()[:200] or None,
            "modelSettings": model, "budget": normalized, "usage": usage,
            "planId": plan.id if plan is not None else None,
            "workTurns": 0, "reviewTurns": 0, "quietWakes": 0,
            "experimentRunBaseline": int(self._experiment_counts().get("runs") or 0),
            "createdAt": now, "updatedAt": now, "startedAt": now,
        })
        grant_payload = grants.grant_payload(research, now=now)
        if self._mode() == "shadow":
            grant_payload.update({
                "status": "revoked", "revokedAt": now, "revokedBy": "shadow",
                "revokedReason": "shadow mode never grants experiment mutations",
            })
        grant = self.store.save_grant(grant_payload)
        self._publish("research.started", {
            "researchId": research_id, "sessionId": session_id, "goal": goal_text,
            "grantId": grant["id"], "startedBy": started_by, "budget": normalized,
        })
        if not self._hold_lease(research_id):
            raise ResearchError("RESEARCH_LEASE_HELD", "session is driven by another runtime")
        research = self._schedule_turn(research, WORK, trigger="start")
        return self.view(research["id"]) or {"session": research}

    def pause(self, session_id: str, *, reason: str = "operator paused") -> dict[str, Any]:
        research = self.store.active_session_for_chat(session_id)
        if research is None or research.get("status") != "active":
            raise ResearchError("RESEARCH_NOT_ACTIVE", "no active research session to pause")
        research["status"] = "paused"
        research["phase"] = "idle"
        research["nextWakeAt"] = None
        research["updatedAt"] = self._now()
        saved = self.store.save_session(research)
        revoked = self.store.revoke_grants(saved["id"], by="pause", reason=reason)
        if revoked:
            self._publish("research.grant.revoked", {
                "researchId": saved["id"], "sessionId": session_id,
                "by": "pause", "reason": reason, "count": revoked,
            })
        self._publish("research.paused", {
            "researchId": saved["id"], "sessionId": session_id, "reason": reason,
        })
        return self.view(saved["id"]) or {"session": saved}

    def resume(self, session_id: str) -> dict[str, Any]:
        research = self.store.active_session_for_chat(session_id)
        if research is None or research.get("status") != "paused":
            raise ResearchError("RESEARCH_NOT_PAUSED", "no paused research session to resume")
        if self._mode() != "on":
            raise ResearchError("RESEARCH_DISABLED", "Research Mode is disabled")
        now = self._now()
        research["status"] = "active"
        research["nextWakeAt"] = None
        research["quietWakes"] = 0
        research["updatedAt"] = now
        grants.ensure_grant(self.store, self._publish, research, now=now, grants=self._grants_for(research["id"]))
        saved = self.store.save_session(research)
        self._publish("research.resumed", {"researchId": saved["id"], "sessionId": session_id})
        if self.store.active_turn(saved["id"]) is None:
            saved = self._schedule_turn(saved, WORK, trigger="resume")
        return self.view(saved["id"]) or {"session": saved}

    def stop(
        self,
        session_id: str,
        *,
        reason: str = "operator stopped",
        by: str = "operator",
    ) -> dict[str, Any]:
        research = self.store.active_session_for_chat(session_id)
        if research is None:
            latest = self.store.latest_session_for_chat(session_id)
            if latest is not None:
                return self.view(latest["id"]) or {"session": latest}
            raise ResearchError("RESEARCH_NOT_FOUND", f"no research session for chat {session_id!r}")
        text = " ".join(str(reason or "").split())[:400] or "operator stopped"
        return self._finish(research, "stopped", text, by=by)

    def stop_for_session(
        self, session_id: str, *, reason: str = "session deleted or archived",
        by: str = "session-lifecycle",
    ) -> bool:
        """Stop any active/paused research for a deleted or archived chat."""
        research = self.store.active_session_for_chat(session_id)
        if research is None:
            return False
        self._finish(research, "stopped", reason, by=by)
        return True

    def grants_view(self, limit: int = 50) -> dict[str, Any]:
        from .grants import grants_view  # noqa: PLC0415

        return grants_view(self.store, limit=limit)

    def revoke_grant(
        self, grant_id: str, *, by: str = "operator",
        reason: str = "operator revoked grant from permissions UI",
    ) -> dict[str, Any]:
        from .grants import revoke_grant  # noqa: PLC0415

        return revoke_grant(self.store, self._publish, self._finish, grant_id, by=by, reason=reason)

    def get_session(self, research_id: str) -> Optional[dict[str, Any]]:
        return self.store.get_session(research_id)

    def active_for_session(self, session_id: str) -> Optional[dict[str, Any]]:
        return self.store.active_session_for_chat(session_id)

    def view(self, research_id: str) -> Optional[dict[str, Any]]:
        research = self.store.get_session(research_id)
        if research is None:
            return None
        turns = self.store.list_turns(research_id, limit=100)
        reviews = self.store.list_reviews(research_id, limit=50)
        grant = None
        grants = self._grants_for(research_id)
        if grants:
            grant = grants[-1]
        return {
            "session": research,
            "budgetView": policy.budget_view(research),
            "turns": turns,
            "reviews": reviews,
            "grant": grant,
            "latestReview": self.store.get_review(research.get("lastReviewId") or "") if research.get("lastReviewId") else None,
        }

    def _grants_for(self, research_id: str) -> list[dict[str, Any]]:
        rows = self.store._db.execute(
            "SELECT * FROM ResearchGrant WHERE researchId=? ORDER BY createdAt ASC, rowid ASC",
            (research_id,),
        ).fetchall()
        out = []
        for row in rows or []:
            grant = self.store._grant_row(row)  # noqa: SLF001
            if grant:
                out.append(grant)
        return out

    def status(self, session_id: str) -> dict[str, Any]:
        research = self.store.active_session_for_chat(session_id) or self.store.latest_session_for_chat(session_id)
        if research is None:
            return {"active": False, "mode": self._mode(), "session": None,
                    "turns": [], "reviews": [], "budgetView": {}}
        view = self.view(research["id"]) or {"session": research}
        view["active"] = research.get("status") in ("active", "paused")
        view["mode"] = self._mode()
        return view

    def list_turns(self, research_id: str, limit: int = 200) -> list[dict[str, Any]]:
        return self.store.list_turns(research_id, limit=limit)

    def list_reviews(self, research_id: str, limit: int = 100) -> list[dict[str, Any]]:
        return self.store.list_reviews(research_id, limit=limit)

    # -- scheduling ---------------------------------------------------------
    def _schedule_turn(
        self, research: dict[str, Any], kind: str, *, trigger: str,
        review: Optional[dict[str, Any]] = None,
        extra_brief: Optional[str] = None,
    ) -> dict[str, Any]:
        research = self.store.get_session(research["id"]) or research
        if research.get("status") != "active":
            return research
        mode = self._mode()
        now = self._now()
        if not self._hold_lease(research["id"], now=now):
            return research
        if mode == "off":
            return self._finish(research, "blocked", "Research Mode is disabled", report=False)["session"]
        if self.store.active_turn(research["id"]) is not None:
            return research
        cap = self._cap_reason(research, now, kind=kind)
        if cap:
            return self._finish(research, "blocked", cap)["session"]
        if mode == "shadow":
            counts = self._experiment_counts()
            return shadow.record_shadow_turn(
                self.store, self._publish, research, kind=kind, trigger=trigger, now=now,
                counts=counts, progressed=True, quiet=int(research.get("quietWakes") or 0),
                phase="waiting", next_wake_at=policy.add_seconds(now, policy.IDLE_WAIT_S),
                increment=kind == WORK,
            )
        active_user = self._active_user_run(str(research["sessionId"]))
        if active_user is not None:
            research["phase"] = "waiting"
            research["nextWakeAt"] = now
            research["updatedAt"] = now
            saved = self.store.save_session(research)
            self._publish("research.waiting", {
                "researchId": saved["id"], "sessionId": saved["sessionId"],
                "reason": f"user run {active_user.get('id') or 'active'} in progress",
                "wakeAt": saved["nextWakeAt"],
            })
            return saved
        tasks = self._tasks()
        if tasks is None:
            return self._finish(research, "blocked", "task runtime unavailable")["session"]
        plan_id = research.get("planId")
        if not plan_id:
            try:
                from ..tasks.model import CreatePlanInput  # noqa: PLC0415

                plan = tasks.create_plan(CreatePlanInput(
                    name=f"Research: {research['goal'][:100]}",
                    objective=research["goal"],
                    metadata={"source": "research", "researchId": research["id"],
                              "sessionId": research["sessionId"]},
                ))
                tasks.start_plan(plan.id)
                plan_id = plan.id
                research["planId"] = plan_id
            except Exception as exc:  # noqa: BLE001
                return self._finish(research, "blocked", f"could not create research plan: {exc}")["session"]
        ordinal = self.store.next_turn_ordinal(research["id"])
        turn_id = _id("resturn")
        now = self._now()
        usage = dict(research.get("usage") or {})
        baseline = research.get("experimentBaseline") if isinstance(research.get("experimentBaseline"), dict) else {}
        pending_user = str(usage.get("pendingUserMessage", "") or "")
        pending_digest = usage.get("pendingResultDigest") if isinstance(usage.get("pendingResultDigest"), dict) else None
        if kind == WORK:
            usage.pop("pendingUserMessage", None)
            usage.pop("pendingResultDigest", None)
            baseline = self._experiment_counts()
            research["workTurns"] = int(research.get("workTurns") or 0) + 1
            brief = reviewer.work_brief(
                research, turn=ordinal, review=review, user_message=pending_user or None,
                progress={"experimentCounts": baseline, "lastWork": research.get("lastWorkRunId")},
                result_digest=pending_digest,
            )
            if extra_brief:
                brief = f"{brief}\n\n{extra_brief}"[:16_000]
            if rd_ctx := rd_context.build_rd_work_context(self.host, research):
                brief = f"{brief}\n\n{rd_ctx}"[:16_000]
            research["phase"] = "work"
            research["experimentBaseline"] = baseline
            autonomy = str((research.get("budget") or {}).get("autonomy") or "edit_verify")
            allowed = None
            max_steps = int((research.get("budget") or {}).get("perTurnMaxSteps") or 24)
        else:
            research["reviewTurns"] = int(research.get("reviewTurns") or 0) + 1
            pack = reviewer.evidence_pack(self.host, research)
            brief = reviewer.review_brief(research, pack)
            if extra_brief:
                brief = f"{brief}\n\n{extra_brief}"[:32_000]
            research["phase"] = "reviewing"
            autonomy = "plan_only"
            allowed = list(REVIEW_ALLOWED_TOOLS)
            max_steps = int((research.get("budget") or {}).get("reviewMaxSteps") or 8)
        research["usage"] = usage
        research["nextWakeAt"] = None
        research["updatedAt"] = now
        model = dict(research.get("modelSettings") or {})
        if kind == REVIEW and research.get("reviewerModel"):
            raw = str(research["reviewerModel"]).strip()
            if "/" in raw:
                provider, name = raw.split("/", 1)
                if provider and name:
                    model = {"provider": provider.strip(), "model": name.strip()}
        metadata: dict[str, Any] = {
            "source": "research", "researchId": research["id"],
            "researchTurnId": turn_id, "researchKind": kind,
            "sessionId": research["sessionId"], "autonomy": autonomy,
            "maxSteps": max_steps,
            "escalateOnExhaustion": "BLOCKED",
        }
        if research.get("workspaceId"):
            metadata["workspaceId"] = research["workspaceId"]
        if model:
            metadata["modelSettings"] = model
        if allowed is not None:
            metadata["allowedTools"] = allowed
        if kind == WORK:
            metadata["conversationId"] = research["sessionId"]
        try:
            from ..tasks.model import CreateTaskInput, TaskType  # noqa: PLC0415

            task = tasks.create_task(CreateTaskInput(
                title=f"Research {kind} turn {ordinal}"[:120],
                plan_id=plan_id,
                objective=brief,
                task_type=TaskType.GENERAL,
                acceptance_criteria=[],
                max_retries=0,
                metadata=metadata,
            ))
        except Exception as exc:  # noqa: BLE001
            return self._finish(research, "blocked", f"could not schedule {kind} turn: {exc}", report=False)["session"]
        turn = self.store.save_turn({
            "id": turn_id, "researchId": research["id"], "sessionId": research["sessionId"],
            "ordinal": ordinal, "kind": kind, "trigger": trigger,
            "taskId": task.id, "status": "queued", "createdAt": now,
        })
        saved = self.store.save_session(research)
        if kind == WORK:
            saved["lastWorkTaskId"] = task.id
            saved = self.store.save_session(saved)
        try:
            tasks.resume_plan_for_work(plan_id)
        except Exception:  # noqa: BLE001
            pass
        self._publish("research.turn.queued", {
            "researchId": saved["id"], "sessionId": saved["sessionId"],
            "turnId": turn["id"], "ordinal": ordinal, "kind": kind,
            "taskId": task.id, "trigger": trigger,
        })
        self._wake_scheduler()
        return saved

    # -- event + tick handling ---------------------------------------------
    def on_bus_event(self, event: dict[str, Any]) -> None:
        if self._closed or not isinstance(event, dict):
            return
        etype = str(event.get("type") or "")
        if etype in TERMINAL_TASK_EVENTS:
            data = event.get("data") if isinstance(event.get("data"), dict) else {}
            task_id = str(event.get("taskId") or data.get("taskId") or "")
            if task_id:
                try:
                    self.handle_task_event(task_id, event_type=etype)
                except Exception:  # noqa: BLE001
                    log.warning("research task event failed", exc_info=True)
            return
        if etype in TERMINAL_RUN_EVENTS:
            run_id = str(event.get("runId") or "")
            if run_id and not run_id.startswith("taskrun_"):
                try:
                    self._handle_user_run(run_id)
                except Exception:  # noqa: BLE001
                    pass
            return
        if etype.startswith("experiment.run.") and etype in (
            "experiment.run.finished", "experiment.run.failed", "experiment.run.cancelled",
        ):
            try:
                self._wake_waiting(event)
            except Exception:  # noqa: BLE001
                pass

    def handle_task_event(self, task_id: str, *, event_type: str = "") -> None:
        turn = self.store.find_turn_by_task(task_id)
        if turn is None or turn.get("status") in ("completed", "failed", "cancelled", "skipped"):
            return
        if not self._hold_lease(turn["researchId"]):
            return
        task = self._task_for(task_id)
        expected = TERMINAL_TASK_EVENTS.get(event_type)
        status = ""
        if task is not None:
            task_status = str(getattr(getattr(task, "status", None), "value", getattr(task, "status", "")))
            if task_status == "COMPLETED":
                status = "completed"
            elif task_status in ("CANCELLED",):
                status = "cancelled"
            elif task_status in ("FAILED", "BLOCKED"):
                status = "failed"
        if not status:
            status = expected or ""
        if not status:
            return
        output_ref = str(getattr(task, "output_reference", "") or "") if task is not None else ""
        run_id = output_ref if output_ref.startswith("run_") or output_ref.startswith("taskrun_") else ""
        if not run_id:
            run_id = self._latest_task_run_id(task_id)
        run = self._run_for(run_id) if run_id else None
        output = str((run or {}).get("output") or "")
        error = ""
        if task is not None:
            error = str(getattr(task, "error", "") or "")
        if not error and isinstance(run, dict):
            raw_error = run.get("error")
            if isinstance(raw_error, dict):
                error = str(raw_error.get("message") or raw_error.get("code") or "")
            elif raw_error:
                error = str(raw_error)
        if not error and status != "completed":
            error = f"{turn['kind']} turn {status}"
        summary = self._run_summary(run, status, output, error)
        turn_status = "completed" if status == "completed" else ("cancelled" if status == "cancelled" else "failed")
        now = self._now()
        saved_turn = self.store.save_turn({
            **turn, "status": turn_status, "runId": run_id or turn.get("runId"),
            "summary": summary, "error": error or None,
            "startedAt": turn.get("startedAt") or now, "finishedAt": now,
        })
        research = self.store.get_session(turn["researchId"])
        if research is not None:
            research = self._record_usage(research, run)
            if turn["kind"] == WORK:
                research["lastWorkRunId"] = run_id or research.get("lastWorkRunId")
            research["updatedAt"] = now
            research = self.store.save_session(research)
        if research is None or research.get("status") != "active":
            if research is not None and research.get("status") == "paused":
                research["phase"] = "idle"
                self.store.save_session(research)
            return
        if turn["kind"] == WORK:
            self._after_work(research, saved_turn, output)
        else:
            self._after_review(research, saved_turn, output)

    def _latest_task_run_id(self, task_id: str) -> str:
        tasks = self._tasks()
        store = getattr(tasks, "_store", None) if tasks is not None else None
        db = getattr(store, "db", None) or getattr(store, "_db", None)
        if db is not None:
            try:
                row = db.execute(
                    "SELECT runId FROM HarnessTaskExecution WHERE taskId=? ORDER BY attempt DESC LIMIT 1",
                    (task_id,),
                ).fetchone()
                if row and row[0]:
                    return str(row[0])
            except Exception:  # noqa: BLE001
                pass
        return f"taskrun_{task_id}_1"

    def _run_summary(
        self, run: Optional[dict[str, Any]], status: str, output: str, error: str,
    ) -> dict[str, Any]:
        summary: dict[str, Any] = {
            "status": status,
            "outputHead": output[:2000],
            "outputTail": output[-2000:] if len(output) > 2000 else output,
            "error": error or None,
        }
        if isinstance(run, dict):
            for src, dst in (
                ("totalTokens", "totalTokens"), ("toolCalls", "toolCalls"),
                ("modelSteps", "modelSteps"), ("totalCost", "totalCost"),
                ("exitCode", "exitCode"), ("error", "runError"),
            ):
                if run.get(src) is not None:
                    summary[dst] = run.get(src)
        return summary

    def _record_usage(self, research: dict[str, Any], run: Optional[dict[str, Any]]) -> dict[str, Any]:
        if not isinstance(run, dict):
            return research
        usage = dict(research.get("usage") or {})
        tokens = run.get("totalTokens")
        if isinstance(tokens, (int, float)) and not isinstance(tokens, bool) and tokens >= 0:
            prev = usage.get("tokens")
            usage["tokens"] = int(tokens) + (int(prev) if isinstance(prev, (int, float)) else 0)
        # Real spend lives in `ModelRequest`; unpriced stays UNAVAILABLE, never 0.
        from ..run_cost import estimate_run_cost_from_attempts  # noqa: PLC0415

        run_id = str(run.get("id") or "")
        accounting = estimate_run_cost_from_attempts(getattr(self.host, "store", None), run_id) if run_id else None
        cost = accounting.get("costUsd") if accounting is not None else None
        if cost is None:
            cost = run.get("totalCost")
        if isinstance(cost, (int, float)) and not isinstance(cost, bool) and cost >= 0:
            prev_cost = usage.get("costUsd")
            usage["costUsd"] = round(float(cost) + (float(prev_cost) if isinstance(prev_cost, (int, float)) else 0.0), 6)
        if accounting is not None:
            usage["costSource"] = "model_attempts"
            usage["costPriced"] = bool(accounting.get("priced"))
            usage["costEstimated"] = bool(accounting.get("estimated"))
            usage["costAttempts"] = int(accounting.get("attempts") or 0)
        research["usage"] = usage
        return research

    def _after_work(self, research: dict[str, Any], turn: dict[str, Any], output: str) -> None:
        _ = output
        if turn.get("status") != "completed":
            error = str(turn.get("error") or "work turn failed")
            if is_transient_cooldown(error):
                wait = cooldown_wait_seconds(error)
                research["phase"] = "waiting"
                research["nextWakeAt"] = policy.add_seconds(self._now(), wait)
                research["updatedAt"] = self._now()
                saved = self.store.save_session(research)
                self._publish("research.waiting", {
                    "researchId": saved["id"], "sessionId": saved["sessionId"],
                    "reason": error, "wakeAt": saved["nextWakeAt"],
                })
                return
            self._finish(research, "blocked", f"work turn failed: {error[:300]}")
            return
        baseline = research.get("experimentBaseline") if isinstance(research.get("experimentBaseline"), dict) else {}
        current = self._experiment_counts()
        progressed = any(int(current.get(k) or 0) > int(baseline.get(k) or 0) for k in current)
        usage = dict(research.get("usage") or {})
        result_wake = bool(usage.pop("progressWake", False))
        if progressed or result_wake:
            research["quietWakes"] = 0
        else:
            research["quietWakes"] = int(research.get("quietWakes") or 0) + 1
        research["usage"] = usage
        research["updatedAt"] = self._now()
        research = self.store.save_session(research)
        max_quiet = int((research.get("budget") or {}).get("maxQuietWakes") or 3)
        if not progressed and not result_wake and int(research.get("quietWakes") or 0) >= max_quiet:
            self._finish(
                research, "stopped",
                f"quiet-wake limit reached: {research['quietWakes']} work turn(s) produced no new experiment, run or verified metric",
            )
            return
        cap = self._cap_reason(research, self._now(), kind=REVIEW, counts=current)
        if cap:
            self._finish(research, "blocked", cap)
            return
        self._schedule_turn(research, REVIEW, trigger="work_completed")

    def _after_review(self, research: dict[str, Any], turn: dict[str, Any], output: str) -> None:
        if turn.get("status") != "completed":
            error = str(turn.get("error") or "reviewer turn failed")
            if is_transient_cooldown(error):
                wait = cooldown_wait_seconds(error)
                research["phase"] = "waiting"
                research["nextWakeAt"] = policy.add_seconds(self._now(), wait)
                research["updatedAt"] = self._now()
                saved = self.store.save_session(research)
                self._publish("research.waiting", {
                    "researchId": saved["id"], "sessionId": saved["sessionId"],
                    "reason": error, "wakeAt": saved["nextWakeAt"],
                })
                return
            self._finish(research, "blocked", f"reviewer unavailable: {error[:300]}")
            return
        try:
            parsed = reviewer.parse_review_output(output)
            known = reviewer.known_evidence_refs(self.host)
            unknown = [ref for ref in parsed["evidenceRefs"] if ref not in known]
            if unknown:
                raise reviewer.ReviewError(
                    "REVIEW_UNKNOWN_EVIDENCE",
                    f"unknown evidence reference(s): {', '.join(unknown[:5])}",
                )
        except reviewer.ReviewError as exc:
            usage = dict(research.get("usage") or {})
            repairs = int(usage.get("reviewRepairs") or 0)
            if turn.get("trigger") != "review_repair" and int(research.get("reviewTurns") or 0) < int((research.get("budget") or {}).get("maxReviews") or 24):
                usage["reviewRepairs"] = repairs + 1
                research["usage"] = usage
                research["phase"] = "reviewing"
                research["updatedAt"] = self._now()
                saved = self.store.save_session(research)
                self._publish("research.review.invalid", {
                    "researchId": saved["id"], "turnId": turn["id"], "code": exc.code,
                    "message": exc.message, "repair": True,
                })
                repair = reviewer.review_repair_prompt(output, exc.message)
                self._schedule_turn(saved, REVIEW, trigger="review_repair", extra_brief=repair)
                return
            self._finish(research, "blocked", f"reviewer invalid after repair: {exc.message[:300]}")
            return
        review = self.store.save_review({
            "id": _id("resrev"), "researchId": research["id"], "turnId": turn["id"],
            "reviewerRunId": turn.get("runId"), "verdict": parsed["verdict"],
            "recommendedMove": parsed["recommendedMove"], "summary": parsed["summary"],
            "nextIdea": parsed.get("nextIdea"), "evidenceRefs": parsed["evidenceRefs"],
            "validation": "ok", "createdAt": self._now(),
        })
        research["lastReviewId"] = review["id"]
        research["updatedAt"] = self._now()
        research = self.store.save_session(research)
        self._publish("research.review.completed", {
            "researchId": research["id"], "sessionId": research["sessionId"],
            "reviewId": review["id"], "verdict": review["verdict"],
            "recommendedMove": review["recommendedMove"],
        })
        verdict = review["verdict"]
        if verdict == "done":
            self._finish(research, "completed", f"review: {review['summary']}")
            return
        if verdict == "blocked":
            self._finish(research, "blocked", f"review: {review['summary']}")
            return
        if verdict == "wait":
            research["phase"] = "waiting"
            research["nextWakeAt"] = policy.add_seconds(self._now(), policy.IDLE_WAIT_S)
            research["updatedAt"] = self._now()
            saved = self.store.save_session(research)
            self._publish("research.waiting", {
                "researchId": saved["id"], "sessionId": saved["sessionId"],
                "reason": review["summary"], "wakeAt": saved["nextWakeAt"],
            })
            return
        cap = self._cap_reason(research, self._now(), kind=WORK)
        if cap:
            self._finish(research, "blocked", cap)
            return
        self._schedule_turn(research, WORK, trigger="review", review=review)

    def _finish(
        self, research: dict[str, Any], status: str, reason: str, *,
        by: str = "controller", report: bool = True,
    ) -> dict[str, Any]:
        research = self.store.get_session(research["id"]) or research
        now = self._now()
        if status not in ("completed", "blocked", "stopped"):
            status = "stopped"
        research.update({
            "status": status, "phase": "idle", "stopReason": reason[:1000],
            "stoppedAt": now, "updatedAt": now, "nextWakeAt": None,
        })
        if report:
            try:
                artifact = self._write_report_artifact(research)
                if artifact is not None:
                    research["reportArtifactId"] = getattr(artifact, "id", None) or str(artifact)
            except Exception:  # noqa: BLE001 - report registration never blocks stop
                log.warning("research report artifact failed", exc_info=True)
        saved = self.store.save_session(research)
        self._release_lease(saved["id"])
        revoked = self.store.revoke_grants(saved["id"], by=by, reason=reason)
        if revoked:
            self._publish("research.grant.revoked", {
                "researchId": saved["id"], "sessionId": saved["sessionId"],
                "by": by, "reason": reason, "count": revoked,
            })
        try:
            active_turn = self.store.active_turn(saved["id"])
            if active_turn:
                if active_turn.get("taskId"):
                    tasks = self._tasks()
                    if tasks is not None:
                        tasks.cancel_task(active_turn["taskId"], reason=reason[:400], actor_id=by)
                self.store.save_turn({
                    **active_turn, "status": "cancelled",
                    "error": f"research {status}: {reason[:300]}",
                    "summary": {"status": "cancelled", "reason": reason[:500]},
                    "finishedAt": now,
                })
        except Exception:  # noqa: BLE001
            pass
        event = {
            "completed": "research.completed",
            "blocked": "research.blocked",
            "stopped": "research.stopped",
        }[status]
        self._publish(event, {
            "researchId": saved["id"], "sessionId": saved["sessionId"],
            "status": status, "reason": reason, "by": by,
            "artifact": saved.get("reportArtifactId"),
        })
        return {"session": saved, "budgetView": policy.budget_view(saved)}

    def _write_report_artifact(self, research: dict[str, Any]) -> Optional[Any]:
        artifacts = getattr(self.host, "artifacts", None)
        if artifacts is None:
            return None
        lines = [
            f"# Research Mode — {research.get('goal', '')[:120]}", "",
            f"- sessionId: `{research.get('sessionId')}`",
            f"- status: `{research.get('status')}`",
            f"- goal: {research.get('goal')}",
            f"- work turns: {research.get('workTurns')} / review turns: {research.get('reviewTurns')}",
            f"- stop reason: {research.get('stopReason') or '—'}",
            "", "## Recorded reviews", "",
        ]
        reviews = self.store.list_reviews(research["id"], limit=20)
        if not reviews:
            lines.append("_No reviewer reports recorded._")
        for review in reviews:
            refs = ", ".join(review.get("evidenceRefs") or []) or "none"
            lines.append(
                f"- **{review.get('verdict')} / {review.get('recommendedMove')}** — "
                f"{review.get('summary')} (evidence: {refs})"
            )
        lines += ["", "## Experiment tree and verified metrics", ""]
        exp_store = self._experiment_store()
        exps = []
        if exp_store is not None:
            try:
                exps = exp_store.list_experiments(None, include_archived=False)[-30:]
            except Exception:  # noqa: BLE001
                exps = []
        if not exps:
            lines.append("_No recorded experiments._")
        for exp in exps:
            lines.append(
                f"- `{exp.get('id')}` **{exp.get('name')}** "
                f"[{exp.get('status')}] parent={exp.get('parentId') or 'root'} "
                f"branch=`{exp.get('branch')}`"
            )
            if exp_store is not None:
                try:
                    for metric in exp_store.list_metrics(exp["id"], ok_only=True, limit=12):
                        comp = metric.get("comparison") or {}
                        lines.append(
                            f"  - verified metric `{metric.get('name')}` = {metric.get('value')} "
                            f"({comp.get('outcome') or comp.get('status')}), "
                            f"locator `{metric.get('locator')}`"
                        )
                except Exception:  # noqa: BLE001
                    pass
        lines += ["", "## Cost", ""]
        usage = research.get("usage") or {}
        tokens = usage.get("tokens")
        cost = usage.get("costUsd")
        lines.append(
            f"- tokens: {tokens if tokens is not None else 'UNAVAILABLE'}"
            f" · model cost: {('$%.4f' % cost) if isinstance(cost, (int, float)) else 'UNAVAILABLE'}"
        )
        markdown = "\n".join(lines).strip() + "\n"
        return artifacts.register_bytes(
            markdown.encode("utf-8"),
            name=f"research-{research['id']}.md",
            owner_id="local",
            description=f"Autonomous Research Mode report for {research.get('goal', '')[:80]}",
            source_tool="research_mode",
            tags=["research", "research-mode", "report"],
            idempotency_key=f"research-report:{research['id']}:{research.get('status')}",
            metadata={
                "researchId": research["id"], "sessionId": research.get("sessionId"),
                "status": research.get("status"), "stopReason": research.get("stopReason"),
            },
        )

    # -- user activity ------------------------------------------------------
    def _handle_user_run(self, run_id: str) -> None:
        run = self._run_for(run_id)
        if not isinstance(run, dict):
            return
        if self._is_research_run(run):
            return
        session_id = str(run.get("sessionId") or "")
        if not session_id:
            return
        research = self.store.active_session_for_chat(session_id)
        if research is None or research.get("status") != "active":
            return
        usage = dict(research.get("usage") or {})
        query = ""
        if isinstance(run.get("input"), dict):
            query = str(run["input"].get("query") or "")
        query = query or str(run.get("query") or "")
        if query:
            usage["pendingUserMessage"] = query[:1500]
        research["usage"] = usage
        research["quietWakes"] = 0
        research["updatedAt"] = self._now()
        saved = self.store.save_session(research)
        self._publish("research.user_message", {
            "researchId": saved["id"], "sessionId": session_id, "runId": run_id,
        })
        if (saved.get("phase") in ("waiting", "idle") and self.store.active_turn(saved["id"]) is None
                and self._mode() == "on"):
            self._schedule_turn(saved, WORK, trigger="user_message")

    def _wake_waiting(self, event: Optional[dict[str, Any]] = None) -> None:
        data = event.get("data") if isinstance(event, dict) and isinstance(event.get("data"), dict) else {}
        run_id = str(data.get("runId") or "")
        from .digest import result_digest  # noqa: PLC0415

        digest = result_digest(self._experiment_store(), run_id, data) if run_id else None
        owner = str((digest or {}).get("researchId") or "")
        for research in self.store.list_drivable_sessions():
            if research.get("status") != "active" or research.get("phase") != "waiting":
                continue
            if owner and owner != research["id"]:
                continue
            if self.store.active_turn(research["id"]) is not None:
                continue
            usage = dict(research.get("usage") or {})
            if digest is not None:
                usage["pendingResultDigest"] = digest
            usage["progressWake"] = True
            research["usage"] = usage
            research["quietWakes"] = 0
            research["nextWakeAt"] = None
            self.store.save_session(research)
            if self._mode() == "on":
                self._schedule_turn(research, WORK, trigger="run_result")

    def _shadow_step(self, research: dict[str, Any], now: str, report: dict[str, int]) -> None:
        """One would-be work/review/wake/cost step; never creates a task."""
        if research.get("status") != "active":
            return
        if not self._hold_lease(research["id"], now=now):
            return
        counts = self._experiment_counts()
        budget = research.get("budget") if isinstance(research.get("budget"), dict) else {}
        plan = shadow.plan_shadow(
            research, counts, now=now, cap=self._cap_reason(research, now, counts=counts),
            max_quiet=int(budget.get("maxQuietWakes") or 3),
        )
        usage = plan["usage"]
        usage["shadowLaunchSpendUsd"] = 0.0
        usage["shadowLaunchTokens"] = 0
        research["usage"] = usage
        report["shadow"] += 1
        if plan["stop"]:
            self._finish(research, "stopped", plan["stop"], by="shadow")
            report["stopped"] += 1
            return
        shadow.record_shadow_turn(
            self.store, self._publish, research, kind=plan["kind"], trigger=plan["trigger"],
            now=now, counts=counts, progressed=plan["progressed"], quiet=plan["quiet"],
            phase=plan["phase"], next_wake_at=plan["nextWakeAt"],
            reviewer=plan.get("reviewer"), wait=plan["wait"], increment=not plan["wait"],
        )

    # -- tick (existing automation clock) ----------------------------------
    async def tick(self, now: Any = None) -> dict[str, int]:
        """Async hook for AutomationEngine; tests may await this directly."""
        _ = now
        return self._tick()

    def _tick(self) -> dict[str, int]:
        report = {"checked": 0, "scheduled": 0, "stopped": 0, "waiting": 0, "shadow": 0}
        mode = self._mode()
        now = self._now()
        sessions = self.store.list_drivable_sessions()
        if mode == "off":
            paused = self.store.list_sessions(status="paused", limit=500)
            seen: set[str] = set()
            for research in [*sessions, *paused]:
                if research["id"] in seen or not self._hold_lease(research["id"], now=now):
                    continue
                seen.add(research["id"])
                self._finish(research, "stopped", "Research Mode disabled", by="feature-flag")
                report["stopped"] += 1
            return report
        if mode == "shadow":
            for research in sessions:
                next_wake = research.get("nextWakeAt")
                if next_wake and str(now) < str(next_wake):
                    report["waiting"] += 1
                    continue
                self._shadow_step(research, now, report)
            return report
        if mode != "on":
            return report
        for research in sessions:
            report["checked"] += 1
            if research.get("status") != "active":
                continue
            active_turn = self.store.active_turn(research["id"])
            if active_turn is not None:
                self._hold_lease(research["id"], now=now)
                task = self._task_for(str(active_turn.get("taskId") or ""))
                if task is not None:
                    status = str(getattr(getattr(task, "status", None), "value", getattr(task, "status", "")))
                    if status in ("COMPLETED", "FAILED", "BLOCKED", "CANCELLED"):
                        self.handle_task_event(str(active_turn.get("taskId")))
                else:
                    # Recover a missing task honestly rather than waiting forever.
                    task_id = str(active_turn.get("taskId") or "")
                    now_iso_value = self._now()
                    failed_turn = self.store.save_turn({
                        **active_turn, "status": "failed",
                        "error": "task row missing during recovery",
                        "summary": {"status": "failed", "error": "task row missing during recovery"},
                        "startedAt": active_turn.get("startedAt") or now_iso_value,
                        "finishedAt": now_iso_value,
                    })
                    current = self.store.get_session(active_turn["researchId"])
                    if current is not None and current.get("status") == "active":
                        if active_turn["kind"] == WORK:
                            self._after_work(current, failed_turn, "")
                        else:
                            self._after_review(current, failed_turn, "")
                    self._publish("research.turn.recovered_failed", {
                        "researchId": active_turn["researchId"], "turnId": active_turn["id"],
                        "taskId": task_id,
                    })
                continue
            cap = self._cap_reason(research, now, kind=WORK)
            if cap:
                self._finish(research, "blocked", cap)
                report["stopped"] += 1
                continue
            next_wake = research.get("nextWakeAt")
            if next_wake and str(now) < str(next_wake):
                report["waiting"] += 1
                continue
            updated = self._schedule_turn(research, WORK, trigger="wake")
            report["scheduled"] += 1
            _ = updated
        return report


__all__ = ["GRANT_TOOLS", "ResearchService", "TERMINAL_TASK_EVENTS"]
