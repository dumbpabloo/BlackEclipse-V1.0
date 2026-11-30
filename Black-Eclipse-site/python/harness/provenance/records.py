"""Per-execution source records - the audit trail behind an answer.

The gated research flow has citations; ordinary tool-driven research had only a
bounded `SourceCollector` on the answer blob. This module adds the missing
per-execution record: every tool call that actually ran is one row with the tool,
provider, redacted arguments, a result fingerprint, size, status and the run /
thread it belongs to. It stores NO result content.

Why a separate table rather than the event log: the event log is the transport
and the trace, not a queryable source index. This table is deliberately small,
indexed for per-turn and per-thread pagination, and pruned per thread.

Redaction is the ONE observability redactor (key-name and value-pattern). A result
fingerprint is a bounded sha256 over the text plus at most 2MB of JSON data, so a
large result does not make the record expensive.
"""

from __future__ import annotations

import hashlib
import json
import os
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from ..observability.redaction import redact

MAX_LIST_LIMIT = 200
DEFAULT_LIST_LIMIT = 50
MAX_RECORDS_PER_THREAD = 5_000
MAX_PARAMS_CHARS = 4_000
MAX_IDENTIFIER_CHARS = 500
_FINGERPRINT_DATA_CHARS = 2_000_000

_DDL = """
CREATE TABLE IF NOT EXISTS SourceRecord (
  id            TEXT PRIMARY KEY,
  threadId      TEXT,
  runId         TEXT NOT NULL,
  callId        TEXT,
  agentId       TEXT,
  tool          TEXT NOT NULL,
  provider      TEXT,
  sourceType    TEXT NOT NULL,
  identifier    TEXT,
  paramsJson    TEXT NOT NULL DEFAULT '{}',
  resultSha256  TEXT NOT NULL,
  bytes         INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL,
  errorCode     TEXT,
  createdAt     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_source_record_thread
  ON SourceRecord(threadId, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_source_record_run
  ON SourceRecord(runId, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_source_record_type
  ON SourceRecord(threadId, sourceType, createdAt DESC);
"""

