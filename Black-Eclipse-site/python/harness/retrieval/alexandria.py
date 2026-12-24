"""Firecrawl Alexandria retrieval adapter (PAID, credit-based).

Strictly separated from free self-hosted Firecrawl scraping.
All API calls go through the Node `DataBridge` (`alexandria_discover` /
`alexandria_execute`) so `FIRECRAWL_API_KEY` never crosses into Python.

Key guarantees:
  * Free discovery: `discover()` costs 0 credits and is cached (24h TTL).
  * Credit budget guard: `execute()` checks estimated `creditsCost` against
    the run's remaining credit budget before calling the bridge.
  * Execution caching: identical `(provider, capability, options)` calls are
    cached with dataset-appropriate TTLs so repeated calls spend 0 credits.
  * Global equity awareness: maps Eclipse market/exchange codes to EODHD
    suffixes; US-only providers (SEC EDGAR, FINRA) fail honestly with
    `not_covered` for non-US tickers rather than returning wrong-issuer data.
  * Full provenance: preserves provider/capability, upstream URL, timestamps,
    and billing metadata (`cloud_credits`, `creditsUsed`).
"""

from __future__ import annotations

import hashlib
import json
import os
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from .contract import (
    FinancialRetrievalRequest,
    InstrumentIdentity,
    NormalizedFinancialObject,
    SourceReference,
)
from .sources import SourceOutcome

ALEXANDRIA_SOURCE = "ALEXANDRIA"
DEFAULT_MAX_CREDITS_PER_RUN = 25
DISCOVERY_CACHE_TTL_S = 24 * 3600
# Hard cap for the client's discovery/execution caches (values can be large).
_CACHE_MAX = 64

# Canonical Eclipse market/exchange codes -> EODHD ticker suffix.
# Only exchanges explicitly mapped here are rewritten; unknown markets keep the
# bare symbol or pass through an existing explicit suffix.
EODHD_EXCHANGE_SUFFIX: dict[str, str] = {
    "US": "US",
    "NYSE": "US",
    "NASDAQ": "US",
    "AMEX": "US",
    "UK": "LSE",
    "GB": "LSE",
    "LSE": "LSE",
    "DE": "XETRA",
    "XETRA": "XETRA",
    "FR": "PA",
    "PA": "PA",
    "JP": "T",
    "TSE": "T",
    "HK": "HK",
    "CA": "TO",
    "TSX": "TO",
    "AU": "AU",
    "ASX": "AU",
    "BR": "SA",
    "B3": "SA",
    "SA": "SA",
    "IN": "NSE",
    "NSE": "NSE",
    "CH": "SW",
    "SW": "SW",
    "SG": "SG",
    "KR": "KO",
    "MX": "MX",
    "NL": "AS",
    "IT": "MI",
    "ES": "MC",
}

# Providers whose regulatory/microstructure coverage is US-only.
US_ONLY_PROVIDERS: frozenset[str] = frozenset({"sec", "sec-edgar", "edgar", "finra"})

# Default execution cache TTLs by data type (seconds) to avoid re-spending credits.
EXECUTION_TTL_BY_TYPE: dict[str, int] = {
    "current_quote": 60,
    "historical_prices": 3600,
    "company_profile": 24 * 3600,
    "financial_statements": 7 * 24 * 3600,
    "sec_filings": 7 * 24 * 3600,
    "earnings_transcripts": 7 * 24 * 3600,
    "institutional_ownership": 24 * 3600,
    "short_interest": 12 * 3600,
    "dark_pool": 12 * 3600,
    "analyst_ratings": 6 * 3600,
    "macro_series": 6 * 3600,
    "earnings": 24 * 3600,
}

# Discovery query templates for each gateway data type.
_DISCOVERY_QUERIES: dict[str, str] = {
    "financial_statements": "company financial statements income balance sheet cash flow fiscal.ai sec edgar",
    "sec_filings": "SEC EDGAR 10-K 10-Q 8-K Form D filings",
    "earnings_transcripts": "earnings call transcript management guidance fiscal.ai",
    "institutional_ownership": "SEC 13F institutional ownership holdings",
    "short_interest": "FINRA short interest off-exchange short volume",
    "dark_pool": "FINRA ATS dark pool trading venue activity",
    "analyst_ratings": "analyst ratings consensus price target estimates",
    "historical_prices": "EODHD historical stock prices OHLCV global equities",
    "current_quote": "EODHD real-time stock quote global equities",
    "company_profile": "company profile sector overview fundamentals EODHD fiscal.ai",
    "macro_series": "FRED macroeconomic indicators interest rates inflation GDP",
    "earnings": "earnings results calendar EPS guidance fiscal.ai",
}

