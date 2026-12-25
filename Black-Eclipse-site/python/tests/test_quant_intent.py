"""The deterministic quant-intent classifier and per-turn protocol.

The classifier is intentionally conservative: a plain quote/news/filing lookup
and a concept explanation must stay `none`, while a forecast, backtest, model or
factor request gets the right tier. A trade turn always keeps the trade surface.
"""

from __future__ import annotations

from dataclasses import dataclass
from types import SimpleNamespace

import pytest

from harness.quant_intent import (
    apply_intent_surfaces,
    apply_no_code_surface,
    apply_quant_context,
    apply_quant_surface,
    catalog_only_turn,
    classify_quant_intent,
    evaluate_quant_outcome,
    explicit_no_code,
    quant_intent_block,
    strategy_recovery_instruction,
)


@pytest.mark.parametrize(
    ("query", "tier", "kind"),
    [
        ("forecast gold for tomorrow", "standard", "forecast"),
        ("will gold rise tomorrow", "standard", "forecast"),
        ("what will gold do next week", "standard", "forecast"),
        ("calculate gold's 20-day volatility", "light", "risk"),
        ("compute the drawdown of my portfolio", "light", "risk"),
        ("run a monte carlo on my portfolio", "standard", "analysis"),
        ("backtest my 20/50 moving average strategy", "deep", "strategy"),
        ("design a momentum strategy for gold", "deep", "strategy"),
        ("build me a quant model", "deep", "model"),
        ("train a model to predict gold", "deep", "model"),
        ("create a factor model for the market", "deep", "factor"),
        ("build a DCF for Newmont", "deep", "financial_model"),
        ("run a walk-forward test on my strategy", "deep", "strategy"),
        ("optimize my strategy parameters", "deep", "strategy"),
    ],
)
def test_quant_tiers(query: str, tier: str, kind: str) -> None:
    intent = classify_quant_intent(query)
    assert intent.tier == tier, (query, intent.to_dict())
    assert intent.kind == kind, (query, intent.to_dict())


@pytest.mark.parametrize(
    "query",
    [
        "what is the price of gold",
        "gold quote",
        "gold news today",
        "summarize this 10-K",
        "explain the sharpe ratio",
        "what is a moving average",
        "how does a backtest work",
        "show me the latest AAPL earnings",
        "write alpha.py that prints ALPHA_OK",
        "Build a small package: write alpha.py and beta.py, run both, then write report.txt",
        "create model.py with a helper function",
    ],
)
def test_lookups_and_explanations_stay_none(query: str) -> None:
    assert classify_quant_intent(query).tier == "none", query


@pytest.mark.parametrize(
    "query",
    ["act as a quant trader", "be quantitative about this", "use quantitative methods"],
)
def test_explicit_quant_framing_gets_the_protocol(query: str) -> None:
    intent = classify_quant_intent(query)
    assert intent.tier == "standard", query
    assert "explicit quantitative framing" in intent.reasons


def test_trade_execution_wins() -> None:
    intent = classify_quant_intent("buy 0.01 lot XAUUSD")
    assert intent.tier == "none"
    assert intent.kind == "trade"
    assert "trade-intent" in intent.signals


def test_explicit_off_wins() -> None:
    intent = classify_quant_intent("build me a quant model", mode="off")
    assert intent.tier == "none"


def test_explicit_on_forces_standard_for_a_plain_ask() -> None:
    intent = classify_quant_intent("look at gold", mode="on")
    assert intent.tier == "standard"


def test_short_follow_up_inherits_the_prior_quant_tier() -> None:
    history = [
        {"role": "user", "content": "forecast gold for tomorrow"},
        {"role": "assistant", "content": "Here is a distribution."},
    ]
    intent = classify_quant_intent("do it", history)
    assert intent.tier == "standard"
    assert intent.kind == "forecast"
    assert "follow-up" in intent.signals


def test_follow_up_does_not_inherit_from_a_lookup() -> None:
    history = [
        {"role": "user", "content": "what is the price of gold"},
        {"role": "assistant", "content": "4025."},
    ]
    assert classify_quant_intent("do it", history).tier == "none"


