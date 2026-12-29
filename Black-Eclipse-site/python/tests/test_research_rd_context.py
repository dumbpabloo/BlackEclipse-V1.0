"""Tests for `research_mode/rd_context.py` (Bandit + Tree + Outcome Memory wiring)."""

from __future__ import annotations

from types import SimpleNamespace

from harness.research_mode.rd_context import build_rd_work_context


class _FakeStore:
    def __init__(self, exps, metrics):
        self._exps = exps
        self._metrics = metrics

    def list_experiments(self, root_id=None, include_archived=False):
        return list(self._exps)

    def list_metrics(self, exp_id, ok_only=True, limit=12):
        return [m for m in self._metrics.get(exp_id, []) if not ok_only or m.get("status") == "OK"][:limit]

    def list_runs(self, exp_id, limit=4):
        return []


def test_build_rd_work_context_injects_memory_bandit_and_tree_guidance():
    exps = [
        {
            "id": "e1",
            "rootId": "e1",
            "parentId": None,
            "name": "mom_factor",
            "hypothesis": "20d momentum factor",
            "status": "COMPLETED",
            "metadata": {"arm": "factor"},
            "updatedAt": "2026-12-28T10:00:00Z",
        },
        {
            "id": "e2",
            "rootId": "e2",
            "parentId": None,
            "name": "mr_model",
            "hypothesis": "mean reversion momentum model",
            "status": "COMPLETED",
            "metadata": {"arm": "model"},
            "updatedAt": "2026-12-28T11:00:00Z",
        },
    ]
    metrics = {
        "e1": [{"name": "netSharpe", "value": 1.6, "status": "OK"}],
        "e2": [{"name": "netSharpe", "value": 1.2, "status": "OK"}],
    }
    host = SimpleNamespace(experiments=SimpleNamespace(store=_FakeStore(exps, metrics)))
    research = {
        "id": "res_1",
        "goal": "improve momentum strategy",
        "workTurns": 10,
        "budget": {
            "maxWorkTurns": 12,
            "treeStrategy": "puct_mcts",
            "maxParallelTraces": 2,
            "quantCoOpt": True,
        },
        "usage": {},
    }

    ctx = build_rd_work_context(host, research)
    assert '<experiment-memory advisory="true">' in ctx
    assert '<rd-guidance advisory="true">' in ctx
    assert "banditRecommendation" in ctx
    assert "treeSelection" in ctx
    assert "mergeRecommendation" in ctx
    assert "quantBandit" in research["usage"]
    assert research["usage"]["lastBanditExpId"] == "e2"
    assert research["usage"]["quantBandit"]["pulls"]["model"] == 1

    # Calling again without new experiments does not double-count e2
    build_rd_work_context(host, research)
    assert research["usage"]["quantBandit"]["pulls"]["model"] == 1
