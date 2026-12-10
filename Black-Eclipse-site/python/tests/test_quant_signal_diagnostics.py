"""Activation diagnostics: a run that cannot trade says *why*.

The failure this guards against is a strategy that validates, backtests cleanly
and produces zero trades — indistinguishable, before this, from a strategy that
traded and lost. Each test pins one link in that chain:

* a dead condition is named (path + label + the number of bars it was seen on);
* a working strategy is NOT flagged as dead;
* the two zero-trade causes (never fired vs. fired-but-filtered) are different
  reasons, not one generic "0 trades";
* diagnostics can be switched off, and then they cost nothing and claim nothing;
* the request that produced the strategy is kept as provenance;
* an explicitly named indicator cannot be silently swapped for another.
"""

from __future__ import annotations

import json

import pytest

from harness.persistence import AgentMemoryStore
from harness.quant import data as D
from harness.quant import engine as E
from harness.quant import fixtures as F
from harness.quant import strategy as S
from harness.quant.store import QuantStore
from harness.quant.tools import register_quant_tools
from harness.quant_intent import (
    evaluate_quant_outcome,
    finalize_quant_text,
    requested_indicators,
)
from harness.tools import ToolContext, ToolRegistry


def _dataset(rows=None):
    rows = rows if rows is not None else F.bull_market("TESTUSDT", n=300)
    return D.build_dataset(
        {"TESTUSDT": D.series_from_rows("TESTUSDT", "1d", rows, source="synthetic")}
    )


DEAD_SPEC = {
    "strategy": {"id": "never_fires", "name": "Never Fires", "version": "1.0.0"},
    "universe": {"symbols": ["TESTUSDT"]},
    "rules": {
        "entry": {"long": {"conditions": [
            {"left": {"ref": "close"}, "op": ">", "right": {"value": 1e12}}]}},
        "exit": {"stop_loss": {"type": "percent", "value": 2}},
    },
    "position_sizing": {"type": "percent_equity", "value": 90},
}

LIVE_SPEC = {
    "strategy": {"id": "ema_cross", "name": "EMA Cross", "version": "1.0.0"},
    "universe": {"symbols": ["TESTUSDT"]},
    "indicators": [
        {"id": "ema_fast", "type": "ema", "params": {"period": 5}},
        {"id": "ema_slow", "type": "ema", "params": {"period": 20}},
    ],
    "rules": {
        "entry": {"long": {"conditions": [
            {"left": {"ref": "ema_fast"}, "op": "cross_above",
             "right": {"ref": "ema_slow"}}]}},
        "exit": {"stop_loss": {"type": "percent", "value": 5}},
    },
    "position_sizing": {"type": "percent_equity", "value": 90},
}


# ── Engine: a dead rule is diagnosed, not just counted ------------------------

def test_dead_entry_rule_is_named_and_explained():
    res = E.run_backtest(S.parse_strategy(DEAD_SPEC), _dataset(), E.BacktestConfig())

    assert res.metrics["trade_count"] == 0
    diag = res.signal_diagnostics
    assert diag["consulted"] is True
    assert diag["entryBars"] > 0
    assert diag["entryFired"] == 0

    dead = diag["deadConditions"]
    assert len(dead) == 1
    assert dead[0]["path"] == "rules.entry.long.conditions[0]"
    assert dead[0]["label"] == "close > 1e+12"
    assert dead[0]["evaluated"] > 0

    codes = {w["code"] for w in res.warnings}
    assert "SIGNAL_NEVER_FIRED" in codes

    # The headline reason must distinguish this from "it traded and did badly".
    reasons = " ".join(res.qualification["reasons"])
    assert "never fired" in reasons
    assert "close > 1e+12" in reasons
    assert res.metrics_qualified is False


def test_working_strategy_is_not_reported_as_dead():
    res = E.run_backtest(S.parse_strategy(LIVE_SPEC), _dataset(), E.BacktestConfig())

    diag = res.signal_diagnostics
    assert diag["consulted"] is True
    assert diag["entryFired"] > 0
    assert diag["deadConditions"] == []
    assert all(node["fired"] > 0 for node in diag["nodes"] if node["kind"] == "condition")
    assert "SIGNAL_NEVER_FIRED" not in {w["code"] for w in res.warnings}


