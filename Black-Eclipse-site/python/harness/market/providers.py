"""Declarative provider capability descriptors (Python side).

The runnable adapters live on the TS bridge (one HTTP transport). This module
records what each provider CAN do — capabilities, asset classes, streaming,
credential reference, rate-limit shape, cost tier — so the router can select and
explain without calling the provider.

A descriptor is only `implemented=True` when the TS adapter router actually has
an adapter for it. A catalogued credential with no adapter is recorded honestly
with `implemented=False`; nothing here is a fake adapter.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

# Capability vocabulary the market layer routes on.
CAPABILITIES: tuple[str, ...] = (
    "quote", "historical", "ohlcv", "volume", "orderbook", "trades",
    "market_cap", "supply", "funding", "open_interest", "options", "fx", "bonds",
    "tvl", "onchain", "liquidations", "long_short", "flow", "fundamentals",
    "announcements", "holdings", "nav",
)


@dataclass(frozen=True)
class RateLimit:
    requests_per_minute: Optional[int] = None
    requests_per_day: Optional[int] = None
    concurrency: int = 4
    cost_tier: str = "unknown"  # free | freemium | paid | unknown

    def to_dict(self) -> dict[str, Any]:
        return {
            "requestsPerMinute": self.requests_per_minute,
            "requestsPerDay": self.requests_per_day,
            "concurrency": self.concurrency,
            "costTier": self.cost_tier,
        }


# Timeliness taxonomy: how current a provider's *data* is, independent of how
# fast its API responds. `realtime` = live quotes; `delayed` = minutes behind;
# `eod` = end-of-day only; `reference` = daily official reference rates.
Timeliness = str  # "realtime" | "delayed" | "eod" | "reference" | "unknown"

#: The explicit user-facing label for a source. Never a best-case guess.
DATA_STATUSES = ("live", "delayed", "unavailable")


def data_status(descriptor: "ProviderDescriptor") -> tuple[str, str]:
    """`(live | delayed | unavailable, reason)` for one source descriptor.

    - an unimplemented adapter or an explicitly unconfigured credential is
      UNAVAILABLE (a source nobody can call must not look live);
    - `realtime` is LIVE;
    - `delayed`/`eod`/`reference` are DELAYED, naming the cadence;
    - an undeclared/unknown timeliness is UNAVAILABLE, because "unknown" cannot
      honestly be presented as either live or delayed.
    """
    if not descriptor.implemented:
        return "unavailable", "no adapter is implemented for this source"
    if descriptor.configured is False:
        return "unavailable", "the credential is not configured"
    timeliness = str(descriptor.timeliness or "unknown").lower()
    if timeliness == "realtime":
        return "live", "the provider reports real-time data"
    if timeliness in ("delayed", "eod", "reference"):
        return "delayed", f"the provider reports {timeliness} data"
    return "unavailable", "timeliness is not declared, so it cannot be labelled live or delayed"


@dataclass
class ProviderDescriptor:
    id: str
    label: str
    capabilities: tuple[str, ...]
    asset_types: tuple[str, ...] = ()
    realtime: bool = False
    historical: bool = False
    streaming: bool = False
    credential_ref: Optional[str] = None
    configured: Optional[bool] = None  # None = keyless / not applicable
    rate_limit: RateLimit = field(default_factory=RateLimit)
    implemented: bool = True
    notes: Optional[str] = None
    # Capability-registry enrichment (directive §4.3).
    intervals: tuple[str, ...] = ()
    adjustments: bool = False
    timeliness: Timeliness = "unknown"
    # Entitlement: what plan/credential the integration assumes. Separate from
    # `configured` (whether a key is present) so a missing entitlement is honest.
    entitlement: str = "keyless"
    # The underlying data lineage. Two providers sharing an `upstream` are NOT
    # independent; an absent/None upstream means lineage is UNKNOWN (independence
    # is never assumed). Consumed by `market.verification`.
    upstream: Optional[str] = None
    # Licence tier: open | personal | commercial. Personal-use sources stay
    # off by default and are excluded from commercial presets.
    license_tier: str = "open"

    def supports(self, capability: str, asset_type: Optional[str] = None) -> bool:
        if capability not in self.capabilities:
            return False
        if asset_type and self.asset_types and asset_type not in self.asset_types:
            return False
        return True

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "label": self.label,
            "capabilities": list(self.capabilities),
            "assetTypes": list(self.asset_types),
            "realtime": self.realtime,
            "historical": self.historical,
            "streaming": self.streaming,
            "credentialRef": self.credential_ref,
            "configured": self.configured,
            "implemented": self.implemented,
            "rateLimit": self.rate_limit.to_dict(),
            "intervals": list(self.intervals),
            "adjustments": self.adjustments,
            "timeliness": self.timeliness,
            "dataStatus": data_status(self)[0],
            "dataStatusReason": data_status(self)[1],
            "entitlement": self.entitlement,
            "licenseTier": self.license_tier,
            "upstream": self.upstream,
        }
        if self.notes:
            out["notes"] = self.notes
        return out


# The provider set. Ordering here is only the *declaration* order; the router
# applies configuration priority on top.
def default_providers() -> list[ProviderDescriptor]:
    return [
        ProviderDescriptor(
            id="yahoo",
            label="Yahoo Finance (keyless yfinance/scraper chain)",
            capabilities=("quote", "historical", "ohlcv", "volume", "market_cap",
                          "options", "fx"),
            asset_types=("equity", "etf", "fund", "index", "commodity", "fx", "crypto", "option"),
            realtime=True, historical=True, streaming=False,
            rate_limit=RateLimit(concurrency=4, cost_tier="free"),
            intervals=("1d", "1w", "1mo"),
            adjustments=True, timeliness="delayed", entitlement="keyless", upstream="yahoo",
            notes="Keyless; multi-market equities + FX + options (delayed). Subject to upstream terms.",
        ),
        ProviderDescriptor(
            id="binance",
            label="Binance public market data",
            capabilities=("quote", "ohlcv", "historical", "orderbook", "trades",
                          "funding", "open_interest"),
            asset_types=("crypto",),
            realtime=True, historical=True, streaming=True,
            rate_limit=RateLimit(requests_per_minute=1200, concurrency=4, cost_tier="free"),
            intervals=("1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"),
            adjustments=False, timeliness="realtime", entitlement="keyless", upstream="binance",
            notes="Keyless public REST + WebSocket for crypto spot/futures.",
        ),
        ProviderDescriptor(
            id="coingecko",
            label="CoinGecko",
            capabilities=("quote", "market_cap", "supply"),
            asset_types=("crypto",),
            realtime=True, historical=False, streaming=False,
            credential_ref="COINGECKO_API_KEY",
            rate_limit=RateLimit(concurrency=2, cost_tier="freemium"),
            intervals=("1d",), adjustments=False, timeliness="realtime",
            entitlement="freemium", upstream="coingecko",
            notes="Keyless public tier works; a key raises limits. Used for supply/FDV.",
        ),
        ProviderDescriptor(
            id="stooq",
            label="Stooq (keyless EOD history fallback)",
            capabilities=("historical", "ohlcv", "quote"),
            asset_types=("equity", "etf", "index", "fx", "commodity"),
            realtime=False, historical=True, streaming=False,
            rate_limit=RateLimit(concurrency=2, cost_tier="free"),
            intervals=("1d", "1w", "1mo"), adjustments=True, timeliness="eod",
            entitlement="keyless", upstream="stooq",
            notes="Keyless daily bars; used as a history fallback when Yahoo is unavailable.",
        ),
        ProviderDescriptor(
            id="lse",
            label="London Strategic Edge Data (operator connector)",
            capabilities=("historical", "ohlcv"),
            asset_types=("equity", "etf", "fund", "index", "fx", "commodity", "crypto", "derivative", "future"),
            realtime=False, historical=True, streaming=False,
            rate_limit=RateLimit(requests_per_minute=60, concurrency=1, cost_tier="freemium"),
            intervals=("1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1mo"),
            adjustments=False, timeliness="delayed",
            entitlement="operator_connector", upstream="londonstrategicedge",
            notes="Uses the key saved in Settings -> Data Sources for the London Strategic "
                  "Edge connector. The /v3/preview feed returns the newest rows only; "
                  "bulk history is the separate export path.",
        ),
        ProviderDescriptor(
            id="treasury",
            label="US Treasury / FRED (keyless)",
            capabilities=("bonds",),
            asset_types=("bond", "macro"),
            realtime=False, historical=True, streaming=False,
            credential_ref="FRED_API_KEY",
            rate_limit=RateLimit(concurrency=2, cost_tier="free"),
            intervals=("1d", "1w", "1mo"), adjustments=False, timeliness="eod",
            entitlement="keyless", upstream="us-treasury",
            notes="Treasury yield curve + government bond data; FRED public CSV is keyless.",
        ),
        ProviderDescriptor(
            id="fx",
            label="European Central Bank FX reference",
            capabilities=("fx",),
            asset_types=("fx",),
            realtime=False, historical=True, streaming=False,
            rate_limit=RateLimit(concurrency=2, cost_tier="free"),
            intervals=("1d",), adjustments=False, timeliness="reference",
            entitlement="keyless", upstream="ecb",
            notes="Keyless daily reference rates; a cross fallback for FX.",
        ),
        # Keyed providers — runnable when their credential is configured. If the
        # key is absent the adapter reports AUTHENTICATION_FAILED (honest), never
        # fake data, and the gateway falls through to the next provider.
        ProviderDescriptor(
            id="polygon", label="Polygon.io",
            capabilities=("quote", "historical", "ohlcv", "orderbook", "trades", "options"),
            asset_types=("equity", "etf", "fund", "index"),
            realtime=True, historical=True, streaming=True,
            credential_ref="POLYGON_API_KEY",
            rate_limit=RateLimit(concurrency=4, cost_tier="paid"),
            intervals=("1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1mo"),
            adjustments=True, timeliness="realtime", entitlement="paid", upstream="polygon",
            notes="Keyed US equities: aggregates, snapshot/NBBO (top-of-book), trades.",
        ),
        ProviderDescriptor(
            id="finnhub", label="Finnhub",
            capabilities=("quote", "historical", "ohlcv", "trades", "options"),
            asset_types=("equity", "etf", "fund", "index"),
            realtime=True, historical=True, streaming=True,
            credential_ref="FINNHUB_API_KEY",
            rate_limit=RateLimit(requests_per_minute=60, concurrency=2, cost_tier="freemium"),
            intervals=("1m", "5m", "15m", "30m", "1h", "1d", "1w"),
            adjustments=True, timeliness="realtime", entitlement="freemium", upstream="finnhub",
            notes="Keyed equities + real-time trades over WebSocket.",
        ),
        # ── Crypto / on-chain / alt-data pack ────────────────────────────────
        ProviderDescriptor(
            id="defillama", label="DefiLlama (keyless)",
            capabilities=("tvl",),
            asset_types=("crypto",),
            realtime=False, historical=True, streaming=False,
            rate_limit=RateLimit(requests_per_minute=60, concurrency=2, cost_tier="free"),
            intervals=("1d",), adjustments=False, timeliness="eod",
            entitlement="keyless", upstream="defillama",
            notes="Keyless protocol + chain TVL; a protocol is resolved from a "
                  "ticker or chain name. No fabricated value when absent.",
        ),
        ProviderDescriptor(
            id="etherscan", label="Etherscan V2 (multichain)",
            capabilities=("onchain",),
            asset_types=("crypto",),
            realtime=True, historical=False, streaming=False,
            credential_ref="ETHERSCAN_API_KEY",
            rate_limit=RateLimit(requests_per_minute=60, concurrency=2, cost_tier="freemium"),
            intervals=(), adjustments=False, timeliness="realtime",
            entitlement="freemium", upstream="etherscan",
            notes="Account balance / nonce / latest block for an EVM address. "
                  "Requires ETHERSCAN_API_KEY; keyless requests fail honestly.",
        ),
        # Catalogued only: the credential exists, the native adapter does not.
        # `implemented=False` makes the router skip them rather than fail a call.
        ProviderDescriptor(
            id="coinglass", label="CoinGlass (V4)",
            capabilities=("liquidations", "long_short", "open_interest", "funding"),
            asset_types=("crypto", "derivative"),
            realtime=True, historical=True, streaming=False,
            credential_ref="COINGLASS_API_KEY",
            rate_limit=RateLimit(requests_per_minute=30, concurrency=2, cost_tier="paid"),
            timeliness="realtime", entitlement="paid", upstream="coinglass",
            notes="Liquidation coin list + global long/short account ratio. "
                  "Requires COINGLASS_API_KEY; an absent key fails honestly.",
        ),
        ProviderDescriptor(
            id="solscan", label="Solscan Pro API V2",
            capabilities=("onchain",),
            asset_types=("crypto",),
            realtime=True, historical=False, streaming=False,
            credential_ref="SOLSCAN_API_KEY",
            rate_limit=RateLimit(requests_per_minute=30, concurrency=2, cost_tier="freemium"),
            timeliness="realtime", entitlement="freemium", upstream="solscan",
            notes="Solana account detail (lamports, account type, owner program). "
                  "Requires SOLSCAN_API_KEY; EVM addresses are refused by the adapter.",
        ),
        ProviderDescriptor(
            id="hyperliquid", label="Hyperliquid (read-only perps funding/OI)",
            capabilities=("funding", "open_interest"),
            asset_types=("crypto", "derivative"),
            realtime=True, historical=True, streaming=False,
            rate_limit=RateLimit(concurrency=2, cost_tier="free"),
            timeliness="realtime", entitlement="keyless", upstream="hyperliquid",
            notes="Perps funding and open interest via the read-only POST `info` "
                  "endpoint (hardened `safePost`, no signing/trading). Funding is "
                  "hourly; annualized is derived and labelled. Quote/order book are "
                  "deliberately not served (would be a perp book as a spot fallback).",
        ),
        # China / Asia / niche dataset providers. Catalogued honestly with
        # implemented=False until a native adapter lands; the flow tools gate
        # them by licence tier and return typed UNAVAILABLE in the meantime.
        ProviderDescriptor(
            id="akshare", label="AKShare", capabilities=("historical", "ohlcv", "quote",
            "fundamentals", "holdings", "nav"), asset_types=("equity", "etf", "fund",
            "future", "index", "fx"), realtime=False, historical=True, streaming=False,
            rate_limit=RateLimit(requests_per_minute=60, concurrency=2, cost_tier="free"),
            implemented=False, timeliness="eod", entitlement="keyless",
            upstream="akshare", license_tier="personal",
            notes="A/HK/US/futures/macro/FX; personal-use tier, off by default.",
        ),
        ProviderDescriptor(
            id="eastmoney", label="Eastmoney", capabilities=("quote", "historical", "flow"),
            asset_types=("equity", "etf", "index", "fund"), realtime=True, historical=True,
            rate_limit=RateLimit(requests_per_minute=60, concurrency=2, cost_tier="free"),
            implemented=False, timeliness="delayed", entitlement="keyless",
            upstream="eastmoney", license_tier="personal",
            notes="A/HK/US quotes, bars, fund flow; personal-use tier, off by default.",
        ),
        ProviderDescriptor(
            id="tencent", label="Tencent Finance", capabilities=("historical", "ohlcv",
            "announcements"), asset_types=("equity", "index"), historical=True,
            rate_limit=RateLimit(requests_per_minute=60, concurrency=2, cost_tier="free"),
            implemented=False, timeliness="delayed", entitlement="keyless",
            upstream="tencent", license_tier="personal",
            notes="A/HK OHLCV and announcements; personal-use tier, off by default.",
        ),
        ProviderDescriptor(
            id="tushare", label="Tushare Pro", capabilities=("historical", "ohlcv",
            "fundamentals"), asset_types=("equity", "fund", "index"), historical=True,
            credential_ref="TUSHARE_TOKEN",
            rate_limit=RateLimit(requests_per_minute=30, concurrency=1, cost_tier="freemium"),
            implemented=False, timeliness="eod", entitlement="token",
            upstream="tushare", license_tier="personal",
            notes="Token-gated A/HK/funds/indices with PIT fundamentals; off by default.",
        ),
        ProviderDescriptor(
            id="baostock", label="BaoStock", capabilities=("historical", "ohlcv"),
            asset_types=("equity", "index"), historical=True,
            rate_limit=RateLimit(concurrency=1, cost_tier="free"),
            implemented=False, timeliness="eod", entitlement="keyless",
            upstream="baostock", license_tier="personal",
            notes="Optional A-share daily bars; personal-use tier, off by default.",
        ),
        ProviderDescriptor(
            id="pykrx", label="KRX (PyKRX)", capabilities=("historical", "ohlcv"),
            asset_types=("equity", "index"), historical=True,
            rate_limit=RateLimit(concurrency=1, cost_tier="free"),
            implemented=False, timeliness="eod", entitlement="keyless",
            upstream="krx", license_tier="personal",
            notes="Korea daily bars; personal-use tier, off by default.",
        ),
        ProviderDescriptor(
            id="b3_cotahist", label="B3 COTAHIST (local store)", capabilities=("historical",
            "ohlcv"), asset_types=("equity", "option", "future"), historical=True,
            rate_limit=RateLimit(concurrency=1, cost_tier="free"),
            implemented=False, timeliness="eod", entitlement="keyless",
            upstream="b3", license_tier="open",
            notes="Reuses the existing br_data local store for .SA symbols.",
        ),
        ProviderDescriptor(
            id="gildata", label="Gildata (explicit-source opt-in)",
            capabilities=("fundamentals", "announcements", "flow"),
            asset_types=("equity",), historical=True, credential_ref="GILDATA_API_TOKEN",
            rate_limit=RateLimit(concurrency=1, cost_tier="paid"),
            implemented=False, timeliness="delayed", entitlement="paid",
            upstream="gildata", license_tier="commercial",
            notes="Opt-in only: token + per-feature switches, all off by default, "
                  "explicit-source only, never part of free fallback chains.",
        ),
        ProviderDescriptor(
            id="ccxt", label="CCXT (100+ crypto exchanges, optional)",
            capabilities=("quote", "ohlcv", "historical", "orderbook", "trades",
                          "funding", "open_interest"),
            asset_types=("crypto",),
            realtime=True, historical=True, streaming=True,
            rate_limit=RateLimit(concurrency=4, cost_tier="free"),
            intervals=("1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"),
            adjustments=False, timeliness="realtime", entitlement="keyless",
            upstream=None,
            notes="Optional (`pip install ccxt`). Public REST + `ccxt.pro` WebSocket "
                  "streams via `ccxt:<exchange_id>`. Use `ccxt_upstream()` so "
                  "`ccxt:binance` maps to upstream `binance` for independent verification.",
        ),
    ]


def ccxt_upstream(provider_id: str) -> Optional[str]:
    """Map ``ccxt:<exchange_id>`` to its underlying venue lineage.

    Ensures ``market.verification`` treats ``ccxt:bybit`` and ``ccxt:okx`` as
    independent venues while never double-counting ``ccxt:binance`` alongside
    native ``binance``.
    """
    raw = str(provider_id or "").strip().lower()
    if not raw.startswith("ccxt:"):
        return None
    venue = raw[len("ccxt:"):].strip()
    return venue or None


__all__ = ["CAPABILITIES", "ProviderDescriptor", "RateLimit", "ccxt_upstream", "default_providers"]
