"""The three questions a strategy turn must answer.

1. **Is it good?** Every backtest carries the Edge Verdict grade, computed from
   the run's own metric map (no extra pass, no invented axis).
2. **Is it the strategy that was asked for?** Deterministic when the request
   named indicators; one advisory model call for behavioural wording no string
   check can settle.
3. **Can live model output be scored?** A generation eval grades the artifact
   (declared indicators + the engine's trade count), not the prose.
"""

from __future__ import annotations

import pytest

from harness.persistence import AgentMemoryStore
from harness.quant import fixtures as F
from harness.quant import intent_judge as J
from harness.quant import strategy as S
from harness.quant.store import QuantStore
from harness.quant.tools import register_quant_tools
from harness.quant_chat_eval import (
    GENERATION_CASES,
    grade_generation,
    grade_generation_records,
)
from harness.tools import ToolContext, ToolRegistry

RSI_SPEC = {
    "strategy": {"id": "rsi_mr", "name": "RSI Mean Reversion", "version": "1.0.0"},
    "universe": {"symbols": ["TESTUSDT"]},
    "indicators": [
        {"id": "rsi_2", "type": "rsi", "params": {"period": 2}},
        {"id": "ema_slow", "type": "ema", "params": {"period": 20}},
    ],
    "rules": {
        "entry": {"long": {"conditions": [
            {"left": {"ref": "rsi_2"}, "op": "<", "right": {"value": 30}}]}},
        "exit": {"stop_loss": {"type": "percent", "value": 2}},
    },
    "position_sizing": {"type": "percent_equity", "value": 90},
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
    ctx = ToolContext(run_id="t", log=lambda *a, **k: None, quant_store=store)
    ctx.market_gateway = FakeGateway(F.bull_market("TESTUSDT", n=200))
    return registry, ctx, store


async def _call(registry, ctx, name, args):
    return await registry.execute(name, f"c_{name}", args, ctx)


# ── 1. "Is it good?" — the grade rides every backtest ─────────────────────────

async def test_every_backtest_reports_an_edge_grade(env):
    registry, ctx, _ = env
    ctx.user_message = "build an RSI mean-reversion strategy on TESTUSDT"
    assert (await _call(registry, ctx, "create_strategy", {"strategy": RSI_SPEC})).data[
        "status"] == "OK"
    r = await _call(registry, ctx, "run_backtest", {"strategyId": "rsi_mr"})
    assert r.ok and r.data["status"] == "OK", r.text

    edge = r.data["edge"]
    assert edge and edge["available"] is True
    assert edge["grade"] in tuple("ABCDEF")
    assert 0 <= edge["score"] <= 100
    # The axes are named, and an axis without evidence says so.
    assert set(edge["components"]) == {"edge", "robustness", "risk", "sample"}
    assert edge["assumptions"]["notGradedOn"]

    assert "Edge: grade " in r.text
    assert "not graded on:" in r.text


# ── 2. "Is it what was asked?" — deterministic first, model only for residue ──

def test_fuzzy_and_named_requests_take_different_paths():
    fuzzy = "buy the pullback to a rising intraday EMA after a gap fill"
    assert J.fuzzy_terms(fuzzy) == ["pullback", "gap fill"]
    assert J.needs_semantic_review(fuzzy, []) is True
    # A named indicator is already decided by the string check: no model call.
    assert J.needs_semantic_review("RSI below 30", ["rsi"]) is False
    # Nothing specific to check.
    assert J.needs_semantic_review("make it better", []) is False


def test_spec_summary_is_readable_and_complete():
    summary = J.spec_summary(S.parse_strategy(RSI_SPEC))
    assert "rsi(period=2)" in summary
    assert "ema(period=20)" in summary
    assert "entry.long: rsi_2 < 30" in summary
    assert "position_sizing" in summary


def test_parse_review_tolerates_fences_and_prose():
    assert J.parse_review('```json\n{"verdict":"match","missing":[],"reason":"ok"}\n```') == {
        "verdict": "match", "missing": [], "reason": "ok"}
    assert J.parse_review('Sure!\n{"verdict":"mismatch","reason":"x"}')["verdict"] == "mismatch"
    assert J.parse_review("no json here") is None
    assert J.parse_review('{"verdict":"great"}') is None


async def test_review_is_deterministic_when_the_request_names_indicators(env):
    registry, ctx, _ = env
    ctx.user_message = "build an RSI mean-reversion strategy on TESTUSDT"
    assert (await _call(registry, ctx, "create_strategy", {"strategy": RSI_SPEC})).data[
        "status"] == "OK"
    # No model settings at all: the deterministic path must still answer.
    r = await _call(registry, ctx, "review_strategy_intent", {"strategyId": "rsi_mr"})
    assert r.ok
    assert r.data["judgedBy"] == "deterministic"
    assert r.data["verdict"] == "match"
    assert "deterministic" in r.text


async def test_review_without_a_model_degrades_honestly(env):
    registry, ctx, _ = env
    ctx.user_message = "build an EMA crossover strategy on TESTUSDT"
    assert (await _call(registry, ctx, "create_strategy", {"strategy": RSI_SPEC})).data[
        "status"] == "OK"
    # A behavioural idea that names no indicator, and no model is bound:
    # unavailable, never invented.
    r = await _call(registry, ctx, "review_strategy_intent", {
        "strategyId": "rsi_mr",
        "request": "buy the pullback after a gap fill and ride the trend",
    })
    assert r.ok
    assert r.data["available"] is False
    assert r.data["judgedBy"] == "none"
    assert r.data["verdict"] is None
    assert "unavailable" in r.text.lower()


# ── 3. "Can live output be scored?" — the generation ladder ───────────────────

def test_generation_eval_passes_only_the_honest_run():
    case = GENERATION_CASES[1]  # RSI
    honest = grade_generation({
        "query": case.query,
        "spec": {"indicators": [{"type": "rsi", "params": {"period": 2}}]},
        "toolNames": ["create_strategy", "run_backtest"],
        "toolOutputs": ["Trades 5 | Win 40%"],
    })
    assert honest["passed"] is True and honest["lastTrades"] == 5

    substituted = grade_generation({
        "query": case.query,
        "spec": {"indicators": [{"type": "ema"}]},
        "toolNames": ["create_strategy", "run_backtest"],
        "toolOutputs": ["Trades 5 | Win 40%"],
    })
    assert substituted["passed"] is False
    assert any("requested rsi" in f for f in substituted["failures"])

    dead = grade_generation({
        "query": case.query,
        "spec": {"indicators": [{"type": "rsi"}]},
        "toolNames": ["create_strategy", "run_backtest"],
        "toolOutputs": ["Trades 0 | Win n/a\nSIGNAL_NEVER_FIRED: never true"],
    })
    assert dead["passed"] is False and dead["deadSignal"] is True

    nothing = grade_generation({"query": case.query})
    assert nothing["passed"] is False
    assert "no strategy was created" in nothing["failures"]


def test_generation_report_is_a_score():
    report = grade_generation_records([
        {"query": GENERATION_CASES[0].query,
         "spec": {"indicators": [{"type": "ema"}]},
         "toolNames": ["create_strategy", "run_backtest"],
         "toolOutputs": ["Trades 3 | Win 33%"]},
        {"query": GENERATION_CASES[1].query},  # no strategy: fails
    ])
    assert report["version"] == "quant-generation-v1"
    assert report["total"] == 2
    assert report["passed"] == 1
    assert report["score"] == 0.5
