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
