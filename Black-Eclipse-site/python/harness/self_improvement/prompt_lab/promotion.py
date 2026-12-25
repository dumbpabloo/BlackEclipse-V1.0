"""Stage a Prompt Lab winner as an inert RSL surface candidate.

The lab's measurement is evidence, not a decision. This module creates the SAME
surface candidate row the operator route uses, with ``status="inert"``. It never
queues, verifies or activates.
"""

from __future__ import annotations

from typing import Any, Optional

from ..models import HarnessSnapshot
from .contract import PromptTarget
from .loop import PromptSession


def stage_prompt_winner(
    store: Any,
    session: PromptSession,
    *,
    base: HarnessSnapshot,
    task_ids: list[str],
    dataset: str = "prompt_optimization_v1",
    dataset_name: str = "",
    dataset_version: str = "1",
    split: str = "validation",
    scope: str = "global",
    trials: int = 1,
    seed: Optional[int] = None,
    baseline_run_id: Optional[str] = None,
) -> dict[str, Any]:
    """Create (or reuse) an inert surface candidate for the measured best."""
    best = session.best()
    if best is None or not best.measured or best.score is None:
        return {"staged": False, "reason": "no measured winner"}
    target: PromptTarget = session.target
    if " ".join(best.text.split()) == " ".join((target.baseText or "").split()):
        return {"staged": False, "reason": "the measured winner is the base prompt"}
    try:
        snapshot = target.snapshot_for(base, best.text)
    except Exception as exc:  # noqa: BLE001 - a refused target is not staged
        return {"staged": False, "reason": f"snapshot refused: {type(exc).__name__}: {exc}"}
    from ..surface_candidate import save_surface_candidate  # noqa: PLC0415

    delta = None
    if session.baselineScore is not None and best.score is not None:
        delta = round(float(best.score) - float(session.baselineScore), 6)
    prompt_lab_meta = {
        "target": target.to_dict(),
        "targetId": target.id,
        "variantId": f"{session.id}:{best.step}",
        "variantText": best.text,
        "sessionId": session.id,
        "bindingScope": (
            scope if ":" in str(scope or "") and not str(scope).startswith("prompt-lab:")
            else "agent:eclipse-agent"
        ),
    }
    created = save_surface_candidate(
        store,
        base=base,
        snapshot=snapshot,
        scope=scope,
        dataset=dataset,
        dataset_name=dataset_name,
        dataset_version=dataset_version,
        task_ids=list(task_ids),
        split=split,
        target_dimension="task_success",
        trials=int(trials),
        seed=seed,
        baseline_run_id=baseline_run_id,
        status="inert",
        source_category="prompt-lab",
        extra_config={"promptLabMeta": prompt_lab_meta},
        problem_statement=(
            f"Prompt Lab: target {target.id} measured "
            f"{float(best.score):.4f} (baseline "
            f"{session.baselineScore if session.baselineScore is not None else 'UNKNOWN'}), "
            f"delta {'+' if (delta or 0) >= 0 else ''}{delta if delta is not None else 'UNKNOWN'} "
            f"on {dataset} ({split}). Session {session.id}, step {best.step}, "
            f"stop reason {session.stopReason or 'none'}."
        ),
    )
    return {
        "staged": True,
        "created": created["created"],
        "candidateId": (created["candidate"] or {}).get("id"),
        "signature": created["signature"],
        "candidate": created["candidate"],
        "snapshotDigest": snapshot.sourceDigest,
        "delta": delta,
    }


__all__ = ["stage_prompt_winner"]
