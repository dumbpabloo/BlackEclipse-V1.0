"""SQLite persistence for experiment trees, verified metrics and swarm sessions.

All tables are additive on the ONE `agent-memory.db` connection. No second
database and no second queue; experiments link to existing worktrees/runs/
artifacts by id.
"""

from __future__ import annotations

import json
from typing import Any, Optional

from ..persistence import now_iso

_SCHEMA = """
CREATE TABLE IF NOT EXISTS Experiment (
  id TEXT PRIMARY KEY,
  rootId TEXT NOT NULL,
  parentId TEXT,
  name TEXT NOT NULL,
  hypothesis TEXT,
  branch TEXT,
  commitSha TEXT,
  baseCommit TEXT,
  status TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  workspaceId TEXT,
  workspaceRootId TEXT,
  taskId TEXT,
  runCommand TEXT,
  description TEXT,
  tags TEXT,
  metadata TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiment_root ON Experiment(rootId);
CREATE INDEX IF NOT EXISTS idx_experiment_parent ON Experiment(parentId);

CREATE TABLE IF NOT EXISTS ExperimentRun (
  id TEXT PRIMARY KEY,
  experimentId TEXT NOT NULL,
  rootId TEXT NOT NULL,
  backend TEXT,
  status TEXT NOT NULL,
  command TEXT,
  cwd TEXT,
  commitSha TEXT,
  snapshotId TEXT,
  snapshotSha256 TEXT,
  workspaceId TEXT,
  jobId TEXT,
  taskId TEXT,
  parentRunId TEXT,
  logPath TEXT,
  stdout TEXT,
  stderr TEXT,
  exitCode INTEGER,
  error TEXT,
  timedOut INTEGER NOT NULL DEFAULT 0,
  cancelRequestedAt TEXT,
  cancelReason TEXT,
  cancelVerifiedAt TEXT,
  cost TEXT,
  metadata TEXT,
  startedAt TEXT,
  finishedAt TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiment_run_exp ON ExperimentRun(experimentId, createdAt);

CREATE TABLE IF NOT EXISTS ExperimentMetric (
  id TEXT PRIMARY KEY,
  experimentId TEXT NOT NULL,
  runId TEXT NOT NULL,
  rootId TEXT NOT NULL,
  name TEXT NOT NULL,
  value REAL NOT NULL,
  unit TEXT,
  step INTEGER,
  epoch INTEGER,
  status TEXT NOT NULL,
  locator TEXT,
  rawLine TEXT,
  sourceHash TEXT,
  parentMetricId TEXT,
  comparison TEXT,
  provenance TEXT,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiment_metric_exp ON ExperimentMetric(experimentId, name, createdAt);

CREATE TABLE IF NOT EXISTS ExperimentView (
  id TEXT PRIMARY KEY,
  experimentId TEXT NOT NULL,
  rootId TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  spec TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  UNIQUE(experimentId, name)
);

CREATE TABLE IF NOT EXISTS ExperimentEvent (
  id TEXT PRIMARY KEY,
  experimentId TEXT NOT NULL,
  rootId TEXT NOT NULL,
  eventType TEXT NOT NULL,
  data TEXT,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiment_event_exp ON ExperimentEvent(experimentId, createdAt);

CREATE TABLE IF NOT EXISTS SwarmSession (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  objective TEXT NOT NULL,
  rootRunId TEXT NOT NULL,
  status TEXT NOT NULL,
  roster TEXT,
  envelope TEXT,
  approvedBy TEXT,
  approvedAt TEXT,
  startedAt TEXT,
  endedAt TEXT,
  metadata TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS SwarmClaim (
  id TEXT PRIMARY KEY,
  sessionId TEXT NOT NULL,
  agentId TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  evidenceRefs TEXT,
  runId TEXT,
  reviewerAgentId TEXT,
  reviewNote TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_swarm_claim_session ON SwarmClaim(sessionId, createdAt);
"""


