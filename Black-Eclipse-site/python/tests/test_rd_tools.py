"""Tests for Workstream 2: first-class read-only R&D tools on ToolRegistry."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from harness.agents import EXPERIMENT_TOOLS
from harness.experiments.rd_tools import RD_TOOLS, register_rd_tools
from harness.tools import ToolContext, ToolRegistry


class _FakeStore:
    def list_experiments(self, root_id=None, include_archived=False):
        return [
            {
                "id": "exp_1",
                "rootId": "exp_1",
                "parentId": None,
                "name": "vol_mom",
                "hypothesis": "vol-scaled momentum",
                "status": "COMPLETED",
                "metadata": {"arm": "factor"},
                "updatedAt": "2026-12-28T10:00:00Z",
            }
        ]

    def list_metrics(self, exp_id, ok_only=True, limit=12):
        return [{"name": "netSharpe", "value": 1.65, "status": "OK"}]

    def list_runs(self, exp_id, limit=4):
        return []


def test_rd_tools_registered_allowlisted_and_executable():
    for name in RD_TOOLS:
        assert name in EXPERIMENT_TOOLS

    reg = ToolRegistry()
    host = SimpleNamespace(experiments=SimpleNamespace(store=_FakeStore()))
    added = register_rd_tools(reg, host)
    assert set(added) == set(RD_TOOLS)
    ctx = ToolContext(run_id="run_test", session_id="chat_test", log=lambda *_a, **_k: None)

    # 1. quant_evolve_eval catches shift(-1) instantly
    r1 = asyncio.run(
        reg.execute(
            "quant_evolve_eval",
            "call_1",
            {"source": "def sig(df):\n    return df['close'].shift(-1)\n"},
            ctx,
        )
    )
    assert r1.data["status"] == "FAILED"
    assert r1.data["failedStage"] == "lint"
    assert r1.data["failureSignature"] == "lint:LA001"

    # 2. hypothesis_spec_validate validates strict schema
    r2 = asyncio.run(
        reg.execute(
            "hypothesis_spec_validate",
            "call_2",
            {
                "spec": {
                    "title": "Vol momentum",
                    "thesis": "Inverse vol scaling improves Sharpe",
                    "arm": "factor",
                    "falsification": {"primaryMetric": "netSharpe", "minDsr": 0.8},
                    "codingSketch": {"arm": "factor", "targetFiles": ["f.py"]},
                }
            },
            ctx,
        )
    )
    assert r2.data["status"] == "OK"
    assert r2.data["summary"]["primaryMetric"] == "netSharpe"

    # 3. experiment_memory_search returns unified wins + chartData
    r3 = asyncio.run(reg.execute("experiment_memory_search", "call_3", {"query": "momentum"}, ctx))
    assert r3.data["status"] == "OK"
    assert r3.data["wins"][0]["provenance"] == "verified_locator"
    assert r3.data["chartData"]["topStrategies"][0]["sharpe"] == 1.65

    # 4. experiment_tree_decide returns PUCT selection + bandit preview
    r4 = asyncio.run(
        reg.execute("experiment_tree_decide", "call_4", {"strategy": "puct_mcts", "maxParallelTraces": 2}, ctx)
    )
    assert r4.data["status"] == "OK"
    assert r4.data["selection"]["isNewRoot"] is True
    assert r4.data["banditPreview"]["arm"] in ("factor", "model")
