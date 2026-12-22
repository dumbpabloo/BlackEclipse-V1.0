"""OpenResearch borrow-plan tests: experiment tree, verified metrics, views,
local compute contract, gated swarms and systematic literature-review mode."""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from harness.experiments.compute import (
    ComputeBackend,
    ComputeQuote,
    ComputeReceipt,
    LocalBackend,
    stage_snapshot_files,
)
from harness.experiments.metrics import MetricError, compare_metric_values, verify_metric_line
from harness.experiments.service import ExperimentError, ExperimentService
from harness.experiments.store import ExperimentStore
from harness.experiments.swarm import SwarmError, SwarmService
from harness.experiments.views import ViewError, compile_view, validate_view_spec
from harness.persistence import AgentMemoryStore
from harness.research.web_contracts import Evidence, ResearchRequest, SourceType
from harness.research import web_lit
from harness.tools import ToolContext, ToolRegistry


def _host(tmp_path: Path) -> SimpleNamespace:
    store = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    return SimpleNamespace(store=store, artifacts=None, registry=ToolRegistry())


class _FakeBackend(ComputeBackend):
    name = "fake"

    def __init__(self, *, status: str = "succeeded", exit_code: int = 0, stdout: str = "loss=0.5\n") -> None:
        self._status = status
        self._exit = exit_code
        self._stdout = stdout
        self.calls: list[dict[str, Any]] = []

    def quote(self, *, command: list[str], timeout_s: int = 300) -> ComputeQuote:
        return ComputeQuote(self.name, estimatedUsd=0.25, pricingSource="quote", exact=True)

    async def execute(self, *, run_id: str, experiment_id: str, command: list[str], cwd: str,
                      timeout_s: int = 300, snapshot: Any = None) -> ComputeReceipt:
        self.calls.append({"runId": run_id, "experimentId": experiment_id, "command": command, "cwd": cwd, "snapshot": snapshot})
        return ComputeReceipt(
            status=self._status, exitCode=self._exit, stdout=self._stdout, stderr="",
            timedOut=self._status == "timed_out", cancelled=self._status == "cancelled",
            durationMs=5, backend=self.name,
        )


def test_experiment_tree_parent_child_branch_and_archive(tmp_path):
    host = _host(tmp_path)
    svc = ExperimentService(host)
    root = svc.create_experiment(name="Baseline", hypothesis="baseline works", runCommand=["python", "train.py"])
    child = svc.create_experiment(name="Lower LR", hypothesis="lr 1e-4 improves", parentId=root["id"])
    assert root["rootId"] == root["id"] and child["rootId"] == root["id"]
    assert child["parentId"] == root["id"]
    assert child["branch"].startswith("orx/") and child["branch"] != root["branch"]
    tree = svc.tree(root["id"])
    assert tree["count"] == 2
    assert tree["tree"][0]["children"][0]["id"] == child["id"]
    archived = svc.archive_experiment(child["id"])
    assert archived["archived"] is True and archived["status"] == "ARCHIVED"
    with pytest.raises(ExperimentError) as info:
        svc.create_experiment(name="orphan", parentId="exp_missing")
    assert info.value.code == "EXPERIMENT_PARENT_NOT_FOUND"


@pytest.mark.asyncio
async def test_experiment_run_records_snapshot_receipt_and_one_inflight(tmp_path):
    host = _host(tmp_path)
    svc = ExperimentService(host)
    svc._backend_override = _FakeBackend(stdout="loss=0.5\n")
    (tmp_path / "train.py").write_text("print('loss=0.5')\n", encoding="utf-8")
    exp = svc.create_experiment(
        name="Baseline", hypothesis="h", metadata={"root": str(tmp_path)},
        runCommand=["python", "train.py"],
    )
    queued = await svc.run_experiment(
        exp["id"], backend="fake", execute=False, snapshot_files=["train.py"], root=str(tmp_path),
    )
    assert queued["status"] == "QUEUED" and queued["snapshotId"].startswith("snap_")
    with pytest.raises(ExperimentError) as info:
        await svc.run_experiment(exp["id"], backend="fake", execute=False)
    assert info.value.code == "EXPERIMENT_RUN_IN_PROGRESS"
    cancelled = svc.cancel_run(queued["id"], reason="stop before dispatch")
    assert cancelled["status"] == "CANCELLED" and cancelled["cancelVerifiedAt"]
    # Fake backend execution persists receipt, log and cost quote.
    done = await svc.run_experiment(
        exp["id"], backend="fake", root=str(tmp_path), snapshot_files=["train.py"],
    )
    assert done["status"] == "SUCCEEDED" and done["exitCode"] == 0
    assert done["cost"]["computeSpendUsd"] == 0.25 and done["cost"]["pricingSource"] == "quote"
    assert done["logPath"] and Path(done["logPath"]).read_text(encoding="utf-8").startswith("loss=0.5")
    assert svc.get_experiment(exp["id"])["status"] == "COMPLETED"


