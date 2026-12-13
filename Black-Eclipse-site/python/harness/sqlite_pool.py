"""Thread-safe connection pooling for a single SQLite file.

`AgentMemoryStore` is shared across FastAPI worker threads and async tasks, so it
must not hand one `sqlite3.Connection` to several threads at once: concurrent
`execute`/`commit` on a shared connection can raise `SystemError: error return
without exception set` or interleave transactions, even with
`check_same_thread=False`.

`ThreadLocalConnections` gives each thread its **own** connection in autocommit
mode (`isolation_level=None`). SQLite WAL (set in the schema) lets many readers
run alongside one writer, and autocommit + `busy_timeout` make a second writer
wait for the write lock instead of failing on a deferred read-to-write upgrade
(the classic `database is locked`). Connections are tracked so `close()` can
release them at shutdown; per-connection pragmas (foreign keys, busy timeout) are
re-applied on every connection.
"""

from __future__ import annotations

from contextlib import contextmanager
import os
import sqlite3
import threading
import time
from typing import Iterator

BUSY_TIMEOUT_MS = max(1000, int(os.environ.get("HARNESS_SQLITE_BUSY_TIMEOUT_MS", "15000")))
WRITE_RETRY_ATTEMPTS = 5
WRITE_RETRY_BASE_S = 0.025


def _is_locked_error(exc: sqlite3.OperationalError) -> bool:
    msg = str(exc).lower()
    return "locked" in msg or "busy" in msg


class ThreadLocalConnections:
    """A pool of one SQLite connection per thread for a single database file."""

    def __init__(self, path: str) -> None:
        self.path = path
        self._local = threading.local()
        self._connections: set[sqlite3.Connection] = set()
        self._lock = threading.Lock()
        self._write_lock = threading.RLock()

    def _connect(self) -> sqlite3.Connection:
        # `isolation_level=None` = autocommit; `timeout` is the busy timeout for
        # the connect-time write lock.
        db = sqlite3.connect(
            self.path, timeout=BUSY_TIMEOUT_MS / 1000.0,
            check_same_thread=False, isolation_level=None,
        )
        db.row_factory = sqlite3.Row
        db.execute(f"PRAGMA busy_timeout = {BUSY_TIMEOUT_MS}")
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("PRAGMA temp_store = MEMORY")
        db.execute("PRAGMA cache_size = -16000")
        if self.path != ":memory:":
            try:
                db.execute("PRAGMA journal_mode = WAL")
                db.execute("PRAGMA synchronous = NORMAL")
            except sqlite3.OperationalError:
                pass
        with self._lock:
            self._connections.add(db)
        return db

    @property
    def db(self) -> sqlite3.Connection:
        db = getattr(self._local, "db", None)
        if db is None:
            db = self._connect()
            self._local.db = db
        return db

    @contextmanager
    def write_tx(self) -> Iterator[sqlite3.Connection]:
        """Serialize multi-statement writes in-process with BEGIN IMMEDIATE + retry."""
        with self._write_lock:
            conn = self.db
            for attempt in range(WRITE_RETRY_ATTEMPTS):
                try:
                    conn.execute("BEGIN IMMEDIATE")
                    break
                except sqlite3.OperationalError as exc:
                    if not _is_locked_error(exc) or attempt == WRITE_RETRY_ATTEMPTS - 1:
                        raise
                    time.sleep(WRITE_RETRY_BASE_S * (2 ** attempt))
            try:
                yield conn
                conn.execute("COMMIT")
            except BaseException:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise

    def wal_checkpoint(self, mode: str = "PASSIVE") -> tuple[int, int, int]:
        """Run a WAL checkpoint (PASSIVE|FULL|RESTART|TRUNCATE)."""
        if mode not in ("PASSIVE", "FULL", "RESTART", "TRUNCATE"):
            raise ValueError(f"invalid WAL checkpoint mode: {mode}")
        row = self.db.execute(f"PRAGMA wal_checkpoint({mode})").fetchone()
        return (int(row[0]), int(row[1]), int(row[2])) if row else (0, 0, 0)

    def close(self) -> None:
        """Close every tracked connection (idempotent; safe at shutdown)."""
        with self._lock:
            connections = list(self._connections)
            self._connections.clear()
        for db in connections:
            try:
                db.close()
            except Exception:  # noqa: BLE001 - best-effort cleanup
                pass
        self._local = threading.local()


__all__ = ["ThreadLocalConnections", "BUSY_TIMEOUT_MS"]
