"""W9: per-execution source records, redaction and paginated browsing."""

from __future__ import annotations

import asyncio
import sqlite3
from types import SimpleNamespace

import pytest

from fastapi import HTTPException

from harness.code import sandbox
from harness.code_mode import run_code_mode
from harness.provenance.records import SourceRecordStore, record_tool_execution
from harness.routers import provenance
from harness.tools import ToolContext, ToolDefinition, ToolRegistry


class _Memory:
    def __init__(self) -> None:
        self._db = sqlite3.connect(":memory:")
        self._db.row_factory = sqlite3.Row


def _store() -> SourceRecordStore:
    return SourceRecordStore(_Memory())


def _record(store: SourceRecordStore, *, run: str, thread: str, index: int) -> None:
    store.record(
        run_id=run, thread_id=thread, call_id=f"c{index}", agent_id="eclipse-agent",
        tool="market_get_ohlcv", args={"symbol": "AAPL", "start": "2020-01-01"},
        text=f"row {index}", data={"provider": "jdds", "rows": [index]},
        ok=True,
    )


def test_record_carries_redacted_args_and_a_fingerprint():
    store = _store()
    record = store.record(
        run_id="run_1", thread_id="chat_1", call_id="c1", agent_id="eclipse-agent",
        tool="research_search",
        args={"query": "AAPL risk", "api_key": "sk-live-abcdefghijklmnop", "token": "secret-value"},
        text="result text", data={"provider": "web", "rows": [1, 2]}, ok=True,
    )
    assert record["params"]["query"] == "AAPL risk"
    assert record["params"]["api_key"] == "[REDACTED]"
    assert record["params"]["token"] == "[REDACTED]"
    assert "sk-live" not in record["paramsJson"]
    assert len(record["resultSha256"]) == 64
    assert record["sourceType"] == "web"
    assert record["provider"] == "web"


def test_the_same_result_has_the_same_fingerprint_and_a_different_one_does_not():
    store = _store()
    first = store.record(
        run_id="r", thread_id="t", call_id="a", agent_id=None, tool="market_get_quote",
        args={"symbol": "AAPL"}, text="same", data={"price": 1}, ok=True,
    )
    second = store.record(
        run_id="r", thread_id="t", call_id="b", agent_id=None, tool="market_get_quote",
        args={"symbol": "AAPL"}, text="same", data={"price": 1}, ok=True,
    )
    third = store.record(
        run_id="r", thread_id="t", call_id="c", agent_id=None, tool="market_get_quote",
        args={"symbol": "AAPL"}, text="same", data={"price": 2}, ok=True,
    )
    assert first["resultSha256"] == second["resultSha256"]
    assert third["resultSha256"] != first["resultSha256"]


def test_thread_pagination_and_run_filter():
    store = _store()
    for index in range(500):
        _record(store, run=f"run_{index // 50}", thread="chat_1", index=index)

    first = store.list(thread_id="chat_1", limit=50, offset=0)
    last = store.list(thread_id="chat_1", limit=50, offset=450)
    assert first["total"] == 500
    assert len(first["records"]) == 50
    assert first["hasMore"] is True
    assert last["hasMore"] is False
    assert len(last["records"]) == 50
    assert store.count(thread_id="chat_1") == 500

    one_run = store.list(run_id="run_3", limit=10)
    assert one_run["total"] == 50
    assert len(one_run["records"]) == 10


def test_a_tool_execution_is_recorded_through_the_registry():
    store = _store()
    registry = ToolRegistry()

    async def quote(_args, _ctx):
        return "AAPL 210", {"provider": "jdds", "symbol": "AAPL", "price": 210}

    registry.register(ToolDefinition(
        name="market_get_quote", description="quote",
        input_schema={"type": "object", "properties": {"symbol": {"type": "string"}}},
        handler=quote, permission="read", risk="low",
    ))
    ctx = ToolContext(
        run_id="run_registry", log=lambda *_: None,
        session_id="chat_registry", agent=SimpleNamespace(id="eclipse-agent"),
    )
    ctx.source_record_store = store
    result = asyncio.run(registry.execute(
        "market_get_quote", "c1", {"symbol": "AAPL"}, ctx,
    ))
    assert result.ok is True
    page = store.list(run_id="run_registry")
    assert page["total"] == 1
    assert page["records"][0]["tool"] == "market_get_quote"
    assert page["records"][0]["threadId"] == "chat_registry"
    assert page["records"][0]["identifier"] == "AAPL"


def test_code_mode_data_fetch_is_recorded_as_the_nested_tool():
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    store = _store()
    registry = ToolRegistry()

    async def ohlcv(_args, _ctx):
        return "rows", {"provider": "jdds", "rows": [{"close": 1}, {"close": 2}]}

    registry.register(ToolDefinition(
        name="market_get_ohlcv", description="ohlcv",
        input_schema={"type": "object", "properties": {"symbol": {"type": "string"}}},
        handler=ohlcv, permission="read", risk="low",
    ))
    ctx = ToolContext(
        run_id="run_code", log=lambda *_: None, tool_registry=registry,
        agent=SimpleNamespace(id="eclipse-agent"), session_id="chat_code",
    )
    ctx.source_record_store = store

    result = asyncio.run(run_code_mode(
        "rows = data.fetch('ohlcv', symbol='AAPL')['rows']\nresult = len(rows)\n",
        ctx=ctx,
    ))
    assert result.ok is True, result.error
    page = store.list(run_id="run_code")
    assert page["total"] == 1
    assert page["records"][0]["tool"] == "market_get_ohlcv"
    assert page["records"][0]["sourceType"] == "market"
    assert page["records"][0]["status"] == "ok"


def test_the_route_paginates_and_requires_a_scope(monkeypatch):
    store = _store()
    for index in range(500):
        _record(store, run=f"run_{index // 50}", thread="chat_1", index=index)
    monkeypatch.setattr(provenance, "_store", lambda: store)

    page = asyncio.run(provenance.list_records(
        threadId="chat_1", runId=None, type=None, limit=50, offset=450,
    ))
    assert page["success"] is True
    assert page["total"] == 500
    assert len(page["records"]) == 50
    assert page["hasMore"] is False

    with pytest.raises(HTTPException):
        asyncio.run(provenance.list_records(
            threadId=None, runId=None, type=None, limit=50, offset=0,
        ))


def test_record_tool_execution_never_raises_without_a_store():
    ctx = SimpleNamespace(run_id="run_x", memory_store=None, agent=None)
    record_tool_execution(
        ctx, tool="x", args={}, text="", data=None, ok=False, error_code="TOOL_ERROR",
    )
