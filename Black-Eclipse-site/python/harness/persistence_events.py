"""Run-event reads for the agent-memory store.

Extracted from `persistence.py` (which is size-ratcheted) so the replay query
lives next to the predicate it exists for: a reconnecting SSE consumer asks for
`seq > since`, and SQLite's `(runId, seq)` index answers it without loading and
JSON-parsing the whole trace.
"""

from __future__ import annotations

import json
from typing import Any


def list_run_events(db: Any, run_id: str, since: int = 0) -> list[dict[str, Any]]:
    """Events for one run, optionally only those after `since`."""
    sql = "SELECT * FROM HarnessEvent WHERE runId = ?"
    args: tuple[Any, ...] = (run_id,)
    if since > 0:
        sql += " AND seq > ?"
        args = (run_id, int(since))
    rows = db.execute(sql + " ORDER BY seq ASC", args).fetchall()
    return [
        {
            "id": r["id"],
            "runId": r["runId"],
            "type": r["type"],
            "seq": r["seq"],
            "at": r["at"],
            "data": json.loads(r["data"]) if r["data"] else {},
        }
        for r in rows
    ]


__all__ = ["list_run_events"]
