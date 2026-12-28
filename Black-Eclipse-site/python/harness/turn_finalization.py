"""Turn-finalization policy (QA O1).

The agent turn must switch to the forced, tool-less final-answer mode when:
  * the model-step budget is spent, the tool-call budget is spent, the token
    budget is spent, a stopAfterTools result arrived, or a tool-loop guard
    halted tools (existing triggers), OR
  * fewer than `FINAL_ANSWER_RESERVE_S` seconds remain on the run deadline.

The last trigger is the latency fix: long 24-step runs used to start another
tool round with only a few seconds left and end in RUN_TIMEOUT with an empty
output; finalizing early lets the model answer from the evidence already
gathered. Kept in its own module so `graph.py` stays inside its size ratchet.
"""

from __future__ import annotations

import re
from typing import Any, Optional

#: Wall-clock reserve kept for the forced, tool-less final answer. Sized for a
#: stalled model call plus the deterministic partial-answer fallback.
FINAL_ANSWER_RESERVE_S = 120.0

#: Margin inside the reserve kept so a final-answer model call that times out
#: still leaves time to persist the deterministic partial answer.
FINAL_GRACE_S = 5.0


def reserve_for_run(run_timeout_s: Any) -> float:
    """Reserve to keep for one run; small test runs cannot reserve 120s.

    The reserve is capped at 25% of the run budget and at the hard 120s value,
    so a 1200s chat run keeps the full reserve while a short 10s run still has a
    usable work window and a proportionate final-answer reserve.
    """
    try:
        total = float(run_timeout_s)
    except (TypeError, ValueError):
        return FINAL_ANSWER_RESERVE_S
    if total <= 0:
        return 0.0
    return min(FINAL_ANSWER_RESERVE_S, total * 0.25)

#: An answer that already states the evidence is unavailable/absent is an honest
#: refusal, not a missing-evidence check (QA C6: "still missing a computed
#: figure" appended to a MISSING_DATA refusal was pure noise).
_UNAVAILABLE_RE = re.compile(
    r"\b(unavailable|missing_data|could not|couldn't|cannot|can't|no data|"
    r"not run|unable to|no experiment was produced|never reached)\b",
    re.IGNORECASE,
)


def looks_like_honest_unavailability(text: str) -> bool:
    return bool(_UNAVAILABLE_RE.search(text or ""))


def remaining_seconds(deadline: Any) -> Optional[float]:
    if deadline is None:
        return None
    try:
        return float(deadline.remaining())
    except Exception:  # noqa: BLE001 - a deadline without remaining() cannot bound
        return None


def should_finalize_turn(
    *,
    step: int,
    max_steps: int,
    budget_spent: bool = False,
    token_budget_spent: bool = False,
    stopped_after: bool = False,
    guardrail_halt: bool = False,
    remaining_s: Optional[float] = None,
    deadline: Any = None,
    reserve_s: float = FINAL_ANSWER_RESERVE_S,
) -> bool:
    """Whether this agent turn must be a tool-less final-answer turn."""
    if step >= max_steps or budget_spent or token_budget_spent or stopped_after or guardrail_halt:
        return True
    if remaining_s is None:
        remaining_s = remaining_seconds(deadline)
    return remaining_s is not None and remaining_s <= reserve_s


def _message_text(value: Any) -> str:
    """Best-effort text of a LangChain message or plain content value."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        parts: list[str] = []
        for item in value:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") in ("text", "text_delta"):
                parts.append(str(item.get("text") or ""))
        return " ".join(parts).strip()
    return str(value).strip()


def _job_ids_from_text(text: str) -> list[str]:
    import re  # noqa: PLC0415

    return list(dict.fromkeys(re.findall(r"\bjob_[0-9a-f]{8,32}\b", text or "")))


def build_timeout_partial_answer(request: Any, state: dict[str, Any]) -> str:
    """A deterministic, honest partial answer when the run hits its deadline.

    This is the last line of defence behind the final-answer reserve: even if
    the forced final model call stalls or no time remains, the user gets a
    persisted message naming progress and pending background jobs instead of an
    empty RUN_TIMEOUT failure.
    """
    query = ""
    try:
        query = str(getattr(getattr(request, "input", None), "query", "") or "").strip()
    except Exception:  # noqa: BLE001
        query = ""

    last_assistant = ""
    job_ids: list[str] = []
    for message in reversed(list(state.get("messages") or [])):
        role = str(getattr(message, "type", "") or getattr(message, "role", "") or "")
        if not last_assistant and role in ("ai", "assistant"):
            last_assistant = _message_text(getattr(message, "content", "") or "")
        text = _message_text(getattr(message, "content", "") or "")
        for job_id in _job_ids_from_text(text):
            if job_id not in job_ids:
                job_ids.append(job_id)
    for item in state.get("pending_jobs") or []:
        if isinstance(item, dict):
            job_id = str(item.get("jobId") or item.get("id") or "").strip()
            if job_id and job_id not in job_ids:
                job_ids.append(job_id)
        elif isinstance(item, str) and item.strip() and item.strip() not in job_ids:
            job_ids.append(item.strip())

    lines = [
        "I reached the time limit for this turn before I could finish the answer"
        + (f" to: **{query[:300]}**" if query else ".")
        + ".",
    ]
    if last_assistant:
        excerpt = " ".join(last_assistant.split())
        if len(excerpt) > 900:
            excerpt = excerpt[:897].rstrip() + "..."
        lines.extend(["", "**Progress so far**", excerpt])
    if job_ids:
        listed = ", ".join(f"`{jid}`" for jid in job_ids[:8])
        lines.extend([
            "",
            "**Still running in the background**",
            f"{listed}. The job continues on its own; ask me to check it and I will "
            "retrieve the result rather than making you wait inside this turn.",
        ])
    lines.extend([
        "",
        "Ask me to continue and I will pick up from the last completed step.",
    ])
    return "\n".join(lines)


__all__ = [
    "FINAL_ANSWER_RESERVE_S",
    "FINAL_GRACE_S",
    "build_timeout_partial_answer",
    "remaining_seconds",
    "reserve_for_run",
    "should_finalize_turn",
]
