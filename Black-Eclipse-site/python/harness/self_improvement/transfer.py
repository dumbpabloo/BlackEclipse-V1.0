"""Does a measured lift transfer, or did it overfit the optimization set?

The Darwin Gödel Machine checks its champion on a model it was not optimized
with, and on a benchmark it never saw, before claiming general improvement.
Eclipse already keeps optimization/validation/canary/release splits and per-model
live baselines, but nothing asked the question at promotion time: *would this
still be better on a different model or a held-out corpus?*

`assess_transfer` answers it with the paired bootstrap that already decides
significance. It is a report, not an acceptance rule: it never promotes, never
changes a score and never turns missing evidence into a pass. A thin arm is
`inconclusive`, never a win.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Mapping, Optional

from ..evaluation.significance import DEFAULT_SEED, paired_bootstrap

VERDICTS: tuple[str, ...] = (
    "transfers", "overfit", "no_optimization_lift", "inconclusive",
)
MIN_TRANSFER_TASKS = 5


def _rates(arm: Mapping[str, Any]) -> dict[str, float]:
    values: dict[str, float] = {}
    for task, value in (arm or {}).items():
        if isinstance(value, bool):
            values[str(task)] = 1.0 if value else 0.0
            continue
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if 0.0 <= number <= 1.0:
            values[str(task)] = number
    return values


def _compare(
    arm: Mapping[str, Any], *, min_tasks: int, seed: int, n: int,
) -> dict[str, Any]:
    base = _rates(arm.get("base") if isinstance(arm, Mapping) else {})
    candidate = _rates(arm.get("candidate") if isinstance(arm, Mapping) else {})
    result = paired_bootstrap(base, candidate, n=n, seed=seed)
    result["minTasks"] = min_tasks
    result["enough"] = int(result.get("pairedTasks") or 0) >= min_tasks
    return result


def assess_transfer(
    *,
    optimization: Mapping[str, Any],
    held_out: Mapping[str, Any],
    cross_model: Optional[Mapping[str, Any]] = None,
    min_tasks: int = MIN_TRANSFER_TASKS,
    seed: int = DEFAULT_SEED,
    n: int = 10_000,
) -> dict[str, Any]:
    """Compare the same champion on the optimization set and held-out arms.

    `overfit` requires a real optimization lift and a held-out (or cross-model)
    arm whose paired CI includes zero or worse. A missing or thin arm is
    `inconclusive`: the honest answer when evidence is not there yet.
    """
    minimum = max(2, min(int(min_tasks), 200))
    opt = _compare(optimization, min_tasks=minimum, seed=seed, n=n)
    held = _compare(held_out, min_tasks=minimum, seed=seed, n=n)
    cross = (
        _compare(cross_model, min_tasks=minimum, seed=seed, n=n)
        if cross_model is not None
        else None
    )
    arms = {"optimization": opt, "heldOut": held}
    if cross is not None:
        arms["crossModel"] = cross

    if not opt["enough"]:
        verdict, reason = "inconclusive", "the optimization arm has too few paired tasks"
    elif float(opt["delta"] or 0.0) <= 0.0:
        verdict, reason = "no_optimization_lift", "the optimization arm did not improve"
    elif not held["enough"]:
        verdict, reason = "inconclusive", "the held-out arm has too few paired tasks"
    elif held["ciLow"] is None or float(held["ciLow"]) <= 0.0:
        verdict, reason = "overfit", "the lift does not survive the held-out set"
    elif cross is not None and (cross["ciLow"] is None or float(cross["ciLow"]) <= 0.0):
        verdict, reason = "overfit", "the lift does not survive the other model"
    else:
        verdict, reason = "transfers", "the lift survives every measured arm"

    return {
        "verdict": verdict,
        "reason": reason,
        "arms": arms,
        "minTasks": minimum,
        "seed": int(seed),
        "bootstrapped": int(n),
        "note": "a report, not an acceptance decision; significance stays in evaluation",
    }


def probe_identity(
    *,
    provider: str,
    model: str,
    corpus_checksum: str,
    split: str,
    prompt_hash: str = "",
    base_url: str = "",
    temperature: float = 1.0,
) -> str:
    """A deterministic transfer-probe identity.

    A changed provider, model, corpus, split, prompt or temperature is a new
    experiment, never a silent update to an old one. No secret is included.
    """
    raw = json.dumps({
        "provider": str(provider or ""),
        "model": str(model or ""),
        "baseUrl": str(base_url or ""),
        "temperature": float(temperature),
        "promptHash": str(prompt_hash or ""),
        "corpusChecksum": str(corpus_checksum or ""),
        "split": str(split or ""),
    }, sort_keys=True, separators=(",", ":"))
    return "transfer:" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def transfer_record(
    identity: str,
    assessment: Mapping[str, Any],
    *,
    promoted: bool = False,
) -> dict[str, Any]:
    """The durable shape a caller may store beside a promotion preview."""
    return {
        "identity": identity,
        "promoted": bool(promoted),
        "verdict": assessment.get("verdict", "inconclusive"),
        "reason": assessment.get("reason", ""),
        "arms": assessment.get("arms") or {},
    }


__all__ = [
    "MIN_TRANSFER_TASKS",
    "VERDICTS",
    "assess_transfer",
    "probe_identity",
    "transfer_record",
]