# Preferred Alexandria providers per data type (checked against discovered catalog).
_PREFERRED_PROVIDERS: dict[str, tuple[str, ...]] = {
    "financial_statements": ("fiscal", "eodhd", "sec"),
    "sec_filings": ("sec",),
    "earnings_transcripts": ("fiscal",),
    "institutional_ownership": ("sec",),
    "short_interest": ("finra",),
    "dark_pool": ("finra",),
    "analyst_ratings": ("fiscal", "eodhd"),
    "historical_prices": ("eodhd",),
    "current_quote": ("eodhd",),
    "company_profile": ("fiscal", "eodhd"),
    "macro_series": ("fred",),
    "earnings": ("fiscal", "eodhd"),
}


def resolve_eodhd_symbol(symbol: str, market: Optional[str] = None) -> str:
    """Format a symbol with EODHD's exchange suffix when market is known."""
    sym = (symbol or "").strip().upper()
    if not sym:
        return ""
    if "." in sym:
        return sym
    if not market:
        return sym
    suffix = EODHD_EXCHANGE_SUFFIX.get(market.strip().upper())
    return f"{sym}.{suffix}" if suffix else sym


def is_us_market(market: Optional[str]) -> bool:
    m = (market or "US").strip().upper()
    return m in ("US", "USA", "NYSE", "NASDAQ", "AMEX", "BATS", "ARCA")


def _default_max_credits() -> int:
    raw = os.environ.get("FIRECRAWL_ALEXANDRIA_MAX_CREDITS_PER_RUN", "").strip()
    if not raw:
        return DEFAULT_MAX_CREDITS_PER_RUN
    try:
        val = int(raw)
        return val if val > 0 else DEFAULT_MAX_CREDITS_PER_RUN
    except ValueError:
        return DEFAULT_MAX_CREDITS_PER_RUN


def _stable_cache_key(prefix: str, payload: dict[str, Any]) -> str:
    blob = json.dumps(payload, sort_keys=True, default=str).encode("utf-8")
    return f"{prefix}:{hashlib.sha256(blob).hexdigest()[:24]}"


def _validate_options_against_schema(
    options: dict[str, Any],
    input_schema: Optional[dict[str, Any]],
) -> Optional[str]:
    """Lightweight required-property check against a discovered JSON Schema."""
    if not isinstance(input_schema, dict):
        return None
    required = input_schema.get("required")
    if isinstance(required, list):
        missing = [k for k in required if k not in options or options[k] is None or options[k] == ""]
        if missing:
            return f"missing required option(s): {', '.join(str(m) for m in missing)}"
    return None


@dataclass
class _CacheEntry:
    value: dict[str, Any]
    expires_at: float


@dataclass
class AlexandriaCreditLedger:
    """Tracks credit consumption and enforces the per-run ceiling."""

    max_credits: int = field(default_factory=_default_max_credits)
    credits_used: float = 0.0
    calls: list[dict[str, Any]] = field(default_factory=list)

    @property
    def remaining(self) -> float:
        return max(0.0, float(self.max_credits) - self.credits_used)

    def can_spend(self, estimated_cost: Optional[float]) -> bool:
        if estimated_cost is None:
            return self.remaining > 0
        return self.credits_used + float(estimated_cost) <= float(self.max_credits)

    def record(
        self,
        *,
        provider: str,
        capability: str,
        credits: Optional[float],
        cached: bool = False,
    ) -> None:
        spent = 0.0 if cached else max(0.0, float(credits or 0.0))
        self.credits_used += spent
        self.calls.append(
            {
                "provider": provider,
                "capability": capability,
                "credits": spent,
                "cached": cached,
            }
        )

    def snapshot(self) -> dict[str, Any]:
        return {
            "maxCredits": self.max_credits,
            "creditsUsed": round(self.credits_used, 4),
            "remaining": round(self.remaining, 4),
            "callCount": len(self.calls),
            "calls": list(self.calls),
        }