@pytest.mark.asyncio
async def test_metric_requires_log_locator_and_compares_to_parent(tmp_path):
    host = _host(tmp_path)
    svc = ExperimentService(host)
    svc._backend_override = _FakeBackend()
    log = tmp_path / "run.log"
    log.write_text("epoch=1 loss=0.8\nepoch=2 loss=0.5\nepoch=3 loss=0.9\n", encoding="utf-8")
    root = svc.create_experiment(name="Baseline", metadata={"root": str(tmp_path)})
    child = svc.create_experiment(name="Tuned", parentId=root["id"])
    run = await svc.run_experiment(child["id"], backend="fake", execute=False)
    with pytest.raises(MetricError):
        verify_metric_line(locator={"path": str(log), "line": 1}, name="accuracy", value=0.5, root=str(tmp_path))
    # Wrong supplied value is refused, not stored.
    with pytest.raises(ExperimentError) as info:
        svc.record_metric(
            experiment_id=child["id"], run_id=run["id"], name="loss", value=0.1,
            locator={"path": str(log), "line": 1}, root=str(tmp_path),
        )
    assert info.value.code == "METRIC_VALUE_MISMATCH"
    assert svc.list_metrics(child["id"]) == []
    # Parent baseline metric (record on root run).
    root_run = await svc.run_experiment(root["id"], backend="fake", execute=False)
    baseline = svc.record_metric(
        experiment_id=root["id"], run_id=root_run["id"], name="loss", value=0.8,
        locator={"path": str(log), "line": 1}, root=str(tmp_path), direction="lower",
    )
    assert baseline["status"] == "OK" and baseline["comparison"]["status"] == "UNAVAILABLE"
    tuned = svc.record_metric(
        experiment_id=child["id"], run_id=run["id"], name="loss", value=0.5,
        locator={"path": str(log), "line": 2}, root=str(tmp_path), direction="lower",
    )
    assert tuned["value"] == 0.5 and tuned["locator"]["line"] == 2
    assert tuned["comparison"]["status"] == "OK"
    assert tuned["comparison"]["outcome"] == "improved" and tuned["comparison"]["regression"] is False
    # Write a higher-loss metric on child to exercise regression.
    run2 = await svc.run_experiment(child["id"], backend="fake", execute=False, force=True)
    worse = svc.record_metric(
        experiment_id=child["id"], run_id=run2["id"], name="loss", value=0.9,
        locator={"path": str(log), "line": 3}, root=str(tmp_path), direction="lower",
    )
    assert worse["comparison"]["outcome"] == "regressed" and worse["comparison"]["regression"] is True


@pytest.mark.asyncio
async def test_views_are_bounded_data_only_and_report_is_deterministic(tmp_path):
    host = _host(tmp_path)
    svc = ExperimentService(host)
    svc._backend_override = _FakeBackend()
    log = tmp_path / "m.log"
    log.write_text('{"loss": 0.5, "accuracy": 0.9, "step": 2}\n', encoding="utf-8")
    exp = svc.create_experiment(name="View exp", metadata={"root": str(tmp_path)})
    run = await svc.run_experiment(exp["id"], backend="fake", execute=False)
    svc.record_metric(experiment_id=exp["id"], run_id=run["id"], name="loss", value=0.5,
                      locator={"path": str(log), "line": 1}, root=str(tmp_path), direction="lower")
    svc.record_metric(experiment_id=exp["id"], run_id=run["id"], name="accuracy", value=0.9,
                      locator={"path": str(log), "line": 1}, root=str(tmp_path), direction="higher")
    with pytest.raises(ViewError):
        validate_view_spec("raw_sql", {})
    for kind, spec in (
        ("table", {"metrics": ["loss", "accuracy"], "limit": 10}),
        ("stats", {"metrics": ["loss"]}),
        ("signal", {"metrics": ["loss"], "higherIsBetter": {"loss": False}}),
        ("diff", {"metrics": ["loss"]}),
    ):
        view = svc.set_view(exp["id"], name=f"{kind}-view", kind=kind, spec=spec)
        compiled = svc.get_view(exp["id"], view["name"])["compiled"]
        assert compiled["kind"] == kind and compiled["metricsCount"] >= 1
    table = svc.get_view(exp["id"], "table-view")["compiled"]
    assert {r["metric"] for r in table["rows"]} == {"loss", "accuracy"}
    report = svc.report_markdown(exp["id"])
    assert "# Experiment — View exp" in report and "**loss** = 0.5" in report
    assert "## Verified metrics" in report and "## Cost" in report


