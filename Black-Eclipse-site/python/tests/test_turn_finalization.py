"""QA O1: the agent turn must finalize with evidence before the run deadline.

A 24-step chat run could start another tool round with only seconds left on
the run deadline and end in RUN_TIMEOUT with an empty output. The turn is now
forced tool-less (existing `finalizing` path) when fewer than
FINAL_ANSWER_RESERVE_S seconds remain.
"""

from __future__ import annotations

from harness.turn_finalization import (
    FINAL_ANSWER_RESERVE_S,
    should_finalize_turn,
)


class _Deadline:
    def __init__(self, rem: float) -> None:
        self._rem = rem

    def remaining(self) -> float:
        return self._rem


def test_deadline_object_remaining_seconds_drives_finalization() -> None:
    assert should_finalize_turn(step=2, max_steps=24, deadline=_Deadline(40.0)) is True
    assert should_finalize_turn(step=2, max_steps=24, deadline=_Deadline(500.0)) is False


def test_finalizes_near_the_deadline_with_evidence_gathered() -> None:
    assert should_finalize_turn(step=3, max_steps=24, remaining_s=30.0) is True
    assert should_finalize_turn(step=3, max_steps=24, remaining_s=FINAL_ANSWER_RESERVE_S) is True


def test_keeps_tools_while_enough_time_remains() -> None:
    assert should_finalize_turn(step=3, max_steps=24, remaining_s=600.0) is False
    assert should_finalize_turn(step=3, max_steps=24, remaining_s=None) is False


def test_existing_finalize_triggers_still_apply() -> None:
    assert should_finalize_turn(step=24, max_steps=24, remaining_s=900.0) is True
    assert should_finalize_turn(step=1, max_steps=24, budget_spent=True) is True
    assert should_finalize_turn(step=1, max_steps=24, token_budget_spent=True) is True
    assert should_finalize_turn(step=1, max_steps=24, stopped_after=True) is True
    assert should_finalize_turn(step=1, max_steps=24, guardrail_halt=True) is True
