"""Round 5 / C3: confined code over the READ-ONLY tool catalog."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from harness.code import sandbox
from harness.code_mode import MAX_TOOL_CALLS, enabled, run_code_mode
from harness.tools import ToolContext, ToolDefinition, ToolRegistry


def _registry() -> ToolRegistry:
    reg = ToolRegistry()

    async def echo(args, _ctx):
        return f"ok:{args.get('n')}", {"n": args.get("n")}

    async def writer(_args, _ctx):
        return "wrote"

    reg.register(ToolDefinition(
        name="echo", description="echo", input_schema={
            "type": "object", "properties": {"n": {"type": "integer"}},
        }, handler=echo, permission="read",
    ))
    reg.register(ToolDefinition(
        name="writer", description="write", input_schema={"type": "object", "properties": {}},
        handler=writer, permission="write",
    ))

    async def ohlcv(args, _ctx):
        return "rows", {"rows": [{"close": 1}, {"close": 2}], "symbol": args.get("symbol")}

    reg.register(ToolDefinition(
        name="market_get_ohlcv", description="ohlcv",
        input_schema={"type": "object", "properties": {"symbol": {"type": "string"}}},
        handler=ohlcv, permission="read",
    ))
    return reg


def _ctx(reg: ToolRegistry, *, agent_id: str = "", emitter=None) -> ToolContext:
    return ToolContext(
        run_id="run_cm",
        log=lambda *_: None,
        tool_registry=reg,
        agent=SimpleNamespace(id=agent_id) if agent_id else None,
        emitter=emitter,
    )


@pytest.mark.asyncio
async def test_code_mode_is_disabled_without_the_operator_flag(monkeypatch):
    monkeypatch.delenv("HARNESS_CODE_MODE", raising=False)
    result = await run_code_mode("result = 1", ctx=_ctx(_registry()))
    assert result.ok is False
    assert "disabled" in result.error.lower()


def test_code_mode_limits_match_the_analysis_sandbox_headroom():
    from harness import code_mode

    # Bounded 90 s default prevents runaway scripts; heavy work can still pass
    # an explicit timeout_s up to the 600 s ceiling.
    assert code_mode.DEFAULT_TIMEOUT_S == 90
    assert code_mode.MAX_TIMEOUT_S >= 600
    assert code_mode.DEFAULT_MEMORY_MB >= 4096


def test_research_agent_gets_code_mode_without_a_flag(monkeypatch):
    monkeypatch.delenv("HARNESS_CODE_MODE", raising=False)
    assert enabled(_ctx(_registry(), agent_id="eclipse-agent")) is True
    assert enabled(_ctx(_registry(), agent_id="code-agent")) is False
    assert enabled(_ctx(_registry())) is False


def test_an_explicit_flag_wins_in_both_directions(monkeypatch):
    monkeypatch.setenv("HARNESS_CODE_MODE", "off")
    assert enabled(_ctx(_registry(), agent_id="eclipse-agent")) is False
    monkeypatch.setenv("HARNESS_CODE_MODE", "on")
    assert enabled(_ctx(_registry(), agent_id="code-agent")) is True


@pytest.mark.asyncio
async def test_code_mode_runs_a_read_tool_and_returns_the_result(monkeypatch):
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    result = await run_code_mode(
        "x = tools.call('echo', n=2)\nresult = x['n'] * 3\n",
        ctx=_ctx(_registry()),
    )
    assert result.ok is True, result.error
    assert "6" in result.output
    assert result.tool_calls == 1


@pytest.mark.asyncio
async def test_a_tool_argument_called_name_does_not_collide_with_the_tool_name(monkeypatch):
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    reg = _registry()

    async def named(args, _ctx):
        return f"named:{args.get('name')}", {"name": args.get("name")}

    reg.register(ToolDefinition(
        name="named",
        description="a tool whose argument is called name",
        input_schema={"type": "object", "properties": {"name": {"type": "string"}}},
        handler=named,
        permission="read",
    ))
    result = await run_code_mode(
        "result = tools.call('named', name='dataset-1')['name']\n",
        ctx=_ctx(reg),
    )
    assert result.ok is True, result.error
    assert "dataset-1" in result.output


@pytest.mark.asyncio
async def test_code_mode_accepts_a_positional_arguments_mapping(monkeypatch):
    """Models sometimes write tools.call('tool', {'arg': value}); accept both."""
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    result = await run_code_mode(
        "x = tools.call('echo', {'n': 2})\nresult = x['n'] * 3\n",
        ctx=_ctx(_registry()),
    )
    assert result.ok is True, result.error
    assert "6" in result.output
    assert result.tool_calls == 1


@pytest.mark.asyncio
async def test_code_mode_exposes_attached_files_as_readable_paths(monkeypatch, tmp_path):
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    monkeypatch.setenv("BLACK_ECLIPSE_SESSION_ROOT", str(tmp_path))
    context = tmp_path / "chat_attached" / "context"
    context.mkdir(parents=True)
    (context / "prices.csv").write_text("close\n10\n11\n12\n", encoding="utf-8")
    ctx = _ctx(_registry())
    ctx.session_id = "chat_attached"
    result = await run_code_mode(
        "with open(attachments['prices.csv']) as f:\n"
        "    result = f.read().strip()\n",
        ctx=ctx,
    )
    assert result.ok is True, result.error
    assert "12" in result.output
    assert "prices.csv" in result.output or "12" in result.output


@pytest.mark.asyncio
async def test_code_mode_refuses_an_effectful_tool(monkeypatch):
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    result = await run_code_mode(
        "tools.call('writer')\nresult = 1\n",
        ctx=_ctx(_registry()),
    )
    assert result.ok is False
    assert "effectful" in result.error.lower()


@pytest.mark.asyncio
async def test_data_fetch_routes_through_the_parent_tool_and_records_provenance(monkeypatch):
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    monkeypatch.delenv("HARNESS_CODE_MODE", raising=False)
    events: list[tuple[str, dict]] = []

    class _Emitter:
        async def emit(self, event_type, data=None):
            events.append((event_type, data or {}))
            return {}

    result = await run_code_mode(
        "rows = data.fetch('ohlcv', symbol='AAPL')['rows']\n"
        "result = len(rows)\n",
        ctx=_ctx(_registry(), agent_id="eclipse-agent", emitter=_Emitter()),
    )
    assert result.ok is True, result.error
    assert "2" in result.output
    assert result.tool_calls == 1
    assert events and events[0][0] == "code.data_fetch"
    assert events[0][1]["kind"] == "ohlcv"
    assert events[0][1]["tool"] == "market_get_ohlcv"
    assert events[0][1]["params"] == {"symbol": "AAPL"}
    assert events[0][1]["rows"] == 2


@pytest.mark.asyncio
async def test_bulk_rows_cross_into_code_and_only_the_result_returns(monkeypatch):
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    monkeypatch.delenv("HARNESS_CODE_MODE", raising=False)
    reg = ToolRegistry()

    async def big(_args, _ctx):
        return "5000 rows", {"rows": [{"close": value} for value in range(5_000)]}

    reg.register(ToolDefinition(
        name="market_get_ohlcv", description="bulk ohlcv",
        input_schema={"type": "object", "properties": {"symbol": {"type": "string"}}},
        handler=big, permission="read",
    ))
    result = await run_code_mode(
        "rows = data.fetch('ohlcv', symbol='AAPL')['rows']\n"
        "result = sum(row['close'] for row in rows)\n",
        ctx=_ctx(reg, agent_id="eclipse-agent"),
    )
    assert result.ok is True, result.error
    assert "12497500" in result.output
    # The 5,000 rows stay in the child; only the aggregate comes back.
    assert len(result.output) < 1_000
    assert result.tool_calls == 1


@pytest.mark.asyncio
async def test_data_fetch_refuses_an_unknown_kind_or_a_missing_argument(monkeypatch):
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    unknown = await run_code_mode("data.fetch('socket', url='x')\nresult = 1", ctx=_ctx(_registry()))
    assert unknown.ok is False
    assert "unknown data.fetch kind" in unknown.error

    missing = await run_code_mode("data.fetch('ohlcv', market='US')\nresult = 1", ctx=_ctx(_registry()))
    assert missing.ok is False
    assert "requires: symbol" in missing.error


def test_the_tool_call_budget_is_bounded():
    assert MAX_TOOL_CALLS == 200

# ── W24: code-first profile, collapsed menu, one-shot nudge ─────────────────

def test_research_agent_is_code_first_and_others_are_not():
    from harness.agents import AGENT_PRESETS
    from harness.code_mode import execution_profile

    assert execution_profile(AGENT_PRESETS["eclipse-agent"]) == "code_first"
    assert execution_profile(AGENT_PRESETS["code-agent"]) == "tools"


def test_profile_can_be_forced_both_ways(monkeypatch):
    from harness.agents import get_agent
    from harness.code_mode import execution_profile

    agent = get_agent("eclipse-agent")
    monkeypatch.setenv("HARNESS_EXECUTION_PROFILE", "tools")
    assert execution_profile(agent) == "tools"
    monkeypatch.setenv("HARNESS_EXECUTION_PROFILE", "code_first")
    assert execution_profile(get_agent("code-agent")) == "code_first"


def test_bound_surface_hides_read_only_schemas_but_keeps_the_program_entry():
    from harness.agents import get_agent
    from harness.code_mode import bound_surface
    from harness.tools import ToolDefinition, ToolRegistry

    registry = ToolRegistry()

    async def _handler(args, ctx):
        return "ok", {}

    for name, permission in (
        ("market_get_quote", "read"),
        ("long_tail_read", "read"),
        ("portfolio_write", "write"),
        ("tool_code", "read"),
        ("harness_inspect", "read"),
    ):
        registry.register(ToolDefinition(
            name=name, description=name, input_schema={"type": "object"},
            handler=_handler, permission=permission,
        ))

    allowed = ["market_get_quote", "long_tail_read", "portfolio_write", "tool_code", "harness_inspect"]
    surface = bound_surface(get_agent("eclipse-agent"), allowed, registry)
    # Everyday market reads stay visible; an unrelated read-only long tail is
    # collapsed behind the program bridge.
    assert "market_get_quote" in surface
    assert "long_tail_read" not in surface
    assert "portfolio_write" in surface        # effectful is never hidden
    assert "tool_code" in surface
    assert "harness_inspect" in surface
    # Dispatch is untouched: the allowlist itself still permits the read.
    assert "long_tail_read" in allowed


def test_bound_surface_keeps_the_native_strategy_chain_directly_visible():
    """A code-first turn must SEE the strategy tools, not hide them behind code.

    The refusal reproduced on the Strategy Finder bot: `create_strategy` and
    `run_backtest` were bound but the code-first menu hid their schemas, so the
    model reached for `scaffold_kit`, got PROFILE_DENIED, and refused. The
    strategy chain is read-only and does not need `code.write`, so it stays
    directly visible even when the rest of the read surface collapses.
    """
    from harness.agents import get_agent
    from harness.code_mode import bound_surface
    from harness.tools import ToolDefinition, ToolRegistry

    registry = ToolRegistry()

    async def _handler(args, ctx):
        return "ok", {}

    strategy = [
        "list_strategies", "create_strategy", "validate_strategy", "run_backtest",
        "list_method_families", "recommend_methods", "mine_methods",
    ]
    allowed = [*strategy, "market_get_quote", "long_tail_read", "tool_code", "tool_search", "tool_invoke"]
    for name in allowed:
        registry.register(ToolDefinition(
            name=name, description=name, input_schema={"type": "object"},
            handler=_handler, permission="read",
        ))

    surface = bound_surface(get_agent("eclipse-agent"), allowed, registry)
    assert set(strategy) <= set(surface)
    assert {"tool_code", "tool_search", "tool_invoke"} <= set(surface)
    # The unrelated read-only long tail is still collapsed behind the bridge.
    assert "long_tail_read" not in surface


def test_bound_surface_never_hides_reads_the_surface_cannot_reach():
    """The trade surface must keep its quote/bars/preview schemas.

    A trade turn is narrowed to effect tools + read-only broker tools and has
    no `tool_code`/`tool_search`/`tool_invoke`. Collapsing its read-only half
    advertised exactly `order_submit`/`position_close`/`position_modify`, so
    the model could not see `broker_quote`, `broker_bars` or `order_preview`
    and refused a trade it was able to execute.
    """
    from harness.agents import get_agent
    from harness.code_mode import bound_surface
    from harness.tools import ToolDefinition, ToolRegistry

    registry = ToolRegistry()

    async def _handler(args, ctx):
        return "ok", {}

    allowed = [
        "broker_quote", "broker_bars", "broker_positions", "order_ledger",
        "order_preview", "order_submit", "position_close", "position_modify",
    ]
    for name in allowed:
        registry.register(ToolDefinition(
            name=name, description=name, input_schema={"type": "object"},
            handler=_handler, permission="read",
            effect="trading" if name in {
                "order_submit", "position_close", "position_modify",
            } else None,
        ))

    surface = bound_surface(get_agent("eclipse-agent"), allowed, registry)
    assert surface == allowed
    assert {"broker_quote", "broker_bars", "order_preview"} <= set(surface)


def test_full_menu_and_disabled_capability_restore_every_tool(monkeypatch):
    from harness.agents import get_agent
    from harness.code_mode import bound_surface
    from harness.tools import ToolDefinition, ToolRegistry

    registry = ToolRegistry()

    async def _handler(args, ctx):
        return "ok", {}

    registry.register(ToolDefinition(
        name="market_get_quote", description="q", input_schema={"type": "object"},
        handler=_handler, permission="read",
    ))
    agent = get_agent("eclipse-agent")
    monkeypatch.setenv("HARNESS_CODE_MODE_TOOLS", "full")
    assert bound_surface(agent, ["market_get_quote", "tool_code"], registry) == [
        "market_get_quote", "tool_code",
    ]
    monkeypatch.delenv("HARNESS_CODE_MODE_TOOLS")
    monkeypatch.setenv("HARNESS_CODE_MODE", "0")
    assert bound_surface(agent, ["market_get_quote", "tool_code"], registry) == [
        "market_get_quote", "tool_code",
    ]


def test_nudge_fires_once_after_three_calls_and_never_after_a_program():
    from langchain_core.messages import AIMessage, ToolMessage

    from harness.code_mode import should_nudge

    plain = [AIMessage(content="", tool_calls=[{"name": "market_get_quote", "args": {}, "id": "1"}])]
    assert should_nudge(plain, nudged=False, tool_calls=3) is True
    assert should_nudge(plain, nudged=False, tool_calls=2) is False
    assert should_nudge(plain, nudged=True, tool_calls=9) is False

    after_program = [
        AIMessage(content="", tool_calls=[{"name": "tool_code", "args": {}, "id": "2"}]),
        ToolMessage(content="ok", tool_call_id="2", name="tool_code"),
    ]
    assert should_nudge(after_program, nudged=False, tool_calls=4) is False



@pytest.mark.asyncio
async def test_a_slow_bridged_tool_is_bounded_inside_a_program(monkeypatch):
    """A stalled data/tool call inside tool_code is refused at the bridge cap,
    not allowed to consume the whole run (C7: one data.fetch ran 270 s)."""
    if not sandbox.isolation_satisfied():
        pytest.skip("no process-isolation primitive on this host")
    import asyncio as _asyncio
    monkeypatch.setenv("HARNESS_CODE_MODE", "1")
    monkeypatch.setenv("HARNESS_CODE_BRIDGE_TOOL_TIMEOUT_S", "1")
    reg = ToolRegistry()

    async def slow(_args, _ctx):
        await _asyncio.sleep(5)
        return "late", {}

    reg.register(ToolDefinition(
        name="slow_tool", description="slow", input_schema={"type": "object", "properties": {}},
        handler=slow, permission="read",
    ))
    result = await run_code_mode(
        "tools.call('slow_tool')\nresult = 1\n", ctx=_ctx(reg), timeout_s=15,
    )
    assert result.ok is False
    assert "timed out" in result.error.lower()
    assert result.duration_ms < 6_000


@pytest.mark.asyncio
async def test_data_fetch_uses_its_own_tighter_timeout(monkeypatch):
    from harness.code_mode import bridge_timeout_s
    monkeypatch.setenv("HARNESS_CODE_DATA_FETCH_TIMEOUT_S", "7")
    monkeypatch.setenv("HARNESS_CODE_BRIDGE_TOOL_TIMEOUT_S", "30")
    assert bridge_timeout_s("data_fetch") == 7.0
    assert bridge_timeout_s("tool") == 30.0
    monkeypatch.setenv("HARNESS_CODE_DATA_FETCH_TIMEOUT_S", "9999")
    assert bridge_timeout_s("data_fetch") == 120.0
