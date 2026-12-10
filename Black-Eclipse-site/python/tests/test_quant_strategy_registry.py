"""Registry reachability, dedupe, version lookup, walk-forward and data guards."""

from __future__ import annotations

import json

import pytest

from harness.model_catalog import register_model_catalog_tool
from harness.persistence import AgentMemoryStore
from harness.quant import data as D
from harness.quant import engine as E
from harness.quant import fixtures as F
from harness.quant import strategy as S
from harness.quant.research import ResearchResult
from harness.quant.store import QuantStore
from harness.quant.strategy_match import score_specs
from harness.quant.tools import register_quant_tools
from harness.tool_disclosure import REGISTRY_TOOLS, resolve_disclosure
from harness.tools import ToolContext, ToolDefinition, ToolRegistry


def _base_spec(strategy_id="ema_cross", name="EMA Cross", symbol="TESTUSDT", version="1.0.0"):
    return {
        "strategy": {"id": strategy_id, "name": name, "version": version,
                     "description": "EMA 5/20 crossover trend follower"},
        "universe": {"symbols": [symbol]},
        "indicators": [
            {"id": "ema_fast", "type": "ema", "params": {"period": 5}},
            {"id": "ema_slow", "type": "ema", "params": {"period": 20}},
            {"id": "atr", "type": "atr", "params": {"period": 14}},
        ],
        "rules": {"entry": {"long": {"conditions": [
            {"left": {"ref": "ema_fast"}, "op": "cross_above", "right": {"ref": "ema_slow"}}]}},
            "exit": {"stop_loss": {"type": "atr", "value": 2}}},
        "position_sizing": {"type": "percent_equity", "value": 90},
    }


def _rsi_spec(strategy_id="rsi_rev", name="RSI Reversal", symbol="NEWCO", version="1.0.0"):
    return {
        "strategy": {"id": strategy_id, "name": name, "version": version,
                     "description": "RSI-14 mean reversion"},
        "universe": {"symbols": [symbol]},
        "indicators": [{"id": "rsi14", "type": "rsi", "params": {"period": 14}}],
        "rules": {"entry": {"long": {"conditions": [
            {"left": {"ref": "rsi14"}, "op": "<", "right": {"value": 30}}]}},
            "exit": {"long": {"conditions": [
                {"left": {"ref": "rsi14"}, "op": ">", "right": {"value": 55}}]}}},
    }


class FakeGateway:
    def __init__(self, rows):
        self.rows = rows

    async def get_historical_prices(self, symbol, market=None, *, start=None, end=None,
                                    interval="1d", adjusted=True, currency=None,
                                    freshness="slow"):
        from harness.market.models import HistoricalPriceSeries, MarketMeta, OHLCVBar

        return HistoricalPriceSeries(
            meta=MarketMeta(symbol=symbol, provider="synthetic", asset_type="crypto"),
            interval=interval,
            bars=[OHLCVBar(**{k: r[k] for k in
                              ("timestamp", "open", "high", "low", "close", "volume")})
                  for r in self.rows],
        )


@pytest.fixture()
def env(tmp_path):
    ams = AgentMemoryStore(str(tmp_path / "am.db"))
    store = QuantStore(ams, artifact_root=str(tmp_path / "art"))
    registry = ToolRegistry()
    register_quant_tools(registry)
    register_model_catalog_tool(registry)
    ctx = ToolContext(run_id="t", log=lambda *a, **k: None, quant_store=store)
    ctx.market_gateway = FakeGateway(F.bull_market("TESTUSDT", n=200))
    return registry, ctx, store


async def _call(registry, ctx, name, args):
    return await registry.execute(name, f"c_{name}", args, ctx)


# 1 ── Registry tools are bound without a search call ──────────────────────────

