"""Stage 6 (Improve) — Disciplined, anti-p-hacking refinement & embargoed holdout.

Enforces all 4 anti-overfitting safeguards:
  1. Embargoed Train / Validation / Locked Holdout split (`embargo_bars` gap).
  2. Multi-session `HoldoutPeekTracker` warning (`HOLDOUT_OVERPEEKED`).
  3. Simplification-first mutation playbook + complexity-adjusted acceptance.
  4. Hard stop rules (passed, max rounds, max trials, time budget, 2 stagnant
     rounds) with round checkpointing and honest `REJECTED` output.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional, Sequence

#: Default complexity penalty per extra rule/parameter beyond parent.
DEFAULT_COMPLEXITY_PENALTY = 0.05

_MUTATION_PLAYBOOK: dict[str, dict[str, Any]] = {
    "DEEP_DRAWDOWN": {
        "action": "add_risk_overlay",
        "overlay": "vol_target_or_dd_stop",
        "complexityDelta": 1,
        "rationale": "Cap tail drawdown with volatility targeting or drawdown stop.",
    },
    "COST_STRESS_FAIL": {
        "action": "reduce_turnover",
        "overlay": "min_holding_bars_and_deadband",
        "complexityDelta": 1,
        "rationale": "Increase minimum holding period / entry deadband to survive 2x costs.",
    },
    "IS_OOS_DIVERGENCE": {
        "action": "simplify_prune",
        "overlay": "drop_weak_filter_and_freeze_params",
        "complexityDelta": -1,
        "rationale": "Prune complexity to close in-sample vs out-of-sample gap.",
    },
    "IC_DECAY": {
        "action": "combine_orthogonal_filter",
        "overlay": "regime_or_quality_filter",
        "complexityDelta": 1,
        "rationale": "Pair decaying signal with an orthogonal regime/quality filter.",
    },
    "FAILS_RANDOM_CONTROL": {
        "action": "pivot_signal",
        "overlay": "replace_with_zoo_candidate",
        "complexityDelta": 0,
        "rationale": "Signal did not beat random permutation; pivot to a new core signal.",
    },
    "SMALL_SAMPLE": {
        "action": "broaden_sample",
        "overlay": "relax_filter_or_expand_universe",
        "complexityDelta": -1,
        "rationale": "Relax tight entry filter or widen universe to reach >= min_trades.",
    },
}


def split_train_val_holdout(
    rows: Sequence[Any],
    *,
    val_frac: float = 0.20,
    holdout_frac: float = 0.20,
    embargo_bars: int = 5,
) -> dict[str, Any]:
    """Chronological Train / Validation / Embargo / Locked Holdout split.

    Guarantees zero overlap and inserts `embargo_bars` unused bars between
    Validation and Holdout so multi-bar labels cannot leak across the cut.
    """
    n = len(rows)
    embargo = max(0, int(embargo_bars))
    if val_frac <= 0.0 or holdout_frac <= 0.0 or (val_frac + holdout_frac) >= 1.0:
        return {
            "available": False,
            "reason": f"invalid split fractions val_frac={val_frac}, holdout_frac={holdout_frac}",
            "train": [],
            "validation": [],
            "embargo": [],
            "holdout": [],
        }
    if n < embargo + 6:
        return {
            "available": False,
            "reason": f"insufficient rows ({n}) for train/val/holdout with embargo={embargo}",
            "train": [],
            "validation": [],
            "embargo": [],
            "holdout": [],
        }
    holdout_n = max(2, int(round(n * holdout_frac)))
    val_n = max(2, int(round(n * val_frac)))
    train_end = n - holdout_n - embargo - val_n
    if train_end < 2:
        return {
            "available": False,
            "reason": f"insufficient training rows ({train_end}) after reserving val/embargo/holdout",
            "train": [],
            "validation": [],
            "embargo": [],
            "holdout": [],
        }
    val_end = train_end + val_n
    holdout_start = val_end + embargo
    return {
        "available": True,
        "counts": {
            "total": n,
            "train": train_end,
            "validation": val_n,
            "embargo": embargo,
            "holdout": n - holdout_start,
        },
        "train": list(rows[:train_end]),
        "validation": list(rows[train_end:val_end]),
        "embargo": list(rows[val_end:holdout_start]),
        "holdout": list(rows[holdout_start:]),
    }


@dataclass
class HoldoutPeekTracker:
    """Tracks multi-session peeks on a `(symbol, holdout_window)` key."""

    max_peeks: int = 5
    counts: dict[str, int] = field(default_factory=dict)

    def record_peek(self, symbol: str, holdout_start: str, holdout_end: str) -> dict[str, Any]:
        key = f"{str(symbol).upper()}|{holdout_start}|{holdout_end}"
        self.counts[key] = self.counts.get(key, 0) + 1
        peeks = self.counts[key]
        overpeeked = peeks > self.max_peeks
        return {
            "key": key,
            "peeks": peeks,
            "maxPeeks": self.max_peeks,
            "warning": "HOLDOUT_OVERPEEKED" if overpeeked else None,
        }


def propose_mutations(break_codes: Sequence[str]) -> list[dict[str, Any]]:
    """Always include a simplification/prune option plus targeted fixes for break codes."""
    proposals: list[dict[str, Any]] = []
    seen_actions: set[str] = set()

    # Simplification-first rule: always offer a prune/simplify option when something broke.
    if break_codes:
        simplify = dict(_MUTATION_PLAYBOOK["IS_OOS_DIVERGENCE"])
        simplify["targetCode"] = "PARSIMONY_BASELINE"
        proposals.append(simplify)
        seen_actions.add(simplify["action"])

    for code in break_codes:
        spec = _MUTATION_PLAYBOOK.get(str(code).upper())
        if spec and spec["action"] not in seen_actions:
            entry = dict(spec)
            entry["targetCode"] = str(code).upper()
            proposals.append(entry)
            seen_actions.add(spec["action"])
    return proposals


def should_accept_child(
    parent_val_score: float,
    child_val_score: float,
    *,
    complexity_delta: int = 0,
    complexity_penalty: float = DEFAULT_COMPLEXITY_PENALTY,
) -> bool:
    """Accept child only if it beats parent after penalizing added complexity."""
    penalty = max(0, int(complexity_delta)) * float(complexity_penalty)
    return (float(child_val_score) - penalty) > float(parent_val_score)


def _finite_score(raw: Any) -> Optional[float]:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) else None


def run_improvement_loop(
    *,
    initial_candidate: dict[str, Any],
    evaluate_val_fn: Callable[[dict[str, Any]], dict[str, Any]],
    mutate_fn: Callable[[dict[str, Any], dict[str, Any]], dict[str, Any]],
    max_rounds: int = 3,
    max_trials: int = 25,
    time_budget_sec: float = 180.0,
    max_stagnant_rounds: int = 2,
    complexity_penalty: float = DEFAULT_COMPLEXITY_PENALTY,
) -> dict[str, Any]:
    """Run bounded, checkpointed Train+Val improvement rounds (never touches Holdout)."""
    started = time.monotonic()
    trials = 0
    checkpoints: list[dict[str, Any]] = []

    best = dict(initial_candidate)
    best_eval = evaluate_val_fn(best)
    trials += 1
    best_score = _finite_score(best_eval.get("valScore"))
    checkpoints.append({"round": 0, "candidateId": best.get("id"), "valScore": best_score, "breakCodes": best_eval.get("breakCodes") or []})

    stop_reason = "completed"
    stagnant = 0

    for rnd in range(1, max(0, int(max_rounds)) + 1):
        if best_eval.get("passed"):
            stop_reason = "passed_break_suite"
            break
        if trials >= max_trials:
            stop_reason = "max_trials_reached"
            break
        if (time.monotonic() - started) >= time_budget_sec:
            stop_reason = "time_budget_exceeded"
            break

        proposals = propose_mutations(best_eval.get("breakCodes") or [])
        improved_this_round = False
        for prop in proposals:
            if best_eval.get("passed"):
                stop_reason = "passed_break_suite"
                break
            if trials >= max_trials or (time.monotonic() - started) >= time_budget_sec:
                stop_reason = "budget_reached"
                break
            child = mutate_fn(best, prop)
            child_eval = evaluate_val_fn(child)
            trials += 1
            child_score = _finite_score(child_eval.get("valScore"))
            if child_score is None:
                # Never accept a candidate with missing/NaN validation score.
                continue
            accepted = (
                best_score is None
                or should_accept_child(
                    best_score,
                    child_score,
                    complexity_delta=int(prop.get("complexityDelta") or 0),
                    complexity_penalty=complexity_penalty,
                )
            )
            if accepted:
                best = child
                best_eval = child_eval
                best_score = child_score
                improved_this_round = True
                if best_eval.get("passed"):
                    stop_reason = "passed_break_suite"
                    break

        checkpoints.append({
            "round": rnd,
            "candidateId": best.get("id"),
            "valScore": best_score,
            "breakCodes": best_eval.get("breakCodes") or [],
            "improved": improved_this_round,
        })
        if best_eval.get("passed"):
            stop_reason = "passed_break_suite"
            break
        if improved_this_round:
            stagnant = 0
        else:
            stagnant += 1
            if stagnant >= max_stagnant_rounds:
                stop_reason = "stagnant_validation"
                break

    return {
        "bestCandidate": best,
        "bestValidation": best_eval,
        "trialCount": trials,
        "stopReason": stop_reason,
        "elapsedSec": round(time.monotonic() - started, 4),
        "checkpoints": checkpoints,
    }


__all__ = [
    "DEFAULT_COMPLEXITY_PENALTY",
    "HoldoutPeekTracker",
    "propose_mutations",
    "run_improvement_loop",
    "should_accept_child",
    "split_train_val_holdout",
]