def test_missing_inputs_are_named_for_a_vague_forecast() -> None:
    intent = classify_quant_intent("make a forecast")
    assert intent.tier == "standard"
    assert "instrument or universe" in intent.missing
    assert "horizon" in intent.missing


def test_block_is_empty_for_none() -> None:
    assert quant_intent_block(classify_quant_intent("gold price")) == ""


def test_standard_block_has_the_research_steps() -> None:
    block = quant_intent_block(classify_quant_intent("forecast gold for tomorrow"))
    assert "Quant protocol" in block
    assert "out-of-sample" in block
    assert "Never invent a metric" in block
    assert "No guaranteed return" in block
    assert "Visual contract (figure-first)" in block
    assert "render_quant_figures" in block
    assert "3D is a diagnostic" in block


def test_deep_block_names_the_synthesis_ladder() -> None:
    block = quant_intent_block(classify_quant_intent("build me a quant model"))
    assert "Model synthesis" in block
    assert "not a closed list" in block
    assert "reusable capability" in block
    assert "Never " in block and "self-enable" in block


def test_block_omits_a_tool_line_when_the_tool_is_not_bound() -> None:
    intent = classify_quant_intent("build me a quant model")
    without = quant_intent_block(intent, available={"analysis_run"})
    with_plan = quant_intent_block(
        intent, available={"analysis_run", "create_research_plan"}
    )
    assert "research plan" not in without
    assert "research plan" in with_plan


def test_strategy_block_names_the_native_engine_and_rules_out_scaffold_kit() -> None:
    intent = classify_quant_intent("find me a new strategy")
    block = quant_intent_block(
        intent,
        available={
            "create_strategy", "validate_strategy", "run_backtest",
            "list_strategies", "model_catalog",
        },
    )
    assert "The native strategy engine is bound" in block
    assert "`create_strategy`" in block
    assert "`run_backtest`" in block
    assert "do NOT require `code.write`" in block
    assert "Do not use `scaffold_kit` for a trading strategy" in block


def test_strategy_block_never_names_a_discovery_tool_that_is_not_bound() -> None:
    intent = classify_quant_intent("find me a new strategy")
    block = quant_intent_block(
        intent,
        available={"create_strategy", "run_backtest", "list_strategies"},
    )
    for absent in (
        "list_method_families", "recommend_methods", "scan_market_structure",
        "generate_method_hypotheses", "synthesize_method_strategy",
        "combine_methods", "mine_methods",
    ):
        assert absent not in block


def test_strategy_block_names_discovery_tools_only_when_bound() -> None:
    intent = classify_quant_intent("find me a new strategy")
    block = quant_intent_block(
        intent,
        available={
            "list_method_families", "recommend_methods", "scan_market_structure",
            "generate_method_hypotheses", "synthesize_method_strategy",
            "mine_methods", "create_strategy", "run_backtest",
        },
    )
    assert "`list_method_families`" in block
    assert "`mine_methods`" in block


def test_explicit_no_code_removes_code_tools_but_keeps_the_strategy_engine() -> None:
    assert explicit_no_code("find me a strategy but do not use scaffold_kit or write any code")
    assert explicit_no_code("find a strategy without code")
    assert not explicit_no_code("find me a new strategy")
    allowed = {
        "create_strategy", "run_backtest", "tool_code", "scaffold_kit",
        "write_file", "run_python_strategy", "tool_search", "tool_invoke",
    }
    kept, _ = apply_no_code_surface(allowed, _resolution(allowed))
    assert {"create_strategy", "run_backtest", "tool_search", "tool_invoke"} <= kept
    assert not ({"tool_code", "scaffold_kit", "write_file", "run_python_strategy"} & kept)


def test_no_code_query_gets_an_explicit_protocol_line() -> None:
    query = "find me a strategy but do not use scaffold_kit or write any code"
    block = quant_intent_block(
        classify_quant_intent(query),
        available={"create_strategy", "run_backtest", "tool_code"},
        query=query,
    )
    assert "explicitly asked for NO CODE" in block
    assert "native tool" in block


