"""Agent tools for free self-hosted Firecrawl and gateway-routed financial research.

All tools register on Eclipse's ONE `ToolRegistry` and are read-only.
  * Gateway-routed domain tools: `financial_get_filings`, `financial_get_transcripts`,
    `financial_get_ownership`, `financial_get_microstructure`, `financial_get_analyst_ratings`.
  * Free self-hosted scraping: `firecrawl_scrape`, `firecrawl_map`.
  * End-to-end dossier: `financial_stock_research`.
"""

from __future__ import annotations

from typing import Any

from ..retrieval.contract import FinancialRetrievalRequest
from ..tools import ToolContext, ToolDefinition, ToolRegistry
from .stock_research_workflow import run_stock_research_dossier

FIRECRAWL_TOOLS: tuple[str, ...] = (
    "financial_get_filings",
    "financial_get_transcripts",
    "financial_get_ownership",
    "financial_get_microstructure",
    "financial_get_analyst_ratings",
    "firecrawl_scrape",
    "firecrawl_map",
    "financial_stock_research",
)


def _get_layer(ctx: ToolContext):
    from ..retrieval_tools import _layer  # noqa: PLC0415

    return _layer(ctx)


def _get_evidence_store(ctx: ToolContext):
    from .web_tools import _store  # noqa: PLC0415

    return _store(ctx)


async def _gateway_tool(
    data_type: str,
    label: str,
    args: dict[str, Any],
    ctx: ToolContext,
) -> tuple[str, Any]:
    symbol = str(args.get("symbol") or args.get("ticker") or "").strip().upper()
    if not symbol:
        return f"symbol is required for {label}.", {"status": "ERROR", "error": "symbol is required"}
    market = str(args.get("market") or "US").strip().upper()
    as_of = str(args.get("as_of")).strip() if args.get("as_of") else None
    layer = _get_layer(ctx)
    req = FinancialRetrievalRequest(
        objective=f"{label} for {market}:{symbol}",
        dataType=data_type,  # type: ignore[arg-type]
        instrument=symbol,
        market=market,
        asOf=as_of,
    )
    res = await layer.retrieve(req)
    data = res.model_dump() if hasattr(res, "model_dump") else {"status": getattr(res, "status", "UNAVAILABLE")}
    status = getattr(res, "status", "UNAVAILABLE")
    count = len(getattr(res, "objects", None) or [])
    return f"{label} for {market}:{symbol}: {status} ({count} object(s)).", data


