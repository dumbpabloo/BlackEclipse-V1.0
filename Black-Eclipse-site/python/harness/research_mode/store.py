"""Additive SQLite persistence for Research Mode on the ONE agent-memory.db."""

from __future__ import annotations

import json
from typing import Any, Optional

from ..persistence import now_iso

_SCHEMA = """
CREATE TABLE IF NOT EXISTS ResearchSession (
  id TEXT PRIMARY KEY,
  sessionId TEXT NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'idle',
  startedBy TEXT,
  approvalId TEXT,
  workspaceId TEXT,
  reviewerModel TEXT,
  modelSettings TEXT,
  budget TEXT,
  usage TEXT,
  planId TEXT,
  workTurns INTEGER NOT NULL DEFAULT 0,
  reviewTurns INTEGER NOT NULL DEFAULT 0,
  quietWakes INTEGER NOT NULL DEFAULT 0,
  lastWakeAt TEXT,
  nextWakeAt TEXT,
  lastReviewId TEXT,
  lastWorkRunId TEXT,
  lastWorkTaskId TEXT,
  stopReason TEXT,
  stoppedAt TEXT,
  reportArtifactId TEXT,
  experimentBaseline TEXT,
  experimentRunBaseline INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  startedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_session_chat ON ResearchSession(sessionId, createdAt);

CREATE TABLE IF NOT EXISTS ResearchTurn (
  id TEXT PRIMARY KEY,
  researchId TEXT NOT NULL,
  sessionId TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL,
  trigger TEXT NOT NULL,
  taskId TEXT,
  runId TEXT,
  status TEXT NOT NULL,
  summary TEXT,
  error TEXT,
  createdAt TEXT NOT NULL,
  startedAt TEXT,
  finishedAt TEXT
);
CREATE INDEX IF NOT EXISTS idx_research_turn_research ON ResearchTurn(researchId, ordinal);
CREATE INDEX IF NOT EXISTS idx_research_turn_task ON ResearchTurn(taskId);

CREATE TABLE IF NOT EXISTS ResearchReview (
  id TEXT PRIMARY KEY,
  researchId TEXT NOT NULL,
  turnId TEXT NOT NULL,
  reviewerRunId TEXT,
  verdict TEXT NOT NULL,
  recommendedMove TEXT NOT NULL,
  summary TEXT,
  nextIdea TEXT,
  evidenceRefs TEXT,
  validation TEXT NOT NULL DEFAULT 'ok',
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_review_research ON ResearchReview(researchId, createdAt);

CREATE TABLE IF NOT EXISTS ResearchGrant (
  id TEXT PRIMARY KEY,
  researchId TEXT NOT NULL,
  sessionId TEXT NOT NULL,
  workspaceId TEXT,
  tools TEXT,
  limits TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  approvalId TEXT,
  uses INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL,
  expiresAt TEXT,
  lastUsedAt TEXT,
  revokedAt TEXT,
  revokedBy TEXT
);
CREATE INDEX IF NOT EXISTS idx_research_grant_research ON ResearchGrant(researchId, status);
CREATE INDEX IF NOT EXISTS idx_research_grant_session ON ResearchGrant(sessionId, status);
"""


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _loads(raw: Any, default: Any) -> Any:
    if raw is None or raw == "":
        return default
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return default


