"""Per-agent isolated workspaces and persistent session lifecycle.

Supports:
- Isolated per-agent workspace directories (with path-traversal protection)
- `create_or_resume` (hot-resume from unloaded state with exact session ID)
- `new_chat` (fresh context epoch divider preserving instructions & workspace)
- `unload_idle` (marks dormant sessions unloaded so in-memory caches can drop)
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import os
from pathlib import Path
import re
from typing import Any, Optional
import uuid

from ..sqlite_pool import ThreadLocalConnections

SESSION_SCHEMA = """
CREATE TABLE IF NOT EXISTS HarnessAgentSession (
  id             TEXT PRIMARY KEY,
  agentId        TEXT NOT NULL,
  workspacePath  TEXT NOT NULL,
  state          TEXT NOT NULL DEFAULT 'active',
  contextEpoch   INTEGER NOT NULL DEFAULT 1,
  instructions   TEXT NOT NULL DEFAULT '',
  summary        TEXT NOT NULL DEFAULT '',
  messageCount   INTEGER NOT NULL DEFAULT 0,
  lastActiveAt   TEXT NOT NULL,
  createdAt      TEXT NOT NULL,
  updatedAt      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_session_agent ON HarnessAgentSession(agentId, state);
"""

_SAFE_ID_RE = re.compile(r"[^a-zA-Z0-9._-]+")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_segment(raw: str) -> str:
    cleaned = _SAFE_ID_RE.sub("_", raw.strip()).strip("._")
    if not cleaned:
        raise ValueError("invalid agent_id for workspace")
    return hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:24]


@dataclass(frozen=True)
class AgentSession:
    id: str
    agent_id: str
    workspace_path: str
    state: str
    context_epoch: int
    instructions: str
    summary: str
    message_count: int
    last_active_at: str
    created_at: str
    updated_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "agentId": self.agent_id,
            "workspacePath": self.workspace_path,
            "state": self.state,
            "contextEpoch": self.context_epoch,
            "instructions": self.instructions,
            "summary": self.summary,
            "messageCount": self.message_count,
            "lastActiveAt": self.last_active_at,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        }


def _row_to_session(row: Any) -> AgentSession:
    return AgentSession(
        id=row["id"],
        agent_id=row["agentId"],
        workspace_path=row["workspacePath"],
        state=row["state"],
        context_epoch=int(row["contextEpoch"]),
        instructions=row["instructions"] or "",
        summary=row["summary"] or "",
        message_count=int(row["messageCount"]),
        last_active_at=row["lastActiveAt"],
        created_at=row["createdAt"],
        updated_at=row["updatedAt"],
    )


class AgentSessionManager:
    """Manages per-agent isolated workspaces and persistent session lifecycles."""

    def __init__(self, pool: ThreadLocalConnections, workspace_root: Optional[str | Path] = None) -> None:
        self._pool = pool
        default_root = Path(os.environ.get("HARNESS_AGENT_WORKSPACES_DIR", ".black-eclipse/agent-workspaces"))
        self._root = Path(workspace_root or default_root).resolve()
        with self._pool._write_lock:
            self._pool.db.executescript(SESSION_SCHEMA)

    def ensure_workspace(self, agent_id: str) -> Path:
        seg = _safe_segment(agent_id)
        ws = (self._root / seg).resolve()
        if self._root not in ws.parents and ws != self._root:
            raise ValueError("workspace path escapes root")
        for sub in ("scratch", "artifacts", "memory"):
            (ws / sub).mkdir(parents=True, exist_ok=True)
        return ws

    def create_or_resume(
        self,
        agent_id: str,
        *,
        session_id: Optional[str] = None,
        instructions: Optional[str] = None,
    ) -> AgentSession:
        now = _now_iso()
        ws = str(self.ensure_workspace(agent_id))
        sid = session_id or f"sess_{uuid.uuid4().hex[:12]}"
        with self._pool.write_tx() as conn:
            existing = conn.execute("SELECT * FROM HarnessAgentSession WHERE id = ?", (sid,)).fetchone()
            if existing:
                conn.execute(
                    """UPDATE HarnessAgentSession
                       SET state = 'active', lastActiveAt = ?, updatedAt = ?,
                           instructions = COALESCE(?, instructions)
                       WHERE id = ?""",
                    (now, now, instructions, sid),
                )
            else:
                conn.execute(
                    """INSERT INTO HarnessAgentSession
                       (id, agentId, workspacePath, state, contextEpoch, instructions, summary,
                        messageCount, lastActiveAt, createdAt, updatedAt)
                       VALUES (?, ?, ?, 'active', 1, ?, '', 0, ?, ?, ?)""",
                    (sid, agent_id, ws, instructions or "", now, now, now),
                )
            row = conn.execute("SELECT * FROM HarnessAgentSession WHERE id = ?", (sid,)).fetchone()
        return _row_to_session(row)

    def new_chat(self, session_id: str, *, summary: Optional[str] = None) -> Optional[AgentSession]:
        """Start a fresh context epoch while preserving workspace & instructions."""
        now = _now_iso()
        with self._pool.write_tx() as conn:
            cur = conn.execute(
                """UPDATE HarnessAgentSession
                   SET contextEpoch = contextEpoch + 1,
                       messageCount = 0,
                       state = 'active',
                       summary = COALESCE(?, summary),
                       lastActiveAt = ?,
                       updatedAt = ?
                   WHERE id = ?""",
                (summary, now, now, session_id),
            )
            if cur.rowcount == 0:
                return None
            row = conn.execute("SELECT * FROM HarnessAgentSession WHERE id = ?", (session_id,)).fetchone()
        return _row_to_session(row)

    def record_turn(self, session_id: str, *, auto_compact_threshold: int = 40) -> dict[str, Any]:
        now = _now_iso()
        with self._pool.write_tx() as conn:
            conn.execute(
                """UPDATE HarnessAgentSession
                   SET messageCount = messageCount + 1, state = 'active',
                       lastActiveAt = ?, updatedAt = ?
                   WHERE id = ?""",
                (now, now, session_id),
            )
            row = conn.execute("SELECT * FROM HarnessAgentSession WHERE id = ?", (session_id,)).fetchone()
        if not row:
            return {"found": False, "needsCompaction": False}
        sess = _row_to_session(row)
        return {
            "found": True,
            "session": sess.to_dict(),
            "needsCompaction": sess.message_count >= max(1, auto_compact_threshold),
        }

    def unload_idle(self, *, idle_seconds: int = 1800) -> int:
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=max(1, idle_seconds))).isoformat()
        now = _now_iso()
        with self._pool.write_tx() as conn:
            cur = conn.execute(
                """UPDATE HarnessAgentSession
                   SET state = 'unloaded', updatedAt = ?
                   WHERE state = 'active' AND lastActiveAt < ?""",
                (now, cutoff),
            )
        return cur.rowcount

    def list_sessions(self, *, agent_id: Optional[str] = None, state: Optional[str] = None) -> list[AgentSession]:
        clauses: list[str] = []
        params: list[Any] = []
        if agent_id:
            clauses.append("agentId = ?")
            params.append(agent_id)
        if state:
            clauses.append("state = ?")
            params.append(state)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = self._pool.db.execute(
            f"SELECT * FROM HarnessAgentSession {where} ORDER BY lastActiveAt DESC",
            params,
        ).fetchall()
        return [_row_to_session(r) for r in rows]


__all__ = ["AgentSession", "AgentSessionManager", "SESSION_SCHEMA"]
