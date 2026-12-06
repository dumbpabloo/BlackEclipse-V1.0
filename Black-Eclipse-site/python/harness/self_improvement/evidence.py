"""The promotion evidence bundle: two fitness axes plus a transfer probe.

A promotion preview should answer two questions at once: *did it improve the
thing we measure* and *does the improvement survive a set/model it was not
optimized on*. This module composes the existing readers; it owns no store, runs
no model and never promotes. Missing evidence is `not_compared`, never a pass.
"""

from __future__ import annotations

from typing import Any, Mapping, Optional

from .fitness import fitness_report, finance_fitness, general_fitness, selfbuild_fitness
from .transfer import assess_transfer, transfer_record


def build_evidence(
    config: Any,
    *,
    general: Optional[Mapping[str, Any]] = None,
    finance: Optional[Mapping[str, Any]] = None,
    worktree: Any = None,
    run_commands: bool = False,
    optimization: Optional[Mapping[str, Any]] = None,
    held_out: Optional[Mapping[str, Any]] = None,
    cross_model: Optional[Mapping[str, Any]] = None,
    identity: str = "",
) -> dict[str, Any]:
    """Every axis and the transfer verdict, each labelled with its own status."""
    fitness = fitness_report(
        general=general_fitness(general) if general is not None else None,
        finance=finance_fitness(finance) if finance is not None else None,
        selfbuild=(
            selfbuild_fitness(worktree, run_commands=run_commands)
            if worktree is not None else None
        ),
    )

    if not getattr(config, "transfer_probe", False):
        transfer: dict[str, Any] = {
            "status": "off",
            "verdict": None,
            "reason": "the transfer probe is not enabled",
        }
    elif optimization is None or held_out is None:
        transfer = {
            "status": "not_compared",
            "verdict": "inconclusive",
            "reason": "no held-out arm was supplied",
        }
    else:
        assessment = assess_transfer(
            optimization=optimization,
            held_out=held_out,
            cross_model=cross_model,
            min_tasks=int(getattr(config, "transfer_min_tasks", 5) or 5),
        )
        transfer = {"status": "measured", **transfer_record(identity, assessment)}

    return {
        "fitness": fitness,
        "transfer": transfer,
        "blended": None,
        "note": "each dimension keeps its own denominator and its own status",
    }


__all__ = ["build_evidence"]
