"""Run recovery: orphaned runs left by a process restart become failed."""

from __future__ import annotations

import os
import socket
import tempfile

import pytest

from harness.persistence import AgentMemoryStore, DB_FILENAME
from harness.run_recovery import fail_orphaned_runs, reconcile_orphaned_runs


@pytest.fixture()
def store():
    directory = tempfile.mkdtemp(prefix="be-harness-py-")
    path = os.path.join(directory, DB_FILENAME)
    s = AgentMemoryStore(path)
    yield s
    s.close()


def test_fail_orphaned_runs_marks_non_terminal_rows_and_appends_event(store):    # A previous process died mid-run: the row must become failed with a durable
    # run.failed event, so a watching client sees a terminal state.
    store.create_run("run_stuck", "eclipse-agent", {"query": "x"})
    store.update_run("run_stuck", status="running")
    store.append_event("run_stuck", "model.requested", 1, {"step": 1})
    store.create_run("run_done", "eclipse-agent", {"query": "y"})
    store.update_run("run_done", status="completed", output="ok")

    failed = fail_orphaned_runs(store, "the agent runtime restarted while this run was in flight")

    assert failed == 1
    stuck = store.get_run("run_stuck")
    assert stuck["status"] == "failed"
    assert stuck["error"]["code"] == "RUN_ORPHANED"
    assert stuck["finishedAt"]
    events = store.list_events("run_stuck")
    assert events[-1]["type"] == "run.failed"
    assert events[-1]["seq"] == 2
    assert events[-1]["data"]["code"] == "RUN_ORPHANED"
    # A terminal run is untouched; a second pass is a no-op.
    assert store.get_run("run_done")["status"] == "completed"
    assert fail_orphaned_runs(store, "again") == 0


def test_fail_orphaned_runs_labels_approval_wait_as_interrupted(store):
    # A run paused on an operator approval was blocked on the OPERATOR, not on
    # model progress: it must be reported as RUN_INTERRUPTED (the wait was lost,
    # nothing was applied) rather than a generic RUN_ORPHANED. A run blocked on a
    # tool call is still a plain orphan.
    store.create_run("run_waiting", "eclipse-agent", {"query": "e"})
    store.update_run("run_waiting", status="running")
    store.append_event("run_waiting", "model.requested", 1, {"step": 1})
    store.append_event(
        "run_waiting", "approval.requested", 2, {"approvalId": "appr_x", "kind": "code_write"}
    )
    store.create_run("run_busy", "eclipse-agent", {"query": "b"})
    store.update_run("run_busy", status="running")
    store.append_event("run_busy", "tool.requested", 1, {"name": "workspace_status"})

    failed = fail_orphaned_runs(store, "the agent runtime restarted while this run was in flight")

    assert failed == 2
    waiting = store.get_run("run_waiting")
    assert waiting["status"] == "failed"
    assert waiting["error"]["code"] == "RUN_INTERRUPTED"
    assert "approval" in waiting["error"]["message"]
    events = store.list_events("run_waiting")
    assert events[-1]["type"] == "run.failed"
    assert events[-1]["data"]["code"] == "RUN_INTERRUPTED"
    assert store.get_run("run_busy")["error"]["code"] == "RUN_ORPHANED"


def test_approval_wait_with_checkpoint_stays_resumable(store):
    """A paused run with a durable interaction row + checkpoint is resumable.

    The decision row survives a restart and the agent_step checkpoint exists
    before the tool step, so the run is `interrupted` (awaiting approval) rather
    than terminal: deciding the pending card can resume it from the checkpoint.
    """
    from harness.run_lineage import RunLineage

    lineage = RunLineage(store)
    store.create_run("run_wait_cp", "eclipse-agent", {"query": "e"})
    store.update_run("run_wait_cp", status="running")
    store.append_event("run_wait_cp", "model.requested", 1, {"step": 1})
    lineage.save_checkpoint("run_wait_cp", "agent_step", {"step": 1})
    store.append_event(
        "run_wait_cp", "approval.requested", 2,
        {"approvalId": "appr_x", "kind": "mcp_tool"},
    )

    failed = fail_orphaned_runs(store, "restarted")

    assert failed == 1
    run = store.get_run("run_wait_cp")
    assert run["status"] == "interrupted"
    assert run["error"]["code"] == "RUN_AWAITING_APPROVAL"
    assert "pending request" in run["error"]["message"]
    events = store.list_events("run_wait_cp")
    assert events[-1]["type"] == "run.interrupted"


def test_reconcile_skips_while_another_runtime_owns_the_port(store):
    # A duplicate process that is about to fail its port bind must NOT reconcile:
    # its lifespan runs before the bind, so reconciling would orphan the runs the
    # live runtime is executing.
    store.create_run("run_live", "eclipse-agent", {"query": "x"})
    store.update_run("run_live", status="running")

    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    port = listener.getsockname()[1]
    os.environ["HARNESS_PY_HOST"] = "127.0.0.1"
    os.environ["HARNESS_PY_PORT"] = str(port)
    try:
        report = reconcile_orphaned_runs(store, "restarted")
        assert report["failed"] == 0
        assert "skipped" in report
        assert store.get_run("run_live")["status"] == "running"
    finally:
        listener.close()
        os.environ.pop("HARNESS_PY_HOST", None)
        os.environ.pop("HARNESS_PY_PORT", None)


def test_reconcile_runs_when_the_port_is_free(store):
    # Pick a port and release it, so this process would own it: reconciliation
    # proceeds and the orphaned run reaches a terminal state.
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()
    store.create_run("run_orphan", "eclipse-agent", {"query": "x"})
    store.update_run("run_orphan", status="running")
    os.environ["HARNESS_PY_HOST"] = "127.0.0.1"
    os.environ["HARNESS_PY_PORT"] = str(port)
    try:
        report = reconcile_orphaned_runs(store, "restarted")
        assert report["failed"] == 1
        assert store.get_run("run_orphan")["status"] == "failed"
    finally:
        os.environ.pop("HARNESS_PY_HOST", None)
        os.environ.pop("HARNESS_PY_PORT", None)


def test_orphan_with_a_checkpoint_is_recoverable_not_terminal(store):
    """A restart must not destroy the one state the resume endpoint accepts."""
    from harness.run_lineage import RunLineage

    lineage = RunLineage(store)
    store.create_run("run_resumable", "eclipse-agent", {"query": "x"})
    store.update_run("run_resumable", status="running")
    store.append_event("run_resumable", "model.requested", 1, {"step": 1})
    lineage.save_checkpoint("run_resumable", "step", {"step": 1})

    reconciled = fail_orphaned_runs(store, "the agent runtime restarted")

    assert reconciled == 1
    run = store.get_run("run_resumable")
    assert run["status"] == "interrupted"
    assert run["error"]["code"] == "RUN_INTERRUPTED"
    events = store.list_events("run_resumable")
    assert events[-1]["type"] == "run.interrupted"
    # Idempotent: a second pass has nothing left to reconcile.
    assert fail_orphaned_runs(store, "again") == 0


def test_terminal_run_is_not_overwritten_by_reconciliation(store):
    store.create_run("run_done", "eclipse-agent", {"query": "x"})
    store.update_run("run_done", status="completed", output="ok")
    assert fail_orphaned_runs(store, "again") == 0
    assert store.get_run("run_done")["status"] == "completed"
    assert store.get_run("run_done")["output"] == "ok"
