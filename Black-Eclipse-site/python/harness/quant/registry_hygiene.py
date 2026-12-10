"""One-time registry hygiene: archive near-duplicate families, never delete.

The registry grows by accretion: an idea is re-created under a new id with a
``_costed``/``_full``/``_v2`` suffix and both rows look first-class. This module
computes the backlog deterministically, using the SAME name-token clustering the
redundancy metric uses (Jaccard >= 0.50 after suffix noise is stripped), and
picks one canonical id per cluster. Everything else is archived, so it remains
resolvable with ``includeArchived`` and every version stays on disk.

It is operator tooling, not a boot-time mutation: ``plan_backlog`` is read-only;
``apply_backlog`` calls ``archive_strategies``. See
``python/scripts/quant_registry_hygiene.py``.
"""

from __future__ import annotations

import itertools
import re
from collections import defaultdict
from typing import Any, Optional

from .strategy_match import is_scratch_id, token_set

_PROBE_ID = re.compile(r"^(?:probe\d*|p\d+|neo[_-]?probe.*|.*[_-]probe.*)$", re.IGNORECASE)


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a and not b:
        return 0.0
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _is_probe(strategy_id: str) -> bool:
    return is_scratch_id(strategy_id) or bool(_PROBE_ID.match(str(strategy_id or "")))


def _canonical_score(store: Any, row: dict[str, Any]) -> tuple:
    """Prefer the most-evidenced, most-recent, non-probe representative."""
    try:
        experiments = len(store.list_experiments(strategy_id=row["id"], limit=1000))
    except Exception:  # noqa: BLE001 - a count must never break hygiene
        experiments = 0
    return (
        0 if _is_probe(row["id"]) else 1,
        experiments,
        str(row.get("updatedAt") or ""),
        -len(str(row["id"])),
        row["id"],
    )


def _universe(store: Any, row: dict[str, Any]) -> frozenset[str]:
    try:
        spec = store.get_strategy(row["id"]).get("spec") or {}
    except Exception:  # noqa: BLE001 - an unreadable row is its own universe
        return frozenset()
    return frozenset(
        str(symbol).upper()
        for symbol in ((spec.get("universe") or {}).get("symbols") or [])
        if str(symbol).strip()
    )


def _signature(store: Any, row: dict[str, Any]) -> tuple[Any, ...]:
    """Indicator TYPE multiset + primary timeframe.

    Parameter changes are version changes; a different bar size or indicator
    family is a different strategy and must not be archived as a duplicate.
    """
    try:
        spec = store.get_strategy(row["id"]).get("spec") or {}
    except Exception:  # noqa: BLE001
        return ()
    types = tuple(sorted(
        str(decl.get("type") or "").lower()
        for decl in spec.get("indicators") or []
        if isinstance(decl, dict)
    ))
    timeframe = str((spec.get("timeframes") or {}).get("primary") or "1d")
    return (timeframe, *types)


def name_clusters(
    rows: list[dict[str, Any]], *, threshold: float = 0.35,
    universes: Optional[list[frozenset[str]]] = None,
    signatures: Optional[list[tuple[Any, ...]]] = None,
) -> list[list[dict[str, Any]]]:
    """Single-link clusters of name-token Jaccard >= threshold.

    A cluster only joins strategies over the SAME universe and with the SAME
    indicator-type multiset. A BTC golden cross and an AAPL one share strategy
    vocabulary but are different instruments, and a different indicator family
    is a different strategy — not a suffix-noise duplicate.
    """
    tokens = [token_set(row.get("name") or row.get("id")) for row in rows]
    parent = list(range(len(rows)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for i, j in itertools.combinations(range(len(rows)), 2):
        if universes is not None and universes[i] != universes[j]:
            continue
        if signatures is not None and signatures[i] != signatures[j]:
            continue
        if _jaccard(tokens[i], tokens[j]) >= threshold:
            left, right = find(i), find(j)
            if left != right:
                parent[right] = left
    grouped: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for index, row in enumerate(rows):
        grouped[find(index)].append(row)
    return list(grouped.values())


def plan_backlog(store: Any, *, threshold: float = 0.35) -> dict[str, Any]:
    """Compute the archive plan without writing anything."""
    rows = store.list_strategies()
    universes = [_universe(store, row) for row in rows]
    signatures = [_signature(store, row) for row in rows]
    clusters = name_clusters(
        rows, threshold=threshold, universes=universes, signatures=signatures,
    )
    archive: list[str] = []
    keep: list[str] = []
    families: list[dict[str, Any]] = []
    for cluster in clusters:
        ranked = sorted(cluster, key=lambda row: _canonical_score(store, row), reverse=True)
        canonical, redundant = ranked[0], ranked[1:]
        keep.append(canonical["id"])
        archived_here = [row["id"] for row in redundant]
        archive.extend(archived_here)
        families.append({
            "canonical": canonical["id"],
            "archived": archived_here,
            "size": len(cluster),
        })
    # A probe/scratch id is archived even when it forms no cluster.
    for row in rows:
        if _is_probe(row["id"]) and row["id"] not in archive:
            archive.append(row["id"])
            if row["id"] in keep:
                keep.remove(row["id"])
    seen: set[str] = set()
    archive = [sid for sid in archive if not (sid in seen or seen.add(sid))]
    return {
        "strategyCount": len(rows),
        "familyCount": len(clusters),
        "redundancy": round(len(archive) / len(rows), 4) if rows else 0.0,
        "archive": archive,
        "keep": [sid for sid in keep if sid not in set(archive)],
        "families": families,
    }


def apply_backlog(store: Any, *, threshold: float = 0.5) -> dict[str, Any]:
    """Archive the plan. Rows and versions are kept; nothing is deleted."""
    plan = plan_backlog(store, threshold=threshold)
    result = store.archive_strategies(plan["archive"])
    return {**plan, "applied": result}


__all__ = ["apply_backlog", "name_clusters", "plan_backlog"]
