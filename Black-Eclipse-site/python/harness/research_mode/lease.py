"""DB-backed single-writer lease for Research Mode on `agent-memory.db`.

Only one controller owner may drive a given ResearchSession at a time. A lease
has a bounded TTL (default 120 s) and is renewed on each controller step; an
expired lease can be taken over by another runtime. Terminal state and `close()`
release the lease immediately. No second database or lease service is added.
"""

from __future__ import annotations

import os
import uuid
from typing import Any, Optional

from ..persistence import now_iso
from .policy import add_seconds

DEFAULT_LEASE_SECONDS = 120

_SCHEMA = """
CREATE TABLE IF NOT EXISTS ResearchLease (
  researchId   TEXT PRIMARY KEY,
  owner        TEXT NOT NULL,
  token        TEXT NOT NULL,
  expiresAt    TEXT NOT NULL,
  heartbeatAt  TEXT NOT NULL,
  createdAt    TEXT NOT NULL
);
"""


class ResearchLeaseStore:
    """Atomic lease rows on the ONE agent-memory.db connection."""

    def __init__(self, store: Any) -> None:
        self._db = getattr(store, "_db", None)
        if self._db is None:
            raise RuntimeError("ResearchLeaseStore requires a store exposing _db")
        self._db.executescript(_SCHEMA)
        self._db.commit()

    def _begin(self) -> None:
        if not self._db.in_transaction:
            self._db.execute("BEGIN IMMEDIATE")

    def acquire(
        self, research_id: str, owner: str, *, ttl_s: int = DEFAULT_LEASE_SECONDS,
        now: Optional[str] = None,
    ) -> Optional[str]:
        now = str(now or now_iso())
        expires = add_seconds(now, ttl_s)
        token = uuid.uuid4().hex[:20]
        self._begin()
        try:
            row = self._db.execute(
                "SELECT owner, expiresAt FROM ResearchLease WHERE researchId=?",
                (research_id,),
            ).fetchone()
            if row is not None and str(row["owner"]) != owner and str(row["expiresAt"]) > now:
                self._db.rollback()
                return None
            self._db.execute(
                """INSERT INTO ResearchLease
                   (researchId, owner, token, expiresAt, heartbeatAt, createdAt)
                   VALUES (?,?,?,?,?,?)
                   ON CONFLICT(researchId) DO UPDATE SET
                     owner=excluded.owner, token=excluded.token,
                     expiresAt=excluded.expiresAt, heartbeatAt=excluded.heartbeatAt""",
                (research_id, owner, token, expires, now, now),
            )
            self._db.commit()
            return token
        except Exception:
            self._db.rollback()
            raise

    def renew(
        self, research_id: str, owner: str, token: str, *,
        ttl_s: int = DEFAULT_LEASE_SECONDS, now: Optional[str] = None,
    ) -> bool:
        now = str(now or now_iso())
        expires = add_seconds(now, ttl_s)
        self._begin()
        try:
            cur = self._db.execute(
                """UPDATE ResearchLease SET expiresAt=?, heartbeatAt=?
                   WHERE researchId=? AND owner=? AND token=? AND expiresAt >= ?""",
                (expires, now, research_id, owner, token, now),
            )
            self._db.commit()
            return int(cur.rowcount or 0) > 0
        except Exception:
            self._db.rollback()
            raise

    def release(self, research_id: str, owner: str, token: str) -> None:
        self._begin()
        try:
            self._db.execute(
                "DELETE FROM ResearchLease WHERE researchId=? AND owner=? AND token=?",
                (research_id, owner, token),
            )
            self._db.commit()
        except Exception:
            self._db.rollback()
            raise

    def release_owner(self, owner: str) -> None:
        self._begin()
        try:
            self._db.execute("DELETE FROM ResearchLease WHERE owner=?", (owner,))
            self._db.commit()
        except Exception:
            self._db.rollback()
            raise

    def get(self, research_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ResearchLease WHERE researchId=?", (research_id,)
        ).fetchone()
        return dict(row) if row is not None else None


class ResearchLeaseMixin:
    """Controller-side acquire/renew/release helpers (no separate loop)."""

    def init_research_lease(self) -> None:
        self.lease_store = ResearchLeaseStore(self.store)
        self._lease_owner = f"{os.getpid()}:{uuid.uuid4().hex[:12]}"
        self._lease_tokens: dict[str, str] = {}

    def _hold_lease(self, research_id: str, *, now: Optional[str] = None) -> bool:
        now = str(now or self._now())
        token = self._lease_tokens.get(research_id)
        if token and self.lease_store.renew(research_id, self._lease_owner, token, now=now):
            return True
        new_token = self.lease_store.acquire(research_id, self._lease_owner, now=now)
        if new_token is None:
            self._lease_tokens.pop(research_id, None)
            return False
        self._lease_tokens[research_id] = new_token
        return True

    def _release_lease(self, research_id: str) -> None:
        token = self._lease_tokens.pop(research_id, None)
        if token:
            self.lease_store.release(research_id, self._lease_owner, token)

    def _release_all_leases(self) -> None:
        self.lease_store.release_owner(self._lease_owner)
        self._lease_tokens.clear()


__all__ = ["DEFAULT_LEASE_SECONDS", "ResearchLeaseMixin", "ResearchLeaseStore"]