async def test_tool_search_independence(env):
    registry, ctx, _store = env
    allowed = {"create_strategy", "run_backtest", "tool_search", "tool_invoke",
               "read_tool_output"}
    plan = resolve_disclosure(
        allowed, registry, window=8_000,
        environ={"HARNESS_TOOL_DISCLOSURE": "on"},
    )
    bound = set(plan.allowed or set())
    assert REGISTRY_TOOLS <= bound
    # Callable with zero preceding tool_search: the schema is bound, not found.
    ctx.allowed = bound
    listed = await _call(registry, ctx, "list_strategies", {})
    catalog = await _call(registry, ctx, "model_catalog", {"kind": "strategy"})
    assert listed.data["status"] == "OK"
    assert catalog.data["status"] == "OK"


# 2 ── Identical spec is refused with a populated reason ───────────────────────

async def test_dedupe_identical_spec(env):
    registry, ctx, _store = env
    first = await _call(registry, ctx, "create_strategy", {"strategy": _base_spec()})
    assert first.data["status"] == "OK"
    again = await _call(registry, ctx, "create_strategy", {"strategy": _base_spec()})
    assert again.data["status"] == "DUPLICATE_CANDIDATES"
    top = again.data["candidates"][0]
    assert top["score"] >= 0.85
    assert top["reason"] and "same indicators" in top["reason"]
    assert "version_strategy" in again.data["hint"]


# 3 ── A genuinely new instrument + indicator is created ───────────────────────

async def test_dedupe_distinct_spec(env):
    registry, ctx, _store = env
    await _call(registry, ctx, "create_strategy", {"strategy": _base_spec()})
    created = await _call(registry, ctx, "create_strategy", {"strategy": _rsi_spec()})
    assert created.data["status"] == "OK", created.text
    assert created.data["strategy"]["id"] == "rsi_rev"


async def test_same_rules_on_a_new_instrument_is_not_a_duplicate(env):
    registry, ctx, _store = env
    await _call(registry, ctx, "create_strategy", {"strategy": _base_spec()})
    other = _base_spec("ema_cross_spy", "EMA Cross", symbol="SPY")
    created = await _call(registry, ctx, "create_strategy", {"strategy": other})
    assert created.data["status"] == "OK", created.text


def _short_spec(strategy_id="ema_cross_short", version="1.0.0"):
    return {
        "strategy": {"id": strategy_id, "name": "EMA Cross Short", "version": version,
                     "description": "EMA 5/20 crossover short-only trend follower"},
        "universe": {"symbols": ["TESTUSDT"]},
        "indicators": [
            {"id": "ema_fast", "type": "ema", "params": {"period": 5}},
            {"id": "ema_slow", "type": "ema", "params": {"period": 20}},
        ],
        "rules": {
            "entry": {"short": {"conditions": [
                {"left": {"ref": "ema_fast"}, "op": "cross_below",
                 "right": {"ref": "ema_slow"}}]}},
            "exit": {"short": {"conditions": [
                {"left": {"ref": "ema_fast"}, "op": "cross_above",
                 "right": {"ref": "ema_slow"}}]}},
        },
        "risk": {"allow_long": False, "allow_short": True},
        "position_sizing": {"type": "percent_equity", "value": 90},
    }


async def test_short_strategy_request_rejects_a_long_only_spec(env):
    from harness.quant_intent import requested_trade_side

    assert requested_trade_side("Create me a short strategy.") == "short"
    assert requested_trade_side("Create me a short-term momentum strategy.") is None
    registry, ctx, _store = env
    ctx.user_message = "Create me a short strategy."
    wrong = await _call(registry, ctx, "create_strategy", {"strategy": _base_spec()})
    assert wrong.data["status"] == "REQUEST_MISMATCH"
    assert wrong.data["code"] == "STRATEGY_SIDE_MISMATCH"
    right = await _call(registry, ctx, "create_strategy", {"strategy": _short_spec()})
    assert right.data["status"] == "OK", right.text
    assert right.data["strategy"]["spec"]["rules"]["entry"]["short"]


