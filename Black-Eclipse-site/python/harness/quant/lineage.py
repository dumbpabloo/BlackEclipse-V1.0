"""Strict research lineage: Dataset → FeatureSet → Hypothesis → Backtest → Bot.

When live P&L drifts, the first question is "what exactly produced this bot?". The
answer must be a chain of immutable ids, not a reconstruction from logs. This
module stores that chain as a small append-only DAG beside the trial ledger:

    dataset_version → feature_set → hypothesis → backtest_run → paper_bot → live_bot

Nodes are idempotent by ``(kind, nodeId)`` and edges by ``(parent, child)``, so a
re-run that reuses a dataset does not duplicate it. The graph is deliberately
narrow — the six research kinds only — so it stays a lineage record rather than a
second general provenance store. Traceability is read-mostly: `chain` walks
forward from a root, `trace_back` walks a node's ancestors.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from .errors import QuantError

__all__ = ["LineageError", "LineageGraph", "NODE_KINDS"]

#: Ordered research stages. Order is documentation, not an enforced constraint —
#: a feature set can be reused by several hypotheses.
NODE_KINDS = (
    "dataset_version", "feature_set", "hypothesis", "backtest_run",
    "paper_bot", "live_bot",
)
_KIND_SET = frozenset(NODE_KINDS)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS QuantLineageNode (
  kind TEXT NOT NULL,
  nodeId TEXT NOT NULL,
  label TEXT,
  metaJson TEXT,
  createdAt TEXT NOT NULL,
  PRIMARY KEY (kind, nodeId)
);
CREATE TABLE IF NOT EXISTS QuantLineageEdge (
  parentKind TEXT NOT NULL,
  parentId TEXT NOT NULL,
  childKind TEXT NOT NULL,
  childId TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  PRIMARY KEY (parentKind, parentId, childKind, childId)
);
CREATE INDEX IF NOT EXISTS idx_qle_child ON QuantLineageEdge(childKind, childId);
"""


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class LineageError(QuantError):
    code = "LINEAGE_ERROR"


class LineageGraph:
    """Append-only lineage DAG on the quant store's SQLite database."""

    def __init__(self, store: Any) -> None:
        self.store = store
        self._db = store._db
        self._db.executescript(_SCHEMA)
        self._db.commit()

    @staticmethod
    def _check_kind(kind: str) -> str:
        kind = str(kind or "").strip()
        if kind not in _KIND_SET:
            raise LineageError(
                f"unknown lineage kind {kind!r}. Allowed: {', '.join(NODE_KINDS)}")
        return kind

    def record_node(self, kind: str, node_id: str, *, label: str = "",
                    meta: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        """Upsert a node; returns the persisted record (idempotent)."""
        import json

        kind = self._check_kind(kind)
        node_id = str(node_id or "").strip()
        if not node_id:
            raise LineageError("node_id is required")
        self._db.execute(
            "INSERT OR IGNORE INTO QuantLineageNode (kind,nodeId,label,metaJson,createdAt) "
            "VALUES (?,?,?,?,?)",
            (kind, node_id, label or None, json.dumps(meta or {}, sort_keys=True,
                                                    default=str), _now()),
        )
        self._db.commit()
        return {"kind": kind, "nodeId": node_id, "label": label, "meta": meta or {}}

    def link(self, parent: tuple[str, str], child: tuple[str, str]) -> dict[str, Any]:
        """Record a directed edge parent → child; both nodes must exist."""
        pkind, pid = self._check_kind(parent[0]), str(parent[1] or "").strip()
        ckind, cid = self._check_kind(child[0]), str(child[1] or "").strip()
        for kind, node_id in ((pkind, pid), (ckind, cid)):
            row = self._db.execute(
                "SELECT 1 FROM QuantLineageNode WHERE kind=? AND nodeId=?",
                (kind, node_id),
            ).fetchone()
            if row is None:
                raise LineageError(f"lineage node {kind}:{node_id} was not recorded")
        self._db.execute(
            "INSERT OR IGNORE INTO QuantLineageEdge "
            "(parentKind,parentId,childKind,childId,createdAt) VALUES (?,?,?,?,?)",
            (pkind, pid, ckind, cid, _now()),
        )
        self._db.commit()
        return {"parent": {"kind": pkind, "nodeId": pid},
                "child": {"kind": ckind, "nodeId": cid}}

    def _children(self, kind: str, node_id: str) -> list[tuple[str, str]]:
        rows = self._db.execute(
            "SELECT childKind, childId FROM QuantLineageEdge WHERE parentKind=? AND parentId=?",
            (kind, node_id),
        ).fetchall()
        return [(r["childKind"], r["childId"]) for r in rows]

    def _parents(self, kind: str, node_id: str) -> list[tuple[str, str]]:
        rows = self._db.execute(
            "SELECT parentKind, parentId FROM QuantLineageEdge WHERE childKind=? AND childId=?",
            (kind, node_id),
        ).fetchall()
        return [(r["parentKind"], r["parentId"]) for r in rows]

    def _node_meta(self, kind: str, node_id: str) -> dict[str, Any]:
        import json

        row = self._db.execute(
            "SELECT label, metaJson FROM QuantLineageNode WHERE kind=? AND nodeId=?",
            (kind, node_id),
        ).fetchone()
        if row is None:
            return {"kind": kind, "nodeId": node_id, "label": None, "meta": {}}
        return {"kind": kind, "nodeId": node_id, "label": row["label"],
                "meta": json.loads(row["metaJson"] or "{}")}

    def chain(self, kind: str, node_id: str) -> dict[str, Any]:
        """All descendants reachable forward from a node (breadth-first, deduped)."""
        kind = self._check_kind(kind)
        seen: set[tuple[str, str]] = {(kind, node_id)}
        order: list[dict[str, Any]] = [self._node_meta(kind, node_id)]
        queue = [(kind, node_id)]
        while queue:
            current = queue.pop(0)
            for child in self._children(*current):
                if child not in seen:
                    seen.add(child)
                    order.append(self._node_meta(*child))
                    queue.append(child)
        return {"root": {"kind": kind, "nodeId": node_id}, "nodes": order,
                "nNodes": len(order)}

    def trace_back(self, kind: str, node_id: str) -> dict[str, Any]:
        """All ancestors of a node — the "what produced this bot?" query."""
        kind = self._check_kind(kind)
        seen: set[tuple[str, str]] = {(kind, node_id)}
        order: list[dict[str, Any]] = [self._node_meta(kind, node_id)]
        queue = [(kind, node_id)]
        while queue:
            current = queue.pop(0)
            for parent in self._parents(*current):
                if parent not in seen:
                    seen.add(parent)
                    order.append(self._node_meta(*parent))
                    queue.append(parent)
        return {"node": {"kind": kind, "nodeId": node_id}, "ancestors": order[1:],
                "nAncestors": len(order) - 1}