class AlexandriaClient:
    """Cached, budget-guarded client over the Node DataBridge."""

    def __init__(
        self,
        bridge: Any,
        *,
        max_credits_per_run: Optional[int] = None,
        discovery_ttl_s: int = DISCOVERY_CACHE_TTL_S,
    ) -> None:
        self._bridge = bridge
        self._discovery_ttl_s = discovery_ttl_s
        self.ledger = AlexandriaCreditLedger(
            max_credits=max_credits_per_run if max_credits_per_run is not None else _default_max_credits()
        )
        self._discovery_cache: dict[str, _CacheEntry] = {}
        self._execution_cache: dict[str, _CacheEntry] = {}
        self._tool_schemas: dict[str, dict[str, Any]] = {}

    def available(self) -> bool:
        return self._bridge is not None

    def _get_cached(self, store: dict[str, _CacheEntry], key: str) -> Optional[dict[str, Any]]:
        entry = store.get(key)
        if entry is None:
            return None
        if entry.expires_at < time.monotonic():
            store.pop(key, None)
            return None
        return entry.value

    @staticmethod
    def _store_cached(store: dict[str, _CacheEntry], key: str, entry: _CacheEntry) -> None:
        """Insert with a hard size cap: evict expired entries, then the soonest-expiring."""
        if len(store) >= _CACHE_MAX and key not in store:
            now = time.monotonic()
            for stale in [k for k, v in store.items() if v.expires_at < now]:
                store.pop(stale, None)
            while len(store) >= _CACHE_MAX:
                oldest = min(store, key=lambda k: store[k].expires_at)
                store.pop(oldest, None)
        store[key] = entry

    async def discover(
        self,
        query: str,
        *,
        detail: str = "full",
        limit: int = 10,
        use_cache: bool = True,
    ) -> dict[str, Any]:
        """Discover Alexandria tools (0 credits, cached 24h)."""
        if self._bridge is None:
            return {
                "status": "UNAVAILABLE",
                "error": "data bridge not configured",
                "tools": [],
                "billingMode": "cloud_credits",
                "creditsUsed": 0,
            }
        cache_key = _stable_cache_key("disc", {"q": query.strip().lower(), "d": detail, "l": limit})
        if use_cache:
            cached = self._get_cached(self._discovery_cache, cache_key)
            if cached is not None:
                return {**cached, "cached": True}

        try:
            payload = await self._bridge.fetch(
                "alexandria_discover",
                {"query": query, "toolDetail": detail, "limit": limit},
            )
        except Exception as exc:  # noqa: BLE001
            return {
                "status": "UNAVAILABLE",
                "error": str(exc),
                "tools": [],
                "billingMode": "cloud_credits",
                "creditsUsed": 0,
            }

        if not isinstance(payload, dict):
            return {"status": "UNAVAILABLE", "error": "invalid discovery response", "tools": []}

        if payload.get("status") == "OK":
            for tool in payload.get("tools") or []:
                if isinstance(tool, dict):
                    addr = f"{tool.get('provider', '')}/{tool.get('capability', '')}".strip("/")
                    if addr:
                        self._tool_schemas[addr] = tool
            self._store_cached(self._discovery_cache, cache_key, _CacheEntry(
                value=payload,
                expires_at=time.monotonic() + self._discovery_ttl_s,
            ))
        return payload

    def get_cached_schema(self, provider: str, capability: str) -> Optional[dict[str, Any]]:
        return self._tool_schemas.get(f"{provider}/{capability}")

    async def execute(
        self,
        provider: str,
        capability: str,
        options: Optional[dict[str, Any]] = None,
        *,
        data_type: Optional[str] = None,
        ttl_s: Optional[int] = None,
        max_credits: Optional[int] = None,
        use_cache: bool = True,
    ) -> dict[str, Any]:
        """Execute one Alexandria tool with schema check, cache, and credit guard."""
        if self._bridge is None:
            return {
                "status": "UNAVAILABLE",
                "error": "data bridge not configured",
                "billingMode": "cloud_credits",
                "creditsUsed": 0,
            }
        opts = dict(options or {})
        addr = f"{provider}/{capability}"

        # 1. Execution cache check (0 credits on hit).
        cache_key = _stable_cache_key("exec", {"p": provider, "c": capability, "o": opts})
        if use_cache:
            cached = self._get_cached(self._execution_cache, cache_key)
            if cached is not None:
                self.ledger.record(provider=provider, capability=capability, credits=0, cached=True)
                return {**cached, "cached": True, "creditsUsed": 0}

        # 2. Schema validation when tool was discovered earlier.
        schema_entry = self._tool_schemas.get(addr)
        estimated_cost: Optional[float] = None
        if schema_entry:
            err = _validate_options_against_schema(opts, schema_entry.get("inputSchema"))
            if err:
                return {
                    "status": "UNAVAILABLE",
                    "failureClass": "invalid_request",
                    "error": f"Alexandria {addr}: {err}",
                    "billingMode": "cloud_credits",
                    "creditsUsed": 0,
                }
            cost_val = schema_entry.get("creditsCost")
            if isinstance(cost_val, (int, float)):
                estimated_cost = float(cost_val)

        # 3. Credit budget guard (global run ceiling + optional per-call ceiling).
        if max_credits is not None and estimated_cost is not None and estimated_cost > max_credits:
            return {
                "status": "UNAVAILABLE",
                "failureClass": "not_covered",
                "code": "credit_budget_exceeded",
                "error": (
                    f"Alexandria {addr} estimated cost ({estimated_cost}) exceeds "
                    f"per-call limit ({max_credits})."
                ),
                "billingMode": "cloud_credits",
                "creditsUsed": 0,
            }
        if not self.ledger.can_spend(estimated_cost):
            return {
                "status": "UNAVAILABLE",
                "failureClass": "not_covered",
                "code": "credit_budget_exceeded",
                "error": (
                    f"Alexandria credit budget exhausted "
                    f"({self.ledger.credits_used}/{self.ledger.max_credits} used)."
                ),
                "billingMode": "cloud_credits",
                "creditsUsed": 0,
            }

        # 4. Call the TS bridge.
        try:
            payload = await self._bridge.fetch(
                "alexandria_execute",
                {"provider": provider, "capability": capability, "options": opts},
            )
        except Exception as exc:  # noqa: BLE001
            return {
                "status": "UNAVAILABLE",
                "error": str(exc),
                "billingMode": "cloud_credits",
                "creditsUsed": 0,
            }

        if not isinstance(payload, dict):
            return {"status": "UNAVAILABLE", "error": "invalid execution response", "creditsUsed": 0}

        if payload.get("status") == "OK":
            actual_cost = payload.get("creditsUsed")
            cost_to_record = actual_cost if isinstance(actual_cost, (int, float)) else estimated_cost
            self.ledger.record(
                provider=provider,
                capability=capability,
                credits=cost_to_record,
                cached=False,
            )
            effective_ttl = (
                ttl_s
                if ttl_s is not None
                else EXECUTION_TTL_BY_TYPE.get(data_type or "", 3600)
            )
            if effective_ttl > 0:
                self._store_cached(self._execution_cache, cache_key, _CacheEntry(
                    value=payload,
                    expires_at=time.monotonic() + effective_ttl,
                ))
        return payload


