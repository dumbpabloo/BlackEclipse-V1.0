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

#: Wall-clock reserve kept for the forced, tool-less final answer.
FINAL_ANSWER_RESERVE_S = 90.0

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


__all__ = ["FINAL_ANSWER_RESERVE_S", "remaining_seconds", "should_finalize_turn"]
