"""Unit tests for Tier 1 declarative self-repair tools, approval consumers, and authority paths."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from harness.agents import CHAT_CODE_TOOLS, CODE_AGENT_TOOLS, ECLIPSE_AGENT
from harness.code import selfhost
from harness.evolution import tools as evo_tools
from harness.evolution.adapters import AdapterRegistry, PromptSectionAdapter
from harness.evolution.runtime import reset_assets
from harness.evolution.service import AssetEvolution
from harness.kernel.services.prompt import PromptService
from harness.routers import evolution_assets as evo_router
from harness.tools import ToolRegistry


def _make_evolution() -> AssetEvolution:
    prompt = PromptService()
    adapters = AdapterRegistry()
    adapters.register(PromptSectionAdapter(prompt, default_scope="eclipse-agent"))
    return AssetEvolution(adapters)


def test_register_evolution_tools_idempotent():
    registry = ToolRegistry()
    evo_tools.register_evolution_tools(registry)
    evo_tools.register_evolution_tools(registry)
    for name in evo_tools.EVOLUTION_TOOL_NAMES:
        assert registry.get(name) is not None


def test_finance_agent_has_only_readonly_self_repair_tools():
    for name in evo_tools.EVOLUTION_WRITE_TOOL_NAMES:
        assert name not in ECLIPSE_AGENT.tools
        assert name in CODE_AGENT_TOOLS
        assert name in CHAT_CODE_TOOLS
    for name in evo_tools.EVOLUTION_READ_TOOL_NAMES:
        assert name in ECLIPSE_AGENT.tools


def test_diagnose_propose_approve_apply_and_rollback_cycle(monkeypatch):
    reset_assets()
    evo = _make_evolution()
    monkeypatch.setattr(evo_tools, "asset_evolution", lambda: evo)
    monkeypatch.setattr(evo_router, "asset_evolution", lambda: evo)

    fake_kernel = SimpleNamespace(
        enabled=True,
        mode="active",
        active=True,
        kernel=object(),
        inspect=lambda: {"services": {"prompt": {}, "policy": {}}},
    )
    import harness.kernel.services.runtime as krt

    monkeypatch.setattr(krt, "kernel_runtime", fake_kernel)
    monkeypatch.setattr(evo_router, "kernel_runtime", fake_kernel)

    # 1. Diagnose (calls inspect once)
    diag = json.loads(asyncio.run(evo_tools._diagnose_handler({"symptom": "prompt drift"}, None)))
    assert diag["kernelActive"] is True
    assert diag["writePath"] == "tier1_approval_required"
    assert "prompt" in diag["services"]

    # 2. Propose & admit
    proposed = json.loads(
        asyncio.run(
            evo_tools._propose_handler(
                {
                    "kind": "prompt_section",
                    "target": "system.test",
                    "mutations": [{"op": "add", "content": {"text": "updated text"}}],
                    "rationale": "Fix drift",
                    "evidence_refs": ["run_123"],
                },
                None,
            )
        )
    )
    assert proposed["ok"] is True
    assert proposed["applied"] is False
    candidate_id = proposed["candidate"]["id"]
    digest = proposed["digest"]

    # 3. Request apply -> approve -> consume & apply via apply-approved route
    store: dict[str, dict] = {}

    class FakeApprovals:
        def request_kind(self, **kwargs):
            apr_id = f"apr_{len(store) + 1}"
            row = {"id": apr_id, "approved": True, "consumed": False, **kwargs}
            store[apr_id] = row
            return row

        def get(self, apr_id):
            return store.get(apr_id)

        def consume_kind(self, *, kind, request_key, digest):
            for row in store.values():
                if (
                    row["kind"] == kind
                    and row["request_key"] == request_key
                    and row["digest"] == digest
                    and row["approved"]
                    and not row["consumed"]
                ):
                    row["consumed"] = True
                    return row
            return None

    fake_service = SimpleNamespace(approvals=FakeApprovals(), store=None, rsl_loop=None)
    import harness.deps as deps

    monkeypatch.setattr(deps, "service", fake_service)
    monkeypatch.setattr(evo_router, "service", fake_service)

    req = json.loads(
        asyncio.run(
            evo_tools._request_apply_handler(
                {"candidate_id": candidate_id},
                SimpleNamespace(run_id="run_123"),
            )
        )
    )
    assert req["ok"] is True
    assert req["applyEndpoint"] == f"/evolution/assets/{candidate_id}/apply-approved"
    apr_id = req["approval"]["id"]

    # Stale digest is refused (409)
    with pytest.raises(HTTPException) as stale_exc:
        asyncio.run(
            evo_router.apply_approved(
                candidate_id,
                evo_router.ApprovedAssetActionBody(approvalId=apr_id, digest="wrong_digest"),
            )
        )
    assert stale_exc.value.status_code == 409

    # Valid approval applies live
    applied_res = asyncio.run(
        evo_router.apply_approved(
            candidate_id,
            evo_router.ApprovedAssetActionBody(
                approvalId=apr_id, digest=digest, watchKeys=["prompt_drift"],
            ),
        )
    )
    assert applied_res["ok"] is True
    assert applied_res["candidate"]["status"] == "applied"
    assert applied_res["candidate"]["watchKeys"] == ["prompt_drift"]

    # Reusing the single-use approval is refused (403)
    with pytest.raises(HTTPException) as replay_exc:
        asyncio.run(
            evo_router.apply_approved(
                candidate_id,
                evo_router.ApprovedAssetActionBody(approvalId=apr_id, digest=digest),
            )
        )
    assert replay_exc.value.status_code == 403

    # 4. Rollback tool requests approval (does NOT roll back directly!)
    rb_req = json.loads(asyncio.run(evo_tools._rollback_handler({"candidate_id": candidate_id}, None)))
    assert rb_req["ok"] is True
    assert rb_req["status"] == "awaiting_operator_approval"
    assert evo.get(candidate_id).status.value == "applied"

    # Consuming the rollback approval executes rollback
    rb_res = asyncio.run(
        evo_router.rollback_approved(
            candidate_id,
            evo_router.ApprovedAssetActionBody(
                approvalId=rb_req["approval"]["id"], digest=rb_req["digest"],
            ),
        )
    )
    assert rb_res["ok"] is True
    assert rb_res["candidate"]["status"] == "rolled_back"


def test_rsl_status_reads_live_loop_config(monkeypatch):
    fake_loop = SimpleNamespace(
        config=SimpleNamespace(mode="propose"),
        _config_source="env+persisted",
    )
    import harness.deps as deps

    monkeypatch.setattr(deps, "service", SimpleNamespace(rsl_loop=fake_loop, store=None))
    res = json.loads(asyncio.run(evo_tools._rsl_status_handler({}, None)))
    assert res["ok"] is True
    assert res["rslMode"] == "propose"
    assert res["configSource"] == "env+persisted"
    assert res["killSwitch"] == {"available": False, "killed": None}


def test_rsl_status_reports_persisted_kill_switch(monkeypatch):
    import sqlite3
    from types import SimpleNamespace

    import harness.deps as deps
    from harness.self_improvement.autonomy import AutonomyKillSwitch

    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    store = SimpleNamespace(_db=conn)
    AutonomyKillSwitch(store).pause("operator stop")

    monkeypatch.setattr(deps, "service", SimpleNamespace(rsl_loop=None, store=store))
    res = json.loads(asyncio.run(evo_tools._rsl_status_handler({}, None)))
    assert res["killSwitch"]["available"] is True
    assert res["killSwitch"]["killed"] is True
    assert res["killSwitch"]["reason"] == "operator stop"
    conn.close()


def test_propose_rejects_invalid_kind():
    out = json.loads(
        asyncio.run(
            evo_tools._propose_handler(
                {
                    "kind": "not_a_real_kind",
                    "target": "x",
                    "mutations": [{"op": "patch", "content": {}}],
                    "rationale": "bad",
                },
                None,
            )
        )
    )
    assert out["ok"] is False
    assert out["code"] == "EVOLUTION_KIND_INVALID"


def test_extended_authority_paths_are_refused():
    for path in (
        "python/harness/security/floor.py",
        "python/harness/security/gateway.py",
        "scripts/lib/update-verify.js",
    ):
        verdict = selfhost.classify_landing([path])
        assert verdict.refused is True, f"expected {path} to be refused"
        assert path in verdict.authorities
