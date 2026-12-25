"""Single-asset / cross-persona investment & quant research protocol.

The pre-graph deterministic research gate (`research/mandate.py`) only intercepts
strict two-period financial comparisons. General research requests
("Research AAPL", "Analyze BTC-USD", "Evaluate local:SPY.US") fall through to
the general agent loop. This module detects those requests across equities,
ETFs, crypto, and source-routed symbols, and supplies an evidence-first
protocol aligned with `docs/RESEARCH-PHILOSOPHY.md`.
"""

from __future__ import annotations

import re
from typing import Optional

_RESEARCH_VERB_RE = re.compile(
    r"\b(research|analyze|analyse|evaluate|assess|deep[\s-]?dive|thesis|"
    r"good investment|worth buying|should i buy|should i invest|bull and bear|"
    r"backtest|validate strategy|test factor|feature importance)\b",
    re.IGNORECASE,
)

# Matches source-routed symbols (local:AAPL.US, jdds:HOSE:VNM, custom:ds:SPY),
# crypto pairs (BTC-USD), exchange-qualified tickers (RELIANCE.NS), and bare tickers.
_ROUTED_OR_TICKER_RE = re.compile(
    r"\b((?:local|jdds|custom):[A-Za-z0-9_.:-]{1,32}|"
    r"[A-Z]{2,6}-USD[T]?|"
    r"[A-Z]{1,5}(?:\.[A-Z]{1,3})?)\b",
    re.IGNORECASE,
)

_NON_TICKERS = frozenset({
    "I", "A", "AN", "THE", "AND", "OR", "FOR", "IN", "ON", "AT", "TO", "OF",
    "IS", "IT", "BE", "AS", "BY", "DO", "IF", "MY", "ME", "US", "UK", "EU",
    "AI", "ML", "API", "DCF", "LBO", "ETF", "SEC", "MT5", "DAG", "ROI", "ROE",
    "PE", "EPS", "USD", "EUR", "GBP", "JPY", "BUY", "SELL", "ARE",
    "GOOD", "BAD", "BEST", "NEW", "NOW", "HOW", "WHY", "WHAT", "WHEN",
    "TEST", "RUN", "SHOW", "DEEP", "DIVE", "BULL", "BEAR", "RISK", "DATA",
})


def extract_research_ticker(query: str) -> Optional[str]:
    """Return a likely symbol (equity, crypto, or source-routed) for a research ask."""
    text = str(query or "").strip()
    if not text or not _RESEARCH_VERB_RE.search(text):
        return None
    for match in _ROUTED_OR_TICKER_RE.finditer(text):
        candidate = match.group(1)
        low = candidate.lower()
        if low.startswith(("local:", "jdds:", "custom:")):
            return candidate
        upper = candidate.upper()
        if candidate != upper and not upper.endswith(("-USD", "-USDT")):
            # Bare tickers must be uppercase in natural prose to avoid matching words.
            continue
        if upper not in _NON_TICKERS and len(upper) >= 2:
            return upper
    return None


def investment_research_protocol(query: str) -> Optional[str]:
    """Return a structured evidence-first + falsification research protocol."""
    ticker = extract_research_ticker(query)
    if not ticker:
        return None
    return (
        f"## Research Protocol ({ticker})\n"
        "Follow the BlackEclipse Research Philosophy (`docs/RESEARCH-PHILOSOPHY.md`):\n"
        f"1. **Ground in parallel** for `{ticker}` before writing any thesis:\n"
        "   - Market data & price history (`get_quote`, `get_historical_prices`)\n"
        "   - Profile, filings & statements where applicable (`fundamentals_get_company_profile`, `fundamentals_get_financials` or `get_fundamentals`)\n"
        "   - Deterministic metrics, valuation, or quant/factor tests (`finance_metrics`, `finance_valuation`, walk-forward, `strict_bench`, or Risk X-Ray)\n"
        "   - Recent news, conflicts & catalysts (`research_search_news`)\n"
        "2. **Evidence & honesty invariants**:\n"
        "   - Never fabricate numbers or URLs; mark missing metrics or periods `UNAVAILABLE`.\n"
        "   - Surface cross-source conflicts and `as_of` freshness explicitly.\n"
        "3. **Adversarial falsification & invalidation**:\n"
        "   - Include a dedicated **Falsifier / Bear Case** trying to break the thesis (source conflicts, valuation/margin risk, OOS decay, regime concentration, sample size).\n"
        "   - End with **2–3 concrete Invalidation Triggers** (measurable thresholds or upcoming catalyst dates) plus a reproducible summary citing retrieved figures."
    )
