"""Explicit message-level user feedback on the ONE ``agent-memory.db``.

The chat UI already lets the operator rate an assistant turn. Historically the
choice lived only in the transcript copy on the user's machine, so it never
reached the evaluation / prompt-lab loop. This module persists that explicit
signal (rating + optional quick reason / comment) and exposes a bounded
summary the evolution surfaces can read.

Rules:
  * explicit ratings only �?" never inferred from clicks, keystrokes or network;
  * bounded text, no secrets, no raw tool payloads;
  * one row per message (messageId is the key), so a changed mind updates the
    same record and clearing a rating removes it;
  * additive tables on the existing store connection �?" no second database.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Optional

RATINGS = ("up", "down")
MAX_MESSAGE_ID = 200
MAX_CHAT_ID = 120
MAX_RUN_ID = 120
MAX_AGENT_ID = 120
MAX_REASON = 80
MAX_COMMENT = 1_000
MAX_EXCERPT = 4_000


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _clip(value: Any, limit: int, *, strip: bool = True) -> str:
    text = value.strip() if isinstance(value, str) and strip else (value if isinstance(value, str) else "")
    return text[:limit]


class FeedbackStore:
    """Durable explicit feedback, bound to the shared AgentMemoryStore."""

    def __init__(self, store: Any, *, ensure_schema: bool = True) -> None:
        self._store = store
        self._db = store._db
        if ensure_schema:
            self._ensure_schema()

    def _ensure_schema(self) -> None:
        self._db.executescript(
            """
            CREATE TABLE IF NOT EXISTS UserFeedback (
              messageId       TEXT PRIMARY KEY,
              chatId          TEXT,
              runId           TEXT,
              agentId         TEXT,
              rating          TEXT NOT NULL,
              reason          TEXT,
              comment         TEXT,
              promptExcerpt   TEXT,
              responseExcerpt TEXT,
              createdAt       TEXT NOT NULL,
              updatedAt       TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_feedback_run
              ON UserFeedback(runId);
            CREATE INDEX IF NOT EXISTS idx_feedback_rating_updated
              ON UserFeedback(rating, updatedAt);
            """
        )
        self._db.commit()

    @staticmethod
    def _row(row: Any) -> dict[str, Any]:
        return {
            "messageId": row["messageId"],
            "chatId": row["chatId"],
            "runId": row["runId"],
            "agentId": row["agentId"],
            "rating": row["rating"],
            "reason": row["reason"],
            "comment": row["comment"],
            "promptExcerpt": row["promptExcerpt"],
            "responseExcerpt": row["responseExcerpt"],
            "createdAt": row["createdAt"],
            "updatedAt": row["updatedAt"],
        }

    def record(
        self,
        *,
        message_id: Any,
        rating: Any,
        chat_id: Any = None,
        run_id: Any = None,
        agent_id: Any = None,
        reason: Any = None,
        comment: Any = None,
        prompt: Any = None,
        response: Any = None,
    ) -> Optional[dict[str, Any]]:
        """Upsert one rating; ``rating=None`` clears the row and returns None."""
        mid = _clip(message_id, MAX_MESSAGE_ID)
        if not mid:
            raise ValueError("messageId is required")
        if rating is None or rating == "":
            self._db.execute("DELETE FROM UserFeedback WHERE messageId=?", (mid,))
            self._db.commit()
            return None
        if rating not in RATINGS:
            raise ValueError("rating must be 'up', 'down', or null")
        now = _now()
        existing = self._db.execute(
            "SELECT createdAt FROM UserFeedback WHERE messageId=?", (mid,)
        ).fetchone()
        created = existing["createdAt"] if existing is not None else now
        self._db.execute(
            """
            INSERT INTO UserFeedback
              (messageId, chatId, runId, agentId, rating, reason, comment,
               promptExcerpt, responseExcerpt, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(messageId) DO UPDATE SET
              chatId=excluded.chatId,
              runId=excluded.runId,
              agentId=excluded.agentId,
              rating=excluded.rating,
              reason=excluded.reason,
              comment=excluded.comment,
              promptExcerpt=excluded.promptExcerpt,
              responseExcerpt=excluded.responseExcerpt,
              updatedAt=excluded.updatedAt
            """,
            (
                mid,
                _clip(chat_id, MAX_CHAT_ID) or None,
                _clip(run_id, MAX_RUN_ID) or None,
                _clip(agent_id, MAX_AGENT_ID) or None,
                rating,
                _clip(reason, MAX_REASON) or None,
                _clip(comment, MAX_COMMENT) or None,
                _clip(prompt, MAX_EXCERPT) or None,
                _clip(response, MAX_EXCERPT) or None,
                created,
                now,
            ),
        )
        self._db.commit()
        row = self._db.execute(
            "SELECT * FROM UserFeedback WHERE messageId=?", (mid,)
        ).fetchone()
        return self._row(row) if row is not None else None

    def get(self, message_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM UserFeedback WHERE messageId=?", (message_id[:MAX_MESSAGE_ID],)
        ).fetchone()
        return self._row(row) if row is not None else None

    def list(
        self,
        *,
        limit: int = 100,
        rating: Optional[str] = None,
        run_id: Optional[str] = None,
    ) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 500))
        clauses: list[str] = []
        params: list[Any] = []
        if rating:
            if rating not in RATINGS:
                raise ValueError("rating must be 'up' or 'down'")
            clauses.append("rating=?")
            params.append(rating)
        if run_id:
            clauses.append("runId=?")
            params.append(_clip(run_id, MAX_RUN_ID))
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = self._db.execute(
            f"SELECT * FROM UserFeedback{where} ORDER BY updatedAt DESC LIMIT ?",
            (*params, limit),
        ).fetchall()
        return [self._row(row) for row in rows]

    def summary(self) -> dict[str, Any]:
        counts = {"up": 0, "down": 0}
        for row in self._db.execute(
            "SELECT rating, COUNT(*) AS n FROM UserFeedback GROUP BY rating"
        ).fetchall():
            if row["rating"] in counts:
                counts[row["rating"]] = int(row["n"])
        by_reason: dict[str, int] = {}
        for row in self._db.execute(
            "SELECT reason, COUNT(*) AS n FROM UserFeedback "
            "WHERE rating='down' AND reason IS NOT NULL AND reason<>'' "
            "GROUP BY reason ORDER BY n DESC LIMIT 20"
        ).fetchall():
            by_reason[str(row["reason"])] = int(row["n"])
        recent_rows = self._db.execute(
            "SELECT * FROM UserFeedback WHERE rating='down' "
            "ORDER BY updatedAt DESC LIMIT 10"
        ).fetchall()
        total = counts["up"] + counts["down"]
        return {
            "total": total,
            "up": counts["up"],
            "down": counts["down"],
            "negativeRate": (counts["down"] / total) if total else None,
            "byReason": by_reason,
            "recentDown": [
                {
                    "messageId": row["messageId"],
                    "chatId": row["chatId"],
                    "runId": row["runId"],
                    "agentId": row["agentId"],
                    "reason": row["reason"],
                    "comment": row["comment"],
                    "updatedAt": row["updatedAt"],
                }
                for row in recent_rows
            ],
            "generatedAt": _now(),
        }


__all__ = ["FeedbackStore"]