def test_snapshot_is_content_addressed_and_rejects_traversal(tmp_path):
    (tmp_path / "a.txt").write_text("hello", encoding="utf-8")
    snap1 = stage_snapshot_files(tmp_path, ["a.txt"], snapshot_dir=tmp_path / "snaps")
    snap2 = stage_snapshot_files(tmp_path, ["a.txt"], snapshot_dir=tmp_path / "snaps")
    assert snap1.sha256 == snap2.sha256 and snap1.path == snap2.path
    assert Path(snap1.path).is_file()
    with pytest.raises(Exception) as info:
        stage_snapshot_files(tmp_path, ["../outside.txt"], snapshot_dir=tmp_path / "snaps")
    assert "SNAPSHOT_PATH_OUTSIDE_ROOT" in str(info.value)


def test_swarm_requires_approval_and_enforces_envelope_and_review(tmp_path):
    host = _host(tmp_path)
    sw = SwarmService(host)
    session = sw.create_session(
        name="Research swarm", objective="Evaluate the thesis",
        roster=["research-agent", "qa-agent", "risk-agent"],
        envelope={"maxConcurrentRuns": 2, "spendLimitUsd": 10.0, "timeLimitMinutes": 60},
    )
    assert session["status"] == "DRAFT"
    with pytest.raises(SwarmError) as info:
        sw.start_session(session["id"])
    assert info.value.code == "SWARM_APPROVAL_REQUIRED"
    with pytest.raises(SwarmError) as info:
        sw.dispatch_member(session["id"], agent_id="research-agent", objective="run")
    assert info.value.code == "SWARM_NOT_ACTIVE"
    sw.approve_session(session["id"], approved_by="owner")
    active = sw.start_session(session["id"])
    assert active["status"] == "ACTIVE"
    with pytest.raises(SwarmError) as info:
        sw.dispatch_member(session["id"], agent_id="outsider", objective="x")
    assert info.value.code == "SWARM_NOT_IN_ROSTER"
    first_session = sw.dispatch_member(session["id"], agent_id="research-agent", objective="a", spend_usd=4.0)
    first = first_session["metadata"]["dispatched"][-1]
    sw.dispatch_member(session["id"], agent_id="qa-agent", objective="b", spend_usd=3.0)
    with pytest.raises(SwarmError) as info:
        sw.dispatch_member(session["id"], agent_id="risk-agent", objective="c")
    assert info.value.code == "SWARM_CONCURRENCY_CAP"
    with pytest.raises(SwarmError) as info:
        sw.director_action(session["id"], action="steer", reason="more spend", spend_usd=10.0)
    assert info.value.code == "SWARM_SPEND_LIMIT"
    claim = sw.add_claim(session["id"], agent_id="research-agent", text="Demand is growing",
                         evidence_refs=["ev_1"])
    with pytest.raises(SwarmError) as info:
        sw.review_claim(session["id"], claim["id"], reviewer_agent_id="research-agent", decision="SUPPORTED")
    assert info.value.code == "SWARM_SELF_REVIEW"
    reviewed = sw.review_claim(session["id"], claim["id"], reviewer_agent_id="qa-agent",
                               decision="REFUTED", note="evidence mismatch")
    assert reviewed["status"] == "REFUTED" and reviewed["reviewerAgentId"] == "qa-agent"
    sw.complete_member(session["id"], first["id"], status="COMPLETED")
    sw.dispatch_member(session["id"], agent_id="risk-agent", objective="d", spend_usd=1.0)
    # Stop refuses further dispatch.
    stopped = sw.stop_session(session["id"], reason="done")
    assert stopped["status"] == "STOPPED"
    with pytest.raises(SwarmError):
        sw.dispatch_member(session["id"], agent_id="research-agent", objective="late")


