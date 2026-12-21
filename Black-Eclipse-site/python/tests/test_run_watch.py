"""W4 — bounded run watcher, frozen rules, versioned status report + route."""

from __future__ import annotations

import math
import os
import tempfile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from harness.code.run_watch import (
    RunSnapshot,
    RunWatcher,
    WatchRule,
    build_run_snapshot,
    build_status_report,
    detect_non_finite,
    detect_regressions,
    evaluate_watch,
)
from harness.mcp.approvals import ApprovalStore
from harness.persistence import AgentMemoryStore
from harness.run_lineage import RunLineage


@pytest.fixture()
def store(tmp_path):
    s = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield s
    s.close()


def _snapshot(**kwargs):
    defaults = dict(
        run_id="run_w", status="running", step=2, model_steps=2,
        tool_calls=3, tool_errors=0, prompt_tokens=100, completion_tokens=20,
        latest_checkpoint_kind="tool_results", latest_checkpoint_id="ckpt_2",
        metrics={"totalTokens": 120, "accuracy": 0.9},
    )
    defaults.update(kwargs)
    return RunSnapshot(**defaults)


def test_detects_non_finite_and_regressions_honestly():
    flags = detect_non_finite({
        "ok": 1.0, "nan": math.nan, "inf": math.inf,
        "nested": {"bad": -math.inf}, "text": "not a number",
    })
    kinds = {f["metric"] for f in flags}
    assert kinds == {"nan", "inf", "nested.bad"}
    assert all(f["kind"] == "non_finite" for f in flags)

    worse = detect_regressions(
        {"accuracy": 0.7, "loss": 0.9, "tokens": 120},
        {"accuracy": 0.8, "loss": 0.5, "tokens": 100},
        directions={"loss": "down"},
    )
    by_metric = {f["metric"]: f for f in worse}
    assert "accuracy" in by_metric  # higher is better -> drop regressed
    assert "loss" in by_metric      # lower is better -> rise regressed
    assert "tokens" not in by_metric or by_metric["tokens"]["kind"] == "regression"
    assert detect_regressions({"a": math.nan}, {"a": 1.0}) == []


def test_flags_never_stop_without_an_explicit_frozen_rule():
    snap = _snapshot(metrics={"totalTokens": 10, "loss": math.nan}, idle_seconds=999)
    no_rules = evaluate_watch(snap)
    kinds = {f["kind"] for f in no_rules["flags"]}
    assert "non_finite" in kinds and "stall" in kinds
    assert no_rules["action"] == "report" and no_rules["stopsRun"] is False

    ask = evaluate_watch(snap, rules=[WatchRule("stall", "ask", "tell me")])
    assert ask["action"] == "ask" and ask["stopsRun"] is False
    assert ask["rules"][0]["action"] == "ask"

    stop = evaluate_watch(snap, rules=[
        WatchRule("non_finite", "stop", "never train on NaN"),
        WatchRule("stall", "ask"),
    ])
    assert stop["action"] == "stop" and stop["stopsRun"] is True
    assert len(stop["rules"]) == 2


def test_new_error_kind_requires_a_previous_look():
    first = _snapshot(status="completed", error_codes=("PROVIDER_TIMEOUT",))
    assert not any(f["kind"] == "new_error" for f in evaluate_watch(first)["flags"])
    previous = _snapshot(error_codes=("PROVIDER_TIMEOUT",))
    next_snap = _snapshot(
        status="failed", error_codes=("PROVIDER_TIMEOUT", "TOOL_BUDGET_EXCEEDED"),
    )
    result = evaluate_watch(next_snap, previous=previous)
    new_errors = [f for f in result["flags"] if f["kind"] == "new_error"]
    assert len(new_errors) == 1
    assert new_errors[0]["code"] == "TOOL_BUDGET_EXCEEDED"


def test_watch_rule_parsing_rejects_unknown_actions():
    assert WatchRule.from_dict({"flagKind": "stall", "action": "stop"}).action == "stop"
    assert WatchRule.from_dict({"flagKind": "stall", "action": "explode"}) is None
    assert WatchRule.from_dict({"flagKind": "", "action": "ask"}) is None
    assert WatchRule.from_dict("nope") is None