def test_apply_intent_surfaces_removes_code_tools_on_a_no_code_turn() -> None:
    query = "find me a strategy but do not use scaffold_kit or write any code"
    allowed = {
        "create_strategy", "run_backtest", "tool_code", "scaffold_kit",
        "write_file", "tool_search", "tool_invoke",
    }
    kept, _ = apply_intent_surfaces(_request(query), allowed, _resolution(allowed))
    assert {"create_strategy", "run_backtest", "tool_search", "tool_invoke"} <= kept
    assert not ({"tool_code", "scaffold_kit", "write_file"} & kept)


def test_catalog_conditional_is_detected_and_forbids_a_new_candidate() -> None:
    query = "what strategies do we already have? If none, propose one."
    assert catalog_only_turn(query)
    assert not catalog_only_turn("find me a new strategy")
    block = quant_intent_block(
        classify_quant_intent(query),
        available={"list_strategies", "create_strategy", "run_backtest"},
        query=query,
    )
    assert "INVENTORY-FIRST" in block
    assert "do not mine, synthesize, create or backtest a new candidate" in block


def test_negated_reuse_does_not_suppress_discovery() -> None:
    fresh = classify_quant_intent("find me a strategy and do NOT reuse existing models")
    assert fresh.kind == "discovery"
    assert "reuse" not in (fresh.signals or ())
    reused = classify_quant_intent("reuse my saved strategy")
    assert "reuse" in (reused.signals or ())


def test_strategy_recovery_fires_only_when_the_engine_was_not_called() -> None:
    allowed = {"create_strategy", "validate_strategy", "run_backtest", "list_strategies"}
    instruction = strategy_recovery_instruction(
        "find me a strategy and backtest it", allowed, ["scaffold_kit"],
    )
    assert "`create_strategy`" in instruction
    assert "`run_backtest`" in instruction
    assert "FRESH STRATEGY DISCOVERY" in instruction
    assert "Do NOT recycle old saved strategies" in instruction
    # A non-discovery strategy turn still uses the generic engine recovery.
    generic = strategy_recovery_instruction(
        "backtest this strategy", allowed, ["scaffold_kit"],
    )
    assert "`create_strategy`" in generic
    assert "`run_backtest`" in generic
    assert "scaffold_kit" in generic
    assert "Do not answer that you cannot find or build a strategy" in generic
    # Once the engine has run, no recovery is needed.
    assert strategy_recovery_instruction(
        "find me a strategy and backtest it", allowed, ["create_strategy", "run_backtest"],
    ) == ""
    # A discovery answer (a method card or a strategy list) is also a real answer.
    assert strategy_recovery_instruction(
        "find me a new strategy", allowed, ["list_method_families", "get_method_card"],
    ) == ""
    # A single clarifying question is respected.
    assert strategy_recovery_instruction(
        "find me a new strategy", allowed, ["clarify"],
    ) == ""
    # No native tool bound: do not invent one.
    assert strategy_recovery_instruction(
        "find me a strategy and backtest it", {"analysis_run"}, [],
    ) == ""


def test_attached_backtest_turn_is_directed_to_compute_in_tool_code() -> None:
    block = quant_intent_block(
        classify_quant_intent(
            "Please back test my strategy from the data attached above and show me the results"
        ),
        available={"tool_code", "analysis_run", "create_strategy", "run_backtest"},
        has_attachments=True,
    )
    assert "ATTACHED DATA IS AVAILABLE" in block
    assert "attachments[" in block
    assert "pd.read_csv" in block
    assert "register_local_dataset" in block
    allowed = {"tool_code", "analysis_run", "create_strategy", "run_backtest"}
    assert strategy_recovery_instruction(
        "backtest my strategy from the attached file", allowed, ["tool_code"],
        has_attachments=True,
    ) == ""


