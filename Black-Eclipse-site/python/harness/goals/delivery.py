"""Goal delivery gate and durable report fallback (2026-12-12).

A goal's completion gate used to prove only that its claims carried provenance.
That is necessary, not sufficient: a run whose final message was cut off has no
verdict at all, and it must never be marked `done`. This module owns the two
delivery rules:

* `answer_delivery_issue` — a deterministic check that the answer is present,
  finished, and not a bare refusal.
* `write_goal_report` — for a long goal, persist the answer as a Markdown
  artifact BEFORE the goal can complete, so a truncated chat message cannot
  lose the verdict. The artifact id/path is recorded on the goal verdict.

Both are best-effort at the edges: a missing artifact service never blocks the
run, it only means the fallback could not be written.
"""

from __future__ import annotations

from typing import Any, Optional

from ..answer_guard import is_bare_refusal
from ..answer_truncation import looks_truncated_text

#: A goal answer at least this long is treated as a report worth persisting.
REPORT_MIN_CHARS = 1_200

#: Task types whose verdict is a long-form deliverable by default.
_REPORT_TASK_TYPES = frozenset({"finance", "research", "data", "code"})


def answer_delivery_issue(output: str, *, truncated: Optional[bool] = None) -> str:
    """Why this answer cannot satisfy a goal's completion gate, or "".

    Pure and conservative: it says nothing about whether the analysis is right
    (the task verifier and evidence ledger own that). It only refuses to call a
    missing, cut-off or empty deliverable "done".
    """
    text = str(output or "").strip()
    if not text:
        return "the final answer is empty; there is no deliverable to complete on"
    if truncated is None:
        truncated = looks_truncated_text(text)
    if truncated:
        return "the final answer is truncated mid-sentence; finish it before completing"
    if is_bare_refusal(text):
        return "the final answer is a refusal, not the requested deliverable"
    return ""


def should_write_report(goal: Any, output: str, *, truncated: bool = False) -> bool:
    """Whether this goal's answer should be persisted as a report artifact."""
    text = str(output or "")
    if len(text.strip()) < 200:
        return False
    if truncated or len(text) >= REPORT_MIN_CHARS:
        return True
    task_type = str((getattr(goal, "contract", None) or {}).get("taskType") or "").lower()
    return task_type in _REPORT_TASK_TYPES


def write_goal_report(
    service: Any,
    goal: Any,
    run_id: Optional[str],
    output: str,
    turn: int,
    *,
    truncated: bool = False,
) -> Optional[dict[str, Any]]:
    """Persist the goal answer as a Markdown artifact and return its reference.

    Idempotent per `(goal, run)`, so re-evaluation never duplicates the report.
    A missing artifact service or a storage failure returns None; it never
    changes the answer or breaks evaluation.
    """
    if not should_write_report(goal, output, truncated=truncated):
        return None
    artifacts = getattr(service, "artifacts", None)
    if artifacts is None:
        return None
    title = str(getattr(goal, "objective", "") or "Goal")[:80].strip() or "Goal"
    name = f"Goal report — {title}.md"
    note = "partial answer (truncated)" if truncated else "verified turn answer"
    try:
        artifact = artifacts.register_bytes(
            str(output).encode("utf-8"),
            name=name,
            description=f"Goal turn {turn} report ({note}).",
            mime_type="text/markdown",
            source_tool="goal_report",
            agent_id="eclipse-agent",
            task_id=str(getattr(goal, "task_id", "") or "") or None,
            run_id=str(run_id or "") or None,
            tags=["goal-report"],
            idempotency_key=f"goal-report:{getattr(goal, 'id', '')}:{run_id or turn}",
            metadata={
                "goalId": str(getattr(goal, "id", "") or ""),
                "turn": int(turn),
                "truncated": bool(truncated),
            },
        )
    except Exception:  # noqa: BLE001 - the fallback must never break the goal
        return None
    return {
        "artifactId": str(getattr(artifact, "id", "") or ""),
        "name": str(getattr(artifact, "name", "") or name),
        "path": f"artifact://{getattr(artifact, 'id', '')}",
        "truncated": bool(truncated),
    }


__all__ = [
    "REPORT_MIN_CHARS",
    "answer_delivery_issue",
    "should_write_report",
    "write_goal_report",
]