_TYPE_BY_PREFIX = (
    ("market_", "market"),
    ("fundamentals_", "fundamentals"),
    ("macro_", "macro"),
    ("research_", "web"),
    ("web_", "web"),
    ("sec_", "filing"),
    ("mcp_", "mcp"),
    ("project_workspace_", "workspace"),
    ("document_", "document"),
    ("file_", "file"),
    ("read_", "file"),
    ("tool_code", "code"),
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _source_type(tool: str) -> str:
    for prefix, value in _TYPE_BY_PREFIX:
        if tool.startswith(prefix):
            return value
    return "tool"


def _provider(tool: str, args: dict[str, Any], data: Any) -> str:
    if isinstance(data, dict):
        for key in ("provider", "source", "sourceId", "source_id"):
            value = data.get(key)
            if isinstance(value, str) and value:
                return value[:120]
    for key in ("provider", "source"):
        value = args.get(key)
        if isinstance(value, str) and value:
            return value[:120]
    return _source_type(tool)


def _identifier(tool: str, args: dict[str, Any], data: Any) -> str:
    for key in ("symbol", "url", "query", "path", "file", "name", "identifier", "series"):
        value = args.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:MAX_IDENTIFIER_CHARS]
    if isinstance(data, dict):
        for key in ("symbol", "url", "identifier", "provider"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()[:MAX_IDENTIFIER_CHARS]
    return tool[:MAX_IDENTIFIER_CHARS]


def _bounded_params(args: dict[str, Any]) -> str:
    try:
        clean = redact(dict(args or {}))
        text = json.dumps(clean, default=str, ensure_ascii=False, sort_keys=True)
    except Exception:  # noqa: BLE001 - provenance is best-effort
        return "{}"
    if len(text) > MAX_PARAMS_CHARS:
        return text[:MAX_PARAMS_CHARS]
    return text


def _fingerprint(text: str, data: Any) -> tuple[str, int]:
    try:
        rendered = json.dumps(data, default=str, ensure_ascii=False)
    except Exception:  # noqa: BLE001
        rendered = str(data)
    payload = f"{text}\x00{rendered[:_FINGERPRINT_DATA_CHARS]}".encode("utf-8", errors="replace")
    return hashlib.sha256(payload).hexdigest(), len(payload)


class SourceRecordStore:
    """The source-record table on the ONE `agent-memory.db` connection."""

    def __init__(self, store: Any) -> None:
        self._store = store
        self._db = store._db
        self._db.executescript(_DDL)
        self._db.commit()

    def record(
        self,
        *,
        run_id: str,
        thread_id: Optional[str],
        call_id: Optional[str],
        agent_id: Optional[str],
        tool: str,
        args: dict[str, Any],
        text: str,
        data: Any,
        ok: bool,
        error_code: Optional[str] = None,
    ) -> dict[str, Any]:
        digest, size = _fingerprint(str(text or ""), data)
        record = {
            "id": f"src_{uuid.uuid4().hex[:12]}",
            "threadId": thread_id or None,
            "runId": str(run_id),
            "callId": call_id or None,
            "agentId": agent_id or None,
            "tool": str(tool),
            "provider": _provider(str(tool), args or {}, data),
            "sourceType": _source_type(str(tool)),
            "identifier": _identifier(str(tool), args or {}, data),
            "paramsJson": _bounded_params(args or {}),
            "resultSha256": digest,
            "bytes": size,
            "status": "ok" if ok else "error",
            "errorCode": error_code,
            "createdAt": _now(),
        }
        self._db.execute(
            "INSERT INTO SourceRecord "
            "(id,threadId,runId,callId,agentId,tool,provider,sourceType,identifier,"
            "paramsJson,resultSha256,bytes,status,errorCode,createdAt) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (record["id"], record["threadId"], record["runId"], record["callId"],
             record["agentId"], record["tool"], record["provider"],
             record["sourceType"], record["identifier"], record["paramsJson"],
             record["resultSha256"], record["bytes"], record["status"],
             record["errorCode"], record["createdAt"]),
        )
        self._db.commit()
        self._prune(record["threadId"])
        try:
            record["params"] = json.loads(record["paramsJson"] or "{}")
        except Exception:  # noqa: BLE001
            record["params"] = {}
        return record

    def _prune(self, thread_id: Optional[str]) -> None:
        if not thread_id:
            return
        try:
            row = self._db.execute(
                "SELECT COUNT(*) AS n FROM SourceRecord WHERE threadId=?",
                (thread_id,),
            ).fetchone()
            if row is None or int(row["n"]) <= MAX_RECORDS_PER_THREAD:
                return
            self._db.execute(
                "DELETE FROM SourceRecord WHERE threadId=? AND id IN ("
                "SELECT id FROM SourceRecord WHERE threadId=? "
                "ORDER BY createdAt ASC LIMIT ?)",
                (thread_id, thread_id, int(row["n"]) - MAX_RECORDS_PER_THREAD),
            )
            self._db.commit()
        except Exception:  # noqa: BLE001 - pruning must never break a run
            return

    def list(
        self,
        *,
        thread_id: Optional[str] = None,
        run_id: Optional[str] = None,
        source_type: Optional[str] = None,
        limit: int = DEFAULT_LIST_LIMIT,
        offset: int = 0,
    ) -> dict[str, Any]:
        if not thread_id and not run_id:
            return {"records": [], "total": 0, "limit": limit, "offset": offset, "hasMore": False}
        limit = max(1, min(int(limit or DEFAULT_LIST_LIMIT), MAX_LIST_LIMIT))
        offset = max(0, int(offset or 0))
        clauses: list[str] = []
        params: list[Any] = []
        if run_id:
            clauses.append("runId=?")
            params.append(str(run_id))
        elif thread_id:
            clauses.append("threadId=?")
            params.append(str(thread_id))
        if source_type:
            clauses.append("sourceType=?")
            params.append(str(source_type))
        where = " AND ".join(clauses)
        total_row = self._db.execute(
            f"SELECT COUNT(*) AS n FROM SourceRecord WHERE {where}", tuple(params),
        ).fetchone()
        total = int(total_row["n"]) if total_row else 0
        rows = self._db.execute(
            f"SELECT * FROM SourceRecord WHERE {where} "
            "ORDER BY createdAt DESC, rowid DESC LIMIT ? OFFSET ?",
            (*params, limit, offset),
        ).fetchall()
        records = []
        for row in rows:
            item = dict(row)
            try:
                item["params"] = json.loads(item.pop("paramsJson") or "{}")
            except Exception:  # noqa: BLE001
                item["params"] = {}
            records.append(item)
        return {
            "records": records,
            "total": total,
            "limit": limit,
            "offset": offset,
            "hasMore": offset + len(records) < total,
        }

    def count(self, *, thread_id: Optional[str] = None, run_id: Optional[str] = None) -> int:
        if not thread_id and not run_id:
            return 0
        if run_id:
            row = self._db.execute(
                "SELECT COUNT(*) AS n FROM SourceRecord WHERE runId=?", (str(run_id),),
            ).fetchone()
        else:
            row = self._db.execute(
                "SELECT COUNT(*) AS n FROM SourceRecord WHERE threadId=?", (str(thread_id),),
            ).fetchone()
        return int(row["n"]) if row else 0


def record_tool_execution(
    ctx: Any,
    *,
    tool: str,
    args: dict[str, Any],
    text: str,
    data: Any,
    ok: bool,
    error_code: Optional[str] = None,
    call_id: Optional[str] = None,
) -> None:
    """Best-effort record for one executed tool call. Never raises."""
    try:
        if str(os.environ.get("HARNESS_SOURCE_RECORDS", "")).strip().lower() in ("0", "false", "no", "off"):
            return
        run_id = str(getattr(ctx, "run_id", "") or "").strip()
        if not run_id:
            return
        store = getattr(ctx, "source_record_store", None)
        if store is None:
            memory = getattr(ctx, "memory_store", None)
            if memory is None:
                return
            store = SourceRecordStore(memory)
            try:
                ctx.source_record_store = store  # type: ignore[attr-defined]
            except Exception:  # noqa: BLE001
                pass
        agent = getattr(ctx, "agent", None)
        agent_id = str(getattr(agent, "id", "") or getattr(ctx, "agent_id", "") or "") or None
        thread_id = (
            str(getattr(ctx, "session_id", "") or getattr(ctx, "conversation_id", "") or "")
            or None
        )
        store.record(
            run_id=run_id,
            thread_id=thread_id,
            call_id=call_id,
            agent_id=agent_id,
            tool=tool,
            args=args,
            text=text,
            data=data,
            ok=ok,
            error_code=error_code,
        )
    except Exception:  # noqa: BLE001 - provenance must never break a run
        return


__all__ = [
    "DEFAULT_LIST_LIMIT",
    "MAX_LIST_LIMIT",
    "SourceRecordStore",
    "record_tool_execution",
]
