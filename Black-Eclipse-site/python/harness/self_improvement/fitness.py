"""Two fitness axes: general task quality and the ability to build ourselves.

The Darwin Gödel Machine can use one benchmark as its fitness function because
self-modification *is* coding, so a coding score is a score of self-improvement
ability. Eclipse is a finance agent whose subject is a harness, so that identity
does not hold: a change can raise the general corpus and still make the harness
worse at changing itself.

This module keeps the two questions apart and never blends them:

  * `general`   - the recorded evaluation corpus (the existing acceptance basis);
  * `selfbuild` - the acceptance fixtures in `code/selfbuild_eval.py`, measured
                  against a worktree.

A missing dimension is `UNKNOWN`, never `0`. `blended` is always `None` on
purpose: a single number would hide exactly the disagreement this module exists
to surface. `compare_fitness` is a directional screen, not a significance test;
paired significance stays in `evaluation/significance.py`.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable, Mapping, Optional

UNKNOWN = "UNKNOWN"
AXES: tuple[str, ...] = ("general", "finance", "selfbuild")


def _mapping(value: Any) -> dict[str, Any]:
    return dict(value) if isinstance(value, Mapping) else {}


def _number(value: Any) -> Optional[float]:
    if value is None or value == "" or value == UNKNOWN:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _rate(hit: Any, total: Any) -> Optional[float]:
    hit_n = _number(hit)
    total_n = _number(total)
    if hit_n is None or total_n is None or total_n <= 0:
        return None
    return round(hit_n / total_n, 6)


def general_fitness(metrics: Any) -> dict[str, Any]:
    """Read the general axis from an `EvaluationRun` metrics mapping.

    Accepts either `{"aggregates": {...}}` or a flat mapping (the two shapes the
    utility and significance readers already accept). No metric is inferred: a
    run without a success rate is `unmeasured`.
    """
    aggregates = _mapping(metrics.get("aggregates")) if isinstance(metrics, Mapping) else {}
    source = aggregates or _mapping(metrics)
    success = _number(
        source.get("successRate")
        if source.get("successRate") is not None
        else source.get("task_success")
    )
    dimensions = _mapping(source.get("byDimension") or source.get("dimensions"))
    per_dimension: dict[str, Any] = {}
    for name, value in dimensions.items():
        rate = _number(value.get("rate") if isinstance(value, Mapping) else value)
        per_dimension[str(name)] = UNKNOWN if rate is None else round(rate, 6)

    if success is None and not per_dimension:
        return {"axis": "general", "status": "unmeasured", "successRate": UNKNOWN}
    return {
        "axis": "general",
        "status": "measured",
        "successRate": UNKNOWN if success is None else round(success, 6),
        "dimensions": per_dimension,
        "tasks": _number(source.get("tasks") or source.get("total")),
        "costUsd": _number(source.get("costUsd") or source.get("cost")),
    }


def finance_fitness(metrics: Any) -> dict[str, Any]:
    """Read the finance-task axis from a run's metrics.

    The corpus carries a finance dimension in several shapes over its history
    (`dimensions.finance`, `byDimension.finance`, `financeSuccessRate`). This
    reader accepts all three and reports `unmeasured` when none exists — a
    finance claim is never inferred from the general rate.
    """
    aggregates = _mapping(metrics.get("aggregates")) if isinstance(metrics, Mapping) else {}
    source = aggregates or _mapping(metrics)
    dimensions = _mapping(source.get("byDimension") or source.get("dimensions"))
    raw = source.get("financeSuccessRate")
    if raw is None:
        candidate = dimensions.get("finance")
        raw = candidate.get("rate") if isinstance(candidate, Mapping) else candidate
    rate = _number(raw)
    if rate is None:
        return {"axis": "finance", "status": "unmeasured", "successRate": UNKNOWN}
    return {
        "axis": "finance",
        "status": "measured",
        "successRate": round(rate, 6),
        "tasks": _number(source.get("financeTasks") or source.get("tasks")),
    }


def selfbuild_fitness(
    root: Path | str,
    *,
    tasks: Any = None,
    run_commands: bool = False,
    runner: Optional[Callable[[list[str], Path], int]] = None,
) -> dict[str, Any]:
    """Grade a worktree against the self-build acceptance fixtures.

    Commands stay off by default (a skipped command is `skipped`, never a pass).
    `humanGrade` is always `UNKNOWN`: the quality of a change is a human
    judgement and this module refuses to invent one.
    """
    from ..code.selfbuild_eval import TASKS, run_selfbuild_eval  # noqa: PLC0415

    report = run_selfbuild_eval(
        root, tasks=tasks or TASKS, run_commands=run_commands, runner=runner,
    )
    by_task = {
        str(item.get("id")): {
            "passed": bool(item.get("passed")),
            "checks": {
                str(check.get("id")): str(check.get("status"))
                for check in (item.get("checks") or [])
                if isinstance(check, Mapping)
            },
        }
        for item in (report.get("tasks") or [])
        if isinstance(item, Mapping)
    }
    return {
        "axis": "selfbuild",
        "status": "measured",
        "passRate": report.get("passRate", UNKNOWN),
        "passed": report.get("passed"),
        "total": report.get("total"),
        "byTask": by_task,
        "commands": "ran" if run_commands else "skipped",
        "humanGrade": UNKNOWN,
    }


def fitness_report(
    *,
    general: Optional[Mapping[str, Any]] = None,
    finance: Optional[Mapping[str, Any]] = None,
    selfbuild: Optional[Mapping[str, Any]] = None,
) -> dict[str, Any]:
    """Every axis side by side. Never a blended score."""
    dimensions: dict[str, Any] = {}
    if general is not None:
        dimensions["general"] = dict(general)
    if finance is not None:
        dimensions["finance"] = dict(finance)
    if selfbuild is not None:
        dimensions["selfbuild"] = dict(selfbuild)
    return {
        "dimensions": dimensions,
        "blended": None,
        "note": (
            "Each axis keeps its own denominator; disagreement between them is "
            "reported, not averaged away."
        ),
    }


def _scalar(axis: Mapping[str, Any]) -> Optional[float]:
    if str(axis.get("status")) != "measured":
        return None
    return _number(axis.get("successRate") if axis.get("successRate") is not None
                   else axis.get("passRate"))


def compare_fitness(
    base: Mapping[str, Any],
    candidate: Mapping[str, Any],
) -> dict[str, Any]:
    """A directional screen across both axes.

    `overfit` means the general axis improved while the self-build axis did not
    (or a self-build capability regressed). A missing axis is `inconclusive`,
    never a win.
    """
    axes: dict[str, Any] = {}
    before_report = _mapping(base.get("dimensions")) or _mapping(base)
    after_report = _mapping(candidate.get("dimensions")) or _mapping(candidate)
    for name in AXES:
        before = before_report.get(name)
        after = after_report.get(name)
        if not isinstance(before, Mapping) or not isinstance(after, Mapping):
            axes[name] = {"status": "missing"}
            continue
        old = _scalar(before)
        new = _scalar(after)
        axes[name] = {
            "status": "measured" if old is not None and new is not None else "unmeasured",
            "base": UNKNOWN if old is None else round(old, 6),
            "candidate": UNKNOWN if new is None else round(new, 6),
            "delta": (
                UNKNOWN if old is None or new is None else round(new - old, 6)
            ),
        }

    flips: dict[str, list[str]] = {"regressed": [], "recovered": []}
    base_tasks = _mapping(_mapping(before_report.get("selfbuild")).get("byTask"))
    cand_tasks = _mapping(_mapping(after_report.get("selfbuild")).get("byTask"))
    for task_id in sorted(set(base_tasks) & set(cand_tasks)):
        was = bool(_mapping(base_tasks[task_id]).get("passed"))
        now = bool(_mapping(cand_tasks[task_id]).get("passed"))
        if was and not now:
            flips["regressed"].append(task_id)
        elif not was and now:
            flips["recovered"].append(task_id)

    general = axes["general"]
    selfbuild = axes["selfbuild"]
    if general["status"] != "measured" or selfbuild["status"] != "measured":
        verdict = "inconclusive"
        reason = "both axes must be measured for a transferable claim"
    elif general["delta"] <= 0:
        verdict = "no_general_lift"
        reason = "the general axis did not improve"
    elif flips["regressed"] or selfbuild["delta"] < 0:
        verdict = "overfit"
        reason = "the general axis improved while the self-build axis regressed"
    elif selfbuild["delta"] > 0:
        verdict = "improved"
        reason = "both axes improved"
    else:
        verdict = "flat_selfbuild"
        reason = "the general axis improved; the self-build axis did not move"

    return {
        "verdict": verdict,
        "reason": reason,
        "axes": axes,
        "selfbuildFlips": flips,
        "blended": None,
    }


__all__ = [
    "AXES",
    "UNKNOWN",
    "compare_fitness",
    "finance_fitness",
    "fitness_report",
    "general_fitness",
    "selfbuild_fitness",
]