def test_activation_counts_are_bar_exact():
    # The condition `close > 0` holds on every evaluable bar of a positive series;
    # the counters must agree with the bars the engine actually walked.
    spec = json.loads(json.dumps(DEAD_SPEC))
    spec["rules"]["entry"]["long"]["conditions"][0]["right"] = {"value": 0.0}
    spec["strategy"]["id"] = "always_long"
    res = E.run_backtest(S.parse_strategy(spec), _dataset(), E.BacktestConfig())

    entry = res.signal_diagnostics["sides"]["entry.long"]
    assert entry["fired"] == entry["evaluated"]
    assert entry["fired"] > 0


def test_diagnostics_can_be_disabled_and_then_claim_nothing():
    res = E.run_backtest(
        S.parse_strategy(DEAD_SPEC), _dataset(), E.BacktestConfig(signal_diagnostics=False)
    )
    assert res.signal_diagnostics == {}
    assert "SIGNAL_NEVER_FIRED" not in {w["code"] for w in res.warnings}
    # It still refuses to call a zero-trade run qualified — the gate is older
    # than the diagnosis, and stays.
    assert res.metrics_qualified is False


def test_fired_but_filtered_is_a_different_reason():
    # Entry fires every bar, but sizing is zero-capital-equivalent: no order can
    # be filled. That is NOT "the rule never fired", and must not be reported so.
    spec = json.loads(json.dumps(DEAD_SPEC))
    spec["strategy"]["id"] = "fires_but_blocked"
    spec["rules"]["entry"]["long"]["conditions"][0]["right"] = {"value": 0.0}
    spec["risk"] = {"max_position_pct": 0.0000001}
    res = E.run_backtest(
        S.parse_strategy(spec), _dataset(), E.BacktestConfig(initial_capital=100.0)
    )

    if res.metrics["trade_count"] == 0:
        reasons = " ".join(res.qualification["reasons"])
        assert "never fired" not in reasons
        assert "no order was" in reasons or "0 trades" in reasons
    else:  # pragma: no cover - defensive: the filter did not bite on this fixture
        assert res.signal_diagnostics["entryFired"] > 0


def test_result_serializes_the_diagnostics():
    res = E.run_backtest(S.parse_strategy(DEAD_SPEC), _dataset(), E.BacktestConfig())
    payload = res.to_dict(include_series=False)
    assert payload["signalDiagnostics"]["entryFired"] == 0
    assert payload["signalDiagnostics"]["deadConditions"]


def test_portfolio_run_keeps_each_strategy_verdict():
    # Two strategies on different symbols share the rule path
    # `rules.entry.long`. One is dead, one trades. Merging by path alone would
    # mask the dead one, so each strategy keeps its own verdict.
    live = json.loads(json.dumps(DEAD_SPEC))
    live["strategy"]["id"] = "live"
    live["universe"]["symbols"] = ["ALPHAUSDT"]
    # `close > 0` is true on every bar: this strategy cannot fail to activate.
    live["rules"]["entry"]["long"]["conditions"][0]["right"] = {"value": 0.0}

    dead = json.loads(json.dumps(DEAD_SPEC))
    dead["strategy"]["id"] = "dead"
    dead["universe"]["symbols"] = ["BETAUSDT"]

    rows_a = F.bull_market("ALPHAUSDT", n=300)
    rows_b = F.bull_market("BETAUSDT", n=300, seed=7)
    dataset = D.build_dataset({
        "ALPHAUSDT": D.series_from_rows("ALPHAUSDT", "1d", rows_a, source="synthetic"),
        "BETAUSDT": D.series_from_rows("BETAUSDT", "1d", rows_b, source="synthetic"),
    })
    res = E.run_portfolio_backtest(
        [S.parse_strategy(live), S.parse_strategy(dead)], dataset, E.BacktestConfig()
    )

    per = res.signal_diagnostics["byStrategy"]
    assert set(per) == {"live", "dead"}
    assert per["dead"]["deadConditions"]
    assert per["dead"]["deadConditions"][0]["path"] == "rules.entry.long.conditions[0]"
    assert per["live"]["deadConditions"] == []



