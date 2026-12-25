"""Canonical symbols for the quant engine.

The market layer accepts exchange-qualified identifiers (`US:SPY`, `SPY.US`,
`NASDAQ:QQQ`), while the quant engine keys a dataset by the bare ticker the
provider returns (`SPY`). Without one translation, a strategy saved with
`US:SPY` cannot find the `SPY` series and a bare `QQQ` can be rejected as
ambiguous between venues.

This module is deliberately small and deterministic: it never guesses an
instrument. It only strips an EXPLICIT venue qualifier and reports the market
hint so the gateway can disambiguate a bare ticker on a retry.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

#: Explicit data-source routing prefixes (case-insensitive).
#: Keeps source provenance deterministic in CLI runs, manifests, and prompts.
SOURCE_PREFIXES: tuple[str, ...] = ("local", "jdds", "custom")


@dataclass(frozen=True)
class SymbolRoute:
    """Resolved source-routing and venue hint for a symbol specifier."""

    raw: str
    symbol: str
    source: Optional[str] = None
    market: Optional[str] = None
    dataset: Optional[str] = None

    def to_dict(self) -> dict[str, Optional[str]]:
        return {
            "raw": self.raw,
            "symbol": self.symbol,
            "source": self.source,
            "market": self.market,
            "dataset": self.dataset,
        }


#: Explicit prefix -> the market hint the front door understands.
_PREFIX_MARKETS = {
    "US": "US", "USA": "US", "NYSE": "US", "NASDAQ": "US",
    "AMEX": "US", "ARCA": "US", "BATS": "US",
    "LSE": "L", "LON": "L",
    "TSX": "TO", "TSE": "TO",
    "HKEX": "HK", "SEHK": "HK",
    "SH": "CN", "SS": "CN", "SZ": "CN", "BJ": "CN",
    "NSE": "IN", "BSE": "IN",
    "KRX": "KR",
    "TWSE": "TW", "TPEX": "TW",
    "HOSE": "VN",
    "B3": "BR", "BYMA": "AR",
    "ASX": "AU",
}

#: Suffix -> market hint. Mirrors `market/instruments.SUFFIX_TO_MARKET` for
#: the venues the quant engine can execute on.
_SUFFIX_MARKETS = (
    (".US", "US"), (".L", "L"), (".TO", "TO"), (".HK", "HK"), (".AX", "AU"),
    (".SH", "CN"), (".SS", "CN"), (".SZ", "CN"), (".BJ", "CN"),
    (".NS", "IN"), (".BO", "IN"),
    (".KS", "KR"), (".KQ", "KR"),
    (".TW", "TW"), (".TWO", "TW"),
    (".VN", "VN"),
    (".SA", "BR"),
    (".BA", "AR"),
)


def split_symbol(symbol: str) -> tuple[str, Optional[str]]:
    """Return ``(bare_symbol, market_hint)`` for an explicit qualifier.

    Examples::

        US:SPY      -> ("SPY", "US")
        NASDAQ:QQQ  -> ("QQQ", "US")
        SPY.US      -> ("SPY", "US")
        SPY         -> ("SPY", None)
        BTC-USD     -> ("BTC-USD", None)
    """
    text = str(symbol or "").strip().upper()
    if not text:
        return "", None
    if ":" in text:
        prefix, rest = text.split(":", 1)
        if rest and prefix in _PREFIX_MARKETS:
            return rest.strip(), _PREFIX_MARKETS[prefix]
        # An unknown namespace is not silently discarded.
        return text, None
    for suffix, market in _SUFFIX_MARKETS:
        if text.endswith(suffix) and len(text) > len(suffix):
            return text[: -len(suffix)], market
    return text, None


def parse_symbol_route(symbol: str) -> SymbolRoute:
    """Parse optional source-routing prefix, dataset id, and venue qualifier.

    Examples::

        local:AAPL.US          -> SymbolRoute(source="local", symbol="AAPL", market="US")
        jdds:US:SPY            -> SymbolRoute(source="jdds", symbol="SPY", market="US")
        custom:my_ds:AAPL.US   -> SymbolRoute(source="custom", dataset="my_ds", symbol="AAPL", market="US")
        US:SPY                 -> SymbolRoute(source=None, symbol="SPY", market="US")
        SPY                    -> SymbolRoute(source=None, symbol="SPY", market=None)
    """
    raw = str(symbol or "").strip()
    if not raw:
        return SymbolRoute(raw=raw, symbol="")
    source: Optional[str] = None
    dataset: Optional[str] = None
    remainder = raw
    if ":" in raw:
        head, tail = raw.split(":", 1)
        head_lower = head.strip().lower()
        if tail.strip() and head_lower in SOURCE_PREFIXES:
            source = head_lower
            remainder = tail.strip()
            if source == "custom" and ":" in remainder:
                ds_name, ds_sym = remainder.split(":", 1)
                if ds_name.strip() and ds_sym.strip():
                    dataset = ds_name.strip()
                    remainder = ds_sym.strip()
    bare, market = split_symbol(remainder)
    return SymbolRoute(raw=raw, symbol=bare, source=source, market=market, dataset=dataset)


def normalize_symbol(symbol: str) -> str:
    """The bare ticker the quant dataset/engine keys on."""
    return split_symbol(symbol)[0]


def market_hint(symbol: str) -> Optional[str]:
    """The explicit venue market, or None when the caller did not name one."""
    return split_symbol(symbol)[1]


__all__ = [
    "SOURCE_PREFIXES",
    "SymbolRoute",
    "market_hint",
    "normalize_symbol",
    "parse_symbol_route",
    "split_symbol",
]
