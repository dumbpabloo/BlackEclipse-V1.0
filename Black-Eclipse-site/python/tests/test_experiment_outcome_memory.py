"""Tests for Phase 4: derived experiment-outcome memory (`experiments/outcome_memory.py`)."""

from __future__ import annotations

from harness.experiments.outcome_memory import format_memory_context, query_research_memory


class _FakeExperimentStore:
    def __init__(self, exps, metrics, runs):
        self._exps = exps
        self._metrics = metrics
        self._runs = runs

    def list_experiments(self, root_id=None, include_archived=False):
        return [e for e in self._exps if root_id is None or e.get("rootId") == root_id]

    def list_metrics(self, exp_id, ok_only=True, limit=12):
        ms = self._metrics.get(exp_id, [])
        if ok_only:
            ms = [m for m in ms if m.get("status") == "OK"]
        return ms[:limit]

    def list_runs(self, exp_id, limit=4):
        return self._runs.get(exp_id, [])[:limit]


def test_outcome_memory_separates_verified_wins_and_refuted_failures():
    store = _FakeExperimentStore(
        exps=[
            {
                "id": "exp_win",
                "name": "vol_scaled_mom",
                "hypothesis": "Volatility-scaled 20d momentum improves Sharpe",
                "status": "COMPLETED",
                "metadata": {"arm": "factor"},
                "updatedAt": "2026-12-28T10:00:00Z",
            },
            {
                "id": "exp_unverified",
                "name": "unverified_mom",
                "hypothesis": "Momentum without verified metric must not appear as win",
                "status": "COMPLETED",
                "metadata": {"arm": "factor"},
                "updatedAt": "2026-12-28T11:00:00Z",
            },
            {
                "id": "exp_leaky",
                "name": "leaky_shift_mom",
                "hypothesis": "Momentum with shift(-1)",
                "status": "FAILED",
                "metadata": {
                    "arm": "factor",
                    "stagedEval": {"passed": False, "failureSignature": "lint:LA001", "nextDebugHint": "Remove shift(-1)"},
                },
                "updatedAt": "2026-12-28T12:00:00Z",
            },
        ],
        metrics={
            "exp_win": [{"name": "netSharpe", "value": 1.85, "status": "OK"}],
            "exp_unverified": [{"name": "netSharpe", "value": 9.99, "status": "UNAVAILABLE"}],
            "exp_leaky": [],
        },
        runs={},
    )

    pack = query_research_memory(store, "momentum", arm="factor")
    assert [w["experimentId"] for w in pack["wins"]] == ["exp_win"]
    assert [f["experimentId"] for f in pack["failures"]] == ["exp_leaky"]
    assert "lint:LA001" in pack["failures"][0]["failureReason"]

    formatted = format_memory_context(pack, max_chars=2000)
    assert '<experiment-memory advisory="true">' in formatted
    assert "exp_win" in formatted
    assert "exp_unverified" not in formatted


def test_outcome_memory_merges_quant_experiments_with_honest_provenance():
    pack = query_research_memory(
        None,
        query="",
        quant_experiments=[
            {
                "id": "q_1",
                "strategyId": "v_multi_cap",
                "kind": "backtest",
                "symbols": ["BTCUSD", "ETHUSD"],
                "status": "OK",
                "metrics": {"sharpe": 1.725, "trades": 114, "maxDrawdown": -0.269},
                "createdAt": "2026-12-28T10:00:00Z",
            },
            {
                "id": "q_vacuous",
                "strategyId": "zero_trade_strat",
                "kind": "backtest",
                "symbols": ["SPY"],
                "status": "OK",
                "metrics": {"sharpe": None, "trades": 0},
                "createdAt": "2026-12-28T11:00:00Z",
            },
        ],
    )
    assert [w["experimentId"] for w in pack["wins"]] == ["q_1"]
    assert pack["wins"][0]["provenance"] == "quant_run_record"
    assert [f["experimentId"] for f in pack["failures"]] == ["q_vacuous"]
    assert pack["failures"][0]["failureReason"] == "SIGNAL_NEVER_FIRED"
    assert pack["chartData"]["topStrategies"][0]["sharpe"] == 1.725
    assert pack["chartData"]["failureCounts"]["SIGNAL_NEVER_FIRED"] == 1
