"""Durable HITL: a decision after a restart tells the UI to resume the run."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest

from harness.mcp.approvals import ApprovalStore
from harness.persistence import AgentMemoryStore
from harness.run_lineage import RunLineage


@pytest.fixture()
def store(tmp_path):
    s = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield s
    s.close()


def _service(store, approvals, lineage):
    return SimpleNamespace(
        approvals=approvals,
        get_run=store.get_run,
        run_lineage=lambda: lineage,
        store=store,
    )


def test_interrupted_approval_wait_requires_resume(store, monkeypatch):
    from harness.routers import mcp as mcp_routes

    approvals = ApprovalStore(store)
    lineage = RunLineage(store)
    store.create_run("run_wait", "eclipse-agent", {"query": "x"})
    store.update_run("run_wait", status="interrupted")
    lineage.save_checkpoint("run_wait", "agent_step", {"step": 1})
    rec = approvals.request(
        server_id="srv", tool="t", eclipse_tool="mcp__srv__t",
        effect="write", args={}, run_id="run_wait",
    )
    approvals.decide(rec["id"], approve=True)
    monkeypatch.setattr(mcp_routes, "service", _service(store, approvals, lineage))

    hint = mcp_routes._resume_hint_after_decision(rec["id"], approvals.get(rec["id"]))
    assert hint == {
        "resumeRequired": True,
        "runId": "run_wait",
        "checkpointId": hint["checkpointId"],
        "runStatus": "interrupted",
    }
    assert hint["checkpointId"]

    # The route returns the hint alongside the committed row.
    response = asyncio.run(mcp_routes.decide_mcp_approval(
        rec["id"], {"approve": True}, None,
    ))
    body = json.loads(response.body)
    assert body["success"] is True
    assert body["resumeRequired"] is True and body["runId"] == "run_wait"


def test_live_run_and_terminal_runs_do_not_ask_for_resume(store, monkeypatch):
    from harness.routers import mcp as mcp_routes

    approvals = ApprovalStore(store)
    lineage = RunLineage(store)
    monkeypatch.setattr(mcp_routes, "service", _service(store, approvals, lineage))

    # A live run (status running) resumes in place through the gate.
    store.create_run("run_live", "eclipse-agent", {"query": "x"})
    store.update_run("run_live", status="running")
    lineage.save_checkpoint("run_live", "agent_step", {"step": 1})
    rec = approvals.request(
        server_id="srv", tool="t", eclipse_tool="mcp__srv__t",
        effect="write", args={}, run_id="run_live",
    )
    approvals.decide(rec["id"], approve=True)
    assert mcp_routes._resume_hint_after_decision(rec["id"], approvals.get(rec["id"])) == {}

    # An interrupted run whose latest checkpoint is terminal has nothing to resume.
    store.create_run("run_done", "eclipse-agent", {"query": "x"})
    store.update_run("run_done", status="interrupted")
    lineage.save_checkpoint("run_done", "terminal", {"step": 2})
    rec2 = approvals.request(
        server_id="srv", tool="t", eclipse_tool="mcp__srv__t",
        effect="write", args={"x": 2}, run_id="run_done",
    )
    approvals.decide(rec2["id"], approve=True)
    assert mcp_routes._resume_hint_after_decision(rec2["id"], approvals.get(rec2["id"])) == {}


def test_clarification_answer_after_restart_is_resumable(store, monkeypatch):
    from harness.routers import mcp as mcp_routes

    approvals = ApprovalStore(store)
    lineage = RunLineage(store)
    store.create_run("run_clar", "eclipse-agent", {"query": "x"})
    store.update_run("run_clar", status="interrupted")
    lineage.save_checkpoint("run_clar", "agent_step", {"step": 1})
    rec = approvals.request_clarification(
        question="Which market?", options=["US", "EU"], run_id="run_clar",
    )
    approvals.answer_clarification(rec["id"], answer="EU")
    monkeypatch.setattr(mcp_routes, "service", _service(store, approvals, lineage))

    body = json.loads(asyncio.run(mcp_routes.answer_clarification(
        rec["id"], {"answer": "EU"}, None,
    )).body)
    assert body["resumeRequired"] is True and body["runId"] == "run_clar"
