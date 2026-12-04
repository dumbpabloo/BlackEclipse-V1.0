"""A strategy turn that tried a code-write kit instead of the native engine.

The observed failure: the bot called `scaffold_kit`, got `PROFILE_DENIED` (it
needs `code.write`), and answered that it could not find or build a strategy
while `create_strategy` and `run_backtest` were bound and unused. `maybe_recover`
must send that turn back to the native, read-only strategy chain once.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from harness.final_answer import maybe_recover
from harness.quant_intent import classify_quant_intent


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    async def emit(self, name: str, data: dict) -> None:
        self.events.append((name, data))


def _request(query: str) -> SimpleNamespace:
    return SimpleNamespace(runId="run_strategy_recovery", input=SimpleNamespace(query=query))


def test_maybe_recover_sends_a_scaffold_kit_strategy_turn_to_the_native_engine():
    emitter = _Emitter()
    allowed = {
        "create_strategy", "validate_strategy", "run_backtest", "list_strategies",
    }
    result = asyncio.run(maybe_recover(
        request=_request("find me a strategy and backtest it"),
        emitter=emitter,
        state={"tools_used": ["scaffold_kit"]},
        final_text=(
            "I cannot backtest it: the write route is denied at the profile level, "
            "so I have no way to test a strategy."
        ),
        allowed=allowed,
        step=2,
        max_steps=24,
    ))
    assert result is not None
    instruction, attempts = result
    assert attempts == 1
    assert "`create_strategy`" in instruction
    assert "`run_backtest`" in instruction
    assert "code.write" in instruction
    assert "scaffold_kit" in instruction
    assert any(
        name == "answer.recovery_started" and data.get("reason") == "strategy_no_engine_call"
        for name, data in emitter.events
    )


def test_maybe_recover_does_not_fire_after_the_native_engine_ran():
    result = asyncio.run(maybe_recover(
        request=_request("find me a strategy and backtest it"),
        emitter=_Emitter(),
        state={"tools_used": ["list_strategies", "create_strategy", "run_backtest"]},
        final_text="Backtest complete: Sharpe 0.8 net of costs.",
        allowed={"create_strategy", "validate_strategy", "run_backtest", "list_strategies"},
        step=4,
        max_steps=24,
    ))
    assert result is None


def test_maybe_recover_does_not_invent_a_strategy_tool_that_is_not_bound():
    result = asyncio.run(maybe_recover(
        request=_request("find me a strategy and backtest it"),
        emitter=_Emitter(),
        state={"tools_used": ["scaffold_kit"]},
        final_text="I cannot build a strategy here.",
        allowed={"market_get_quote", "analysis_run"},
        step=2,
        max_steps=24,
    ))
    assert result is None


def test_a_stale_finance_agent_still_exposes_the_native_strategy_chain():
    """The full surface pipeline for the failing bot configuration.

    A stale/partial 344-tool config used to omit the strategy chain entirely.
    The finance agent repairs its declared list from the live registry, the
    quant surface keeps the discovery bridges, and the code-first menu keeps the
    native strategy schemas visible so the model never has to reach for a kit.
    """
    from harness.agents import get_agent
    from harness.code_mode import bound_surface
    from harness.quant_intent import apply_quant_surface, quant_intent_block
    from harness.surface import resolve_surface_detail
    from harness.tools import ToolDefinition, ToolRegistry

    registry = ToolRegistry()

    async def _handler(args, ctx):
        return "ok", {}

    names = (
        "market_get_quote", "list_strategies", "create_strategy",
        "validate_strategy", "run_backtest", "list_method_families",
        "recommend_methods", "mine_methods", "model_catalog",
        "tool_search", "tool_invoke", "tool_code", "harness_inspect",
    )
    for name in names:
        registry.register(ToolDefinition(
            name=name, description=name, input_schema={"type": "object"},
            handler=_handler, permission="read",
        ))

    stale = get_agent("eclipse-agent").model_copy(
        update={"tools": ["market_get_quote"]},
    )
    resolved = resolve_surface_detail(stale, registry, {}, None)
    allowed = set(resolved.allowed or ())
    quant, _ = apply_quant_surface(
        "find me a new strategy", allowed, resolved,
    )
    visible = set(bound_surface(get_agent("eclipse-agent"), list(quant or ()), registry))
    block = quant_intent_block(
        classify_quant_intent("find me a new strategy"),
        available=visible,
    )

    assert {"list_strategies", "create_strategy", "validate_strategy", "run_backtest"} <= visible
    assert "The native strategy engine is bound" in block
    assert "Do not use `scaffold_kit` for a trading strategy" in block
