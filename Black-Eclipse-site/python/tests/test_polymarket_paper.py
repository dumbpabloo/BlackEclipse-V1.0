"""Phase 2 tests: Direct read-only Polymarket client, tools, paper positions,
and automatic resolution settlement (winning = 1.0, losing = 0.0) with exact
fill-log reconciliation.
"""

from __future__ import annotations

import json

import pytest

from harness.market.polymarket import (
    CLOB_BOOK_URL,
    GAMMA_MARKETS_URL,
    PolymarketClient,
    parse_market,
    parse_orderbook,
    register_polymarket_tools,
)
from harness.paper.polymarket_settlement import (
    reset_settlement_cooldowns,
    settle_resolved_polymarket_positions,
)
from harness.paper.store import PaperLedger


def _sample_gamma_market(*, closed: bool = False, prices: list[str] | None = None):
    return {
        "slug": "will-btc-hit-150k-2026",
        "conditionId": "0xabc123",
        "question": "Will BTC hit $150k in 2026?",
        "active": not closed,
        "closed": closed,
        "umaResolutionStatus": "resolved" if closed else "",
        "outcomes": json.dumps(["Yes", "No"]),
        "clobTokenIds": json.dumps(["tok_yes_1", "tok_no_2"]),
        "outcomePrices": json.dumps(prices or ["0.62", "0.38"]),
        "volumeNum": 1_250_000.0,
        "liquidityNum": 85_000.0,
    }


def test_parse_market_pairs_outcomes_tokens_and_resolution():
    open_m = parse_market(_sample_gamma_market(closed=False))
    assert open_m["resolved"] is False
    assert open_m["winningOutcome"] is None
    assert open_m["outcomes"][0] == {"outcome": "Yes", "tokenId": "tok_yes_1", "price": 0.62}
    assert open_m["outcomes"][1] == {"outcome": "No", "tokenId": "tok_no_2", "price": 0.38}

    resolved_m = parse_market(_sample_gamma_market(closed=True, prices=["1", "0"]))
    assert resolved_m["resolved"] is True
    assert resolved_m["winningOutcome"] == "Yes"


def test_parse_orderbook_computes_mid_and_handles_empty_honestly():
    book = parse_orderbook(
        {
            "bids": [{"price": "0.60", "size": "100"}, {"price": "0.61", "size": "50"}],
            "asks": [{"price": "0.63", "size": "80"}, {"price": "0.65", "size": "40"}],
        },
        token_id="tok_yes_1",
    )
    assert book["available"] is True
    assert book["bestBid"] == 0.61
    assert book["bestAsk"] == 0.63
    assert book["mid"] == pytest.approx(0.62)
    assert book["spread"] == pytest.approx(0.02)

    empty = parse_orderbook({}, token_id="tok_empty")
    assert empty["available"] is False
    assert empty["mid"] is None


@pytest.mark.asyncio
async def test_polymarket_client_search_get_and_orderbook():
    async def fake_get(url: str, params: dict):
        if url == GAMMA_MARKETS_URL:
            return [_sample_gamma_market(closed=False)]
        if url == CLOB_BOOK_URL:
            return {"bids": [{"price": "0.55", "size": "10"}], "asks": [{"price": "0.57", "size": "10"}]}
        raise AssertionError(f"unexpected url {url}")

    client = PolymarketClient(http_get=fake_get)
    found = await client.search_markets("btc", limit=5)
    assert len(found) == 1
    assert found[0]["slug"] == "will-btc-hit-150k-2026"

    one = await client.get_market(slug="will-btc-hit-150k-2026")
    assert one is not None
    assert one["outcomes"][0]["tokenId"] == "tok_yes_1"

    ob = await client.get_orderbook("tok_yes_1")
    assert ob["mid"] == pytest.approx(0.56)


@pytest.mark.asyncio
async def test_polymarket_paper_positions_and_auto_settlement_reconcile(tmp_path):
    reset_settlement_cooldowns()
    ledger = PaperLedger(str(tmp_path / "poly.db"))
    acct = ledger.create_account(name="pm-test", initial_cash=1_000.0)
    aid = acct["accountId"]

    # Buy both Yes (winner) and No (loser) on the same market — isolated by outcome.
    o_yes = ledger.submit_order(
        aid,
        symbol="will-btc-hit-150k-2026",
        side="buy",
        quantity=100,
        price=0.60,
        market="polymarket",
        token_id="tok_yes_1",
        outcome="Yes",
    )
    o_no = ledger.submit_order(
        aid,
        symbol="will-btc-hit-150k-2026",
        side="buy",
        quantity=50,
        price=0.40,
        market="polymarket",
        token_id="tok_no_2",
        outcome="No",
    )
    assert o_yes["status"] == "filled"
    assert o_no["status"] == "filled"
    assert o_yes["symbol"] == "will-btc-hit-150k-2026:YES"
    assert o_no["symbol"] == "will-btc-hit-150k-2026:NO"

    # First sweep while market is still open -> unresolved + cooled down
    state = {"closed": False}

    async def fake_get(url: str, params: dict):
        if state["closed"]:
            return [_sample_gamma_market(closed=True, prices=["1", "0"])]
        return [_sample_gamma_market(closed=False)]

    client = PolymarketClient(http_get=fake_get)
    r1 = await settle_resolved_polymarket_positions(ledger, client, account_id=aid, cooldown_seconds=60.0, now=1000.0)
    assert r1["settledCount"] == 0
    assert r1["unresolved"] == 2

    # Immediate re-check is skipped by cooldown
    r2 = await settle_resolved_polymarket_positions(ledger, client, account_id=aid, cooldown_seconds=60.0, now=1010.0)
    assert r2["skippedCooldown"] == 2

    # Market resolves Yes=1.0, No=0.0 after cooldown expires
    state["closed"] = True
    r3 = await settle_resolved_polymarket_positions(ledger, client, account_id=aid, cooldown_seconds=60.0, now=1100.0)
    assert r3["settledCount"] == 2

    # Cash: 1000 - 60 (Yes) - 20 (No) + 100 (Yes payout) + 0 (No payout) = 1020
    # Realized PnL: +40 (Yes) - 20 (No) = +20
    after = ledger.get_account(aid)
    assert after["positions"] == []
    assert after["cash"] == pytest.approx(1_020.0)
    assert after["realizedPnl"] == pytest.approx(20.0)

    settlements = ledger.list_settlements(aid)
    assert len(settlements) == 2
    assert {s["resolvedPrice"] for s in settlements} == {0.0, 1.0}

    # Ledger still reconciles 100% exactly from fills
    recon = ledger.reconcile(aid)
    assert recon["ok"] is True


def test_register_polymarket_tools():
    class _Reg:
        def __init__(self):
            self.names = []

        def register(self, tool):
            self.names.append(tool.name)

    reg = _Reg()
    register_polymarket_tools(reg)
    assert set(reg.names) == {
        "polymarket_search_markets",
        "polymarket_get_market",
        "polymarket_get_orderbook",
    }
