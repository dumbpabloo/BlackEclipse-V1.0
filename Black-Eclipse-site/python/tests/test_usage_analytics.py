"""Usage analytics roll-ups over the persisted ModelRequest ledger."""

from __future__ import annotations

import os
import tempfile

from harness.model_runtime.store import ModelRuntimeStore
from harness.persistence import AgentMemoryStore


def _store():
    directory = tempfile.mkdtemp(prefix="be-usage-analytics-")
    host = AgentMemoryStore(os.path.join(directory, "agent-memory.db"))
    return host, ModelRuntimeStore(host)


def _record(store: ModelRuntimeStore, **overrides):
    base = {
        "requestId": "m1",
        "provider": "openai",
        "model": "gpt-4o-mini",
        "task": "agent",
        "success": True,
        "inputTokens": 1000,
        "outputTokens": 200,
        "cachedTokens": 400,
        "totalTokens": 1200,
        "latencyMs": 1500.0,
    }
    base.update(overrides)
    store.record_model_request(base)


def test_analytics_rolls_up_tokens_models_tasks_and_cache() -> None:
    host, store = _store()
    try:
        _record(store, requestId="a", cost={"totalCost": 0.02, "currency": "USD", "kind": "per_token"})
        _record(
            store,
            requestId="b",
            provider="ollama",
            model="llama3.1",
            task="summarization",
            success=False,
            errorClass="timeout",
            inputTokens=0,
            outputTokens=0,
            cachedTokens=0,
            totalTokens=0,
            latencyMs=400.0,
        )
        analytics = store.usage_analytics(30)

        totals = analytics["totals"]
        assert totals["requests"] == 2
        assert totals["successful"] == 1
        assert totals["failed"] == 1
        assert totals["totalTokens"] == 1200
        assert totals["cachedTokens"] == 400
        assert totals["pricedRequests"] == 1
        assert totals["unpricedRequests"] == 1
        assert totals["costTotal"] == 0.02

        # One continuous day per day in the window, today included.
        assert len(analytics["byDay"]) >= 30
        assert sum(d["requests"] for d in analytics["byDay"]) == 2

        by_model = {f"{r['provider']}/{r['model']}": r for r in analytics["byModel"]}
        assert by_model["openai/gpt-4o-mini"]["costTotal"] == 0.02
        # Unpriced model stays None, never 0.
        assert by_model["ollama/llama3.1"]["costTotal"] is None
        assert by_model["ollama/llama3.1"]["unpricedRequests"] == 1

        by_provider = {r["provider"]: r for r in analytics["byProvider"]}
        assert by_provider["openai"]["totalTokens"] == 1200
        assert by_provider["ollama"]["failed"] == 1

        by_task = {r["task"]: r for r in analytics["byTask"]}
        assert by_task["agent"]["requests"] == 1
        assert by_task["summarization"]["failed"] == 1

        assert len(analytics["byHour"]) == 24
        assert sum(h["requests"] for h in analytics["byHour"]) == 2
        assert sum(b["count"] for b in analytics["latencyBuckets"]) == 2
        assert analytics["errors"] == [{"errorClass": "timeout", "count": 1}]
    finally:
        host.close()


def test_analytics_all_unpriced_reports_no_cost_total() -> None:
    host, store = _store()
    try:
        _record(store, requestId="a")
        analytics = store.usage_analytics(7)
        assert analytics["windowDays"] == 7
        assert analytics["totals"]["pricedRequests"] == 0
        assert analytics["totals"]["costTotal"] is None
        assert analytics["totals"]["unpricedRequests"] == 1
        assert all(d["costTotal"] is None for d in analytics["byDay"])
    finally:
        host.close()


def test_analytics_empty_ledger_is_zeros_not_errors() -> None:
    host, store = _store()
    try:
        analytics = store.usage_analytics(30)
        assert analytics["totals"]["requests"] == 0
        assert analytics["totals"]["avgLatencyMs"] is None
        assert analytics["totals"]["p50LatencyMs"] is None
        assert analytics["totals"]["p95LatencyMs"] is None
        assert analytics["byModel"] == []
        assert analytics["errors"] == []
        assert all(d["requests"] == 0 for d in analytics["byDay"])
    finally:
        host.close()
