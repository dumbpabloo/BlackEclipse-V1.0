"""Shared-channel single-task ownership locking for multi-agent coordination.

Prevents concurrent agents in a shared channel or workspace from racing on the
same task or resource by enforcing lease-backed, single-owner locks in SQLite.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from ..sqlite_pool import ThreadLocalConnections

OWNERSHIP_SCHEMA = """
CREATE TABLE IF NOT EXISTS HarnessTaskOwnership (
  channelId    TEXT NOT NULL,
  resourceKey  TEXT NOT NULL,
  ownerAgentId TEXT NOT NULL,
  runId        TEXT,
  acquiredAt   TEXT NOT NULL,
  expiresAt    TEXT NOT NULL,
  PRIMARY KEY (channelId, resourceKey)
);
CREATE INDEX IF NOT EXISTS idx_ownership_expires ON HarnessTaskOwnership(expiresAt);
"""


def _now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass(frozen=True)
class OwnershipLease:
    channel_id: str
    resource_key: str
    owner_agent_id: str
    run_id: Optional[str]
    acquired_at: str
    expires_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "channelId": self.channel_id,
            "resourceKey": self.resource_key,
            "ownerAgentId": self.owner_agent_id,
            "runId": self.run_id,
            "acquiredAt": self.acquired_at,
            "expiresAt": self.expires_at,
        }


def _row_to_lease(row: Any) -> OwnershipLease:
    return OwnershipLease(
        channel_id=row["channelId"],
        resource_key=row["resourceKey"],
        owner_agent_id=row["ownerAgentId"],
        run_id=row["runId"],
        acquired_at=row["acquiredAt"],
        expires_at=row["expiresAt"],
    )


class ChannelOwnershipManager:
    """Atomic, TTL-bounded single-task ownership lock manager."""

    def __init__(self, pool: ThreadLocalConnections) -> None:
        self._pool = pool
        with self._pool._write_lock:
            self._pool.db.executescript(OWNERSHIP_SCHEMA)

    def acquire(
        self,
        channel_id: str,
        resource_key: str,
        owner_agent_id: str,
        *,
        run_id: Optional[str] = None,
        ttl_seconds: int = 120,
    ) -> tuple[bool, Optional[OwnershipLease]]:
        """Acquire or renew ownership. Returns (acquired, current_lease)."""
        now = _now()
        now_iso = now.isoformat()
        exp_iso = (now + timedelta(seconds=max(5, ttl_seconds))).isoformat()
        with self._pool.write_tx() as conn:
            conn.execute(
                "DELETE FROM HarnessTaskOwnership WHERE expiresAt <= ?",
                (now_iso,),
            )
            existing = conn.execute(
                """SELECT * FROM HarnessTaskOwnership
                   WHERE channelId = ? AND resourceKey = ?""",
                (channel_id, resource_key),
            ).fetchone()
            if existing and existing["ownerAgentId"] != owner_agent_id:
                return False, _row_to_lease(existing)
            conn.execute(
                """INSERT INTO HarnessTaskOwnership
                   (channelId, resourceKey, ownerAgentId, runId, acquiredAt, expiresAt)
                   VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(channelId, resourceKey) DO UPDATE SET
                     ownerAgentId = excluded.ownerAgentId,
                     runId = COALESCE(excluded.runId, HarnessTaskOwnership.runId),
                     expiresAt = excluded.expiresAt""",
                (channel_id, resource_key, owner_agent_id, run_id, now_iso, exp_iso),
            )
            row = conn.execute(
                """SELECT * FROM HarnessTaskOwnership
                   WHERE channelId = ? AND resourceKey = ?""",
                (channel_id, resource_key),
            ).fetchone()
        return True, _row_to_lease(row)

    def release(self, channel_id: str, resource_key: str, owner_agent_id: str) -> bool:
        """Release a lock only if held by `owner_agent_id`."""
        with self._pool.write_tx() as conn:
            cur = conn.execute(
                """DELETE FROM HarnessTaskOwnership
                   WHERE channelId = ? AND resourceKey = ? AND ownerAgentId = ?""",
                (channel_id, resource_key, owner_agent_id),
            )
        return cur.rowcount > 0

    def list_active(self, *, channel_id: Optional[str] = None) -> list[OwnershipLease]:
        now_iso = _now().isoformat()
        if channel_id:
            rows = self._pool.db.execute(
                """SELECT * FROM HarnessTaskOwnership
                   WHERE channelId = ? AND expiresAt > ?
                   ORDER BY acquiredAt ASC""",
                (channel_id, now_iso),
            ).fetchall()
        else:
            rows = self._pool.db.execute(
                """SELECT * FROM HarnessTaskOwnership
                   WHERE expiresAt > ?
                   ORDER BY channelId ASC, acquiredAt ASC""",
                (now_iso,),
            ).fetchall()
        return [_row_to_lease(r) for r in rows]


__all__ = ["ChannelOwnershipManager", "OwnershipLease", "OWNERSHIP_SCHEMA"]
