"""Unit tests for harness.browser.session_control."""

from __future__ import annotations

import pytest

from harness.browser.session_control import (
    MAX_ARIA_SNAPSHOT_BYTES,
    SessionControl,
    SessionControlError,
    compact_aria_snapshot,
)


def test_ownership_handoff_and_epoch_invalidation() -> None:
    ctrl = SessionControl()
    s1 = ctrl.claim("tab_1", "agent")
    assert s1.owner == "agent"
    ctrl.assert_agent_can_act("tab_1", expected_epoch=s1.epoch)

    # Human takeover blocks agent actions
    s2 = ctrl.take_human_control("tab_1")
    assert s2.owner == "human"
    assert s2.epoch > s1.epoch
    with pytest.raises(SessionControlError, match="User currently has control"):
        ctrl.assert_agent_can_act("tab_1")

    # Returning to agent gives a new epoch; stale actions fail
    s3 = ctrl.return_to_agent("tab_1")
    assert s3.owner == "agent"
    with pytest.raises(SessionControlError, match="Stale browser action"):
        ctrl.assert_agent_can_act("tab_1", expected_epoch=s1.epoch)
    ctrl.assert_agent_can_act("tab_1", expected_epoch=s3.epoch)

    # Navigation invalidates previous epoch
    s4 = ctrl.on_navigation("tab_1", url="https://example.com", title="Example")
    assert s4.epoch > s3.epoch
    with pytest.raises(SessionControlError, match="Stale browser action"):
        ctrl.assert_agent_can_act("tab_1", expected_epoch=s3.epoch)


def test_compact_aria_snapshot_caps_bytes() -> None:
    big = "node " * 10_000
    out = compact_aria_snapshot(big)
    assert len(out.encode("utf-8")) <= MAX_ARIA_SNAPSHOT_BYTES + 64
    assert "truncated" in out
