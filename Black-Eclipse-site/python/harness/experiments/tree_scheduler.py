"""Parallel multi-trace tree scheduler, diversity injector, and merge trigger.

Pure scheduling logic over Black Eclipse's existing `Experiment` tree in
`agent-memory.db`. Supports:
  * `latest`:        expand the most recent non-running leaf (default, backwards-compatible)
  * `round_robin`:   cycle across active leaves without double-expanding in-flight nodes
  * `sota_weighted`: softmax over verified SOTA counts along each lineage
  * `puct_mcts`:     PUCT (`Q + c_puct * P * sqrt(N) / (1 + n)`) using ONLY verified OK metrics

Includes cross-trace diversity context (with optional factor correlation
warnings) and late-budget ensemble merge detection.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Optional, Sequence

TREE_STRATEGIES: tuple[str, ...] = ("latest", "round_robin", "sota_weighted", "puct_mcts")
DIVERSITY_POLICIES: tuple[str, ...] = ("at_root", "inject_until_sota", "always")


@dataclass(frozen=True)
class TreeSelection:
    parentId: Optional[str]
    isNewRoot: bool
    strategy: str
    reason: str
    scores: dict[str, float]


def _verified_metric_value(
    metrics: Sequence[Mapping[str, Any]],
    primary_metric: str,
) -> Optional[float]:
    for m in reversed(metrics):
        if str(m.get("status") or "").upper() != "OK":
            continue
        if str(m.get("name") or "") != primary_metric:
            continue
        val = m.get("value")
        if val is not None and not isinstance(val, bool):
            try:
                fval = float(val)
            except (TypeError, ValueError):
                continue
            if math.isfinite(fval):
                return fval
    return None


def _is_verified_sota(
    exp: Mapping[str, Any],
    metrics: Sequence[Mapping[str, Any]],
    primary_metric: str,
) -> bool:
    if str(exp.get("status") or "").upper() != "COMPLETED":
        return False
    meta = exp.get("metadata") or {}
    if isinstance(meta, Mapping) and meta.get("rigorFailed") is True:
        return False
    return _verified_metric_value(metrics, primary_metric) is not None


def _ancestors(exp_id: str, by_id: Mapping[str, Mapping[str, Any]]) -> list[str]:
    chain: list[str] = []
    seen: set[str] = set()
    curr: Optional[str] = exp_id
    while curr and curr in by_id and curr not in seen:
        seen.add(curr)
        chain.append(curr)
        parent = by_id[curr].get("parentId")
        curr = str(parent) if parent else None
    chain.reverse()
    return chain


def _roots_and_leaves(
    experiments: Sequence[Mapping[str, Any]],
) -> tuple[list[str], list[str], dict[str, Mapping[str, Any]]]:
    by_id: dict[str, Mapping[str, Any]] = {}
    has_child: set[str] = set()
    roots: list[str] = []
    for exp in experiments:
        eid = str(exp.get("id") or "")
        if not eid or exp.get("archived"):
            continue
        by_id[eid] = exp
        pid = exp.get("parentId")
        if pid:
            has_child.add(str(pid))
        else:
            roots.append(eid)
    leaves = [eid for eid in by_id if eid not in has_child]
    return roots, leaves, by_id


def select_next_parent(
    experiments: Sequence[Mapping[str, Any]],
    metrics_by_exp: Mapping[str, Sequence[Mapping[str, Any]]],
    *,
    strategy: str = "puct_mcts",
    max_parallel_traces: int = 1,
    c_puct: float = 1.0,
    primary_metric: str = "netSharpe",
    direction: str = "higher",
    in_flight_ids: Iterable[str] = (),
) -> TreeSelection:
    """Choose the next parent experiment node (or a new root) to expand."""
    if strategy not in TREE_STRATEGIES:
        raise ValueError(f"unknown tree strategy {strategy!r}; expected one of {TREE_STRATEGIES}")

    in_flight = {str(x) for x in in_flight_ids}
    roots, leaves, by_id = _roots_and_leaves(experiments)

    # Mark any RUNNING experiments as in-flight too.
    for eid, exp in by_id.items():
        if str(exp.get("status") or "").upper() == "RUNNING":
            in_flight.add(eid)

    # Spawn a fresh root lineage until we reach `max_parallel_traces`.
    if len(roots) < max(1, int(max_parallel_traces)):
        return TreeSelection(
            parentId=None,
            isNewRoot=True,
            strategy=strategy,
            reason=f"spawning new root lineage ({len(roots) + 1}/{max_parallel_traces})",
            scores={},
        )

    available = [eid for eid in leaves if eid not in in_flight]
    if not available:
        return TreeSelection(
            parentId=None,
            isNewRoot=False,
            strategy=strategy,
            reason="all leaves are currently in-flight",
            scores={},
        )

    if strategy == "latest":
        chosen = available[-1]
        return TreeSelection(parentId=chosen, isNewRoot=False, strategy=strategy, reason="latest leaf", scores={chosen: 1.0})

    if strategy == "round_robin":
        # Prefer the available leaf with the shallowest lineage depth (balanced growth).
        depths = {eid: len(_ancestors(eid, by_id)) for eid in available}
        chosen = min(available, key=lambda eid: (depths[eid], available.index(eid)))
        scores = {eid: round(1.0 / max(1, depths[eid]), 6) for eid in available}
        return TreeSelection(parentId=chosen, isNewRoot=False, strategy=strategy, reason="shallowest available leaf", scores=scores)

    # Compute ancestor-backpropagated rewards & visit counts from verified OK metrics only.
    visits: dict[str, int] = {eid: 0 for eid in by_id}
    value_sum: dict[str, float] = {eid: 0.0 for eid in by_id}
    sota_count: dict[str, int] = {eid: 0 for eid in by_id}

    sign = 1.0 if direction == "higher" else -1.0
    total_visits = 0
    for eid, exp in by_id.items():
        val = _verified_metric_value(metrics_by_exp.get(eid, ()), primary_metric)
        sota = _is_verified_sota(exp, metrics_by_exp.get(eid, ()), primary_metric)
        reward = math.tanh(sign * val) if (sota and val is not None) else 0.0
        chain = _ancestors(eid, by_id)
        for anc in chain:
            visits[anc] = visits.get(anc, 0) + 1
            value_sum[anc] = value_sum.get(anc, 0.0) + reward
            if sota:
                sota_count[anc] = sota_count.get(anc, 0) + 1
        total_visits += 1

    if strategy == "sota_weighted":
        raw_pot = {eid: float(sota_count.get(eid, 0) + 1) for eid in available}
        chosen = max(available, key=lambda eid: raw_pot[eid])
        return TreeSelection(
            parentId=chosen,
            isNewRoot=False,
            strategy=strategy,
            reason="highest verified SOTA lineage count",
            scores=raw_pot,
        )

    # PUCT MCTS: U(s, a) = Q(a) + c_puct * P(a) * sqrt(N_total) / (1 + N(a))
    priors_raw = [float(sota_count.get(eid, 0) + 1) for eid in available]
    max_p = max(priors_raw)
    exp_p = [math.exp(p - max_p) for p in priors_raw]
    sum_p = sum(exp_p) or 1.0
    priors = {eid: ep / sum_p for eid, ep in zip(available, exp_p)}

    puct_scores: dict[str, float] = {}
    sqrt_n = math.sqrt(max(1, total_visits))
    for eid in available:
        n_v = visits.get(eid, 0)
        q_val = (value_sum.get(eid, 0.0) / n_v) if n_v > 0 else 0.0
        u_val = float(c_puct) * priors[eid] * sqrt_n / (1.0 + n_v)
        puct_scores[eid] = round(q_val + u_val, 6)

    chosen = max(available, key=lambda eid: puct_scores[eid])
    return TreeSelection(
        parentId=chosen,
        isNewRoot=False,
        strategy=strategy,
        reason="highest PUCT score over verified metrics",
        scores=puct_scores,
    )


def build_diversity_context(
    experiments: Sequence[Mapping[str, Any]],
    metrics_by_exp: Mapping[str, Sequence[Mapping[str, Any]]],
    *,
    target_parent_id: Optional[str],
    primary_metric: str = "netSharpe",
    policy: str = "inject_until_sota",
    factor_correlations: Optional[Mapping[str, float]] = None,
    corr_threshold: float = 0.70,
) -> dict[str, Any]:
    """Build cross-trace diversity guidance so parallel branches explore orthogonal ideas."""
    if policy not in DIVERSITY_POLICIES:
        raise ValueError(f"unknown diversity policy {policy!r}")

    _, _, by_id = _roots_and_leaves(experiments)
    if policy == "at_root" and target_parent_id is not None:
        return {"inject": False, "siblingLineages": [], "correlationWarnings": []}

    target_chain = set(_ancestors(target_parent_id, by_id)) if target_parent_id else set()
    if policy == "inject_until_sota" and target_parent_id is not None:
        has_sota = any(
            _is_verified_sota(by_id[eid], metrics_by_exp.get(eid, ()), primary_metric)
            for eid in target_chain
        )
        if has_sota:
            return {"inject": False, "siblingLineages": [], "correlationWarnings": []}

    siblings: list[dict[str, Any]] = []
    for eid, exp in by_id.items():
        if eid in target_chain:
            continue
        if _is_verified_sota(exp, metrics_by_exp.get(eid, ()), primary_metric):
            siblings.append(
                {
                    "experimentId": eid,
                    "name": str(exp.get("name") or "")[:100],
                    "hypothesis": str(exp.get("hypothesis") or "")[:240],
                }
            )

    corr_warnings: list[str] = []
    for factor_name, corr in (factor_correlations or {}).items():
        if corr is None or isinstance(corr, bool):
            continue
        try:
            fcorr = float(corr)
        except (TypeError, ValueError):
            continue
        if math.isfinite(fcorr) and abs(fcorr) >= corr_threshold:
            corr_warnings.append(
                f"Avoid duplicating {factor_name!r} (pairwise |corr|={abs(fcorr):.2f} >= {corr_threshold:.2f})"
            )

    return {
        "inject": bool(siblings or corr_warnings),
        "siblingLineages": siblings[:6],
        "correlationWarnings": corr_warnings[:8],
    }


def should_trigger_merge(
    experiments: Sequence[Mapping[str, Any]],
    metrics_by_exp: Mapping[str, Sequence[Mapping[str, Any]]],
    *,
    elapsed_ratio: float,
    merge_ratio: float = 0.80,
    min_lineages: int = 2,
    primary_metric: str = "netSharpe",
    direction: str = "higher",
) -> dict[str, Any]:
    """Decide whether to trigger a late-budget ensemble/merge across distinct SOTA lineages."""
    if float(elapsed_ratio) < float(merge_ratio):
        return {"trigger": False, "reason": "budget not yet in merge window", "parents": []}

    _, _, by_id = _roots_and_leaves(experiments)
    best_by_root: dict[str, tuple[float, str]] = {}
    sign = 1.0 if direction == "higher" else -1.0

    for eid, exp in by_id.items():
        if not _is_verified_sota(exp, metrics_by_exp.get(eid, ()), primary_metric):
            continue
        val = _verified_metric_value(metrics_by_exp.get(eid, ()), primary_metric)
        if val is None:
            continue
        chain = _ancestors(eid, by_id)
        root = chain[0] if chain else eid
        score = sign * val
        prev = best_by_root.get(root)
        if prev is None or score > prev[0]:
            best_by_root[root] = (score, eid)

    if len(best_by_root) < max(2, int(min_lineages)):
        return {
            "trigger": False,
            "reason": f"only {len(best_by_root)} verified SOTA lineage(s); need >= {min_lineages}",
            "parents": [eid for _, eid in best_by_root.values()],
        }

    ranked = sorted(best_by_root.values(), key=lambda x: x[0], reverse=True)
    return {
        "trigger": True,
        "reason": f"{len(ranked)} distinct verified SOTA lineages ready for ensemble merge",
        "parents": [eid for _, eid in ranked],
    }


__all__ = [
    "DIVERSITY_POLICIES",
    "TREE_STRATEGIES",
    "TreeSelection",
    "build_diversity_context",
    "select_next_parent",
    "should_trigger_merge",
]
