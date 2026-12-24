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

from typing import Optional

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


def normalize_symbol(symbol: str) -> str:
    """The bare ticker the quant dataset/engine keys on."""
    return split_symbol(symbol)[0]


def market_hint(symbol: str) -> Optional[str]:
    """The explicit venue market, or None when the caller did not name one."""
    return split_symbol(symbol)[1]


__all__ = ["market_hint", "normalize_symbol", "split_symbol"]
