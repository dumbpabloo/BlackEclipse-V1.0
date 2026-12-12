"""Single-ticker / company investment research protocol.

The pre-graph deterministic research gate (`research/mandate.py`) only intercepts
strict two-period financial comparisons. General investment research requests
("Research AAPL and tell me if it's a good investment", "Analyze NVDA") fall
through to the general agent loop. This module detects those requests and
supplies a concise, evidence-first DAG execution protocol so the agent pulls
real market, fundamental, valuation, and news data before synthesizing a thesis.
"""

from __future__ import annotations

import re
from typing import Optional

_RESEARCH_VERB_RE = re.compile(
    r"\b(research|analyze|analyse|evaluate|assess|deep[\s-]?dive|thesis|"
    r"good investment|worth buying|should i buy|should i invest|bull and bear)\b",
    re.IGNORECASE,
)

_TICKER_RE = re.compile(r"\b([A-Z]{1,5}(?:\.[A-Z]{1,2})?)\b")

_NON_TICKERS = frozenset({
    "I", "A", "AN", "THE", "AND", "OR", "FOR", "IN", "ON", "AT", "TO", "OF",
    "IS", "IT", "BE", "AS", "BY", "DO", "IF", "MY", "ME", "US", "UK", "EU",
    "AI", "ML", "API", "DCF", "LBO", "ETF", "SEC", "MT5", "DAG", "ROI", "ROE",
    "PE", "EPS", "USD", "EUR", "GBP", "JPY", "BTC", "ETH", "SOL", "BUY", "SELL",
    "GOOD", "BAD", "BEST", "NEW", "NOW", "HOW", "WHY", "WHAT", "WHEN",
})


def extract_research_ticker(query: str) -> Optional[str]:
    """Return a likely ticker symbol if the query is a single-ticker research ask."""
    text = str(query or "").strip()
    if not text or not _RESEARCH_VERB_RE.search(text):
        return None
    for match in _TICKER_RE.finditer(text):
        candidate = match.group(1)
        if candidate not in _NON_TICKERS and len(candidate) >= 2:
            return candidate
    return None


def investment_research_protocol(query: str) -> Optional[str]:
    """Return a structured evidence-backed research protocol for investment asks."""
    ticker = extract_research_ticker(query)
    if not ticker:
        return None
    return (
        f"## Investment Research Protocol ({ticker})\n"
        "You are answering an investment research request. Do NOT write a thesis "
        "from memory alone. Execute an evidence-backed workflow first:\n"
        f"1. **Gather data in parallel** (use `parallel_execute` or parallel tool calls) for `{ticker}`:\n"
        "   - Live quote & price history (`get_quote`, `get_historical_prices`)\n"
        "   - Company profile & financial statements (`fundamentals_get_company_profile`, `fundamentals_get_financials` or `get_fundamentals`)\n"
        "   - Deterministic metrics & valuation (`finance_metrics`, `finance_valuation`, or `financial_model_build`)\n"
        "   - Recent news & catalysts (`research_search_news`)\n"
        "2. **Never fabricate numbers**: if a metric or filing period is missing, state `UNAVAILABLE`.\n"
        "3. **Synthesize a decision-ready brief**: Current Price & Trend, Fundamentals & Growth, "
        "Valuation, Bull Case, Bear Case / Key Risks, and a clear Evidence-Backed Verdict citing the retrieved figures."
    )