def test_literature_protocol_screening_and_evidence_table():
    evs = [
        Evidence(evidenceId="e1", sourceId="s1", sourceUrl="https://arxiv.org/abs/2401.00001",
                 sourceType=SourceType.ACADEMIC, publishedAt="2024-01-01T00:00:00+00:00",
                 rawText="We propose a new method to evaluate retrieval. This limitation remains untested. " * 2,
                 provenance={"title": "Paper One"}),
        Evidence(evidenceId="e2", sourceId="s2", sourceUrl="https://arxiv.org/abs/2401.00001",
                 sourceType=SourceType.ACADEMIC, publishedAt="2024-01-01T00:00:00+00:00",
                 rawText="We propose something else entirely for evaluation.", provenance={"title": "Paper One"}),
        Evidence(evidenceId="e3", sourceId="s3", sourceUrl="https://example.org/old",
                 sourceType=SourceType.ACADEMIC, publishedAt="2015-01-01T00:00:00+00:00",
                 rawText="Old study text about methods and findings that is long enough.", provenance={"title": "Old Paper"}),
    ]
    request = ResearchRequest(
        question="What retrieval methods work?", researchMode="lit_review",
        pointInTime="2025-01-01", literatureProtocol={"yearFrom": 2020, "dateTo": 2025},
    )
    payload = web_lit.build_lit_review_payload(evs, request)
    assert payload["protocol"]["protocolHash"].startswith("lp_")
    screening = payload["screening"]
    assert screening["retrieved"] == 3 and screening["included"] == 1 and screening["excluded"] == 2
    reasons = {r["evidenceId"]: r["reason"] for r in screening["records"]}
    assert reasons["e3"] == "outside the publication window"
    assert payload["evidenceTable"] and payload["evidenceTable"][0]["evidenceId"] == "e1"
    assert payload["evidenceTable"][0]["claim"] and payload["evidenceTable"][0]["locator"]
    assert payload["evidenceTable"][0]["method"] != "UNAVAILABLE"


@pytest.mark.asyncio
async def test_lit_review_engine_run_attaches_report(tmp_path):
    from harness.research.web_engine import ResearchEngine
    from harness.research.web_store import EvidenceStore

    class Bridge:
        async def fetch(self, capability: str, params: dict[str, Any]) -> dict[str, Any]:
            if capability == "web_search":
                return {"status": "OK", "provider": "fake", "results": [
                    {"title": "Paper One", "url": "https://arxiv.org/abs/2401.00001", "snippet": "retrieval",
                     "publishedAt": "2024-01-01T00:00:00+00:00"},
                ]}
            if capability == "web_fetch":
                return {"status": "OK", "url": params["url"], "title": "Paper One",
                        "text": "We propose a new retrieval method and evaluate it on benchmarks. Limitations remain for small samples."}
            return {"status": "UNAVAILABLE"}

    store = EvidenceStore(AgentMemoryStore(str(tmp_path / "m.db")))
    engine = ResearchEngine(bridge=Bridge(), store=store)
    result = await engine.run(ResearchRequest(
        question="retrieval methods", researchMode="lit_review", minSources=1,
        pointInTime="2025-01-01", literatureProtocol={"yearFrom": 2020, "dateTo": 2025},
    ))
    assert result.report is not None
    assert result.report["literatureReview"]["screening"]["included"] >= 1
    assert any(s["heading"] == "Included papers — evidence table" for s in result.report["sections"])
    assert store.get_report(result.researchId) is not None