# ── Tools: provenance + the request the spec is supposed to answer -------------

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
    ctx = ToolContext(run_id="t", log=lambda *a, **k: None, quant_store=store)
    ctx.market_gateway = FakeGateway(F.bull_market("TESTUSDT", n=200))
    return registry, ctx, store


async def _call(registry, ctx, name, args):
    return await registry.execute(name, f"c_{name}", args, ctx)


async def test_origin_request_is_kept_on_the_strategy(env):
    registry, ctx, _ = env
    ctx.user_message = "build a 5/20 EMA crossover on TESTUSDT daily"
    r = await _call(registry, ctx, "create_strategy", {"strategy": LIVE_SPEC})
    assert r.ok and r.data["status"] == "OK", r.text
    assert r.data["strategy"]["spec"]["metadata"]["originRequest"] == ctx.user_message


async def test_named_indicator_cannot_be_silently_swapped(env):
    registry, ctx, _ = env
    ctx.user_message = "build an RSI mean-reversion strategy on TESTUSDT"
    # The spec uses EMAs and never declares an RSI: it would run, trade, and be
    # the wrong strategy.
    r = await _call(registry, ctx, "create_strategy", {"strategy": LIVE_SPEC})
    assert r.data["status"] == "REQUEST_MISMATCH"
    assert r.data["code"] == "STRATEGY_INDICATOR_MISMATCH"
    assert r.data["missing"] == ["rsi"]
    assert "RSI" in r.text.upper()


async def test_matching_indicator_is_accepted(env):
    registry, ctx, _ = env
    ctx.user_message = "build a 5/20 EMA crossover on TESTUSDT daily"
    r = await _call(registry, ctx, "create_strategy", {"strategy": LIVE_SPEC})
    assert r.data["status"] == "OK", r.text


def test_requested_indicators_ignores_vague_words():
    assert requested_indicators("build a momentum strategy for AAPL") == []
    assert requested_indicators("find a mean-reversion idea") == []
    assert requested_indicators("RSI(14) with a MACD filter") == ["rsi", "macd"]
    assert requested_indicators("bollinger band breakout") == ["bollinger"]


# ── The promise survives the repair loop ─────────────────────────────────────

RSI_SPEC = {
    "strategy": {"id": "rsi_mr", "name": "RSI Mean Reversion", "version": "1.0.0"},
    "universe": {"symbols": ["TESTUSDT"]},
    "indicators": [
        {"id": "rsi_2", "type": "rsi", "params": {"period": 2}},
        {"id": "ema_slow", "type": "ema", "params": {"period": 20}},
    ],
    "rules": {
        "entry": {"long": {"conditions": [
            {"left": {"ref": "rsi_2"}, "op": "<", "right": {"value": 10}}]}},
        "exit": {"stop_loss": {"type": "percent", "value": 2}},
    },
    "position_sizing": {"type": "percent_equity", "value": 90},
}
EMA_ONLY = [{"id": "ema_slow", "type": "ema", "params": {"period": 20}}]


async def test_update_cannot_drop_the_indicator_the_strategy_was_built_for(env):
    registry, ctx, store = env
    ctx.user_message = "build an RSI mean-reversion strategy on TESTUSDT"
    r = await _call(registry, ctx, "create_strategy", {"strategy": RSI_SPEC})
    assert r.data["status"] == "OK", r.text
    before = store.get_strategy("rsi_mr")

    # A repair turn with no indicator language of its own: the ORIGINAL request
    # is still the contract, so silently swapping RSI out is refused.
    ctx.user_message = "the backtest looks flat, try something else"
    r = await _call(registry, ctx, "update_strategy", {
        "strategyId": "rsi_mr",
        "updates": {
            "indicators": EMA_ONLY,
            "rules": {"entry": {"long": {"conditions": [
                {"left": {"ref": "ema_slow"}, "op": ">", "right": {"value": 0}}]}}},
        },
    })
    assert r.data["status"] == "REQUEST_MISMATCH"
    assert r.data["code"] == "STRATEGY_INDICATOR_MISMATCH"
    assert r.data["source"] == "origin"
    assert r.data["missing"] == ["rsi"]

    # Nothing was written: the stored spec still declares the RSI.
    after = store.get_strategy("rsi_mr")
    assert after["version"] == before["version"]
    assert {d["type"] for d in after["spec"]["indicators"]} == {"rsi", "ema"}


