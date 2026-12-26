"""Tests for DAG orchestration wiring, intent-routed specialist tool bundles,
and the single-ticker investment research protocol.
"""

from __future__ import annotations

from harness.agents import ECLIPSE_AGENT
from harness.orchestration.tools import TOOL_NAMES as ORCHESTRATION_TOOLS
from harness.research.investment_protocol import (
    extract_research_ticker,
    investment_research_protocol,
)
from harness.tool_disclosure import (
    QUANT_BUNDLE_TOOLS,
    RESEARCH_BUNDLE_TOOLS,
    TRADING_BUNDLE_TOOLS,
    intent_specialist_tools,
)


def test_dag_orchestration_tools_allowlisted_on_eclipse_agent():
    allowlist = set(ECLIPSE_AGENT.tools)
    for name in ORCHESTRATION_TOOLS:
        assert name in allowlist, f"{name} missing from ECLIPSE_AGENT.tools"
    assert "parallel_execute" in allowlist
    assert "dependency_graph" in allowlist


def test_intent_specialist_tools_routes_domains():
    research = intent_specialist_tools("Research AAPL valuation and fundamentals")
    assert RESEARCH_BUNDLE_TOOLS <= research
    assert "parallel_execute" in research

    quant = intent_specialist_tools("Backtest a momentum strategy with walk-forward")
    assert QUANT_BUNDLE_TOOLS <= quant

    trading = intent_specialist_tools("Deploy my strategy as an MT5 trading bot")
    assert TRADING_BUNDLE_TOOLS <= trading

    empty = intent_specialist_tools("hello there")
    assert empty == frozenset()


def test_investment_research_protocol_triggers_on_single_ticker_queries():
    assert extract_research_ticker("Research AAPL and tell me if it's a good investment") == "AAPL"
    assert extract_research_ticker("Analyze NVDA") == "NVDA"
    assert extract_research_ticker("hello there") is None

    proto = investment_research_protocol("Research AAPL and tell me if it's a good investment")
    assert proto is not None
    assert "AAPL" in proto
    assert "Ground in parallel" in proto
    assert "UNAVAILABLE" in proto
    assert investment_research_protocol("hello there") is None
