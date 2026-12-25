"""Tests for Memory-Recycling fix, Alpha Collection naming, and 4-Tier Paper/Math-Alpha Miner."""

from __future__ import annotations

import json

from harness.quant.cli import run_cli as quant_cli
from harness.quant.discovery.brief import build_research_brief
from harness.quant.discovery.combiner import IdeaComponent, combine_ideas
from harness.quant.discovery.paper_miner import (
    PaperAlphaCard,
    build_paper_search_queries,
    check_paper_feasibility,
    paper_card_to_component,
    parse_arxiv_atom,
    parse_openalex_works,
    screen_paper_cards,
)
from harness.quant_intent import strategy_recovery_instruction

_SAMPLE_ARXIV = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2304.01234v2</id>
    <published>2023-04-03T12:00:00Z</published>
    <title>Residual Momentum and Volatility Scaling</title>
    <summary>We show residual momentum outperforms raw momentum after costs.</summary>
    <author><name>Jane Quant</name></author>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2501.99999v1</id>
    <published>2025-01-10T00:00:00Z</published>
    <title>Future 2025 Alpha Paper</title>
    <summary>Should be excluded when as_of is 2023.</summary>
    <author><name>Future Author</name></author>
  </entry>
</feed>
"""


def test_discovery_guard_blocks_list_strategies_only():
    # Calling only list_strategies on a fresh discovery turn must NOT satisfy the guard.
    nudge = strategy_recovery_instruction(
        "find me a strategy for SPY",
        {"list_strategies", "create_strategy", "run_backtest", "scan_market_structure"},
        ["list_strategies"],
    )
    assert "FRESH STRATEGY DISCOVERY" in nudge
    assert "Do NOT recycle" in nudge

    # Calling an active discovery/research tool satisfies it cleanly.
    ok = strategy_recovery_instruction(
        "find me a strategy for SPY",
        {"list_strategies", "create_strategy", "run_backtest", "scan_market_structure"},
        ["scan_market_structure"],
    )
    assert ok == ""


def test_arxiv_openalex_screening_feasibility_and_combiner():
    arxiv_cards = parse_arxiv_atom(_SAMPLE_ARXIV)
    assert len(arxiv_cards) == 2
    assert arxiv_cards[0].paper_id == "arxiv:2304.01234"

    oa_payload = {
        "results": [
            {
                "id": "https://openalex.org/W1",
                "doi": "https://doi.org/10.1016/j.jfineco.2020.01.001",
                "display_name": "Factor Momentum Everywhere",
                "publication_year": 2020,
                "cited_by_count": 320,
                "authorships": [{"author": {"display_name": "Ehsani"}}],
                "abstract_inverted_index": {"Factor": [0], "momentum": [1], "persists": [2]},
            },
            {
                "id": "https://openalex.org/W2",
                "doi": "https://doi.org/10.1016/j.jfineco.2020.01.001",
                "display_name": "Factor Momentum Everywhere (dup)",
                "publication_year": 2020,
                "cited_by_count": 10,
            },
        ]
    }
    oa_cards = parse_openalex_works(oa_payload)
    assert len(oa_cards) == 2
    assert oa_cards[0].intuition == "Factor momentum persists"

    screened = screen_paper_cards([*arxiv_cards, *oa_cards], as_of="2023-12-31", limit=5)
    ids = [c["paperId"] for c in screened["included"]]
    assert ids[0] == "doi:10.1016/j.jfineco.2020.01.001"  # higher citations ranked first
    assert "arxiv:2304.01234" in ids
    assert "arxiv:2501.99999" not in ids  # excluded by as_of
    reasons = {e["reason"] for e in screened["excluded"]}
    assert "duplicate paper" in reasons
    assert any("as_of" in r for r in reasons)

    # Feasibility check
    l3_card = PaperAlphaCard(
        paper_id="arxiv:2101.00001", title="L3 Imbalance", required_inputs=("ohlcv", "l3_orderbook")
    )
    feas = check_paper_feasibility(l3_card, {"ohlcv", "volume"})
    assert feas["status"] == "UNAVAILABLE_INPUTS"
    assert feas["missingInputs"] == ["l3_orderbook"]

    # Feasible paper -> IdeaComponent -> combiner preserves paperCitations
    ok_card = PaperAlphaCard(
        paper_id="arxiv:2304.01234",
        title="Residual Momentum",
        year=2023,
        url="http://arxiv.org/abs/2304.01234",
        formula="rank(close / delay(close, 20) - 1)",
        required_inputs=("ohlcv",),
    )
    wrapped = paper_card_to_component(ok_card, available_inputs={"ohlcv", "volume"})
    assert wrapped["status"] == "OK"
    flt = IdeaComponent(id="lib:vol_filter", role="filter", source="library")
    combo = combine_ideas(wrapped["component"], flt)
    assert combo["status"] == "OK"
    assert combo["paperCitations"][0]["paperId"] == "arxiv:2304.01234"
    assert combo["paperCitations"][0]["formula"] == "rank(close / delay(close, 20) - 1)"


def test_brief_knowledge_tier_and_cli_papers(capsys):
    lab = build_research_brief("Search research papers and Alpha Collection for momentum on SPY")
    assert lab.lane == "lab"
    assert lab.budgets.knowledge_tier == "full_funnel"
    assert lab.budgets.max_papers == 5

    plan = build_paper_search_queries("residual momentum", regime="trending", as_of="2022-12-31")
    assert plan["asOfYear"] == 2022
    assert "q-fin.TR" in plan["tier1"]["arxiv"]["query"]

    assert quant_cli(["papers", "residual momentum", "--as-of", "2022-12-31", "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "PLAN_READY"
    assert out["plan"]["asOfYear"] == 2022
