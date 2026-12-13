"""Tests for harness architectural upgrades:
- SQLite write_tx contention hardening
- Durable server-side FIFO queue + reboot recovery
- Per-agent isolated workspaces & session lifecycle
- Shared-channel single-task ownership locks
- ACP client stdio JSON-RPC adapter
- AG-UI event adapter & client-defined tools
"""

from __future__ import annotations

import asyncio
from pathlib import Path
import sys
import threading

import pytest

try:
    from harness.a2a.ownership import ChannelOwnershipManager
except ModuleNotFoundError:
    import importlib.util
    _spec = importlib.util.spec_from_file_location(
        "harness.a2a.ownership",
        Path(__file__).resolve().parents[1] / "harness" / "a2a" / "ownership.py",
    )
    assert _spec and _spec.loader
    _mod = importlib.util.module_from_spec(_spec)
    _mod.__package__ = "harness.a2a"
    sys.modules["harness.a2a.ownership"] = _mod
    _spec.loader.exec_module(_mod)
    ChannelOwnershipManager = _mod.ChannelOwnershipManager
from harness.acp.client import ACPClientSession, ExternalRuntimeSpec, detect_available_runtimes
from harness.agui import ClientToolRegistry, ClientToolSpec, format_agui_sse, to_agui_event
from harness.queue import DurableAgentQueue
from harness.sessions import AgentSessionManager
from harness.sqlite_pool import ThreadLocalConnections


def test_sqlite_write_tx_concurrent_writers(tmp_path: Path) -> None:
    pool = ThreadLocalConnections(str(tmp_path / "test.db"))
    with pool.write_tx() as conn:
        conn.execute("CREATE TABLE counter (id INTEGER PRIMARY KEY, val INTEGER)")
        conn.execute("INSERT INTO counter VALUES (1, 0)")

    errors: list[Exception] = []

    def worker() -> None:
        try:
            for _ in range(25):
                with pool.write_tx() as conn:
                    row = conn.execute("SELECT val FROM counter WHERE id = 1").fetchone()
                    conn.execute("UPDATE counter SET val = ? WHERE id = 1", (int(row["val"]) + 1,))
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert not errors
    val = pool.db.execute("SELECT val FROM counter WHERE id = 1").fetchone()["val"]
    assert val == 100
    assert len(pool.wal_checkpoint("PASSIVE")) == 3
    pool.close()


def test_durable_fifo_queue_lifecycle_and_recovery(tmp_path: Path) -> None:
    pool = ThreadLocalConnections(str(tmp_path / "queue.db"))
    q = DurableAgentQueue(pool)

    first = q.enqueue("bot-a", "first prompt")
    second = q.enqueue("bot-a", "second prompt")
    assert first.seq < second.seq

    q.pause("bot-a")
    assert q.is_paused("bot-a")
    assert q.claim_next("bot-a") is None

    q.resume("bot-a")
    claimed = q.claim_next("bot-a")
    assert claimed is not None and claimed.id == first.id and claimed.status == "running"
    # Second claim while first is running must return None (single-flight FIFO)
    assert q.claim_next("bot-a") is None

    # Simulate crash/reboot recovery
    rec = q.recover_interrupted()
    assert rec == {"requeued": 1, "exhausted": 0}
    reclaimed = q.claim_next("bot-a")
    assert reclaimed is not None and reclaimed.id == first.id and reclaimed.attempts == 2

    q.complete(first.id, run_id="run-1")
    assert q.cancel(second.id) is True
    pool.close()


def test_agent_workspaces_and_session_lifecycle(tmp_path: Path) -> None:
    pool = ThreadLocalConnections(str(tmp_path / "sessions.db"))
    mgr = AgentSessionManager(pool, workspace_root=tmp_path / "workspaces")

    sess = mgr.create_or_resume("quant-bot", instructions="Be concise.")
    ws = Path(sess.workspace_path)
    assert ws.exists() and (ws / "scratch").is_dir() and (ws / "artifacts").is_dir()
    assert sess.context_epoch == 1

    turn = mgr.record_turn(sess.id, auto_compact_threshold=1)
    assert turn["needsCompaction"] is True

    reset = mgr.new_chat(sess.id, summary="Prior epoch summary")
    assert reset is not None and reset.context_epoch == 2 and reset.message_count == 0
    assert reset.instructions == "Be concise."
    assert reset.summary == "Prior epoch summary"

    # Unload and hot-resume
    assert mgr.unload_idle(idle_seconds=0) >= 0
    resumed = mgr.create_or_resume("quant-bot", session_id=sess.id)
    assert resumed.id == sess.id and resumed.state == "active"
    pool.close()


def test_channel_ownership_single_task_lock(tmp_path: Path) -> None:
    pool = ThreadLocalConnections(str(tmp_path / "own.db"))
    mgr = ChannelOwnershipManager(pool)

    ok1, lease1 = mgr.acquire("chan-1", "task:refactor", "agent-a", ttl_seconds=60)
    assert ok1 is True and lease1 is not None and lease1.owner_agent_id == "agent-a"

    # Second agent is blocked while agent-a holds the lease
    ok2, lease2 = mgr.acquire("chan-1", "task:refactor", "agent-b", ttl_seconds=60)
    assert ok2 is False and lease2 is not None and lease2.owner_agent_id == "agent-a"

    # Wrong agent cannot release
    assert mgr.release("chan-1", "task:refactor", "agent-b") is False
    assert mgr.release("chan-1", "task:refactor", "agent-a") is True

    # Now agent-b can acquire
    ok3, lease3 = mgr.acquire("chan-1", "task:refactor", "agent-b", ttl_seconds=60)
    assert ok3 is True and lease3 is not None and lease3.owner_agent_id == "agent-b"
    pool.close()


def test_acp_client_stdio_roundtrip(tmp_path: Path) -> None:
    script = tmp_path / "mock_acp.py"
    script.write_text(
        "import json, sys\n"
        "while True:\n"
        "    line = sys.stdin.readline()\n"
        "    if not line:\n"
        "        break\n"
        "    req = json.loads(line)\n"
        "    print(json.dumps({'jsonrpc': '2.0', 'id': req['id'], 'result': {'echo': req['method']}}), flush=True)\n",
        encoding="utf-8",
    )
    spec = ExternalRuntimeSpec(id="mock-acp", command=sys.executable, args=(str(script),))
    session = ACPClientSession(spec, workspace=tmp_path / "ws")

    async def _run() -> dict:
        try:
            return await session.request("session/prompt", {"text": "hello"}, timeout_s=5.0)
        finally:
            await session.stop()

    res = asyncio.run(_run())
    assert res == {"echo": "session/prompt"}
    assert isinstance(detect_available_runtimes(), list)


def test_agui_adapter_and_client_tools() -> None:
    ev = to_agui_event("model.delta", {"delta": "hi"}, run_id="r1", thread_id="t1")
    assert ev["type"] == "TEXT_MESSAGE_CONTENT" and ev["delta"] == "hi"
    assert format_agui_sse(ev).startswith("data: ")

    reg = ClientToolRegistry()
    names = reg.register("r1", [ClientToolSpec(name="ui_confirm", description="Confirm in UI")])
    assert names == ["ui_confirm"]

    async def _roundtrip() -> str:
        fut = reg.create_pending_call("tc-1")
        assert reg.resolve_call("tc-1", {"approved": True}) is True
        return str(await fut)

    assert "approved" in asyncio.run(_roundtrip())
    reg.clear_run("r1")
    assert reg.list_tools("r1") == []
