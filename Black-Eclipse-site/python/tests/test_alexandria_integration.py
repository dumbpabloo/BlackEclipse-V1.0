"""Tests for Firecrawl Alexandria integration + self-hosted Firecrawl separation."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from harness.research.alexandria_evidence import to_evidence
from harness.research.stock_research_workflow import run_stock_research_dossier
from harness.research.web_pricing import CostLedger, FREE_PROVIDERS
from harness.retrieval.alexandria import (
    AlexandriaClient,
    AlexandriaSource,
    resolve_eodhd_symbol,
)
from harness.retrieval.authority import AUTHORITY
from harness.retrieval.contract import FinancialRetrievalRequest
from harness.retrieval.registry import build_default_registry
from harness.retrieval.sources import SourceOutcome


class _FakeBridge:
    def __init__(self, responses=None):
        self.responses = responses or {}
        self.calls = []

    async def fetch(self, capability, params):
        self.calls.append((capability, params))
        handler = self.responses.get(capability)
        if callable(handler):
            return handler(params)
        return handler or {"status": "UNAVAILABLE", "error": "unmocked"}


def test_registry_declares_free_and_paid_firecrawl_separately():
    reg = build_default_registry()
    alex = reg.get("ALEXANDRIA")
    self_hosted = reg.get("FIRECRAWL_SELF_HOSTED")
    assert alex is not None
    assert self_hosted is not None
    assert alex.credential_ref == "FIRECRAWL_API_KEY"
    assert alex.rate_limit.cost_tier == "paid"
    assert self_hosted.credential_ref == "FIRECRAWL_SELF_HOSTED_URL"
    assert self_hosted.rate_limit.cost_tier == "free"
    assert "firecrawl-self-hosted" in FREE_PROVIDERS


def test_authority_prefers_free_native_sources_before_alexandria():
    assert AUTHORITY["financial_statements"].candidates[0] == "SEC"
    assert "ALEXANDRIA" in AUTHORITY["financial_statements"].candidates
    assert AUTHORITY["historical_prices"].candidates[0] == "LIVE_STRUCTURED"
    assert "ALEXANDRIA" in AUTHORITY["historical_prices"].candidates
    assert AUTHORITY["short_interest"].candidates == ("ALEXANDRIA",)
    assert AUTHORITY["dark_pool"].candidates == ("ALEXANDRIA",)


def test_eodhd_global_symbol_mapping():
    assert resolve_eodhd_symbol("AAPL", "US") == "AAPL.US"
    assert resolve_eodhd_symbol("SHEL", "UK") == "SHEL.LSE"
    assert resolve_eodhd_symbol("SAP", "DE") == "SAP.XETRA"
    assert resolve_eodhd_symbol("7203", "JP") == "7203.T"
    assert resolve_eodhd_symbol("PETR4", "BR") == "PETR4.SA"
    assert resolve_eodhd_symbol("ALREADY.HK", "US") == "ALREADY.HK"


def test_alexandria_discovery_caching_and_credit_budget():
    async def _run():
        exec_count = 0

        def _exec_handler(params):
            nonlocal exec_count
            exec_count += 1
            return {
                "status": "OK",
                "provider": params["provider"],
                "capability": params["capability"],
                "creditsUsed": 10,
                "content": {"ok": True},
                "metadata": {"sourceUrl": "https://example.com/data"},
                "retrievedAt": "2026-12-18T12:00:00Z",
            }

        bridge = _FakeBridge(
            {
                "alexandria_discover": {
                    "status": "OK",
                    "creditsUsed": 0,
                    "tools": [
                        {
                            "provider": "finra",
                            "capability": "short-interest",
                            "description": "FINRA short interest",
                            "inputSchema": {"required": ["symbol"], "properties": {"symbol": {"type": "string"}}},
                            "creditsCost": 10,
                        }
                    ],
                },
                "alexandria_execute": _exec_handler,
            }
        )
        client = AlexandriaClient(bridge, max_credits_per_run=15)

        d1 = await client.discover("short interest")
        d2 = await client.discover("short interest")
        assert d1["status"] == "OK"
        assert d2.get("cached") is True

        # Missing required option is refused before spending credits.
        bad = await client.execute("finra", "short-interest", {})
        assert bad["status"] == "UNAVAILABLE"
        assert bad["failureClass"] == "invalid_request"

        # First valid call spends 10 credits.
        r1 = await client.execute("finra", "short-interest", {"symbol": "AAPL"})
        assert r1["status"] == "OK"
        assert client.ledger.credits_used == 10

        # Identical second call hits cache and spends 0 credits.
        r2 = await client.execute("finra", "short-interest", {"symbol": "AAPL"})
        assert r2["status"] == "OK"
        assert r2.get("cached") is True
        assert exec_count == 1
        assert client.ledger.credits_used == 10

        # A different call costing 10 exceeds the 15-credit cap.
        r3 = await client.execute("finra", "short-interest", {"symbol": "MSFT"})
        assert r3["status"] == "UNAVAILABLE"
        assert r3.get("code") == "credit_budget_exceeded"

    asyncio.run(_run())


def test_us_only_guard_refuses_non_us_finra_and_sec():
    async def _run():
        src = AlexandriaSource(_FakeBridge())
        req = FinancialRetrievalRequest(
            objective="short interest",
            dataType="short_interest",
            ticker="SHEL",
            market="UK",
        )
        assert src.available(req) is False
        outcome = await src.retrieve(req)
        assert outcome.status == "UNAVAILABLE"
        assert "US issuers only" in (outcome.error or "")

    asyncio.run(_run())


def test_point_in_time_enforcement_and_cost_ledger():
    payload = {
        "status": "OK",
        "provider": "sec",
        "capability": "filings/10-k",
        "content": "Annual filing revenue 100",
        "creditsUsed": 2,
        "metadata": {
            "sourceUrl": "https://sec.gov/Archives/edgar/data/1/10k.htm",
            "publishedAt": "2026-10-15T00:00:00Z",
        },
        "retrievedAt": "2026-12-18T12:00:00Z",
    }
    ev_ok, rej_ok = to_evidence(payload, as_of="2026-11-01T00:00:00Z")
    assert ev_ok is not None
    assert rej_ok is None
    assert ev_ok.contentTrust == "UNTRUSTED"

    ev_future, rej_future = to_evidence(payload, as_of="2026-09-01T00:00:00Z")
    assert ev_future is None
    assert rej_future is not None and "point-in-time rejected" in rej_future

    ledger = CostLedger()
    ledger.record("firecrawl-self-hosted", kind="fetch", count=3)
    ledger.record_credits("sec", 2)
    snap = ledger.snapshot()
    assert snap["estimatedCost"] == 0.0
    assert snap["cloudCredits"] == 2.0


def test_end_to_end_stock_research_dossier_workflow():
    class _StubResult:
        def __init__(self, status, objects=None):
            self.status = status
            self.objects = objects or []
            self.conflicts = []
            self.warnings = []

    class _StubSource:
        def __init__(self, source):
            self.source = source
            self.url = "https://example.com"
            self.title = source
            self.retrievedAt = "2026-12-18T12:00:00Z"

    class _StubObj:
        def __init__(self, name, value, source, raw=None, published_at=None):
            self.name = name
            self.value = value
            self.source = _StubSource(source)
            self.raw = raw or {}
            self.publishedAt = published_at

    class _StubLayer:
        def __init__(self):
            self._sources = {}

        async def retrieve(self, req):
            if req.dataType == "historical_prices":
                bars = [
                    {"date": f"2026-11-{d:02d}", "close": 100.0 + d}
                    for d in range(1, 25)
                ]
                return _StubResult("OK", [_StubObj("bars", bars, "LIVE_STRUCTURED")])
            if req.dataType == "macro_series":
                return _StubResult("OK", [_StubObj("DGS10", 4.2, "FRED")])
            if req.dataType == "short_interest":
                return _StubResult(
                    "OK",
                    [
                        _StubObj(
                            "finra/short-interest",
                            {"shortInterest": 12345},
                            "ALEXANDRIA:finra",
                            raw={"provider": "finra", "capability": "short-interest", "billingMode": "cloud_credits", "creditsUsed": 2, "cached": False},
                            published_at="2026-12-01T00:00:00Z",
                        )
                    ],
                )
            return _StubResult("UNAVAILABLE")

    async def _run():
        dossier = await run_stock_research_dossier(
            ticker="AAPL",
            market="US",
            layer=_StubLayer(),
            as_of="2026-12-18T00:00:00Z",
            include_alexandria=True,
        )
        assert dossier["instrument"] == {"symbol": "AAPL", "market": "US"}
        assert dossier["sections"]["history"]["status"] == "OK"
        assert dossier["sections"]["short_interest"]["status"] == "OK"
        assert len(dossier["evidenceIds"]) == 1
        assert dossier["costBreakdown"]["cloudCreditsUsed"] == 2.0
        assert "live_structured" in dossier["costBreakdown"]["freeProvidersUsed"]
        assert "quantitativeAnalysis" in dossier

    asyncio.run(_run())
