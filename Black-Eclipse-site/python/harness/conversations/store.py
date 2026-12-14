"""Durable conversation tables on the ONE agent-memory.db connection."""

from __future__ import annotations

import json
import uuid
from typing import Any, Optional

from ..persistence import now_iso


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


class ConversationStore:
    def __init__(self, memory_store: Any) -> None:
        self._store = memory_store
        self._db = memory_store._db  # noqa: SLF001 - the ONE shared connection
        self._ensure_schema()

    def _ensure_schema(self) -> None:
        self._db.executescript(
            """
            CREATE TABLE IF NOT EXISTS Conversation (
                id          TEXT PRIMARY KEY,
                name        TEXT NOT NULL,
                owner       TEXT NOT NULL DEFAULT 'operator',
                projectId   TEXT,
                turnPolicy  TEXT NOT NULL DEFAULT 'broadcast',
                rrCursor    INTEGER NOT NULL DEFAULT 0,
                image       TEXT,
                createdAt   TEXT NOT NULL,
                updatedAt   TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ConversationMember (
                conversationId TEXT NOT NULL,
                botId          TEXT NOT NULL,
                ordinal        INTEGER NOT NULL,
                joinedAt       TEXT NOT NULL,
                PRIMARY KEY (conversationId, botId)
            );
            CREATE INDEX IF NOT EXISTS idx_conv_member_conv
                ON ConversationMember(conversationId, ordinal);
            CREATE TABLE IF NOT EXISTS ConversationMessage (
                id             TEXT PRIMARY KEY,
                conversationId TEXT NOT NULL,
                seq            INTEGER NOT NULL,
                role           TEXT NOT NULL,
                botId          TEXT,
                content        TEXT NOT NULL DEFAULT '',
                createdAt      TEXT NOT NULL,
                status         TEXT NOT NULL DEFAULT 'done',
                error          TEXT,
                taskId         TEXT,
                runId          TEXT,
                teamRunId      TEXT,
                metadata       TEXT,
                UNIQUE (conversationId, seq)
            );
            CREATE INDEX IF NOT EXISTS idx_conv_msg_conv
                ON ConversationMessage(conversationId, seq);
            """
        )
        self._db.commit()

    def new_message_id(self) -> str:
        return _uid("cmsg")

    def new_conversation_id(self) -> str:
        return _uid("conv")

    # ── conversations ────────────────────────────────────────────────────────
    def save_conversation(self, row: dict[str, Any]) -> dict[str, Any]:
        now = now_iso()
        row = dict(row)
        row.setdefault("owner", "operator")
        row.setdefault("turnPolicy", "broadcast")
        row.setdefault("rrCursor", 0)
        row["createdAt"] = row.get("createdAt") or now
        row["updatedAt"] = now
        self._db.execute(
            """INSERT INTO Conversation
               (id, name, owner, projectId, turnPolicy, rrCursor, image, createdAt, updatedAt)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 name=excluded.name, owner=excluded.owner, projectId=excluded.projectId,
                 turnPolicy=excluded.turnPolicy, rrCursor=excluded.rrCursor,
                 image=excluded.image, updatedAt=excluded.updatedAt""",
            (
                row["id"], row["name"], row["owner"], row.get("projectId"),
                row["turnPolicy"], int(row.get("rrCursor") or 0), row.get("image"),
                row["createdAt"], row["updatedAt"],
            ),
        )
        self._db.commit()
        return self.get_conversation(row["id"]) or row

    def get_conversation(self, conversation_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM Conversation WHERE id=?", (conversation_id,)
        ).fetchone()
        return dict(row) if row is not None else None

    def list_conversations(self, *, owner: Optional[str] = None) -> list[dict[str, Any]]:
        if owner:
            rows = self._db.execute(
                "SELECT * FROM Conversation WHERE owner=? ORDER BY createdAt ASC", (owner,)
            ).fetchall()
        else:
            rows = self._db.execute(
                "SELECT * FROM Conversation ORDER BY createdAt ASC"
            ).fetchall()
        return [dict(r) for r in rows]

    def delete_conversation(self, conversation_id: str) -> bool:
        cur = self._db.execute("DELETE FROM Conversation WHERE id=?", (conversation_id,))
        self._db.execute(
            "DELETE FROM ConversationMember WHERE conversationId=?", (conversation_id,)
        )
        self._db.execute(
            "DELETE FROM ConversationMessage WHERE conversationId=?", (conversation_id,)
        )
        self._db.commit()
        return bool(cur.rowcount)

    # ── members ──────────────────────────────────────────────────────────────
    def list_members(self, conversation_id: str) -> list[dict[str, Any]]:
        rows = self._db.execute(
            """SELECT botId, ordinal, joinedAt FROM ConversationMember
               WHERE conversationId=? ORDER BY ordinal ASC, joinedAt ASC""",
            (conversation_id,),
        ).fetchall()
        return [dict(r) for r in rows]

    def set_members(self, conversation_id: str, bot_ids: list[str]) -> None:
        existing = self.list_members(conversation_id)
        joined = {m["botId"]: m["joinedAt"] for m in existing}
        now = now_iso()
        self._db.execute(
            "DELETE FROM ConversationMember WHERE conversationId=?", (conversation_id,)
        )
        for ordinal, bot_id in enumerate(bot_ids):
            self._db.execute(
                """INSERT INTO ConversationMember (conversationId, botId, ordinal, joinedAt)
                   VALUES (?, ?, ?, ?)""",
                (conversation_id, bot_id, ordinal, joined.get(bot_id) or now),
            )
        self._db.execute(
            "UPDATE Conversation SET updatedAt=? WHERE id=?", (now, conversation_id)
        )
        self._db.commit()

    # ── messages ─────────────────────────────────────────────────────────────
    def _msg(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        data = dict(row)
        raw = data.get("metadata")
        try:
            data["metadata"] = json.loads(raw) if raw else {}
        except (TypeError, ValueError):
            data["metadata"] = {}
        return data

    def next_seq(self, conversation_id: str) -> int:
        row = self._db.execute(
            "SELECT COALESCE(MAX(seq), 0) AS m FROM ConversationMessage WHERE conversationId=?",
            (conversation_id,),
        ).fetchone()
        return int(row["m"]) + 1

    def append_message(self, row: dict[str, Any]) -> dict[str, Any]:
        conv_id = row["conversationId"]
        seq = int(row.get("seq") or self.next_seq(conv_id))
        now = row.get("createdAt") or now_iso()
        self._db.execute(
            """INSERT INTO ConversationMessage
               (id, conversationId, seq, role, botId, content, createdAt, status,
                error, taskId, runId, teamRunId, metadata)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                row["id"], conv_id, seq, row["role"], row.get("botId"),
                row.get("content") or "", now, row.get("status") or "done",
                row.get("error"), row.get("taskId"), row.get("runId"),
                row.get("teamRunId"),
                json.dumps(row.get("metadata") or {}, ensure_ascii=False),
            ),
        )
        self._db.commit()
        return self.get_message(row["id"]) or row

    def get_message(self, message_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ConversationMessage WHERE id=?", (message_id,)
        ).fetchone()
        return self._msg(row)

    def update_message(self, message_id: str, fields: dict[str, Any]) -> Optional[dict[str, Any]]:
        allowed = ("content", "status", "error", "taskId", "runId", "teamRunId", "metadata")
        sets: list[str] = []
        values: list[Any] = []
        for key in allowed:
            if key not in fields:
                continue
            value = fields[key]
            if key == "metadata":
                value = json.dumps(value or {}, ensure_ascii=False)
            sets.append(f"{key}=?")
            values.append(value)
        if not sets:
            return self.get_message(message_id)
        self._db.execute(
            f"UPDATE ConversationMessage SET {', '.join(sets)} WHERE id=?",
            (*values, message_id),
        )
        self._db.commit()
        return self.get_message(message_id)

    def list_messages(
        self, conversation_id: str, *, limit: int = 500, offset: int = 0,
    ) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 2000))
        offset = max(0, int(offset))
        rows = self._db.execute(
            """SELECT * FROM ConversationMessage WHERE conversationId=?
               ORDER BY seq ASC LIMIT ? OFFSET ?""",
            (conversation_id, limit, offset),
        ).fetchall()
        return [m for m in (self._msg(r) for r in rows) if m is not None]

    def count_messages(self, conversation_id: str) -> int:
        row = self._db.execute(
            "SELECT COUNT(*) AS n FROM ConversationMessage WHERE conversationId=?",
            (conversation_id,),
        ).fetchone()
        return int(row["n"])

    def clear_messages(self, conversation_id: str) -> None:
        self._db.execute(
            "DELETE FROM ConversationMessage WHERE conversationId=?", (conversation_id,)
        )
        self._db.execute(
            "UPDATE Conversation SET updatedAt=? WHERE id=?",
            (now_iso(), conversation_id),
        )
        self._db.commit()

    def pending_messages(self) -> list[dict[str, Any]]:
        rows = self._db.execute(
            """SELECT * FROM ConversationMessage
               WHERE status IN ('pending', 'running') AND taskId IS NOT NULL
               ORDER BY createdAt ASC"""
        ).fetchall()
        return [m for m in (self._msg(r) for r in rows) if m is not None]


__all__ = ["ConversationStore"]
