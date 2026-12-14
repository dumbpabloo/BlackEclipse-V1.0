"""Regression tests for Eclipse Harness QA fixes (2026-12-14)."""

from __future__ import annotations

import asyncio
import gc
import weakref
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from harness.event_sequence import get_event_sequence
from harness.model_runtime.streaming import _stream_normalized
from harness.model_stream import ainvoke_streaming
from harness.persistence import AgentMemoryStore
from harness.run_recovery import APPROVAL_WAIT_EVENTS, fail_orphaned_runs


class _FakeEmitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []
        self.transient: list[tuple[str, dict[str, Any]]] = []

    async def emit(self, event_type: str, data: dict[str, Any] | None = None) -> None:
        self.events.append((event_type, data or {}))

    def emit_transient(self, event_type: str, data: dict[str, Any] | None = None) -> None:
        self.transient.append((event_type, data or {}))


def test_fail_orphaned_runs_logs_without_name_error_when_event_append_fails(tmp_path: Path) -> None:
    store = AgentMemoryStore(tmp_path / "agent-memory.db")
    store.create_run("run_err_1", "eclipse-agent", {"query": "q1"})
    store.update_run("run_err_1", status="running")
    store.create_run("run_err_2", "eclipse-agent", {"query": "q2"})
    store.update_run("run_err_2", status="running")

    class _BrokenSeq:
        def append(self, *_args: Any, **_kwargs: Any) -> None:
            raise RuntimeError("disk full")

    with patch("harness.event_sequence.get_event_sequence", return_value=_BrokenSeq()):
        reconciled = fail_orphaned_runs(store, "runtime restarted")

    assert reconciled == 2
    assert store.get_run("run_err_1")["status"] == "failed"
    assert store.get_run("run_err_2")["status"] == "failed"


def test_clarification_requested_is_approval_wait_event(tmp_path: Path) -> None:
    assert "clarification.requested" in APPROVAL_WAIT_EVENTS
    store = AgentMemoryStore(tmp_path / "agent-memory.db")
    store.create_run("run_clarify", "eclipse-agent", {"query": "q"})
    store.update_run("run_clarify", status="running")
    store.append_event("run_clarify", "clarification.requested", 1, {"question": "which?"})

    reconciled = fail_orphaned_runs(store, "runtime restarted")
    assert reconciled == 1
    run = store.get_run("run_clarify")
    assert run["status"] == "failed"
    assert run["error"]["code"] == "RUN_INTERRUPTED"


@pytest.mark.asyncio
async def test_stream_normalized_bounds_hung_aclose_and_preserves_tool_calls() -> None:
    class _HungCloseIter:
        def __aiter__(self) -> "_HungCloseIter":
            return self

        async def __anext__(self) -> Any:
            await asyncio.sleep(10)

        async def aclose(self) -> None:
            await asyncio.sleep(10)

    class _HungModel:
        def astream(self, _messages: list[Any]) -> _HungCloseIter:
            return _HungCloseIter()

    events = []
    async for ev in _stream_normalized(_HungModel(), [], timeout_s=0.05):
        events.append(ev)

    types = [e.type for e in events]
    assert "error" in types
    assert types[-1] == "done"


@pytest.mark.asyncio
async def test_ainvoke_streaming_closes_iterator_and_clamps_first_token_timeout() -> None:
    closed = False

    class _SlowIter:
        def __aiter__(self) -> "_SlowIter":
            return self

        async def __anext__(self) -> Any:
            await asyncio.sleep(10)

        async def aclose(self) -> None:
            nonlocal closed
            closed = True

    class _SlowModel:
        def astream(self, _messages: list[Any]) -> _SlowIter:
            return _SlowIter()

    emitter = _FakeEmitter()
    with pytest.raises(asyncio.TimeoutError):
        await ainvoke_streaming(
            _SlowModel(),
            [],
            timeout_s=0.2,
            emitter=emitter,
            finalizing=False,
            first_token_timeout_s=0.05,
        )

    assert closed is True
    ft_events = [data for etype, data in emitter.events if etype == "model.first_token_timeout"]
    assert len(ft_events) == 1
    assert ft_events[0]["timeoutS"] == pytest.approx(0.05)


def test_event_sequence_cache_does_not_leak_stores(tmp_path: Path) -> None:
    store = AgentMemoryStore(tmp_path / "gc-memory.db")
    ref = weakref.ref(store)
    seq = get_event_sequence(store)
    assert seq is not None
    del seq
    del store
    gc.collect()
    assert ref() is None