async def test_update_is_allowed_when_this_turn_redefines_the_strategy(env):
    registry, ctx, store = env
    ctx.user_message = "build an RSI mean-reversion strategy on TESTUSDT"
    r = await _call(registry, ctx, "create_strategy", {"strategy": RSI_SPEC})
    assert r.data["status"] == "OK", r.text

    # The user now asks for a MACD strategy: the NEW instruction wins.
    ctx.user_message = "actually make it a MACD crossover"
    r = await _call(registry, ctx, "update_strategy", {
        "strategyId": "rsi_mr",
        "updates": {
            "indicators": [{"id": "macd_1", "type": "macd", "params": {}}],
            "rules": {"entry": {"long": {"conditions": [
                {"left": {"ref": "macd_1"}, "op": ">", "right": {"value": 0}}]}}},
        },
    })
    assert r.data["status"] == "OK", r.text
    assert {d["type"] for d in store.get_strategy("rsi_mr")["spec"]["indicators"]} == {"macd"}


# ── "Complete" means the strategy acted, not just that a backtest ran ─────────

def _plan(kind="strategy", tier="standard"):
    return {"tier": tier, "kind": kind}


def test_a_backtest_that_placed_nothing_is_not_a_complete_strategy_turn():
    outcome = evaluate_quant_outcome(
        _plan(),
        ["create_strategy", "run_backtest"],
        "Here is your strategy. Artifacts: exp_abcd1234",
        ["Backtest complete\nTrades 0 | Win n/a | PF n/a\nSIGNALS: the entry rule was "
         "evaluated on 280 bars and fired on none."],
    )
    assert outcome is not None
    assert outcome["complete"] is False
    assert any("can trade on the data" in item for item in outcome["missing"])


def test_the_last_backtest_decides_not_the_first():
    # A first attempt that placed nothing, then a repair that traded: complete.
    outcome = evaluate_quant_outcome(
        _plan(),
        ["create_strategy", "run_backtest"],
        "Fixed it. Artifacts: exp_abcd1234",
        ["Trades 0 | Win n/a", "Trades 7 | Win 42.9%"],
    )
    assert outcome is not None
    assert not any("can trade on the data" in item for item in outcome["missing"])


def test_a_non_strategy_backtest_is_not_graded_on_trades():
    outcome = evaluate_quant_outcome(
        _plan(kind="analysis"),
        ["run_backtest"],
        "The idea loses money. Artifacts: exp_abcd1234",
        ["Trades 0 | Win n/a"],
    )
    assert outcome is not None
    assert not any("can trade on the data" in item for item in outcome["missing"])


class _Msg:
    def __init__(self, **fields):
        self.__dict__.update(fields)


def test_the_dead_signal_reaches_the_users_answer():
    # The whole chain: tool result text -> outcome -> the appended Eclipse check.
    assistant = _Msg(type="ai", tool_calls=[
        {"name": "create_strategy"}, {"name": "run_backtest"},
    ])
    tool = _Msg(
        type="tool", name="run_backtest",
        content="Backtest complete\nTrades 0 | Win n/a | PF n/a\n"
                "SIGNALS: the entry rule was evaluated on 280 bars and fired on none.",
    )
    text = finalize_quant_text(
        "build a momentum strategy for AAPL", None, [assistant, tool],
        "Here is the strategy. Artifacts: exp_abcd1234",
    )
    assert "Eclipse check: still missing" in text
    assert "can trade on the data" in text


