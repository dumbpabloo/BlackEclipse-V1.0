"""Thread-safe connection pooling for a single SQLite file.

`AgentMemoryStore` is shared across FastAPI worker threads and async tasks, so it
must not hand one `sqlite3.Connection` to several threads at once: concurrent
`execute`/`commit` on a shared connection can raise `SystemError: error return
without exception set` or interleave transactions, even with
`check_same_thread=False`.

`ThreadLocalConnections` gives each live thread its **own** connection in
autocommit mode (`isolation_level=None`). SQLite WAL (set in the schema) lets
many readers run alongside one writer, and autocommit + `busy_timeout` make a
second writer wait for the write lock instead of failing on a deferred
read-to-write upgrade (the classic `database is locked`).

Memory contract: a connection's page cache is retained for the lifetime of the
connection, and a long-lived harness spawns many short-lived worker threads
(graph runs, `asyncio.to_thread`, watchers, scans). Many stores cache the raw
connection returned by `AgenticService.store._db`, so a dead thread's connection
is NOT closed behind their back; the per-connection cache is bounded instead
(default 2 MB, `HARNESS_SQLITE_CACHE_KB`) and `temp_store = FILE` keeps large
temp sorts/CTEs off the process heap. `close()` increments a generation so any
thread that touches the pool after a lifespan restart reconnects cleanly. The
live connection registry is closed in bulk at shutdown.
"""

from __future__ import annotations

from contextlib import contextmanager
import os
import sqlite3
import threading
import time
from typing import Iterator

BUSY_TIMEOUT_MS = max(1000, int(os.environ.get("HARNESS_SQLITE_BUSY_TIMEOUT_MS", "15000")))
# Negative = KiB of page cache per connection (SQLite PRAGMA cache_size form).
CACHE_KB = max(512, int(os.environ.get("HARNESS_SQLITE_CACHE_KB", "2000")))
WRITE_RETRY_ATTEMPTS = 5
WRITE_RETRY_BASE_S = 0.025


def _is_locked_error(exc: sqlite3.OperationalError) -> bool:
    msg = str(exc).lower()
    return "locked" in msg or "busy" in msg


class _PoolConnection:
    """Stable sqlite3.Connection-shaped proxy over a ThreadLocalConnections pool.

    Stores cache `store._db`; keeping the proxy stable across pool.close()
    generations means those references transparently reconnect instead of
    holding a closed raw connection after a lifespan restart.
    """

    __slots__ = ("_pool",)

    def __init__(self, pool: "ThreadLocalConnections") -> None:
        object.__setattr__(self, "_pool", pool)

    def __getattr__(self, name: str) -> object:
        return getattr(self._pool._current(), name)

    def __setattr__(self, name: str, value: object) -> None:
        setattr(self._pool._current(), name, value)

    def __enter__(self) -> sqlite3.Connection:
        return self._pool._current().__enter__()

    def __exit__(self, *exc: object) -> object:
        return self._pool._current().__exit__(*exc)

    def __iter__(self) -> Iterator[object]:
        return iter(self._pool._current())

    def __repr__(self) -> str:
        return repr(self._pool._current())


class ThreadLocalConnections:
    """A pool of one SQLite connection per live thread for a single database file."""

    def __init__(self, path: str) -> None:
        self.path = path
        self._local = threading.local()
        # ident -> connection. Strong refs are held only for LIVE threads; dead
        # threads' connections are reaped by `_sweep_dead`.
        self._connections: dict[int, sqlite3.Connection] = {}
        self._lock = threading.Lock()
        self._write_lock = threading.RLock()
        self._generation = 0
        self._proxy = _PoolConnection(self)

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
        db.execute("PRAGMA temp_store = FILE")
        db.execute(f"PRAGMA cache_size = -{CACHE_KB}")
        if self.path != ":memory:":
            try:
                db.execute("PRAGMA journal_mode = WAL")
                db.execute("PRAGMA synchronous = NORMAL")
            except sqlite3.OperationalError:
                pass
        ident = threading.get_ident()
        stale_conns: list[sqlite3.Connection] = []
        with self._lock:
            previous = self._connections.get(ident)
            self._connections[ident] = db
            if len(self._connections) > 8:
                alive = {t.ident for t in threading.enumerate() if t.ident is not None}
                dead_ids = [
                    tid for tid in self._connections
                    if tid != ident and tid not in alive
                ]
                for tid in dead_ids:
                    conn = self._connections.pop(tid, None)
                    if conn is not None and conn is not db:
                        stale_conns.append(conn)
        # A reused OS thread ident or exited worker thread cannot touch its old
        # connection again; close stale connections to free their 2 MB caches.
        if previous is not None and previous is not db:
            stale_conns.append(previous)
        for conn in stale_conns:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass
        return db

    def _current(self) -> sqlite3.Connection:
        cached = getattr(self._local, "entry", None)
        db = cached[1] if cached is not None and cached[0] == self._generation else None
        if db is None:
            db = self._connect()
            self._local.entry = (self._generation, db)
        return db

    @property
    def db(self) -> sqlite3.Connection:
        # Return a stable proxy, never the raw connection: many stores cache
        # `store._db` at construction, and a raw connection would be closed by
        # lifespan shutdown then fail on the next lifespan. The proxy resolves
        # the current thread's live connection on every attribute access, so a
        # cached reference reconnects cleanly after close().
        return self._proxy  # type: ignore[return-value]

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
            connections = list(self._connections.values())
            self._connections.clear()
            self._generation += 1
        for db in connections:
            try:
                db.close()
            except Exception:  # noqa: BLE001 - best-effort cleanup
                pass
        self._local = threading.local()


__all__ = ["ThreadLocalConnections", "BUSY_TIMEOUT_MS", "CACHE_KB"]
