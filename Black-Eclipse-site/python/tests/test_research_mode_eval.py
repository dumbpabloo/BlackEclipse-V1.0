"""Regression test for the deterministic offline Research Mode eval gate."""

from __future__ import annotations

from harness.research_mode.eval_fixture import (
    format_research_mode_gate_report,
    run_offline_research_mode_gate,
)


def test_research_mode_offline_eval_fixture_passes():
    result = run_offline_research_mode_gate()
    assert result["passed"], format_research_mode_gate_report(result)
    checks = result["checks"]
    assert checks["fresh_read_only_reviewer"] is True
    assert checks["durable_result_wake_digest"] is True
    assert checks["single_writer"] is True
    assert checks["grant_reviewer_denied"] is True
    assert checks["clean_stop"] is True
    assert checks["unavailable_honest"] is True