def _loads(value: Any, default: Any) -> Any:
    if value is None:
        return default
    if isinstance(value, (dict, list, bool, int, float)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


class ExperimentStore:
    """Additive tables on the ONE AgentMemoryStore connection."""

    def __init__(self, store: Any) -> None:
        self._store = store
        self._db = getattr(store, "_db", store)
        self._db.executescript(_SCHEMA)
        self._db.commit()

    def save_experiment(self, data: dict[str, Any]) -> dict[str, Any]:
        now = data.get("updatedAt") or now_iso()
        self._db.execute(
            """INSERT INTO Experiment
               (id, rootId, parentId, name, hypothesis, branch, commitSha, baseCommit, status,
                archived, workspaceId, workspaceRootId, taskId, runCommand, description, tags,
                metadata, createdAt, updatedAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 name=excluded.name, hypothesis=excluded.hypothesis, branch=excluded.branch,
                 commitSha=excluded.commitSha, baseCommit=excluded.baseCommit, status=excluded.status,
                 archived=excluded.archived, workspaceId=excluded.workspaceId,
                 workspaceRootId=excluded.workspaceRootId, taskId=excluded.taskId,
                 runCommand=excluded.runCommand, description=excluded.description,
                 tags=excluded.tags, metadata=excluded.metadata, updatedAt=excluded.updatedAt""",
            (
                data["id"], data.get("rootId") or data["id"], data.get("parentId"),
                data.get("name", ""), data.get("hypothesis", ""), data.get("branch", ""),
                data.get("commit"), data.get("baseCommit"), data.get("status", "PLANNED"),
                1 if data.get("archived") else 0, data.get("workspaceId"),
                data.get("workspaceRootId"), data.get("taskId"), _json(data.get("runCommand") or []),
                data.get("description", ""), _json(data.get("tags") or []),
                _json(data.get("metadata") or {}), data.get("createdAt") or now, now,
            ),
        )
        self._db.commit()
        return self.get_experiment(data["id"]) or dict(data)

    def _exp_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["commit"] = d.get("commitSha")
        d["archived"] = bool(d.get("archived"))
        d["runCommand"] = _loads(d.get("runCommand"), [])
        d["tags"] = _loads(d.get("tags"), [])
        d["metadata"] = _loads(d.get("metadata"), {})
        return d

    def get_experiment(self, exp_id: str) -> Optional[dict[str, Any]]:
        return self._exp_row(self._db.execute("SELECT * FROM Experiment WHERE id=?", (exp_id,)).fetchone())

    def list_experiments(self, root_id: Optional[str] = None, include_archived: bool = False) -> list[dict[str, Any]]:
        sql = "SELECT * FROM Experiment"
        where: list[str] = []
        args: list[Any] = []
        if root_id:
            where.append("rootId=?")
            args.append(root_id)
        if not include_archived:
            where.append("archived=0")
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY createdAt ASC"
        return [self._exp_row(r) for r in self._db.execute(sql, tuple(args)).fetchall() or []]

    def save_run(self, data: dict[str, Any]) -> dict[str, Any]:
        now = data.get("updatedAt") or now_iso()
        self._db.execute(
            """INSERT INTO ExperimentRun
               (id, experimentId, rootId, backend, status, command, cwd, commitSha, snapshotId,
                snapshotSha256, workspaceId, jobId, taskId, parentRunId, logPath, stdout, stderr,
                exitCode, error, timedOut, cancelRequestedAt, cancelReason, cancelVerifiedAt,
                cost, metadata, startedAt, finishedAt, createdAt, updatedAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 status=excluded.status, command=excluded.command, cwd=excluded.cwd,
                 commitSha=excluded.commitSha, snapshotId=excluded.snapshotId,
                 snapshotSha256=excluded.snapshotSha256, jobId=excluded.jobId,
                 taskId=excluded.taskId, logPath=excluded.logPath, stdout=excluded.stdout,
                 stderr=excluded.stderr, exitCode=excluded.exitCode, error=excluded.error,
                 timedOut=excluded.timedOut, cancelRequestedAt=excluded.cancelRequestedAt,
                 cancelReason=excluded.cancelReason, cancelVerifiedAt=excluded.cancelVerifiedAt,
                 cost=excluded.cost, metadata=excluded.metadata, startedAt=excluded.startedAt,
                 finishedAt=excluded.finishedAt, updatedAt=excluded.updatedAt""",
            (
                data["id"], data["experimentId"], data.get("rootId") or data["experimentId"],
                data.get("backend", "local"), data.get("status", "QUEUED"),
                _json(data.get("command") or []), data.get("cwd"), data.get("commit"),
                data.get("snapshotId"), data.get("snapshotSha256"), data.get("workspaceId"),
                data.get("jobId"), data.get("taskId"), data.get("parentRunId"),
                data.get("logPath"), data.get("stdout", ""), data.get("stderr", ""),
                data.get("exitCode"), data.get("error"), 1 if data.get("timedOut") else 0,
                data.get("cancelRequestedAt"), data.get("cancelReason"),
                data.get("cancelVerifiedAt"), _json(data.get("cost") or {}),
                _json(data.get("metadata") or {}), data.get("startedAt"), data.get("finishedAt"),
                data.get("createdAt") or now, now,
            ),
        )
        self._db.commit()
        return self.get_run(data["id"]) or dict(data)

    def _run_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["commit"] = d.get("commitSha")
        d["command"] = _loads(d.get("command"), [])
        d["cost"] = _loads(d.get("cost"), {})
        d["metadata"] = _loads(d.get("metadata"), {})
        d["timedOut"] = bool(d.get("timedOut"))
        return d

    def get_run(self, run_id: str) -> Optional[dict[str, Any]]:
        return self._run_row(self._db.execute("SELECT * FROM ExperimentRun WHERE id=?", (run_id,)).fetchone())

    def list_runs(self, experiment_id: Optional[str] = None, *, root_id: Optional[str] = None, limit: int = 100) -> list[dict[str, Any]]:
        where: list[str] = []
        args: list[Any] = []
        if experiment_id:
            where.append("experimentId=?")
            args.append(experiment_id)
        if root_id:
            where.append("rootId=?")
            args.append(root_id)
        sql = "SELECT * FROM ExperimentRun"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY createdAt DESC LIMIT ?"
        args.append(max(1, min(int(limit), 500)))
        return [self._run_row(r) for r in self._db.execute(sql, tuple(args)).fetchall() or []]

    def save_metric(self, data: dict[str, Any]) -> dict[str, Any]:
        self._db.execute(
            """INSERT INTO ExperimentMetric
               (id, experimentId, runId, rootId, name, value, unit, step, epoch, status,
                locator, rawLine, sourceHash, parentMetricId, comparison, provenance, createdAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 value=excluded.value, status=excluded.status, comparison=excluded.comparison""",
            (
                data["id"], data["experimentId"], data["runId"], data.get("rootId") or data["experimentId"],
                data.get("name", ""), float(data.get("value", 0.0)), data.get("unit"),
                data.get("step"), data.get("epoch"), data.get("status", "OK"),
                _json(data.get("locator") or {}), data.get("rawLine"), data.get("sourceHash"),
                data.get("parentMetricId"), _json(data.get("comparison") or {}),
                _json(data.get("provenance") or {}), data.get("createdAt") or now_iso(),
            ),
        )
        self._db.commit()
        return self.get_metric(data["id"]) or dict(data)

    def _metric_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["locator"] = _loads(d.get("locator"), {})
        d["comparison"] = _loads(d.get("comparison"), {})
        d["provenance"] = _loads(d.get("provenance"), {})
        return d

    def get_metric(self, metric_id: str) -> Optional[dict[str, Any]]:
        return self._metric_row(self._db.execute("SELECT * FROM ExperimentMetric WHERE id=?", (metric_id,)).fetchone())

    def list_metrics(self, experiment_id: str, *, name: Optional[str] = None, ok_only: bool = False, limit: int = 200) -> list[dict[str, Any]]:
        sql = "SELECT * FROM ExperimentMetric WHERE experimentId=?"
        args: list[Any] = [experiment_id]
        if name:
            sql += " AND name=?"
            args.append(name)
        if ok_only:
            sql += " AND status='OK'"
        sql += " ORDER BY createdAt DESC LIMIT ?"
        args.append(max(1, min(int(limit), 1000)))
        return [self._metric_row(r) for r in self._db.execute(sql, tuple(args)).fetchall() or []]

    def save_view(self, data: dict[str, Any]) -> dict[str, Any]:
        now = now_iso()
        existing = self._db.execute(
            "SELECT id, version, createdAt FROM ExperimentView WHERE experimentId=? AND name=?",
            (data["experimentId"], data["name"]),
        ).fetchone()
        vid = existing["id"] if existing else data["id"]
        version = (int(existing["version"]) + 1) if existing else 1
        created = existing["createdAt"] if existing else (data.get("createdAt") or now)
        self._db.execute(
            """INSERT INTO ExperimentView
               (id, experimentId, rootId, name, kind, spec, version, createdAt, updatedAt)
               VALUES (?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 kind=excluded.kind, spec=excluded.spec, version=excluded.version,
                 updatedAt=excluded.updatedAt""",
            (vid, data["experimentId"], data.get("rootId") or data["experimentId"], data["name"],
             data.get("kind", "table"), _json(data.get("spec") or {}), version, created, now),
        )
        self._db.commit()
        return self.get_view_by_name(data["experimentId"], data["name"]) or dict(data)

    def _view_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["spec"] = _loads(d.get("spec"), {})
        return d

    def get_view_by_name(self, experiment_id: str, name: str) -> Optional[dict[str, Any]]:
        row = self._db.execute(
            "SELECT * FROM ExperimentView WHERE experimentId=? AND name=?", (experiment_id, name)
        ).fetchone()
        return self._view_row(row)

    def get_view(self, view_id: str) -> Optional[dict[str, Any]]:
        return self._view_row(self._db.execute("SELECT * FROM ExperimentView WHERE id=?", (view_id,)).fetchone())

    def list_views(self, experiment_id: str) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ExperimentView WHERE experimentId=? ORDER BY name ASC", (experiment_id,)
        ).fetchall()
        return [self._view_row(r) for r in rows or []]

    def append_event(self, event: dict[str, Any]) -> dict[str, Any]:
        self._db.execute(
            "INSERT INTO ExperimentEvent (id, experimentId, rootId, eventType, data, createdAt) VALUES (?,?,?,?,?,?)",
            (event["id"], event["experimentId"], event.get("rootId") or event["experimentId"],
             event["eventType"], _json(event.get("data") or {}), event.get("createdAt") or now_iso()),
        )
        self._db.commit()
        return event

    def list_events(self, experiment_id: str, limit: int = 200) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ExperimentEvent WHERE experimentId=? ORDER BY createdAt ASC LIMIT ?",
            (experiment_id, max(1, min(int(limit), 1000))),
        ).fetchall()
        out = []
        for row in rows or []:
            d = dict(row)
            d["data"] = _loads(d.get("data"), {})
            out.append(d)
        return out

    # ── swarm sessions ─────────────────────────────────────────────────────

    def save_swarm(self, data: dict[str, Any]) -> dict[str, Any]:
        now = data.get("updatedAt") or now_iso()
        self._db.execute(
            """INSERT INTO SwarmSession
               (id, name, objective, rootRunId, status, roster, envelope, approvedBy,
                approvedAt, startedAt, endedAt, metadata, createdAt, updatedAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 name=excluded.name, objective=excluded.objective, status=excluded.status,
                 roster=excluded.roster, envelope=excluded.envelope,
                 approvedBy=excluded.approvedBy, approvedAt=excluded.approvedAt,
                 startedAt=excluded.startedAt, endedAt=excluded.endedAt,
                 metadata=excluded.metadata, updatedAt=excluded.updatedAt""",
            (data["id"], data["name"], data["objective"], data.get("rootRunId") or data["id"],
             data.get("status", "DRAFT"), _json(data.get("roster") or []),
             _json(data.get("envelope") or {}), data.get("approvedBy"), data.get("approvedAt"),
             data.get("startedAt"), data.get("endedAt"), _json(data.get("metadata") or {}),
             data.get("createdAt") or now, now),
        )
        self._db.commit()
        return self.get_swarm(data["id"]) or dict(data)

    def _swarm_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["roster"] = _loads(d.get("roster"), [])
        d["envelope"] = _loads(d.get("envelope"), {})
        d["metadata"] = _loads(d.get("metadata"), {})
        return d

    def get_swarm(self, session_id: str) -> Optional[dict[str, Any]]:
        return self._swarm_row(self._db.execute("SELECT * FROM SwarmSession WHERE id=?", (session_id,)).fetchone())

    def list_swarms(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM SwarmSession ORDER BY createdAt DESC LIMIT ?", (max(1, min(int(limit), 500)),)
        ).fetchall()
        return [self._swarm_row(r) for r in rows or []]

    def save_claim(self, data: dict[str, Any]) -> dict[str, Any]:
        now = now_iso()
        self._db.execute(
            """INSERT INTO SwarmClaim
               (id, sessionId, agentId, text, status, evidenceRefs, runId,
                reviewerAgentId, reviewNote, createdAt, updatedAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 text=excluded.text, status=excluded.status, evidenceRefs=excluded.evidenceRefs,
                 reviewerAgentId=excluded.reviewerAgentId, reviewNote=excluded.reviewNote,
                 updatedAt=excluded.updatedAt""",
            (data["id"], data["sessionId"], data.get("agentId", ""), data.get("text", ""),
             data.get("status", "PROPOSED"), _json(data.get("evidenceRefs") or []),
             data.get("runId"), data.get("reviewerAgentId"), data.get("reviewNote"),
             data.get("createdAt") or now, now),
        )
        self._db.commit()
        return self.get_claim(data["id"]) or dict(data)

    def _claim_row(self, row: Any) -> Optional[dict[str, Any]]:
        if row is None:
            return None
        d = dict(row)
        d["evidenceRefs"] = _loads(d.get("evidenceRefs"), [])
        return d

    def get_claim(self, claim_id: str) -> Optional[dict[str, Any]]:
        return self._claim_row(self._db.execute("SELECT * FROM SwarmClaim WHERE id=?", (claim_id,)).fetchone())

    def list_claims(self, session_id: str, limit: int = 200) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM SwarmClaim WHERE sessionId=? ORDER BY createdAt ASC LIMIT ?",
            (session_id, max(1, min(int(limit), 1000))),
        ).fetchall()
        return [self._claim_row(r) for r in rows or []]


__all__ = ["ExperimentStore"]
