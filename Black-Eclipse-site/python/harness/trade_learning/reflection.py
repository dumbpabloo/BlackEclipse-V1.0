"""Post-market trader reflection — closed loop from trade outcomes to trader memory.

Connects the existing `trade_learning` detectors + `eclipse_memory` + Markdown
profile projections (`USER.md` / `MEMORY.md`) so Eclipse actually learns *how*
the operator trades over time (Honcho-style trader modeling) without fabricating
metrics or mutating live risk rules automatically.

Invariants:
  * Zero trades -> honest `status="no_trades"` (never invents patterns).
  * Every recorded behavioral insight is bounded, evidence-backed by detector
    findings, and stored through `EclipseMemoryService` (or returned as
    proposals when no memory service is attached).
  * Never auto-edits `TRADER.md` risk limits or enables trading skills; it only
    records observations and surfaces candidate adjustments for the operator.
"""

from __future__ import annotations

import datetime as _dt
from typing import Any, Optional

from .service import TradeLearningService


def _format_finding_note(finding: dict[str, Any]) -> str:
    kind = str(finding.get("kind") or finding.get("detector") or "pattern").strip()
    summary = str(finding.get("summary") or finding.get("message") or "").strip()
    cost_r = finding.get("costR")
    count = finding.get("count") or finding.get("occurrences")
    bits = [f"Trader pattern ({kind})"]
    if summary:
        bits.append(summary)
    if count is not None:
        bits.append(f"occurrences={count}")
    if isinstance(cost_r, (int, float)):
        bits.append(f"cost={cost_r:+.2f}R")
    return ": ".join(bits[:2]) + (f" [{', '.join(bits[2:])}]" if len(bits) > 2 else "")


def run_post_market_reflection(
    trade_service: TradeLearningService,
    trades: Any,
    *,
    executions: Any = None,
    playbook: Any = None,
    memory_service: Any = None,
    profile_id: str = "default",
    persist_memory: bool = True,
    now: Optional[_dt.datetime] = None,
) -> dict[str, Any]:
    """Run one post-market reflection pass over completed trades.

    Returns a structured reflection report containing:
      - `status`: `"ok"` | `"no_trades"`
      - `tradeCount`: number of trades reviewed
      - `findings`: raw detector findings
      - `notes`: concise, human-readable trader behavior notes
      - `savedMemoryIds`: IDs persisted to `eclipse-memory.db` (if attached)
      - `learnResult`: recurrence + candidate summary from `TradeLearningService.learn`
    """
    if not trades:
        return {
            "status": "no_trades",
            "profileId": profile_id,
            "tradeCount": 0,
            "findings": [],
            "notes": [],
            "savedMemoryIds": [],
            "learnResult": None,
        }

    review_out = trade_service.review(
        trades,
        executions=executions,
        playbook=playbook,
        now=now,
    )
    findings = list(review_out.get("findings") or [])
    learn_out = (
        trade_service.learn(findings, profile_id=profile_id)
        if findings
        else {"recorded": 0, "candidates": []}
    )

    notes: list[str] = []
    seen: set[str] = set()
    for finding in findings[:10]:
        note = _format_finding_note(finding)
        if note and note not in seen:
            seen.add(note)
            notes.append(note[:400])

    saved_ids: list[str] = []
    if persist_memory and memory_service is not None and notes:
        for note in notes:
            res = memory_service.write_memory(
                content=note,
                memory_type="pattern",
                scope="user",
                source="system_analysis",
                importance=0.7,
                confidence=0.75,
                tags=["trader-reflection", f"profile:{profile_id}"],
            )
            if isinstance(res, dict) and res.get("id"):
                saved_ids.append(str(res["id"]))
        if saved_ids and hasattr(memory_service, "build_profile"):
            memory_service.build_profile(persist=True, profile_id=profile_id)

    return {
        "status": "ok",
        "profileId": profile_id,
        "tradeCount": len(trades) if hasattr(trades, "__len__") else 0,
        "findings": findings,
        "notes": notes,
        "savedMemoryIds": saved_ids,
        "learnResult": learn_out,
    }


__all__ = ["run_post_market_reflection"]
