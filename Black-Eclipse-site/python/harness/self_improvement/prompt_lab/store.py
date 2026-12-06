"""Durable Prompt Lab records on the ONE ``agent-memory.db``.

The tables are additive and local to the Prompt Lab: a session row carries the
complete trajectory JSON, so a restart can inspect or resume without a second
database. Nothing here activates a prompt.
"""

from __future__ import annotations

import json
from typing import Any, Optional

from .binding import PromptVariantBinding
from .opportunity import OptimizationOpportunity


def _dumps(value: Any) -> str:
    return json.dumps(value if value is not None else {}, sort_keys=True, default=str)


def _loads(raw: Any) -> Any:
    if raw in (None, ""):
        return {}
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return {}


class PromptLabStore:
    """The Prompt Lab's persistence boundary, bound to an existing store."""

    def __init__(self, store: Any, *, ensure_schema: bool = True) -> None:
        self._store = store
        self._db = store._db
        if ensure_schema:
            self._ensure_schema()

    def _ensure_schema(self) -> None:
        self._db.executescript(
            """
            CREATE TABLE IF NOT EXISTS PromptLabSession (
              id          TEXT PRIMARY KEY,
              targetId    TEXT NOT NULL,
              status      TEXT NOT NULL,
              bestScore   REAL,
              costUsd     REAL,
              updatedAt   TEXT NOT NULL,
              sessionJson TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_promptlab_session_target
              ON PromptLabSession(targetId, updatedAt);

            CREATE TABLE IF NOT EXISTS PromptLabOpportunity (
              id              TEXT PRIMARY KEY,
              targetId        TEXT NOT NULL,
              status          TEXT NOT NULL,
              priority        REAL NOT NULL,
              tier            INTEGER NOT NULL,
              window          TEXT NOT NULL DEFAULT '',
              opportunityJson TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_promptlab_opportunity_target
              ON PromptLabOpportunity(targetId, status);

            CREATE TABLE IF NOT EXISTS PromptLabBinding (
              id              TEXT PRIMARY KEY,
              targetId        TEXT NOT NULL,
              scope           TEXT NOT NULL,
              variantId       TEXT NOT NULL,
              activationState TEXT NOT NULL,
              bindingJson     TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_promptlab_binding_target
              ON PromptLabBinding(targetId, activationState);
            """
        )
        self._db.commit()

    # -- sessions ---------------------------------------------------------
    def save_session(self, session: Any) -> dict[str, Any]:
        payload = session.to_dict()
        self._db.execute(
            """INSERT INTO PromptLabSession
                 (id, targetId, status, bestScore, costUsd, updatedAt, sessionJson)
               VALUES (?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 targetId=excluded.targetId, status=excluded.status,
                 bestScore=excluded.bestScore, costUsd=excluded.costUsd,
                 updatedAt=excluded.updatedAt, sessionJson=excluded.sessionJson""",
            (
                payload["id"], payload["target"]["id"], payload["status"],
                payload.get("bestScore"), payload.get("costUsd"),
                payload["updatedAt"], _dumps(payload),
            ),
        )
        self._db.commit()
        return payload

    def get_session(self, session_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT sessionJson FROM PromptLabSession WHERE id=?", (session_id,),
        ).fetchone()
        return _loads(row["sessionJson"]) if row else None

    def list_sessions(self, *, limit: int = 50) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT sessionJson FROM PromptLabSession ORDER BY updatedAt DESC LIMIT ?",
            (max(1, int(limit)),),
        ).fetchall()
        return [_loads(row["sessionJson"]) for row in rows]

    # -- opportunities ----------------------------------------------------
    def save_opportunity(self, opportunity: OptimizationOpportunity) -> dict[str, Any]:
        payload = opportunity.to_dict()
        self._db.execute(
            """INSERT INTO PromptLabOpportunity
                 (id, targetId, status, priority, tier, window, opportunityJson)
               VALUES (?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 status=excluded.status, priority=excluded.priority,
                 tier=excluded.tier, window=excluded.window,
                 opportunityJson=excluded.opportunityJson""",
            (
                payload["id"], payload["targetId"], payload["status"],
                payload["priority"], payload["tier"], payload["window"],
                _dumps(payload),
            ),
        )
        self._db.commit()
        return payload

    def list_opportunities(self, *, status: Optional[str] = None,
                           limit: int = 100) -> list[dict[str, Any]]:
        if status:
            rows = self._db.execute(
                "SELECT opportunityJson FROM PromptLabOpportunity WHERE status=? "
                "ORDER BY priority DESC LIMIT ?",
                (status, max(1, int(limit))),
            ).fetchall()
        else:
            rows = self._db.execute(
                "SELECT opportunityJson FROM PromptLabOpportunity "
                "ORDER BY priority DESC LIMIT ?",
                (max(1, int(limit)),),
            ).fetchall()
        return [_loads(row["opportunityJson"]) for row in rows]

    # -- bindings ---------------------------------------------------------
    def save_binding(self, binding: PromptVariantBinding) -> dict[str, Any]:
        payload = binding.to_dict()
        row_id = f"{binding.targetId}:{binding.scope}:{binding.variantId}"
        self._db.execute(
            """INSERT INTO PromptLabBinding
                 (id, targetId, scope, variantId, activationState, bindingJson)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 activationState=excluded.activationState,
                 bindingJson=excluded.bindingJson""",
            (
                row_id, binding.targetId, binding.scope, binding.variantId,
                binding.activationState, _dumps(payload),
            ),
        )
        self._db.commit()
        return payload

    def _table_exists(self, name: str) -> bool:
        row = self._db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1",
            (name,),
        ).fetchone()
        return row is not None

    def list_bindings(self, *, targetId: Optional[str] = None) -> list[PromptVariantBinding]:
        if not self._table_exists("PromptLabBinding"):
            return []
        if targetId:
            rows = self._db.execute(
                "SELECT bindingJson FROM PromptLabBinding WHERE targetId=? "
                "ORDER BY scope",
                (targetId,),
            ).fetchall()
        else:
            rows = self._db.execute(
                "SELECT bindingJson FROM PromptLabBinding ORDER BY targetId, scope",
            ).fetchall()
        parsed: list[PromptVariantBinding] = []
        for row in rows:
            payload = _loads(row["bindingJson"])
            try:
                parsed.append(PromptVariantBinding(**payload))
            except (TypeError, ValueError):
                continue
        return parsed

    def to_dict(self) -> dict[str, Any]:
        return {
            "sessions": len(self.list_sessions(limit=1000)),
            "opportunities": len(self.list_opportunities(limit=1000)),
            "bindings": len(self.list_bindings()),
        }


__all__ = ["PromptLabStore"]