def test_time_stop_and_exit_signal_cannot_flip_a_short():
    """Two exits on one bar must not close twice and leave a long position.

    Reproduced by a short-only SPY strategy whose time stop and exit signal both
    fired on 2010-09-03: two buy exits filled, the second flipped the book long.
    """
    spec = S.parse_strategy({
        "id": "short_exit_guard",
        "name": "Short exit guard",
        "universe": {"symbols": ["TESTUSDT"]},
        "rules": {
            "entry": {"short": {"conditions": [
                {"left": {"ref": "close"}, "op": ">", "right": {"value": 1}}]}},
            "exit": {"short": {"conditions": [
                {"left": {"ref": "close"}, "op": ">", "right": {"value": 0}}]},
                "time_stop_bars": 1},
        },
        "risk": {"allow_long": False, "allow_short": True},
    })
    rows = F.bull_market("TESTUSDT", n=40)
    dataset = D.build_dataset({
        "TESTUSDT": D.series_from_rows("TESTUSDT", "1d", rows, source="synthetic"),
    })
    result = E.run_backtest(spec, dataset, E.BacktestConfig(initial_capital=100_000))
    assert result.trades, "the fixture must trade"
    assert {t["direction"] for t in result.trades} == {"short"}


# 4 ── Suffix noise does not create a new family ───────────────────────────────

def test_dedupe_suffix_normalisation():
    a = _base_spec("x_v1", "X v1")
    b = _base_spec("x_costed", "X costed")
    c = _base_spec("x_full", "X full")
    assert score_specs(a, b)["score"] >= 0.85
    assert score_specs(a, c)["score"] >= 0.85
    assert score_specs(b, c)["score"] >= 0.85


# 5 ── "v2.0.1" and "2.0.1" are the same lookup ────────────────────────────────

async def test_version_prefix(env):
    registry, ctx, _store = env
    spec = _base_spec(version="2.0.1")
    created = await _call(registry, ctx, "create_strategy", {"strategy": spec})
    assert created.data["status"] == "OK"
    prefixed = await _call(registry, ctx, "load_strategy",
                           {"strategyId": "ema_cross", "version": "v2.0.1"})
    plain = await _call(registry, ctx, "load_strategy",
                        {"strategyId": "ema_cross", "version": "2.0.1"})
    assert prefixed.data["status"] == plain.data["status"] == "OK"
    assert prefixed.data["version"] == plain.data["version"] == "2.0.1"
    assert prefixed.data["contentHash"] == plain.data["contentHash"]
    pstatus = await _call(registry, ctx, "get_experiment_status",
                          {"strategyId": "ema_cross", "version": "v2.0.1"})
    status = await _call(registry, ctx, "get_experiment_status",
                         {"strategyId": "ema_cross", "version": "2.0.1"})
    assert pstatus.data["strategy"]["version"] == "2.0.1"
    assert status.data["strategy"]["version"] == "2.0.1"


# 6 ── Walk-forward windows persist, round-trip, and missing OOS is null ───────

