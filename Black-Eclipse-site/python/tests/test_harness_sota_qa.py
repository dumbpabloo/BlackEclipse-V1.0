"""Regression tests for SOTA harness QA upgrades.

Covers:
  1. Head + tail preservation in `bound_tool_text` so tracebacks/totals survive.
  2. `retry_after_seconds` parsing of `retry-after-ms` and RFC 7231 HTTP-date.
  3. `parallel_safe=True` opt-in on pure read-only finance, retrieval, and memory tools.
"""

from __future__ import annotations

import email.utils
import time
from types import SimpleNamespace

from harness.finance_tools import register_finance_tools
from harness.memory_tools import register_memory_tools
from harness.retrieval_tools import register_retrieval_tools
from harness.retry_policy import retry_after_seconds
from harness.tool_turn import resolve_parallel_safe
from harness.tools import MAX_TOOL_RESULT_CHARS, ToolRegistry, bound_tool_text


def test_bound_tool_text_preserves_both_head_and_tail():
    head_marker = "START_OF_LOG_HEADER"
    tail_marker = "FINAL_ERROR_TRACEBACK_EXIT_1"
    middle = "m" * (MAX_TOOL_RESULT_CHARS + 5000)
    raw = f"{head_marker}\n{middle}\n{tail_marker}"

    out, truncated, shown, total = bound_tool_text(raw)

    assert truncated is True
    assert shown == MAX_TOOL_RESULT_CHARS
    assert total == len(raw)
    assert head_marker in out
    assert tail_marker in out
    assert "TRUNCATED" in out


def test_retry_after_seconds_parses_ms_and_http_date():
    exc_ms = SimpleNamespace(response=SimpleNamespace(headers={"retry-after-ms": "2500"}))
    assert retry_after_seconds(exc_ms) == 2.5

    exc_ms_capped = SimpleNamespace(response=SimpleNamespace(headers={"Retry-After-Ms": "999999"}))
    assert retry_after_seconds(exc_ms_capped) == 60.0

    future_ts = time.time() + 12.0
    http_date = email.utils.formatdate(future_ts, usegmt=True)
    exc_date = SimpleNamespace(response=SimpleNamespace(headers={"Retry-After": http_date}))
    parsed = retry_after_seconds(exc_date)
    assert parsed is not None
    assert 8.0 <= parsed <= 15.0

    past_ts = time.time() - 30.0
    past_date = email.utils.formatdate(past_ts, usegmt=True)
    exc_past = SimpleNamespace(response=SimpleNamespace(headers={"Retry-After": past_date}))
    assert retry_after_seconds(exc_past) == 0.0


def test_read_only_finance_retrieval_and_memory_tools_are_parallel_safe():
    reg = ToolRegistry()
    register_finance_tools(reg)
    register_retrieval_tools(reg)
    register_memory_tools(reg)

    for name in (
        "get_market_snapshot",
        "get_fundamentals",
        "get_news",
        "market_get_quote",
        "market_get_ohlcv",
        "fundamentals_get_financials",
        "research_search",
        "macro_get_series",
        "skill_list",
        "session_search",
        "memory_search_native",
    ):
        assert resolve_parallel_safe(reg, name) is True, f"{name} should be parallel_safe"

    # Mutating / sub-run tools must NEVER be parallel_safe
    assert resolve_parallel_safe(reg, "memory") is False
    assert resolve_parallel_safe(reg, "skill_invoke") is False


def test_tool_guardrails_default_to_halt():
    from harness.config.flags import get_flag
    from harness.tool_guardrails import ToolGuardrail

    assert get_flag("HARNESS_TOOL_GUARDRAILS", environ={}) == "halt"
    assert ToolGuardrail().mode == "halt"
