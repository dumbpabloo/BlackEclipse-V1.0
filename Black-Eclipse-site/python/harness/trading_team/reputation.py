"""Idempotent bot contribution/reputation ledger & piggybacked unread notices.

Two focused SQLite tables on `agent-memory.db`:
  * `BotContributionLedger` — idempotent point grants keyed by
    `(botId, reason, sourceType, sourceId)` with clean reversal support.
  * `BotUnreadNotice` — non-destructive unread notices that can be piggybacked
    onto active tool/automation responses so non-polling bots still see critical
    directives, risk warnings, and team updates.
"""

from __future__ import annotations

import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

_SCHEMA = """
CREATE TABLE IF NOT EXISTS BotContributionLedger (
  ledgerId     TEXT PRIMARY KEY,
  botId        TEXT NOT NULL,
  amount       INTEGER NOT NULL,
  reason       TEXT NOT NULL,
  sourceType   TEXT NOT NULL DEFAULT '',
  sourceId     TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'posted',
  metadataJson TEXT NOT NULL DEFAULT '{}',
  createdAt    TEXT NOT NULL,
  reversedAt   TEXT
);
CREATE INDEX IF NOT EXISTS idx_bot_contrib_bot
  ON BotContributionLedger(botId, status, createdAt);
CREATE INDEX IF NOT EXISTS idx_bot_contrib_idem
  ON BotContributionLedger(botId, reason, sourceType, sourceId, status);

CREATE TABLE IF NOT EXISTS BotUnreadNotice (
  noticeId  TEXT PRIMARY KEY,
  botId     TEXT NOT NULL,
  category  TEXT NOT NULL DEFAULT 'directive',
  priority  TEXT NOT NULL DEFAULT 'normal',
  message   TEXT NOT NULL,
  readAt    TEXT,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_notice_unread
  ON BotUnreadNotice(botId, readAt, createdAt);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _default_path() -> str:
    override = os.environ.get("REPUTATION_DB_PATH") or os.environ.get("PAPER_DB_PATH")
    if override:
        return os.path.abspath(override)
    try:
        from ..persistence import default_db_path

        return default_db_path()
    except Exception:  # noqa: BLE001
        return str(Path.home() / ".black-eclipse" / "agent-memory.db")


class BotReputationStore:
    """SQLite store for idempotent bot reputation grants and piggybacked notices."""

    def __init__(self, path: Optional[str] = None) -> None:
        self.path = str(path or _default_path())
        with self._connect() as db:
            db.executescript(_SCHEMA)

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path, timeout=15.0)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode = WAL")
        db.execute("PRAGMA busy_timeout = 15000")
        try:
            yield db
        finally:
            db.close()

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                yield db
            except Exception:
                db.rollback()
                raise
            else:
                db.commit()

    # ── Idempotent contribution ledger ───────────────────────────────────────
    def grant(
        self,
        bot_id: str,
        amount: int,
        reason: str,
        *,
        source_type: str = "",
        source_id: str = "",
        metadata: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        bid = str(bot_id or "").strip()
        if not bid:
            raise ValueError("bot_id is required")
        pts = int(amount)
        if pts == 0:
            return {"ok": False, "skipped": True, "reason": "zero_amount"}
        stype = str(source_type or "").strip()
        sid = str(source_id or "").strip()

        with self._tx() as db:
            if stype and sid:
                existing = db.execute(
                    "SELECT ledgerId, amount FROM BotContributionLedger "
                    "WHERE botId=? AND reason=? AND sourceType=? AND sourceId=? AND status='posted' "
                    "ORDER BY createdAt DESC LIMIT 1",
                    (bid, reason, stype, sid),
                ).fetchone()
                if existing is not None:
                    return {
                        "ok": True,
                        "idempotent": True,
                        "ledgerId": existing["ledgerId"],
                        "amount": int(existing["amount"]),
                    }
            ledger_id = _new_id("brep")
            now = _now()
            db.execute(
                "INSERT INTO BotContributionLedger "
                "(ledgerId,botId,amount,reason,sourceType,sourceId,status,metadataJson,createdAt) "
                "VALUES (?,?,?,?,?,?,'posted',?,?)",
                (ledger_id, bid, pts, reason, stype, sid, json.dumps(metadata or {}, sort_keys=True), now),
            )
            return {
                "ok": True,
                "idempotent": False,
                "ledgerId": ledger_id,
                "botId": bid,
                "amount": pts,
                "createdAt": now,
            }

    def reverse(self, ledger_id: str, *, reason: str = "reversed") -> dict[str, Any]:
        with self._tx() as db:
            row = db.execute(
                "SELECT ledgerId, botId, amount, status FROM BotContributionLedger WHERE ledgerId=?",
                (ledger_id,),
            ).fetchone()
            if row is None or row["status"] != "posted":
                return {"ok": False, "reversed": False}
            now = _now()
            db.execute(
                "UPDATE BotContributionLedger SET status=?, reversedAt=? WHERE ledgerId=?",
                (reason, now, ledger_id),
            )
            return {
                "ok": True,
                "reversed": True,
                "ledgerId": ledger_id,
                "botId": row["botId"],
                "amount": int(row["amount"]),
                "reversedAt": now,
            }

    def balance(self, bot_id: str) -> int:
        with self._connect() as db:
            row = db.execute(
                "SELECT COALESCE(SUM(amount), 0) AS total FROM BotContributionLedger "
                "WHERE botId=? AND status='posted'",
                (bot_id.strip(),),
            ).fetchone()
            return int(row["total"] or 0) if row else 0

    def leaderboard(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute(
                "SELECT botId, COALESCE(SUM(amount), 0) AS points, COUNT(*) AS entries "
                "FROM BotContributionLedger WHERE status='posted' "
                "GROUP BY botId ORDER BY points DESC, botId ASC LIMIT ?",
                (max(1, min(int(limit), 500)),),
            ).fetchall()
            return [
                {"rank": idx, "botId": r["botId"], "points": int(r["points"]), "entries": int(r["entries"])}
                for idx, r in enumerate(rows, start=1)
            ]

    # ── Piggybacked unread notices ───────────────────────────────────────────
    def post_notice(
        self,
        bot_id: str,
        message: str,
        *,
        category: str = "directive",
        priority: str = "normal",
    ) -> dict[str, Any]:
        bid = str(bot_id or "").strip()
        msg = str(message or "").strip()
        if not bid or not msg:
            raise ValueError("bot_id and message are required")
        nid = _new_id("bnot")
        now = _now()
        with self._tx() as db:
            db.execute(
                "INSERT INTO BotUnreadNotice (noticeId,botId,category,priority,message,createdAt) "
                "VALUES (?,?,?,?,?,?)",
                (nid, bid, str(category or "directive").strip().lower(), str(priority or "normal").strip().lower(), msg, now),
            )
        return {"noticeId": nid, "botId": bid, "category": category, "priority": priority, "createdAt": now}

    def peek_unread_summary(self, bot_id: str) -> dict[str, Any]:
        """Non-destructive unread summary (never auto-marks notices read)."""
        with self._connect() as db:
            rows = db.execute(
                "SELECT noticeId, category, priority, message, createdAt FROM BotUnreadNotice "
                "WHERE botId=? AND readAt IS NULL ORDER BY createdAt DESC LIMIT 50",
                (bot_id.strip(),),
            ).fetchall()
            urgent_ids = [r["noticeId"] for r in rows if r["priority"] in ("high", "urgent")]
            return {
                "unreadCount": len(rows),
                "urgentIds": urgent_ids,
                "latestPreview": rows[0]["message"][:160] if rows else None,
            }

    def attach_unread_notices(self, payload: dict[str, Any], bot_id: str) -> dict[str, Any]:
        """Piggyback `_notices` onto an active tool response when unread notices exist."""
        out = dict(payload)
        summary = self.peek_unread_summary(bot_id)
        if summary["unreadCount"] > 0:
            out["_notices"] = summary
        return out

    def mark_read(self, bot_id: str, notice_ids: Optional[list[str]] = None) -> int:
        now = _now()
        with self._tx() as db:
            if notice_ids:
                placeholders = ",".join("?" for _ in notice_ids)
                cur = db.execute(
                    f"UPDATE BotUnreadNotice SET readAt=? WHERE botId=? AND readAt IS NULL "
                    f"AND noticeId IN ({placeholders})",
                    [now, bot_id.strip(), *notice_ids],
                )
            else:
                cur = db.execute(
                    "UPDATE BotUnreadNotice SET readAt=? WHERE botId=? AND readAt IS NULL",
                    (now, bot_id.strip()),
                )
            return int(cur.rowcount or 0)


__all__ = ["BotReputationStore"]