async def test_walkforward_roundtrip(env):
    registry, ctx, store = env
    ctx.market_gateway = FakeGateway(F.bull_market("TESTUSDT", n=600))
    await _call(registry, ctx, "create_strategy", {"strategy": _base_spec()})
    space = {"indicators.0.params.period": [5, 8], "indicators.1.params.period": [20, 30]}
    run = await _call(registry, ctx, "run_walk_forward", {
        "strategyId": "ema_cross", "version": "v1.0.0", "paramSpace": space,
        "trainBars": 250, "testBars": 100, "maxEvaluations": 4, "seed": 1,
    })
    assert run.ok and run.data["status"] == "OK", run.text
    exp_id = run.data["experimentId"]
    status = await _call(registry, ctx, "get_experiment_status", {"experimentId": exp_id})
    assert status.data["windows"]
    assert status.data["coverage"]["windows_run"] >= 1
    # IS metrics survive the round-trip exactly.
    assert status.data["windows"][0]["inSample"]["sharpe"] == run.data["windows"][0]["inSample"]["sharpe"]

    # A window the engine could not evaluate persists null, never 0.00.
    missing = ResearchResult(
        kind="walk_forward", status="OK", metrics={"sharpe": 1.0},
        payload={"windows": [{
            "train": {"start": "2020-01-01", "end": "2020-06-01"},
            "test": {"start": "2020-06-02", "end": "2020-09-01"},
            "inSample": {"sharpe": 0.7351, "total_return": 4.2},
            "outOfSample": {"sharpe": None, "total_return": None},
        }]},
    )
    missing_id = store.save_experiment(
        missing, strategy_id="ema_cross", strategy_version="1.0.0",
        kind="walk_forward")
    stored = store.get_experiment(missing_id)
    assert stored["windows"][0]["outOfSample"]["sharpe"] is None
    assert stored["coverage"] == {"windows_run": 1, "windows_with_oos": 0}
    assert any(w["code"] == "OOS_UNAVAILABLE" for w in stored["warnings"])


# 7 ── A data gap above 2% withholds the headline ──────────────────────────────

def test_data_gap_qualification():
    rows = F.bull_market("TESTUSDT", n=200)
    gapped = rows[:50] + rows[80:]
    dataset = D.build_dataset({
        "TESTUSDT": D.series_from_rows("TESTUSDT", "1d", gapped, source="synthetic"),
    })
    spec = S.parse_strategy(_base_spec())
    result = E.run_backtest(spec, dataset, E.BacktestConfig(initial_capital=100_000))
    assert result.metrics_qualified is False
    reasons = " ".join(result.qualification.get("reasons") or [])
    assert "DATA_GAP" in reasons
    assert result.observability.get("gapSegments")


# 8 ── Archive hides, never deletes ────────────────────────────────────────────

async def test_archive_not_delete(env):
    registry, ctx, store = env
    await _call(registry, ctx, "create_strategy", {"strategy": _base_spec()})
    await _call(registry, ctx, "create_strategy", {"strategy": _rsi_spec()})
    result = await _call(registry, ctx, "archive_strategies", {"ids": ["rsi_rev"]})
    assert result.data["status"] == "OK"
    default_ids = {s["id"] for s in store.list_strategies()}
    assert "rsi_rev" not in default_ids
    with_archived = {s["id"] for s in store.list_strategies(include_archived=True)}
    assert "rsi_rev" in with_archived
    assert store.get_strategy("rsi_rev")["id"] == "rsi_rev"
    assert len(store.list_versions("rsi_rev")) == 1


# Extra: natural language resolves instead of minting. ────────────────────────

async def test_resolve_strategy_intent(env):
    registry, ctx, _store = env
    dip = _rsi_spec("spy_dip_entry_trend_ride_v1",
                    "SPY dip entry, trend ride (RSI-2 < 10 above SMA200)", "SPY")
    dip["strategy"]["description"] = "Buys dips inside a bull market, rides the trend"
    await _call(registry, ctx, "create_strategy", {"strategy": dip})
    resolved = await _call(registry, ctx, "resolve_strategy", {
        "intent": "something that buys dips in a bull market",
    })
    assert resolved.data["status"] == "OK"
    assert resolved.data["matches"][0]["id"] == "spy_dip_entry_trend_ride_v1"
    assert resolved.data["matches"][0]["reason"].startswith("matched ")


# Extra: hygiene never merges distinct instruments into one family. ───────────

async def test_hygiene_keeps_distinct_universes(env):
    from harness.quant.registry_hygiene import plan_backlog

    registry, ctx, store = env
    await _call(registry, ctx, "create_strategy", {"strategy": _base_spec()})
    await _call(registry, ctx, "create_strategy", {
        "strategy": _base_spec("ema_cross_spy", "EMA Cross", symbol="SPY"),
    })
    plan = plan_backlog(store)
    assert plan["familyCount"] == 2
    assert plan["archive"] == []

