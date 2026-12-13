"""Durable server-side FIFO queue for agents and sessions.

Provides crash-safe persistence in SQLite with per-agent pause/resume,
atomic single-item claim, cancel, and boot-time recovery of interrupted items.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import json
from typing import Any, Optional
import uuid

from ..sqlite_pool import ThreadLocalConnections

QUEUE_SCHEMA = """
CREATE TABLE IF NOT EXISTS HarnessQueueState (
  agentId    TEXT PRIMARY KEY,
  paused     INTEGER NOT NULL DEFAULT 0,
  updatedAt  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS HarnessQueueItem (
  id          TEXT PRIMARY KEY,
  seq         INTEGER NOT NULL,
  agentId     TEXT NOT NULL,
  sessionId   TEXT,
  prompt      TEXT NOT NULL,
  payload     TEXT NOT NULL DEFAULT '{}',
  status      TEXT NOT NULL DEFAULT 'pending',
  attempts    INTEGER NOT NULL DEFAULT 0,
  maxAttempts INTEGER NOT NULL DEFAULT 3,
  runId       TEXT,
  error       TEXT,
  createdAt   TEXT NOT NULL,
  updatedAt   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_queue_agent_status ON HarnessQueueItem(agentId, status, seq);
"""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass(frozen=True)
class QueueItem:
    id: str
    seq: int
    agent_id: str
    session_id: Optional[str]
    prompt: str
    payload: dict[str, Any]
    status: str
    attempts: int
    max_attempts: int
    run_id: Optional[str]
    error: Optional[str]
    created_at: str
    updated_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "seq": self.seq,
            "agentId": self.agent_id,
            "sessionId": self.session_id,
            "prompt": self.prompt,
            "payload": self.payload,
            "status": self.status,
            "attempts": self.attempts,
            "maxAttempts": self.max_attempts,
            "runId": self.run_id,
            "error": self.error,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        }


def _row_to_item(row: Any) -> QueueItem:
    return QueueItem(
        id=row["id"],
        seq=int(row["seq"]),
        agent_id=row["agentId"],
        session_id=row["sessionId"],
        prompt=row["prompt"],
        payload=json.loads(row["payload"] or "{}"),
        status=row["status"],
        attempts=int(row["attempts"]),
        max_attempts=int(row["maxAttempts"]),
        run_id=row["runId"],
        error=row["error"],
        created_at=row["createdAt"],
        updated_at=row["updatedAt"],
    )


class DurableAgentQueue:
    """Crash-safe FIFO queue per agent backed by SQLite."""

    def __init__(self, pool: ThreadLocalConnections) -> None:
        self._pool = pool
        with self._pool._write_lock:
            self._pool.db.executescript(QUEUE_SCHEMA)

    def enqueue(
        self,
        agent_id: str,
        prompt: str,
        *,
        session_id: Optional[str] = None,
        payload: Optional[dict[str, Any]] = None,
        max_attempts: int = 3,
    ) -> QueueItem:
        now = _now_iso()
        item_id = f"q_{uuid.uuid4().hex[:12]}"
        body = json.dumps(payload or {})
        with self._pool.write_tx() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM HarnessQueueItem WHERE agentId = ?",
                (agent_id,),
            ).fetchone()
            seq = int(row["next_seq"])
            conn.execute(
                """INSERT INTO HarnessQueueItem
                   (id, seq, agentId, sessionId, prompt, payload, status, attempts, maxAttempts, createdAt, updatedAt)
                   VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)""",
                (item_id, seq, agent_id, session_id, prompt, body, max(1, max_attempts), now, now),
            )
            saved = conn.execute("SELECT * FROM HarnessQueueItem WHERE id = ?", (item_id,)).fetchone()
        return _row_to_item(saved)

    def pause(self, agent_id: str) -> None:
        now = _now_iso()
        with self._pool.write_tx() as conn:
            conn.execute(
                """INSERT INTO HarnessQueueState (agentId, paused, updatedAt)
                   VALUES (?, 1, ?)
                   ON CONFLICT(agentId) DO UPDATE SET paused = 1, updatedAt = excluded.updatedAt""",
                (agent_id, now),
            )

    def resume(self, agent_id: str) -> None:
        now = _now_iso()
        with self._pool.write_tx() as conn:
            conn.execute(
                """INSERT INTO HarnessQueueState (agentId, paused, updatedAt)
                   VALUES (?, 0, ?)
                   ON CONFLICT(agentId) DO UPDATE SET paused = 0, updatedAt = excluded.updatedAt""",
                (agent_id, now),
            )

    def is_paused(self, agent_id: str) -> bool:
        row = self._pool.db.execute(
            "SELECT paused FROM HarnessQueueState WHERE agentId = ?",
            (agent_id,),
        ).fetchone()
        return bool(row and row["paused"])

    def claim_next(self, agent_id: str) -> Optional[QueueItem]:
        """Atomically claim the next pending FIFO item if agent is not paused/busy."""
        now = _now_iso()
        with self._pool.write_tx() as conn:
            st = conn.execute(
                "SELECT paused FROM HarnessQueueState WHERE agentId = ?",
                (agent_id,),
            ).fetchone()
            if st and st["paused"]:
                return None
            busy = conn.execute(
                "SELECT 1 FROM HarnessQueueItem WHERE agentId = ? AND status = 'running' LIMIT 1",
                (agent_id,),
            ).fetchone()
            if busy:
                return None
            nxt = conn.execute(
                """SELECT * FROM HarnessQueueItem
                   WHERE agentId = ? AND status = 'pending'
                   ORDER BY seq ASC LIMIT 1""",
                (agent_id,),
            ).fetchone()
            if not nxt:
                return None
            conn.execute(
                """UPDATE HarnessQueueItem
                   SET status = 'running', attempts = attempts + 1, updatedAt = ?
                   WHERE id = ?""",
                (now, nxt["id"]),
            )
            claimed = conn.execute("SELECT * FROM HarnessQueueItem WHERE id = ?", (nxt["id"],)).fetchone()
        return _row_to_item(claimed)

    def complete(self, item_id: str, *, run_id: Optional[str] = None) -> Optional[QueueItem]:
        now = _now_iso()
        with self._pool.write_tx() as conn:
            conn.execute(
                """UPDATE HarnessQueueItem
                   SET status = 'completed', runId = COALESCE(?, runId), updatedAt = ?
                   WHERE id = ?""",
                (run_id, now, item_id),
            )
            row = conn.execute("SELECT * FROM HarnessQueueItem WHERE id = ?", (item_id,)).fetchone()
        return _row_to_item(row) if row else None

    def fail(self, item_id: str, error: str) -> Optional[QueueItem]:
        now = _now_iso()
        with self._pool.write_tx() as conn:
            conn.execute(
                "UPDATE HarnessQueueItem SET status = 'failed', error = ?, updatedAt = ? WHERE id = ?",
                (error[:1000], now, item_id),
            )
            row = conn.execute("SELECT * FROM HarnessQueueItem WHERE id = ?", (item_id,)).fetchone()
        return _row_to_item(row) if row else None

    def cancel(self, item_id: str) -> bool:
        now = _now_iso()
        with self._pool.write_tx() as conn:
            cur = conn.execute(
                """UPDATE HarnessQueueItem SET status = 'cancelled', updatedAt = ?
                   WHERE id = ? AND status IN ('pending', 'running')""",
                (now, item_id),
            )
        return cur.rowcount > 0

    def recover_interrupted(self) -> dict[str, int]:
        """Re-queue running items orphaned by a crash/reboot (or fail if exhausted)."""
        now = _now_iso()
        with self._pool.write_tx() as conn:
            requeued = conn.execute(
                """UPDATE HarnessQueueItem
                   SET status = 'pending', updatedAt = ?
                   WHERE status = 'running' AND attempts < maxAttempts""",
                (now,),
            ).rowcount
            exhausted = conn.execute(
                """UPDATE HarnessQueueItem
                   SET status = 'failed', error = 'interrupted and maxAttempts reached', updatedAt = ?
                   WHERE status = 'running' AND attempts >= maxAttempts""",
                (now,),
            ).rowcount
        return {"requeued": requeued, "exhausted": exhausted}

    def list_items(
        self,
        *,
        agent_id: Optional[str] = None,
        status: Optional[str] = None,
        limit: int = 100,
    ) -> list[QueueItem]:
        clauses: list[str] = []
        params: list[Any] = []
        if agent_id:
            clauses.append("agentId = ?")
            params.append(agent_id)
        if status:
            clauses.append("status = ?")
            params.append(status)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(max(1, min(limit, 500)))
        rows = self._pool.db.execute(
            f"SELECT * FROM HarnessQueueItem {where} ORDER BY agentId ASC, seq ASC LIMIT ?",
            params,
        ).fetchall()
        return [_row_to_item(r) for r in rows]


__all__ = ["DurableAgentQueue", "QueueItem", "QUEUE_SCHEMA"]