def test_quant_surface_keeps_the_discovery_bridges() -> None:
    allowed = {
        "create_strategy", "run_backtest", "get_historical_prices",
        "tool_search", "tool_invoke", "tool_code", "harness_inspect",
        "ui_get_application_map", "video_render",
    }
    kept, _ = apply_quant_surface(
        "find me a new strategy", allowed, _resolution(allowed)
    )
    assert {"tool_search", "tool_invoke", "tool_code", "harness_inspect"} <= kept
    assert "create_strategy" in kept
    assert "ui_get_application_map" not in kept


def test_quant_surface_keeps_the_delegation_bridges() -> None:
    """`/subagents` on a quant goal must keep the tool the directive names.

    The command rewrites the turn into "call delegate once", but its goal is
    quant vocabulary ("find me trading strategy to trade btc"), so the quant
    surface used to delete `delegate` and `tool_invoke` returned "outside the
    surface" — the fan-out silently became serial work.
    """
    allowed = {
        "create_strategy", "run_backtest", "get_historical_prices",
        "delegate", "delegate_async", "delegate_status", "delegate_result",
        "delegate_cancel", "delegate_steer", "delegate_wait",
        "ui_get_application_map", "video_render",
    }
    kept, _ = apply_quant_surface(
        "Run the /subagents agent swarm for this goal:\n"
        "Goal: find me trading strategy to trade btc",
        allowed, _resolution(allowed),
    )
    assert {
        "delegate", "delegate_async", "delegate_status", "delegate_result",
        "delegate_cancel", "delegate_steer", "delegate_wait",
    } <= kept
    # The narrowing still removes the genuinely unrelated tail.
    assert "ui_get_application_map" not in kept
    assert "video_render" not in kept


def test_plan_record_is_json_safe() -> None:
    record = classify_quant_intent("forecast gold for tomorrow").to_dict()
    assert record["tier"] == "standard"
    assert record["kind"] == "forecast"
    assert isinstance(record["signals"], list)
    assert isinstance(record["missing"], list)


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    async def emit(self, name: str, payload: dict) -> None:
        self.events.append((name, payload))


def _request(query: str, *, mode: str | None = None):
    context = {"quantMode": mode} if mode is not None else None
    return SimpleNamespace(
        input=SimpleNamespace(query=query, context=context, history=None)
    )


@pytest.mark.asyncio
async def test_apply_quant_context_appends_the_block_and_emits_the_plan() -> None:
    emitter = _Emitter()
    out = await apply_quant_context(
        _request("forecast gold for tomorrow"), {"analysis_run"}, "base", emitter
    )
    assert "Quant protocol" in out
    assert out.startswith("base")
    assert emitter.events[0][0] == "quant.plan"
    assert emitter.events[0][1]["kind"] == "forecast"


@pytest.mark.asyncio
async def test_apply_quant_context_respects_off_and_never_raises() -> None:
    emitter = _Emitter()
    out = await apply_quant_context(
        _request("forecast gold for tomorrow", mode="off"), {"analysis_run"}, "base", emitter
    )
    assert out == "base"
    assert emitter.events == []

    broken = SimpleNamespace(input=SimpleNamespace(query="x", context=None))
    assert await apply_quant_context(broken, None, "base", emitter) == "base"


@dataclass(frozen=True)
class _Resolution:
    allowed: frozenset[str]
    boundTools: int


def _resolution(allowed: set[str]) -> _Resolution:
    return _Resolution(frozenset(allowed), len(allowed))


def test_quant_surface_keeps_data_compute_and_artifacts() -> None:
    allowed = {
        "get_historical_prices", "analysis_run", "run_backtest",
        "create_strategy", "market_get_quote", "broker_bars", "python_chart",
        "render_quant_figures", "eclipse_report", "clarify", "ui_get_application_map",
        "video_render",
        "shell_run", "order_submit",
    }
    kept, resolution = apply_quant_surface(
        "forecast gold for tomorrow", allowed, _resolution(allowed)
    )
    assert "get_historical_prices" in kept
    assert "analysis_run" in kept
    assert "run_backtest" in kept
    assert "broker_bars" in kept
    assert "python_chart" in kept
    assert "render_quant_figures" in kept
    assert "ui_get_application_map" not in kept
    assert "video_render" not in kept
    assert "shell_run" not in kept
    assert "order_submit" not in kept
    assert len(kept) < len(allowed)
    assert resolution.boundTools == len(kept)


