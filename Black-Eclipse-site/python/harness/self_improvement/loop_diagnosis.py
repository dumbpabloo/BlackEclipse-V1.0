"""The diagnosis seam for `RSLLoop`, kept out of the conductor's line budget.

`loop.py` is the largest self-improvement module and must stay under the size
guard. This module owns the two diagnosis entry points and nothing else:

  * `diagnose_loop` - read recorded failures, derive ONE validated inert child;
  * `append_diagnosis` - the propose-tick fallback that appends the child id.

It uses the loop's existing stores and the existing proposer guard; it is not a
second loop and owns no state.
"""

from __future__ import annotations

from typing import Any

from ..code.evolution_store import EvolutionStore, new_candidate_id
from . import diagnosis as diagnosis_mod
from . import proposer


async def diagnose_loop(
    loop: Any, *, limit: int = 8, persist: bool = True, model_settings: Any = None,
) -> dict[str, Any]:
    """Read failures, diagnose, validate, and optionally persist one child."""
    if not loop.config.diagnose:
        raise proposer.ProposalRefused(
            "DIAGNOSIS_DISABLED",
            "set HARNESS_RSL_DIAGNOSE=on to diagnose from recorded failures",
        )
    cap = max(1, min(int(limit), 8))
    failures = (
        loop.eval_store.list_failures(limit=cap)
        if loop.eval_store is not None else []
    )
    diagnosis = await diagnosis_mod.diagnose(failures=failures, settings=model_settings)
    candidate = diagnosis.to_candidate({
        "id": new_candidate_id(),
        "observedCount": len(failures),
    })
    proposals = proposer.propose_many(candidate, k=1)
    proposal = proposals[0]
    result: dict[str, Any] = {
        "diagnosis": diagnosis.to_dict(),
        "proposal": proposal.to_dict(),
        "candidateId": None,
    }
    if persist and loop.run_store is not None:
        saved = EvolutionStore(loop.run_store).save_candidate({
            **candidate,
            "proposedOps": [dict(op) for op in proposal.ops],
            "status": "proposed",
        })
        result["candidateId"] = saved.get("id")
    return result


async def append_diagnosis(
    loop: Any, proposed: list[str], refused: list[dict[str, Any]],
) -> None:
    """The propose-tick fallback: no recorded candidate could be proposed."""
    try:
        diagnosed = await diagnose_loop(loop)
        if diagnosed.get("candidateId"):
            proposed.append(str(diagnosed["candidateId"]))
    except (proposer.ProposalRefused, diagnosis_mod.DiagnosisRefused) as exc:
        refused.append({"candidateId": None, **exc.to_dict()})


__all__ = ["append_diagnosis", "diagnose_loop"]
