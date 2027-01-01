"""Bounded retrieval (2026-12-07 latency audit).

A dead source must not hold a plan open: one attempt is capped, a timeout is
retried at most once, and the whole sequential fallback chain has a budget.
"""

from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

import pytest

from harness.retrieval.layer import FinancialRetrievalLayer
from harness.retrieval.planner import STRUCTURED_LIVE, STRUCTURED_VAULT
from harness.retrieval.contract import FinancialRetrievalRequest
from harness.retrieval.sources import SourceOutcome


class _Source:
    def __init__(self, name: str, delay: float) -> None:
        self.name = name
        self.delay = delay
        self.calls = 0
        self.dataTypes = ("current_quote",)

    def available(self, request) -> bool:  # noqa: ANN001
        return True

    async def retrieve(self, request) -> SourceOutcome:  # noqa: ANN001
        self.calls += 1
        await asyncio.sleep(self.delay)
        return SourceOutcome(source=self.name, status="OK")


def _layer(**kwargs) -> FinancialRetrievalLayer:
    return FinancialRetrievalLayer(bridge=None, **kwargs)


def _request() -> FinancialRetrievalRequest:
    return FinancialRetrievalRequest(
        objective="quote", dataType="current_quote", instrument="AAPL",
    )


@pytest.mark.asyncio
async def test_one_source_attempt_is_capped():
    layer = _layer(source_timeout_s=0.02)
    slow = _Source(STRUCTURED_VAULT, delay=5.0)
    started = time.monotonic()
    outcome = await layer._retrieve_one(slow, _request())
    elapsed = time.monotonic() - started
    assert elapsed < 0.5, elapsed
    assert outcome.status in ("UNAVAILABLE", "ERROR")
    assert "timed out" in (outcome.error or "")


@pytest.mark.asyncio
async def test_a_timeout_is_retried_at_most_once():
    layer = _layer(source_timeout_s=0.02, max_retries=1)
    slow = _Source(STRUCTURED_VAULT, delay=5.0)
    started = time.monotonic()
    await layer._retrieve_one(slow, _request())
    elapsed = time.monotonic() - started
    assert slow.calls == 2, "one retry, not the old two"
    assert elapsed < 0.5, elapsed


@pytest.mark.asyncio
async def test_a_recently_timed_out_source_is_skipped_next_time():
    layer = _layer(source_timeout_s=0.02, max_retries=0)
    slow = _Source(STRUCTURED_VAULT, delay=5.0)
    fast = _Source(STRUCTURED_LIVE, delay=0.0)
    layer._sources = {STRUCTURED_VAULT: slow, STRUCTURED_LIVE: fast}
    plan = SimpleNamespace(
        sources=[STRUCTURED_VAULT, STRUCTURED_LIVE], warnings=[], routes_skipped=[],
    )
    await layer._execute_single(_request(), plan)
    assert slow.calls == 1
    second = await layer._execute_single(_request(), plan)
    assert slow.calls == 1, "a recent transient failure is not retried on the next step"
    assert fast.calls == 2
    assert any(d.get("category") == "recently_unavailable" for d in second.diagnostics)

    layer = _layer(source_timeout_s=0.05, plan_budget_s=0.03, max_retries=0)
    slow = _Source(STRUCTURED_VAULT, delay=5.0)
    fast = _Source(STRUCTURED_LIVE, delay=0.0)
    layer._sources = {STRUCTURED_VAULT: slow, STRUCTURED_LIVE: fast}
    plan = SimpleNamespace(
        sources=[STRUCTURED_VAULT, STRUCTURED_LIVE], warnings=[], routes_skipped=[],
    )
    started = time.monotonic()
    result = await layer._execute_single(_request(), plan)
    elapsed = time.monotonic() - started
    assert elapsed < 0.5, elapsed
    assert fast.calls == 0, "the plan budget must stop the next source"
    assert result.status == "UNAVAILABLE"
    assert any("budget" in str(d.get("detail", "")) for d in result.diagnostics)


def test_durable_replay_enforces_freshness_ttl():
    import datetime as dt
    from harness.retrieval.contract import FinancialRetrievalResult

    stale_ts = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=3)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    fresh_ts = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    class _FakeStore:
        def __init__(self, retrieved_at: str) -> None:
            self._retrieved_at = retrieved_at

        def get_retrieval(self, _key: str):
            res = FinancialRetrievalResult(
                status="OK",
                objective="fundamentals",
                dataType="financial_statements",
                instrument="AAPL",
                freshness="slow",
                quality="valid",
                data={"revenue": 100},
                retrievedAt=self._retrieved_at,
            )
            return {"result": res.model_dump(mode="json"), "retrievedAt": self._retrieved_at}

    req = FinancialRetrievalRequest(
        objective="fundamentals", dataType="financial_statements", instrument="AAPL",
    )
    stale_layer = _layer(store=_FakeStore(stale_ts))
    assert stale_layer._recall_durable(req) is None, "stale durable record must not replay past TTL"

    fresh_layer = _layer(store=_FakeStore(fresh_ts))
    replayed = fresh_layer._recall_durable(req)
    assert replayed is not None
    assert replayed.cached is True
    assert replayed.data == {"revenue": 100}