def test_quant_surface_leaves_a_lookup_untouched() -> None:
    allowed = {"get_historical_prices", "analysis_run", "ui_get_application_map"}
    kept, resolution = apply_quant_surface(
        "what is the price of gold", allowed, _resolution(allowed)
    )
    assert kept == allowed
    assert resolution.boundTools == len(allowed)


def test_quant_surface_never_widens_and_skips_a_tiny_surface() -> None:
    allowed = {"ui_get_application_map", "video_render"}
    kept, resolution = apply_quant_surface(
        "build me a quant model", allowed, _resolution(allowed)
    )
    assert kept == allowed
    assert resolution.boundTools == len(allowed)


def test_trade_precedence_precedes_the_quant_surface() -> None:
    allowed = {
        "order_submit", "broker_bars", "broker_quote", "analysis_run",
        "ui_get_application_map", "video_render",
    }
    request = SimpleNamespace(
        input=SimpleNamespace(
            query="buy 0.01 lot XAUUSD", history=None, context=None,
        )
    )
    kept, _ = apply_intent_surfaces(request, allowed, _resolution(allowed))
    assert "order_submit" in kept
    assert "ui_get_application_map" not in kept
    assert "video_render" not in kept


def test_quant_outcome_light_requires_a_computation() -> None:
    plan = {"tier": "light", "kind": "risk"}
    complete = evaluate_quant_outcome(plan, ["analysis_run"], "Volatility 18.2%")
    assert complete is not None and complete["complete"]
    incomplete = evaluate_quant_outcome(plan, ["get_historical_prices"], "18.2%")
    assert incomplete is not None and not incomplete["complete"]
    assert "a tool-backed computation" in incomplete["missing"]


def test_quant_outcome_standard_requires_a_named_artifact() -> None:
    plan = {"tier": "standard", "kind": "forecast"}
    result = evaluate_quant_outcome(plan, ["analysis_run"], "median 4025")
    assert result is not None and not result["complete"]
    assert "a named artifact" in result["missing"]

    complete = evaluate_quant_outcome(
        plan, ["analysis_run"], "Chart and experiment exp_abcd1234 attached."
    )
    assert complete is not None and complete["complete"]


def test_quant_outcome_deep_requires_validation_and_costs() -> None:
    plan = {"tier": "deep", "kind": "strategy"}
    tools = ["run_backtest", "run_walk_forward", "run_robustness_analysis"]
    missing = evaluate_quant_outcome(plan, tools, "Experiment exp_abcd1234.")
    assert missing is not None and not missing["complete"]
    assert "out-of-sample evidence" in missing["missing"]
    assert "cost evidence" in missing["missing"]

    missing_figure = evaluate_quant_outcome(
        plan, tools,
        "Experiment exp_abcd1234. Walk-forward out-of-sample Sharpe 1.2 after "
        "commission and slippage.",
    )
    assert missing_figure is not None and not missing_figure["complete"]
    assert "a computed figure" in missing_figure["missing"]

    complete = evaluate_quant_outcome(
        plan, tools,
        'Experiment exp_abcd1234. Walk-forward out-of-sample Sharpe 1.2 after '
        'commission and slippage. ```eclipse-response {"blocks":[{"type":"chart",'
        '"chartType":"auto"}]}```',
    )
    assert complete is not None and complete["complete"]
    assert complete["figures"] is True


def test_quant_outcome_does_not_force_a_figure_without_a_series() -> None:
    plan = {"tier": "standard", "kind": "forecast"}
    result = evaluate_quant_outcome(plan, ["analysis_run"], "Chart and experiment exp_abcd1234.")
    assert result is not None and result["complete"]
    assert result["figures"] is False
