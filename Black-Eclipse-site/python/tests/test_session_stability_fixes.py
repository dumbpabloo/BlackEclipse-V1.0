"""Regression tests for Eclipse session stability, novel strategy discovery, and online data fixes."""

from __future__ import annotations

import os
import time
from types import SimpleNamespace

import pytest

from harness.macro_identity import resolve_macro_series
from harness.quant.discovery.diagnostics import _candidate_families
from harness.quant.discovery_tools import register_discovery_tools
from harness.research.web_providers import KeylessWebSearchProvider, build_default_registry
from harness.retrieval.structured import _SUFFIX_TO_MARKET
from harness.run_recovery import _lease_is_live, pid_is_alive, runtime_pid
from harness.tool_surface import register_tool_surface_tools
from harness.tools import ToolRegistry, effective_timeout_ms


def test_runtime_pid_parsing_and_self_liveness():
    pid = os.getpid()
    assert runtime_pid(f"prod:{pid}:8767:abcd1234") == pid
    assert runtime_pid("malformed") is None
    assert runtime_pid(None) is None
    assert pid_is_alive(pid) is True
    # A wildly invalid PID must not be reported alive.
    assert pid_is_alive(999_999_999) is False


def test_lease_with_dead_owner_pid_is_not_live(tmp_path):
    import sqlite3

    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.execute(
        "CREATE TABLE RunLease (runId TEXT PRIMARY KEY, runtimeId TEXT, expiresAtMs INTEGER)"
    )
    future_ms = int((time.time() + 60) * 1000)
    # Dead PID with future expiry must be treated as NOT live so boot recovery reconciles immediately.
    db.execute(
        "INSERT INTO RunLease (runId, runtimeId, expiresAtMs) VALUES (?, ?, ?)",
        ("run_dead", "prod:999999999:8767:deadbeef", future_ms),
    )
    # Current live PID with future expiry must still be treated as live.
    db.execute(
        "INSERT INTO RunLease (runId, runtimeId, expiresAtMs) VALUES (?, ?, ?)",
        ("run_live", f"prod:{os.getpid()}:8767:livebeef", future_ms),
    )
    db.commit()

    assert _lease_is_live(db, "run_dead") is False
    assert _lease_is_live(db, "run_live") is True


def test_quant_research_session_and_tool_invoke_are_long_running():
    reg = ToolRegistry()
    register_discovery_tools(reg)
    register_tool_surface_tools(reg)

    rqrs = reg.get("run_quant_research_session")
    assert rqrs is not None
    assert rqrs.long_running is True
    assert rqrs.timeout_ms == 300_000
    # Must NOT be clamped to the 30s default agent ceiling.
    assert effective_timeout_ms(rqrs.timeout_ms, 30_000, long_running=rqrs.long_running) == 300_000

    ideate = reg.get("ideate_quant_hypotheses")
    assert ideate is not None
    assert ideate.long_running is True
    assert effective_timeout_ms(ideate.timeout_ms, 30_000, long_running=ideate.long_running) == 120_000

    invoke = reg.get("tool_invoke")
    assert invoke is not None
    assert invoke.long_running is True
    assert effective_timeout_ms(invoke.timeout_ms, 30_000, long_running=invoke.long_running) == 300_000


def test_diagnostics_does_not_rank_donchian_top():
    trending = _candidate_families("trending", {}, {})
    assert trending[0]["methodId"] != "trend_donchian_breakout"
    vol_clustered = _candidate_families("volatility_clustered", {}, {})
    assert all(c["methodId"] != "trend_donchian_breakout" for c in vol_clustered)


@pytest.mark.parametrize("series_id", ["DCOILWTICO", "DCOILBRENTEU", "GDPC1", "T10Y2Y", "WPU0561"])
def test_macro_identity_resolves_explicit_fred_series(series_id: str):
    res = resolve_macro_series(series_id)
    assert res["ok"] is True
    assert res["identity"]["institution"] == "FRED"
    assert res["identity"]["providerSeries"] == series_id


def test_psx_suffix_routing():
    assert _SUFFIX_TO_MARKET[".ka"] == "PK"
    assert _SUFFIX_TO_MARKET[".psx"] == "PK"


def test_default_search_registry_includes_keyless_fallback():
    reg = build_default_registry(bridge=SimpleNamespace())
    web_order = reg.fallback_order("web")
    news_order = reg.fallback_order("news")
    assert "keyless_web_fallback" in web_order
    assert "keyless_news_fallback" in news_order
    assert isinstance(reg.get("keyless_web_fallback"), KeylessWebSearchProvider)
