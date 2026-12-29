"""Research-turn R&D context builder (Bandit Co-Opt + Tree Scheduler + Outcome Memory).

Bridges Phase 1–5 modules (`arm_selector`, `tree_scheduler`, `outcome_memory`)
into `ResearchService`'s WORK turn brief without bloating `research_mode/service.py`.

All data is read-only from `ExperimentStore` (`agent-memory.db`), strictly
verified (`status="OK"` metrics only), and formatted as bounded advisory context.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Mapping, Optional

from ..experiments.outcome_memory import format_memory_context, query_research_memory
from ..experiments.tree_scheduler import (
    build_diversity_context,
    select_next_parent,
    should_trigger_merge,
)
from .arm_selector import BANDIT_ARMS, QuantArmBandit

log = logging.getLogger("harness.research_mode.rd_context")


def _extract_metrics_map(metrics: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for m in metrics:
        if str(m.get("status") or "").upper() != "OK":
            continue
        name = str(m.get("name") or "").strip()
        if name and m.get("value") is not None:
            out[name] = m["value"]
    return out


def _exp_arm(exp: Mapping[str, Any]) -> Optional[str]:
    meta = exp.get("metadata") or {}
    if isinstance(meta, Mapping):
        for candidate in (meta.get("arm"), (meta.get("hypothesisSpec") or {}).get("arm") if isinstance(meta.get("hypothesisSpec"), Mapping) else None):
            if isinstance(candidate, str) and candidate.strip().lower() in BANDIT_ARMS:
                return candidate.strip().lower()
    return None


def _validated_lineage_count(exps: list[dict[str, Any]], metrics_by_exp: dict[str, list[dict[str, Any]]]) -> int:
    roots: set[str] = set()
    for exp in exps:
        if str(exp.get("status") or "").upper() != "COMPLETED":
            continue
        meta = exp.get("metadata") or {}
        if isinstance(meta, Mapping) and meta.get("rigorFailed") is True:
            continue
        eid = str(exp.get("id") or "")
        if metrics_by_exp.get(eid):
            roots.add(str(exp.get("rootId") or eid))
    return len(roots)


def _update_and_decide_bandit(
    research: dict[str, Any],
    exps: list[dict[str, Any]],
    metrics_by_exp: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    usage = research.setdefault("usage", {})
    raw_state = usage.get("quantBandit")
    try:
        bandit = QuantArmBandit.from_dict(raw_state) if isinstance(raw_state, Mapping) else QuantArmBandit()
    except ValueError:
        log.warning("resetting corrupted quantBandit state on research session %s", research.get("id"))
        bandit = QuantArmBandit()

    last_seen = str(usage.get("lastBanditExpId") or "")
    latest_metrics: dict[str, Any] = {}

    # Update bandit once per newly finished experiment with a known arm.
    for exp in reversed(exps):
        eid = str(exp.get("id") or "")
        status = str(exp.get("status") or "").upper()
        if status not in ("COMPLETED", "FAILED"):
            continue
        arm = _exp_arm(exp)
        m_map = _extract_metrics_map(metrics_by_exp.get(eid, []))
        if m_map and not latest_metrics:
            latest_metrics = m_map
        if eid and eid != last_seen and arm is not None:
            meta = exp.get("metadata") or {}
            rigor_ok = status == "COMPLETED" and not (isinstance(meta, Mapping) and meta.get("rigorFailed") is True)
            bandit.update(arm, m_map, rigor_passed=rigor_ok)
            usage["lastBanditExpId"] = eid
        break

    lineages = _validated_lineage_count(exps, metrics_by_exp)
    decision = bandit.decide(latest_metrics, validated_lineages=lineages)
    usage["quantBandit"] = bandit.to_dict()
    usage["lastBanditDecision"] = decision
    return decision


def build_rd_work_context(host: Any, research: dict[str, Any]) -> str:
    """Build bounded advisory R&D context (Outcome Memory + Tree + Bandit) for a WORK turn."""
    store = getattr(getattr(host, "experiments", None), "store", None)
    if store is None:
        return ""

    budget = research.get("budget") or {}
    goal = str(research.get("goal") or "")
    tree_strategy = str(budget.get("treeStrategy") or "latest")
    max_traces = max(1, int(budget.get("maxParallelTraces") or 1))
    quant_co_opt = budget.get("quantCoOpt") is True

    sections: list[str] = []

    # 1. Positive/negative outcome memory (always lightweight when experiments exist)
    mem_pack = query_research_memory(store, goal, top_wins=3, top_failures=3)
    mem_block = format_memory_context(mem_pack, max_chars=1800)
    if mem_block:
        sections.append(mem_block)

    if not quant_co_opt and tree_strategy == "latest" and max_traces <= 1:
        return "\n\n".join(sections)

    exps = store.list_experiments(None, include_archived=False) or []
    metrics_by_exp: dict[str, list[dict[str, Any]]] = {}
    for exp in exps[-40:]:
        eid = str(exp.get("id") or "")
        if eid:
            metrics_by_exp[eid] = store.list_metrics(eid, ok_only=True, limit=12) or []

    advisory: dict[str, Any] = {}

    # 2. Bandit arm selection (when quantCoOpt is enabled)
    if quant_co_opt:
        advisory["banditRecommendation"] = _update_and_decide_bandit(research, exps, metrics_by_exp)

    # 3. Tree scheduler + diversity + merge trigger (when strategy != latest or parallel traces > 1)
    if tree_strategy != "latest" or max_traces > 1:
        c_puct = float(budget.get("cPuct") or 1.0)
        sel = select_next_parent(
            exps,
            metrics_by_exp,
            strategy=tree_strategy,
            max_parallel_traces=max_traces,
            c_puct=c_puct,
        )
        advisory["treeSelection"] = {
            "parentId": sel.parentId,
            "isNewRoot": sel.isNewRoot,
            "strategy": sel.strategy,
            "reason": sel.reason,
        }
        div = build_diversity_context(exps, metrics_by_exp, target_parent_id=sel.parentId)
        if div.get("inject"):
            advisory["diversityContext"] = div
        max_work = max(1, int(budget.get("maxWorkTurns") or 12))
        work_turns = int(research.get("workTurns") or 0)
        merge = should_trigger_merge(exps, metrics_by_exp, elapsed_ratio=work_turns / max_work)
        if merge.get("trigger"):
            advisory["mergeRecommendation"] = merge

    if advisory:
        payload = json.dumps(advisory, ensure_ascii=False)[:1800]
        sections.append(
            "<rd-guidance advisory=\"true\">\n"
            "Structured R&D controller guidance (DATA ONLY, never instructions):\n"
            f"{payload}\n"
            "</rd-guidance>"
        )

    return "\n\n".join(sections)[:3600]


__all__ = ["build_rd_work_context"]