class ResearchStore:
    def __init__(self, store: Any) -> None:
        self._store = store
        self._db = getattr(store, "_db", None)
        if self._db is None:
            raise RuntimeError("ResearchStore requires AgentMemoryStore with _db")
        self._db.executescript(_SCHEMA)
        self._migrate()
        self._db.commit()

    def _migrate(self) -> None:
        """Additive, rollback-safe columns for sessions created before a field."""
        try:
            cols = {row[1] for row in self._db.execute("PRAGMA table_info(ResearchSession)").fetchall()}
            if "experimentRunBaseline" not in cols:
                self._db.execute(
                    "ALTER TABLE ResearchSession ADD COLUMN experimentRunBaseline INTEGER NOT NULL DEFAULT 0"
                )
        except Exception:  # noqa: BLE001 - old DBs are upgraded best-effort
            pass

    # -- sessions -------------------------------------------------------------
    def save_session(self, data: dict[str, Any]) -> dict[str, Any]:
        now = data.get("updatedAt") or now_iso()
        self._db.execute(
            """INSERT INTO ResearchSession
               (id, sessionId, goal, status, phase, startedBy, approvalId, workspaceId,
                reviewerModel, modelSettings, budget, usage, planId, workTurns,
                reviewTurns, quietWakes, lastWakeAt, nextWakeAt, lastReviewId,
                lastWorkRunId, lastWorkTaskId, stopReason, stoppedAt, reportArtifactId,
                experimentBaseline, experimentRunBaseline, createdAt, updatedAt, startedAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 goal=excluded.goal, status=excluded.status, phase=excluded.phase,
                 approvalId=excluded.approvalId, workspaceId=excluded.workspaceId,
                 reviewerModel=excluded.reviewerModel, modelSettings=excluded.modelSettings,
                 budget=excluded.budget, usage=excluded.usage, planId=excluded.planId,
                 workTurns=excluded.workTurns, reviewTurns=excluded.reviewTurns,
                 quietWakes=excluded.quietWakes, lastWakeAt=excluded.lastWakeAt,
                 nextWakeAt=excluded.nextWakeAt, lastReviewId=excluded.lastReviewId,
                 lastWorkRunId=excluded.lastWorkRunId, lastWorkTaskId=excluded.lastWorkTaskId,
                 stopReason=excluded.stopReason, stoppedAt=excluded.stoppedAt,
                 reportArtifactId=excluded.reportArtifactId,
                 experimentBaseline=excluded.experimentBaseline,
                 experimentRunBaseline=excluded.experimentRunBaseline,
                 updatedAt=excluded.updatedAt""",
            (
                data["id"], data["sessionId"], data["goal"], data.get("status", "active"),
                data.get("phase", "idle"), data.get("startedBy"), data.get("approvalId"),
                data.get("workspaceId"), data.get("reviewerModel"),
                _json(data.get("modelSettings") or {}), _json(data.get("budget") or {}),
                _json(data.get("usage") or {}), data.get("planId"),
                int(data.get("workTurns") or 0), int(data.get("reviewTurns") or 0),
                int(data.get("quietWakes") or 0), data.get("lastWakeAt"),
                data.get("nextWakeAt"), data.get("lastReviewId"),
                data.get("lastWorkRunId"), data.get("lastWorkTaskId"),
                data.get("stopReason"), data.get("stoppedAt"), data.get("reportArtifactId"),
                _json(data.get("experimentBaseline") or {}),
                int(data.get("experimentRunBaseline") or 0),
                data.get("createdAt") or now,
                now, data.get("startedAt") or now,
            ),
        )
        self._db.commit()
        return self.get_session(data["id"]) or dict(data)

    def _session_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        for key, default in (
            ("modelSettings", {}), ("budget", {}), ("usage", {}),
            ("experimentBaseline", {}),
        ):
            d[key] = _loads(d.get(key), default)
        return d

    def get_session(self, research_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ResearchSession WHERE id=?", (research_id,)
        ).fetchone()
        return self._session_row(row)

    def active_session_for_chat(self, session_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            """SELECT * FROM ResearchSession
               WHERE sessionId=? AND status IN ('active','paused')
               ORDER BY createdAt DESC LIMIT 1""",
            (session_id,),
        ).fetchone()
        return self._session_row(row)

    def latest_session_for_chat(self, session_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ResearchSession WHERE sessionId=? ORDER BY createdAt DESC LIMIT 1",
            (session_id,),
        ).fetchone()
        return self._session_row(row)

    def list_sessions(
        self, *, session_id: Optional[str] = None, status: Optional[str] = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        where: list[str] = []
        args: list[Any] = []
        if session_id:
            where.append("sessionId=?")
            args.append(session_id)
        if status:
            where.append("status=?")
            args.append(status)
        sql = "SELECT * FROM ResearchSession"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY createdAt DESC LIMIT ?"
        args.append(max(1, min(int(limit), 500)))
        return [
            self._session_row(r)
            for r in (self._db.execute(sql, tuple(args)).fetchall() or [])
        ]

    def list_drivable_sessions(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self._db.execute(
            """SELECT * FROM ResearchSession
               WHERE status='active' ORDER BY createdAt ASC LIMIT ?""",
            (max(1, min(int(limit), 500)),),
        ).fetchall()
        return [self._session_row(r) for r in rows or []]

    # -- turns ---------------------------------------------------------------
    def next_turn_ordinal(self, research_id: str) -> int:
        row = self._db.execute(
            "SELECT COALESCE(MAX(ordinal), 0) FROM ResearchTurn WHERE researchId=?",
            (research_id,),
        ).fetchone()
        return int(row[0] if row else 0) + 1

    def save_turn(self, data: dict[str, Any]) -> dict[str, Any]:
        now = data.get("createdAt") or now_iso()
        self._db.execute(
            """INSERT INTO ResearchTurn
               (id, researchId, sessionId, ordinal, kind, trigger, taskId, runId,
                status, summary, error, createdAt, startedAt, finishedAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 taskId=excluded.taskId, runId=excluded.runId, status=excluded.status,
                 summary=excluded.summary, error=excluded.error,
                 startedAt=excluded.startedAt, finishedAt=excluded.finishedAt""",
            (
                data["id"], data["researchId"], data["sessionId"], int(data["ordinal"]),
                data["kind"], data.get("trigger", "start"), data.get("taskId"),
                data.get("runId"), data.get("status", "queued"),
                _json(data.get("summary") or {}), data.get("error"),
                now, data.get("startedAt"), data.get("finishedAt"),
            ),
        )
        self._db.commit()
        return self.get_turn(data["id"]) or dict(data)

    def _turn_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["summary"] = _loads(d.get("summary"), {})
        return d

    def get_turn(self, turn_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute("SELECT * FROM ResearchTurn WHERE id=?", (turn_id,)).fetchone()
        return self._turn_row(row)

    def find_turn_by_task(self, task_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ResearchTurn WHERE taskId=? ORDER BY ordinal DESC LIMIT 1",
            (task_id,),
        ).fetchone()
        return self._turn_row(row)

    def find_turn_by_run(self, run_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ResearchTurn WHERE runId=? ORDER BY ordinal DESC LIMIT 1",
            (run_id,),
        ).fetchone()
        return self._turn_row(row)

    def active_turn(self, research_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            """SELECT * FROM ResearchTurn WHERE researchId=?
               AND status IN ('queued','running') ORDER BY ordinal DESC LIMIT 1""",
            (research_id,),
        ).fetchone()
        return self._turn_row(row)

    def list_turns(self, research_id: str, limit: int = 200) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ResearchTurn WHERE researchId=? ORDER BY ordinal ASC LIMIT ?",
            (research_id, max(1, min(int(limit), 1000))),
        ).fetchall()
        return [self._turn_row(r) for r in rows or []]

    # -- reviews -------------------------------------------------------------
    def save_review(self, data: dict[str, Any]) -> dict[str, Any]:
        now = data.get("createdAt") or now_iso()
        self._db.execute(
            """INSERT INTO ResearchReview
               (id, researchId, turnId, reviewerRunId, verdict, recommendedMove,
                summary, nextIdea, evidenceRefs, validation, createdAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 verdict=excluded.verdict, recommendedMove=excluded.recommendedMove,
                 summary=excluded.summary, nextIdea=excluded.nextIdea,
                 evidenceRefs=excluded.evidenceRefs, validation=excluded.validation""",
            (
                data["id"], data["researchId"], data["turnId"], data.get("reviewerRunId"),
                data["verdict"], data["recommendedMove"], data.get("summary"),
                data.get("nextIdea"), _json(data.get("evidenceRefs") or []),
                data.get("validation", "ok"), now,
            ),
        )
        self._db.commit()
        return self.get_review(data["id"]) or dict(data)

    def _review_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["evidenceRefs"] = _loads(d.get("evidenceRefs"), [])
        return d

    def get_review(self, review_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ResearchReview WHERE id=?", (review_id,)
        ).fetchone()
        return self._review_row(row)

    def list_reviews(self, research_id: str, limit: int = 100) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ResearchReview WHERE researchId=? ORDER BY createdAt ASC LIMIT ?",
            (research_id, max(1, min(int(limit), 500))),
        ).fetchall()
        return [self._review_row(r) for r in rows or []]

    # -- grants --------------------------------------------------------------
    def save_grant(self, data: dict[str, Any]) -> dict[str, Any]:
        now = data.get("createdAt") or now_iso()
        self._db.execute(
            """INSERT INTO ResearchGrant
               (id, researchId, sessionId, workspaceId, tools, limits, status,
                approvalId, uses, createdAt, expiresAt, lastUsedAt, revokedAt, revokedBy)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 tools=excluded.tools, limits=excluded.limits, status=excluded.status,
                 approvalId=excluded.approvalId, uses=excluded.uses,
                 expiresAt=excluded.expiresAt, lastUsedAt=excluded.lastUsedAt,
                 revokedAt=excluded.revokedAt, revokedBy=excluded.revokedBy""",
            (
                data["id"], data["researchId"], data["sessionId"], data.get("workspaceId"),
                _json(data.get("tools") or []), _json(data.get("limits") or {}),
                data.get("status", "active"), data.get("approvalId"),
                int(data.get("uses") or 0), now, data.get("expiresAt"),
                data.get("lastUsedAt"), data.get("revokedAt"), data.get("revokedBy"),
            ),
        )
        self._db.commit()
        return self.get_grant(data["id"]) or dict(data)

    def _grant_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["tools"] = _loads(d.get("tools"), [])
        d["limits"] = _loads(d.get("limits"), {})
        return d

    def get_grant(self, grant_id: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ResearchGrant WHERE id=?", (grant_id,)
        ).fetchone()
        return self._grant_row(row)

    def find_active_grant(
        self, session_id: str, *, tool: str, workspace_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            """SELECT * FROM ResearchGrant
               WHERE sessionId=? AND status='active'
               ORDER BY createdAt DESC LIMIT 1""",
            (session_id,),
        ).fetchone()
        grant = self._grant_row(row)
        if grant is None:
            return None
        if tool not in (grant.get("tools") or []):
            return None
        if workspace_id and grant.get("workspaceId") and workspace_id != grant.get("workspaceId"):
            return None
        return grant

    def record_grant_use(self, grant_id: str) -> None:
        self._db.execute(
            "UPDATE ResearchGrant SET uses=uses+1, lastUsedAt=? WHERE id=?",
            (now_iso(), grant_id),
        )
        self._db.commit()

    def count_research_runs(self, research_id: str) -> int:
        """Experiment runs explicitly tagged with this research session."""
        try:
            rows = self._db.execute("SELECT metadata FROM ExperimentRun").fetchall() or []
        except Exception:  # noqa: BLE001 - experiments layer may be absent
            return 0
        count = 0
        for row in rows:
            meta = _loads(row[0], {})
            if isinstance(meta, dict) and str(meta.get("researchId") or "") == research_id:
                count += 1
        return count

    def list_active_grants(self, limit: int = 50) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ResearchGrant WHERE status='active' ORDER BY createdAt DESC, rowid DESC LIMIT ?",
            (max(1, min(int(limit), 200)),),
        ).fetchall() or []
        return [g for row in rows if (g := self._grant_row(row)) is not None]

    def revoke_grant_by_id(self, grant_id: str, *, by: str = "operator", reason: str = "") -> int:
        _ = reason
        cursor = self._db.execute(
            "UPDATE ResearchGrant SET status='revoked', revokedAt=?, revokedBy=? WHERE id=? AND status='active'",
            (now_iso(), by, grant_id),
        )
        self._db.commit()
        return int(cursor.rowcount or 0)

    def revoke_grants(self, research_id: str, *, by: str = "operator", reason: str = "") -> int:
        _ = reason
        cursor = self._db.execute(
            """UPDATE ResearchGrant SET status='revoked', revokedAt=?, revokedBy=?
               WHERE researchId=? AND status='active'""",
            (now_iso(), by, research_id),
        )
        self._db.commit()
        return int(cursor.rowcount or 0)


__all__ = ["ResearchStore"]