class AlexandriaSource:
    """`RetrievalSource` adapter for Firecrawl Alexandria."""

    name = ALEXANDRIA_SOURCE
    tier = "structured"
    dataTypes = tuple(_DISCOVERY_QUERIES.keys())

    def __init__(self, bridge: Any, *, client: Optional[AlexandriaClient] = None) -> None:
        self._bridge = bridge
        self.client = client or AlexandriaClient(bridge)

    def available(self, request: FinancialRetrievalRequest) -> bool:
        if self._bridge is None:
            return False
        if request.dataType not in _DISCOVERY_QUERIES:
            return False
        # US-only scope guard for regulatory/microstructure requests when market is explicitly non-US.
        if request.dataType in ("sec_filings", "institutional_ownership", "short_interest", "dark_pool"):
            if request.market and not is_us_market(request.market):
                return False
        return True

    def _pick_tool(self, data_type: str, tools: list[dict[str, Any]], market: Optional[str]) -> Optional[dict[str, Any]]:
        if not tools:
            return None
        preferred = _PREFERRED_PROVIDERS.get(data_type, ())
        non_us = bool(market and not is_us_market(market))

        def _score(tool: dict[str, Any]) -> tuple[int, float]:
            prov = str(tool.get("provider") or "").lower()
            if non_us and any(u in prov for u in US_ONLY_PROVIDERS):
                return (999, 999.0)
            rank = 50
            for idx, pref in enumerate(preferred):
                if pref in prov:
                    rank = idx
                    break
            cost = tool.get("creditsCost")
            return (rank, float(cost) if isinstance(cost, (int, float)) else 10.0)

        ranked = sorted(tools, key=_score)
        best = ranked[0]
        if non_us and any(u in str(best.get("provider") or "").lower() for u in US_ONLY_PROVIDERS):
            return None
        return best

    def _build_options(self, request: FinancialRetrievalRequest, tool: dict[str, Any]) -> dict[str, Any]:
        prov = str(tool.get("provider") or "").lower()
        sym = (request.ticker or "").strip().upper()
        if "eodhd" in prov and sym:
            sym = resolve_eodhd_symbol(sym, request.market)

        schema = tool.get("inputSchema") if isinstance(tool.get("inputSchema"), dict) else {}
        props = schema.get("properties") if isinstance(schema.get("properties"), dict) else {}
        options: dict[str, Any] = {}
        if sym:
            for key in ("symbol", "ticker", "symbols"):
                if key in props:
                    options[key] = sym
                    break
            if not options:
                options["symbol"] = sym
        if request.objective and "query" in props and "query" not in options:
            options["query"] = request.objective
        if request.startDate and "from" in props:
            options["from"] = request.startDate
        if request.endDate and "to" in props:
            options["to"] = request.endDate
        return options

    async def retrieve(self, request: FinancialRetrievalRequest) -> SourceOutcome:
        if not self.available(request):
            reason = (
                f"Alexandria provider for {request.dataType} covers US issuers only; market={request.market}"
                if request.market and not is_us_market(request.market)
                else f"Alexandria unavailable for {request.dataType}"
            )
            return SourceOutcome(
                source=self.name,
                status="UNAVAILABLE",
                error=reason,
                diagnostics=[{"stage": "availability", "reason": reason}],
            )

        query = _DISCOVERY_QUERIES[request.dataType]
        if request.ticker:
            query = f"{query} {request.ticker}"
        disc = await self.client.discover(query, detail="full", limit=8)
        if disc.get("status") != "OK":
            return SourceOutcome(
                source=self.name,
                status="UNAVAILABLE",
                error=disc.get("error") or "Alexandria discovery unavailable",
                diagnostics=[{"stage": "discover", "code": disc.get("code"), "reason": disc.get("error")}],
            )

        tool = self._pick_tool(request.dataType, disc.get("tools") or [], request.market)
        if not tool:
            return SourceOutcome(
                source=self.name,
                status="UNAVAILABLE",
                error=f"No matching Alexandria tool found for {request.dataType} (market={request.market or 'any'})",
                diagnostics=[{"stage": "select", "reason": "no compatible provider"}],
            )

        provider = str(tool["provider"])
        capability = str(tool["capability"])
        options = self._build_options(request, tool)
        res = await self.client.execute(provider, capability, options, data_type=request.dataType)
        if res.get("status") != "OK":
            return SourceOutcome(
                source=self.name,
                status="UNAVAILABLE",
                error=res.get("error") or f"Alexandria {provider}/{capability} failed",
                diagnostics=[
                    {
                        "stage": "execute",
                        "provider": provider,
                        "capability": capability,
                        "code": res.get("code"),
                        "reason": res.get("error"),
                    }
                ],
            )

        metadata = res.get("metadata") if isinstance(res.get("metadata"), dict) else {}
        source_url = metadata.get("sourceUrl") if isinstance(metadata.get("sourceUrl"), str) else None
        retrieved_at = str(res.get("retrievedAt") or "")
        published_at = (
            metadata.get("publishedAt")
            or metadata.get("filingDate")
            or metadata.get("date")
            or None
        )
        identity = None
        if request.ticker:
            identity = InstrumentIdentity(
                market=(request.market or "US").upper(),
                symbol=request.ticker.upper(),
                currency=metadata.get("currency") if isinstance(metadata.get("currency"), str) else None,
            )

        obj = NormalizedFinancialObject(
            name=f"{provider}/{capability}",
            value=res.get("content"),
            dataTimestamp=str(published_at) if published_at else None,
            publishedAt=str(published_at) if published_at else None,
            observation_time=str(published_at) if published_at else None,
            observation_source="provider_asof" if published_at else "unknown",
            instrument=request.ticker,
            identity=identity,
            source=SourceReference(
                source=f"ALEXANDRIA:{provider}",
                sourceType="structured",
                url=source_url,
                title=f"{provider}/{capability}",
                publishedAt=str(published_at) if published_at else None,
                retrievedAt=retrieved_at or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                query=json.dumps(options, default=str),
                validationStatus="valid",
            ),
            freshness=request.freshness,
            quality="valid",
            raw={
                "provider": provider,
                "capability": capability,
                "billingMode": "cloud_credits",
                "creditsUsed": res.get("creditsUsed"),
                "cached": bool(res.get("cached")),
            },
        )
        return SourceOutcome(
            source=self.name,
            status="OK",
            objects=[obj],
            diagnostics=[
                {
                    "stage": "execute",
                    "provider": provider,
                    "capability": capability,
                    "billingMode": "cloud_credits",
                    "creditsUsed": res.get("creditsUsed"),
                    "cached": bool(res.get("cached")),
                }
            ],
        )


__all__ = [
    "ALEXANDRIA_SOURCE",
    "AlexandriaClient",
    "AlexandriaCreditLedger",
    "AlexandriaSource",
    "DEFAULT_MAX_CREDITS_PER_RUN",
    "EODHD_EXCHANGE_SUFFIX",
    "EXECUTION_TTL_BY_TYPE",
    "US_ONLY_PROVIDERS",
    "is_us_market",
    "resolve_eodhd_symbol",
]