@pytest.mark.asyncio
async def test_experiment_mutations_are_effect_gated_and_classified():
    from harness.code import policy
    from harness.experiments.authorizers import EXPERIMENT_APPROVAL_KIND, make_experiment_authorizer
    from harness.experiments.tools import register_experiment_tools
    from harness.mcp.approvals import args_digest
    from harness.security.classification import classify_tool, effect_tool_names
    from harness.security.models import Permission

    registry = ToolRegistry()
    register_experiment_tools(registry)
    writes = set(policy.EXPERIMENT_WRITE_TOOLS)
    for name in writes:
        tool = registry.get(name)
        assert tool is not None and tool.permission == "write", name
        assert tool.effect == "write", name
        assert classify_tool(name, {}) is not None, name
    assert set(policy.EXPERIMENT_WRITE_TOOLS) <= effect_tool_names()
    for name in ("experiment_get", "experiment_tree", "experiment_metrics", "experiment_view_get", "swarm_get"):
        tool = registry.get(name)
        assert tool is not None and tool.permission == "read" and tool.effect is None, name
    action, resource, permission = classify_tool("experiment_run", {"experimentId": "exp_1"})
    assert action == "code.write" and resource == "exp_1" and permission is Permission.WRITE

    class _Approvals:
        def __init__(self):
            self.requests: list[dict[str, Any]] = []
            self.approved: set[str] = set()

        def consume_kind(self, *, kind, request_key, digest, workspace_id=None):
            if digest in self.approved:
                self.approved.discard(digest)
                return {"id": "ap_1"}
            return None

        def request_kind(self, **kwargs):
            self.requests.append(kwargs)
            return {"id": "ap_1"}

    allowed_calls: list[str] = []

    async def inner(tool, args, ctx):
        allowed_calls.append(str(getattr(tool, "name", "")))
        return True

    approvals = _Approvals()
    authorizer = make_experiment_authorizer(approvals, run_id="run_1", workspace_id="ws_1", inner=inner)
    tool = SimpleNamespace(name="experiment_run", effect="write", permission="write")
    args = {"experimentId": "exp_1", "command": ["python", "train.py"]}

    class _Ctx:
        pause_for_approval = False
        effect_authorized_digest = None

    ctx = _Ctx()
    assert await authorizer(tool, args, ctx) is False
    assert approvals.requests and approvals.requests[-1]["kind"] == EXPERIMENT_APPROVAL_KIND
    digest = args_digest({"tool": "experiment_run", "args": args})
    assert approvals.requests[-1]["digest"] == digest
    approvals.approved.add(digest)
    assert await authorizer(tool, args, ctx) is True
    assert ctx.effect_authorized_digest == digest
    # Same single-use digest is refused on a fresh call scope.
    ctx2 = _Ctx()
    assert await authorizer(tool, args, ctx2) is False
    # Already-authorized same call scope passes without a second consume.
    assert await authorizer(tool, args, ctx) is True
    # A read/non-owned tool delegates to the rest of the chain.
    read_tool = SimpleNamespace(name="experiment_get", permission="read")
    assert await authorizer(read_tool, {"experimentId": "exp_1"}, ctx) is True
    assert allowed_calls == ["experiment_get"]
    # No approval store: refused, never implicitly authorized.
    no_store = make_experiment_authorizer(None, run_id="r", workspace_id="ws")
    assert await no_store(tool, args, _Ctx()) is False
    assert await no_store(read_tool, {}, _Ctx()) is False

def test_experiment_tools_registered_and_routes_work(tmp_path, monkeypatch):
    from harness import deps
    from harness.routers import experiments as routes
    from harness.experiments.tools import register_experiment_tools

    registry = ToolRegistry()
    added = register_experiment_tools(registry)
    assert "experiment_create" in added and registry.get("experiment_run") is not None
    assert register_experiment_tools(registry) == []

    host = _host(tmp_path)
    svc = ExperimentService(host)
    host.experiments = svc
    host.swarms = SwarmService(host, store=svc.store)
    monkeypatch.setattr(routes, "service", host)

    app = FastAPI()
    app.include_router(routes.router)
    client = TestClient(app)
    r = client.post("/experiments", json={"name": "Baseline", "hypothesis": "h"})
    assert r.status_code == 200, r.text
    exp_id = r.json()["experiment"]["id"]
    log = tmp_path / "m.log"
    log.write_text("accuracy=0.9\n", encoding="utf-8")
    svc._backend_override = _FakeBackend()
    r = client.post(f"/experiments/{exp_id}/run", json={"command": ["python", "-c", "print(1)"], "execute": False})
    assert r.status_code == 200
    run_id = r.json()["run"]["id"]
    r = client.post(f"/experiments/{exp_id}/metrics", json={
        "runId": run_id, "name": "accuracy", "value": 0.9, "locator": {"path": str(log), "line": 1},
    })
    assert r.status_code == 200, r.text
    r = client.post(f"/experiments/{exp_id}/views", json={"name": "acc", "kind": "table"})
    assert r.status_code == 200
    r = client.get(f"/experiments/{exp_id}/views/acc")
    assert r.status_code == 200 and r.json()["view"]["compiled"]["metricsCount"] == 1
    r = client.post("/experiments/swarm/sessions", json={"name": "s", "objective": "o", "roster": ["a"]})
    assert r.status_code == 200
    sid = r.json()["session"]["id"]
    assert client.post(f"/experiments/swarm/sessions/{sid}/start").status_code == 400
    assert client.post(f"/experiments/swarm/sessions/{sid}/approve", json={"approvedBy": "me"}).status_code == 200
    assert client.post(f"/experiments/swarm/sessions/{sid}/start").status_code == 200
