"""Phase 4 tests: Multi-model trading shootout, lookahead prevention,
failure isolation, disqualification rules, and cost-aware scorecard persistence.
"""

from __future__ import annotations

import pytest

from harness.paper.store import PaperLedger
from harness.quant_bench.shootout import (
    ContenderSpec,
    LookaheadError,
    ShootoutConfig,
    ShootoutStore,
    TimeGatedMarketView,
    run_shootout,
)


def _rising_series():
    return {
        "AAPL": [
            {"ts": "2026-01-01", "open": 100.0, "close": 100.0},
            {"ts": "2026-01-02", "open": 105.0, "close": 105.0},
            {"ts": "2026-01-03", "open": 110.0, "close": 110.0},
            {"ts": "2026-01-04", "open": 120.0, "close": 120.0},
        ]
    }


def test_time_gated_market_view_blocks_lookahead():
    view = TimeGatedMarketView(_rising_series(), "2026-01-02")
    assert view.get_price("AAPL") == 105.0
    assert len(view.get_history("AAPL", lookback=10)) == 2
    with pytest.raises(LookaheadError):
        view.get_bar("AAPL", ts="2026-01-03")


@pytest.mark.asyncio
async def test_shootout_ranks_contenders_isolates_failures_and_persists(tmp_path):
    db_path = str(tmp_path / "shootout.db")
    ledger = PaperLedger(db_path)
    store = ShootoutStore(db_path)
    cfg = ShootoutConfig(
        name="jan-tech-shootout",
        symbols=("AAPL",),
        initial_cash=10_000.0,
        commission_rate=0.0,
        slippage_rate=0.0,
    )

    def bull_model(view: TimeGatedMarketView, state: dict):
        if view.current_ts == "2026-01-01":
            return {
                "orders": [{"symbol": "AAPL", "side": "buy", "quantity": 50}],
                "tokensInput": 400,
                "tokensOutput": 100,
                "costUsd": 0.05,
            }
        return {"orders": [], "tokensInput": 100, "tokensOutput": 20, "costUsd": 0.01}

    def cash_model(view: TimeGatedMarketView, state: dict):
        return {"orders": [], "tokensInput": 50, "tokensOutput": 10, "costUsd": 0.005}

    def crashing_model(view: TimeGatedMarketView, state: dict):
        if view.current_ts == "2026-01-02":
            raise RuntimeError("simulated provider 500")
        return []

    run = await run_shootout(
        cfg,
        _rising_series(),
        [
            ContenderSpec("cash", "CashBot", cash_model, provider="local"),
            ContenderSpec("crash", "FlakyModel", crashing_model, provider="remote"),
            ContenderSpec("bull", "BullModel", bull_model, provider="openai"),
        ],
        ledger=ledger,
        store=store,
    )

    assert run["barCount"] == 4
    assert len(run["results"]) == 3

    r1, r2, r3 = run["results"]
    assert r1["contenderId"] == "bull"
    assert r1["rank"] == 1
    assert r1["status"] == "COMPLETED"
    assert r1["metrics"]["totalReturnPct"] == pytest.approx(10.0)
    assert r1["metrics"]["reconciledOk"] is True
    assert r1["metrics"]["costUsd"] == pytest.approx(0.08)
    assert r1["metrics"]["returnPerDollar"] == pytest.approx(1000.0 / 0.08)

    assert r2["contenderId"] == "cash"
    assert r2["rank"] == 2
    assert r2["status"] == "COMPLETED"
    assert r2["metrics"]["totalReturnPct"] == 0.0

    # Crashing contender is isolated as FAILED and ranked last
    assert r3["contenderId"] == "crash"
    assert r3["rank"] == 3
    assert r3["status"] == "FAILED"
    assert "simulated provider 500" in (r3["disqualifiedReason"] or "")

    # Persisted cleanly in SQLite
    listed = store.list_runs()
    assert len(listed) == 1
    loaded = store.get_run(run["runId"])
    assert loaded is not None
    assert len(loaded["results"]) == 3


@pytest.mark.asyncio
async def test_shootout_disqualifies_position_limit_and_disallowed_short(tmp_path):
    db_path = str(tmp_path / "shootout_dq.db")
    ledger = PaperLedger(db_path)
    store = ShootoutStore(db_path)
    cfg = ShootoutConfig(
        name="risk-limits",
        symbols=("AAPL",),
        initial_cash=10_000.0,
        commission_rate=0.0,
        slippage_rate=0.0,
        max_position_pct=25.0,
        allow_short=False,
    )

    def oversized_model(view: TimeGatedMarketView, state: dict):
        if view.current_ts == "2026-01-01":
            return [{"symbol": "AAPL", "side": "buy", "quantity": 60}]  # 60% > 25%
        return []

    def short_model(view: TimeGatedMarketView, state: dict):
        if view.current_ts == "2026-01-01":
            return [{"symbol": "AAPL", "side": "short", "quantity": 10}]
        return []

    run = await run_shootout(
        cfg,
        _rising_series(),
        [
            ContenderSpec("big", "Oversized", oversized_model),
            ContenderSpec("shorter", "Shorter", short_model),
        ],
        ledger=ledger,
        store=store,
    )
    by_id = {r["contenderId"]: r for r in run["results"]}
    assert by_id["big"]["status"] == "DISQUALIFIED"
    assert "MAX_POSITION_EXCEEDED" in (by_id["big"]["disqualifiedReason"] or "")
    assert by_id["shorter"]["status"] == "DISQUALIFIED"
    assert by_id["shorter"]["disqualifiedReason"] == "SHORT_NOT_ALLOWED"
