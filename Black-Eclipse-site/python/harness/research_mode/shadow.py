"""Pure planner + durable recording for Research Mode shadow rollout.

Shadow mode computes and logs would-be work/review/wake decisions from recorded
evidence only. It never creates a Task, launches a run, or fabricates a reviewer
verdict or cost. Reviewer verdict is explicitly `UNAVAILABLE` and spend from
shadow turns is 0 by construction; observed real spend stays on `usage`.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from . import policy
from .model import REVIEW, WORK


def plan_shadow(
    research: dict[str, Any], counts: dict[str, int], *, now: str,
    cap: Optional[str], max_quiet: int,
) -> dict[str, Any]:
    """One deterministic would-be step from real recorded evidence."""
    usage = dict(research.get("usage") or {})
    baseline = research.get("experimentBaseline") if isinstance(research.get("experimentBaseline"), dict) else {}
    progressed = (
        any(int(counts.get(k) or 0) > int(baseline.get(k) or 0) for k in counts)
        or bool(usage.pop("progressWake", False))
    )
    quiet = 0 if progressed else int(research.get("quietWakes") or 0) + 1
    phase = str(research.get("phase") or "idle")
    stop = cap or (f"shadow quiet-wake limit reached: {quiet}" if quiet >= max_quiet and not progressed else None)
    base = {
        "usage": usage, "counts": counts, "progressed": progressed,
        "quiet": quiet, "stop": stop, "wait": False,
        "reviewer": None,
    }
    if stop:
        return base
    if phase in ("waiting", "idle") and not progressed:
        return {
            **base, "wait": True, "kind": WORK, "trigger": "shadow_wait",
            "phase": "waiting", "nextWakeAt": policy.add_seconds(now, policy.quiet_wait_seconds(quiet)),
        }
    if phase == REVIEW or phase == "reviewing" or progressed:
        return {
            **base, "kind": WORK, "trigger": "shadow_progress" if progressed else "shadow_after_review",
            "phase": "work", "nextWakeAt": policy.add_seconds(now, policy.IDLE_WAIT_S),
        }
    return {
        **base, "kind": REVIEW, "trigger": "shadow_after_work",
        "phase": "reviewing", "nextWakeAt": policy.add_seconds(now, policy.IDLE_WAIT_S),
        "reviewer": {
            "verdict": "UNAVAILABLE", "launched": False,
            "summary": "Shadow mode does not launch a reviewer; no verdict is fabricated.",
        },
    }


def record_shadow_turn(
    store: Any, publish: Callable[[str, dict[str, Any]], None],
    research: dict[str, Any], *, kind: str, trigger: str, now: str,
    counts: dict[str, int], progressed: bool, quiet: int,
    phase: str, next_wake_at: str, reviewer: Optional[dict[str, Any]] = None,
    wait: bool = False, increment: bool = True,
) -> dict[str, Any]:
    """Persist one skipped would-be turn + event; no task/run is created."""
    ordinal = store.next_turn_ordinal(research["id"])
    turn_id = f"resturn_{__import__('uuid').uuid4().hex[:16]}"
    if increment:
        if kind == WORK:
            research["workTurns"] = int(research.get("workTurns") or 0) + 1
        else:
            research["reviewTurns"] = int(research.get("reviewTurns") or 0) + 1
    research["phase"] = phase
    research["nextWakeAt"] = next_wake_at
    research["quietWakes"] = quiet
    research["experimentBaseline"] = counts
    research["updatedAt"] = now
    summary = {
        "shadow": True, "wouldSchedule": kind, "notLaunched": True,
        "launchSpendUsd": 0.0, "launchTokens": 0,
        "progressed": progressed, "quietWakes": quiet,
        "experimentCounts": counts,
        **({"reviewer": reviewer} if reviewer else {}),
    }
    turn = store.save_turn({
        "id": turn_id, "researchId": research["id"], "sessionId": research["sessionId"],
        "ordinal": ordinal, "kind": kind, "trigger": trigger,
        "taskId": None, "status": "skipped", "summary": summary,
        "createdAt": now, "finishedAt": now,
    })
    saved = store.save_session(research)
    publish("research.turn.shadow", {
        "researchId": saved["id"], "sessionId": saved["sessionId"],
        "turnId": turn["id"], "ordinal": ordinal, "kind": kind,
        "trigger": trigger, "wakeAt": next_wake_at, "launched": False,
        "reviewer": reviewer, "quietWakes": quiet, "progressed": progressed,
        "experimentCounts": counts, "launchSpendUsd": 0.0, "launchTokens": 0,
        "observedCostUsd": (research.get("usage") or {}).get("costUsd"),
        "observedCostPriced": (research.get("usage") or {}).get("costPriced"),
        "wait": wait,
    })
    return saved


__all__ = ["plan_shadow", "record_shadow_turn"]
