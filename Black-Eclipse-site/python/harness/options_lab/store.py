"""SQLite persistence for saved Options Lab multi-leg strategies."""

from __future__ import annotations

import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

from .analytics import OptionsLabError, validate_legs


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _default_path() -> str:
    override = os.environ.get("OPTIONS_LAB_DB_PATH")
    if override:
        return os.path.abspath(override)
    try:
        from ..persistence import default_db_path

        return default_db_path()
    except Exception:  # noqa: BLE001
        return str(Path.home() / ".black-eclipse" / "agent-memory.db")


_SCHEMA = """
CREATE TABLE IF NOT EXISTS OptionLabStrategy (
  strategyId     TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  underlying     TEXT NOT NULL DEFAULT '',
  legs           TEXT NOT NULL,
  assumptions    TEXT NOT NULL DEFAULT '{}',
  createdAt      TEXT NOT NULL,
  updatedAt      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_option_lab_updated ON OptionLabStrategy(updatedAt);
"""


def _row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "strategyId": row["strategyId"],
        "name": row["name"],
        "description": row["description"],
        "underlying": row["underlying"],
        "legs": json.loads(row["legs"]),
        "assumptions": json.loads(row["assumptions"] or "{}"),
        "createdAt": row["createdAt"],
        "updatedAt": row["updatedAt"],
    }


class OptionsLabStore:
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
        db.execute("PRAGMA foreign_keys = ON")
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

    def list_strategies(self) -> list[dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute(
                "SELECT * FROM OptionLabStrategy ORDER BY updatedAt DESC"
            ).fetchall()
        return [_row(r) for r in rows]

    def get_strategy(self, strategy_id: str) -> dict[str, Any]:
        with self._connect() as db:
            row = db.execute(
                "SELECT * FROM OptionLabStrategy WHERE strategyId=?", (strategy_id,)
            ).fetchone()
        if row is None:
            raise OptionsLabError("STRATEGY_NOT_FOUND",
                                  f"no saved options strategy {strategy_id!r}", 404)
        return _row(row)

    def save_strategy(self, *, name: str, legs: Any, underlying: str = "",
                      description: str = "", assumptions: Optional[dict[str, Any]] = None,
                      strategy_id: Optional[str] = None) -> dict[str, Any]:
        label = str(name or "").strip()
        if not label:
            raise OptionsLabError("INVALID_STRATEGY", "name is required")
        clean = validate_legs(legs)
        now = _now()
        with self._tx() as db:
            if strategy_id:
                existing = db.execute(
                    "SELECT * FROM OptionLabStrategy WHERE strategyId=?", (strategy_id,)
                ).fetchone()
                if existing is None:
                    raise OptionsLabError("STRATEGY_NOT_FOUND",
                                          f"no saved options strategy {strategy_id!r}", 404)
                db.execute(
                    "UPDATE OptionLabStrategy SET name=?, description=?, underlying=?,"
                    " legs=?, assumptions=?, updatedAt=? WHERE strategyId=?",
                    (label, str(description or ""), str(underlying or "").upper(),
                     json.dumps(clean, sort_keys=True),
                     json.dumps(assumptions or {}, sort_keys=True), now, strategy_id),
                )
                sid = strategy_id
            else:
                sid = f"opt_{uuid.uuid4().hex[:16]}"
                db.execute(
                    "INSERT INTO OptionLabStrategy (strategyId,name,description,underlying,"
                    "legs,assumptions,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?)",
                    (sid, label, str(description or ""), str(underlying or "").upper(),
                     json.dumps(clean, sort_keys=True),
                     json.dumps(assumptions or {}, sort_keys=True), now, now),
                )
        return self.get_strategy(sid)

    def delete_strategy(self, strategy_id: str) -> bool:
        with self._tx() as db:
            cur = db.execute(
                "DELETE FROM OptionLabStrategy WHERE strategyId=?", (strategy_id,)
            )
            return int(cur.rowcount or 0) > 0


__all__ = ["OptionsLabStore"]