async def financial_get_filings(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    return await _gateway_tool("sec_filings", "SEC filings", args, ctx)


async def financial_get_transcripts(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    return await _gateway_tool("earnings_transcripts", "Earnings transcripts", args, ctx)


async def financial_get_ownership(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    return await _gateway_tool("institutional_ownership", "Institutional ownership (13F)", args, ctx)


async def financial_get_microstructure(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    symbol = str(args.get("symbol") or args.get("ticker") or "").strip().upper()
    if not symbol:
        return "symbol is required.", {"status": "ERROR", "error": "symbol is required"}
    market = str(args.get("market") or "US").strip().upper()
    as_of = str(args.get("as_of")).strip() if args.get("as_of") else None
    layer = _get_layer(ctx)
    si_res = await layer.retrieve(
        FinancialRetrievalRequest(
            objective=f"short interest for {market}:{symbol}",
            dataType="short_interest",
            instrument=symbol,
            market=market,
            asOf=as_of,
        )
    )
    dp_res = await layer.retrieve(
        FinancialRetrievalRequest(
            objective=f"dark pool activity for {market}:{symbol}",
            dataType="dark_pool",
            instrument=symbol,
            market=market,
            asOf=as_of,
        )
    )
    payload = {
        "shortInterest": si_res.model_dump() if hasattr(si_res, "model_dump") else {"status": si_res.status},
        "darkPool": dp_res.model_dump() if hasattr(dp_res, "model_dump") else {"status": dp_res.status},
    }
    return (
        f"Microstructure for {market}:{symbol}: short_interest={si_res.status}, dark_pool={dp_res.status}.",
        payload,
    )


async def financial_get_analyst_ratings(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    return await _gateway_tool("analyst_ratings", "Analyst ratings", args, ctx)


async def firecrawl_scrape(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    url = str(args.get("url") or "").strip()
    if not url:
        return "url is required.", {"status": "ERROR", "error": "url is required"}
    bridge = getattr(ctx, "data_bridge", None)
    if bridge is None:
        return "Data bridge not configured.", {"status": "UNAVAILABLE", "error": "data bridge not configured"}
    formats = args.get("formats") if isinstance(args.get("formats"), list) else ["markdown"]
    res = await bridge.fetch("firecrawl_self_hosted_scrape", {"url": url, "formats": formats})
    if res.get("status") != "OK":
        return f"Self-hosted Firecrawl scrape unavailable: {res.get('error')}", res
    text = str(res.get("text") or "")
    return f"Scraped {url} via FREE self-hosted Firecrawl ({len(text)} chars, 0 credits).\n\n{text[:4000]}", res


async def firecrawl_map(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    url = str(args.get("url") or "").strip()
    if not url:
        return "url is required.", {"status": "ERROR", "error": "url is required"}
    bridge = getattr(ctx, "data_bridge", None)
    if bridge is None:
        return "Data bridge not configured.", {"status": "UNAVAILABLE", "error": "data bridge not configured"}
    params: dict[str, Any] = {"url": url, "limit": int(args.get("limit") or 50)}
    if args.get("search"):
        params["search"] = str(args["search"])
    res = await bridge.fetch("firecrawl_self_hosted_map", params)
    if res.get("status") != "OK":
        return f"Self-hosted Firecrawl map unavailable: {res.get('error')}", res
    links = res.get("links") or []
    return f"Mapped {len(links)} URL(s) on {url} via FREE self-hosted Firecrawl (0 credits).", res


async def financial_stock_research(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    ticker = str(args.get("ticker") or args.get("symbol") or "").strip().upper()
    if not ticker:
        return "ticker is required.", {"status": "ERROR", "error": "ticker is required"}
    market = str(args.get("market") or "US").strip().upper()
    as_of = str(args.get("as_of")).strip() if args.get("as_of") else None
    dossier = await run_stock_research_dossier(
        ticker=ticker,
        market=market,
        layer=_get_layer(ctx),
        as_of=as_of,
        evidence_store=_get_evidence_store(ctx),
        source_sink=getattr(ctx, "source_sink", None),
        fundamentals_override=args.get("fundamentals") if isinstance(args.get("fundamentals"), dict) else None,
        risk_free_rate_override=float(args["risk_free_rate"]) if args.get("risk_free_rate") is not None else None,
        valuation_inputs=args.get("valuation") if isinstance(args.get("valuation"), dict) else None,
    )
    cost = dossier.get("costBreakdown") or {}
    summary = (
        f"Stock research dossier for {market}:{ticker} [{dossier.get('qualityState')}] — "
        f"free={cost.get('freeProvidersUsed')}, cloudCredits={cost.get('cloudCreditsUsed')}, "
        f"evidence={len(dossier.get('evidenceIds') or [])}, conflicts={len(dossier.get('conflicts') or [])}."
    )
    return summary, dossier


def register_firecrawl_tools(registry: ToolRegistry) -> None:
    """Register free self-hosted Firecrawl + stock research tools."""
    symbol_schema = {
        "type": "object",
        "properties": {
            "symbol": {"type": "string", "description": "Ticker symbol, e.g. AAPL or SHEL."},
            "market": {"type": "string", "description": "Canonical market code (US, UK, DE, JP, HK, BR, CA, ...)."},
            "as_of": {"type": "string", "description": "Optional ISO date/timestamp for strict point-in-time filtering."},
        },
        "required": ["symbol"],
    }

    for name, desc, fn in (
        ("financial_get_filings", "Retrieve SEC EDGAR filings via the Financial Data Gateway (free native SEC first).", financial_get_filings),
        ("financial_get_transcripts", "Retrieve earnings call transcripts & guidance via the Financial Data Gateway.", financial_get_transcripts),
        ("financial_get_ownership", "Retrieve SEC 13F institutional ownership holdings (US issuers).", financial_get_ownership),
        ("financial_get_microstructure", "Retrieve FINRA short interest & dark-pool/ATS activity (US equities).", financial_get_microstructure),
        ("financial_get_analyst_ratings", "Retrieve analyst ratings, consensus & price targets.", financial_get_analyst_ratings),
    ):
        registry.register(
            ToolDefinition(
                name=name,
                description=desc,
                input_schema=symbol_schema,
                handler=fn,
                permission="read",
                risk="low",
                timeout_ms=35_000,
                parallel_safe=True,
            )
        )
    registry.register(
        ToolDefinition(
            name="firecrawl_scrape",
            description=(
                "Scrape a public web page to clean Markdown using the FREE self-hosted open-source "
                "Firecrawl Docker instance (FIRECRAWL_SELF_HOSTED_URL). Zero credits; never uses Firecrawl Cloud."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "formats": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["url"],
            },
            handler=firecrawl_scrape,
            permission="read",
            risk="low",
            timeout_ms=35_000,
            parallel_safe=True,
        )
    )
    registry.register(
        ToolDefinition(
            name="firecrawl_map",
            description=(
                "Discover URLs on a public site (e.g. IR or regulator pages) using the FREE self-hosted "
                "Firecrawl Docker instance (FIRECRAWL_SELF_HOSTED_URL). Zero credits."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "limit": {"type": "integer", "default": 50},
                    "search": {"type": "string"},
                },
                "required": ["url"],
            },
            handler=firecrawl_map,
            permission="read",
            risk="low",
            timeout_ms=35_000,
            parallel_safe=True,
        )
    )
    registry.register(
        ToolDefinition(
            name="financial_stock_research",
            description=(
                "Run an end-to-end stock research dossier: free-first baseline (JDdS/SEC/yfinance/FRED), "
                "point-in-time checks, conflict detection, deterministic quantitative analysis (ratios/valuation/risk), "
                "and source provenance breakdown."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "ticker": {"type": "string"},
                    "market": {"type": "string", "default": "US"},
                    "as_of": {"type": "string"},
                    "fundamentals": {"type": "object"},
                    "risk_free_rate": {"type": "number"},
                    "valuation": {"type": "object"},
                },
                "required": ["ticker"],
            },
            handler=financial_stock_research,
            permission="read",
            risk="low",
            timeout_ms=60_000,
            long_running=True,
        )
    )


__all__ = ["FIRECRAWL_TOOLS", "register_firecrawl_tools"]