def test_watcher_is_change_triggered_and_reuses_unchanged_report():
    watcher = RunWatcher(rules=[WatchRule("regression", "ask")])
    snap = _snapshot()
    first = watcher.look(snap, parent_metrics={"accuracy": 0.95})
    assert first["changed"] is True
    assert first["evaluation"]["action"] == "ask"
    first_version = first["report"]["version"]
    second = watcher.look(snap, parent_metrics={"accuracy": 0.95})
    assert second["changed"] is False
    assert second["report"]["version"] == first_version
    assert second["evaluation"]["flags"] == []
    changed = watcher.look(_snapshot(step=3, tool_calls=4))
    assert changed["changed"] is True
    assert changed["report"]["version"] != first_version
    assert changed["report"]["previousVersion"] == first_version


def test_status_report_is_versioned_and_condensed_when_long():
    snap = _snapshot(
        metrics={"a" * 80: "x" * 200, "b" * 80: "y" * 200},
        verification={"repair": {"status": "passed"}, "checks": ["c1", "c2"]},
        pending_controls=({"kind": "tool", "name": "t"},),
    )
    evaluation = evaluate_watch(snap)
    report = build_status_report(snap, evaluation, max_chars=260)
    assert report["condensed"] is True
    assert len(report["text"]) <= 260
    assert report["text"].endswith("…(condensed)")
    assert report["characters"] == len(report["text"])
    again = build_status_report(snap, evaluation, max_chars=260)
    assert again["version"] == report["version"]
    updated = build_status_report(
        _snapshot(step=9), evaluate_watch(_snapshot(step=9)), max_chars=260,
    )
    assert updated["version"] != report["version"]
    assert updated["previousVersion"] is None


def test_build_run_snapshot_reads_existing_rows_and_pending_controls(store):
    store.create_run("run_snap", "code-agent", {"query": "q"})
    store.update_run(
        "run_snap", status="running", modelSteps=2, toolCalls=1,
        promptTokens=50, completionTokens=10, totalTokens=60,
    )
    lineage = RunLineage(store)
    lineage.save_checkpoint("run_snap", "agent_step", {
        "step": 2, "pendingControls": [{
            "kind": "tool", "stepIndex": 2, "toolCallId": "c1", "name": "counting_tool",
        }],
    })
    approvals = ApprovalStore(store)
    pending = approvals.request(
        server_id="srv", tool="write", eclipse_tool="mcp__srv__write",
        effect="write", args={}, run_id="run_snap",
    )
    snap = build_run_snapshot(
        store, lineage, "run_snap", approvals=approvals,
        metrics={"totalTokens": 60, "extra": 2},
    )
    assert snap is not None
    assert snap.run_id == "run_snap" and snap.status == "running"
    assert snap.step == 2 and snap.model_steps == 2
    assert snap.latest_checkpoint_kind == "agent_step"
    assert snap.pending_controls[0]["toolCallId"] == "c1"
    assert snap.metrics["extra"] == 2
    assert snap.to_dict()["pendingControls"][0]["name"] == "counting_tool"
    # Pending approval exists in the store but is not consumed by the snapshot.
    assert approvals.get(pending["id"])["status"] == "pending"
    assert build_run_snapshot(store, lineage, "missing") is None


class _StubService:
    def __init__(self, store):
        self.store = store
        self._lineage = RunLineage(store)
        self.approvals = None

    def get_run(self, run_id):
        return self.store.get_run(run_id)

    def run_lineage(self):
        return self._lineage


def test_status_route_returns_derived_report(store, monkeypatch):
    from harness.routers import code as code_router

    store.create_run("run_route", "code-agent", {"query": "q"})
    store.update_run("run_route", status="running")
    RunLineage(store).save_checkpoint("run_route", "agent_step", {
        "step": 1, "deliveryState": "accepted",
    })
    monkeypatch.setattr(
        code_router, "service", _StubService(store), raising=False,
    )
    app = FastAPI()
    app.include_router(code_router.router)
    client = TestClient(app)
    resp = client.get("/code/tasks/run_route/status")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["success"] is True and body["taskId"] == "run_route"
    assert body["report"]["runId"] == "run_route"
    assert body["evaluation"]["action"] == "report"
    assert body["evaluation"]["stopsRun"] is False
    missing = client.get("/code/tasks/nope/status")
    assert missing.status_code == 404
