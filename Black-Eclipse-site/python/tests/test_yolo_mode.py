"""YOLO mode — auto-approve routine single-use approval requests, fail closed.

`approvalMode="yolo"` pauses the same way as `"ask"`, but the runtime decides an
eligible pending request immediately (`decidedBy="yolo"`) and then goes through
the SAME single-use reclaim. These tests pin that:
  * a routine MCP write is auto-approved and consumed without a human click;
  * money guardrail confirmations and critical-risk requests are NOT auto-approved;
  * deny-class commands never become an approval request at all under YOLO.
"""

from __future__ import annotations

import asyncio
import pytest

from harness.code.shell_tools import make_shell_authorizer
from harness.mcp.approvals import (
    PENDING,
    ApprovalStore,
    _await_then_reclaim,
    _yolo_auto_approvable,
    make_effect_authorizer,
)
from harness.persistence import AgentMemoryStore


@pytest.fixture()
def store(tmp_path):
    s = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    yield s
    s.close()


@pytest.fixture()
def approvals(store):
    return ApprovalStore(store)


class _Ctx:
    def __init__(self, *, yolo=True, pause=True, timeout=5.0):
        self.pause_for_approval = pause
        self.yolo_mode = yolo
        self.approval_timeout_s = timeout
        self.effect_authorized_digest = None
        self.run_id = "run_yolo"


class _Tool:
    name = "mcp__srv__write_thing"
    effect = "write"
    effect_metadata = {"serverId": "srv", "tool": "write_thing"}
    effect_action_summary = "Write a record"
    effect_affected_data = None
    effect_risk = "medium"


class _Emitter:
    def __init__(self):
        self.events = []

    async def emit(self, event_type, data=None):
        self.events.append((event_type, data or {}))


def test_yolo_auto_approves_an_mcp_write_without_a_human_click(approvals):
    emitter = _Emitter()
    authorize = make_effect_authorizer(approvals, "run_yolo", emitter)
    ctx = _Ctx(yolo=True)

    # No decide call, no waiting: yolo decides and reclaims in place.
    assert asyncio.run(asyncio.wait_for(authorize(_Tool(), {"a": 1}, ctx), timeout=2)) is True
    assert any(e[0] == "approval.requested" for e in emitter.events)
    assert any(e[0] == "mcp.tool.approved" for e in emitter.events)
    assert any(
        e[0] == "approval.resolved" and e[1].get("approved") is True
        for e in emitter.events
    )

    rows = approvals.list_kind("mcp_tool")
    assert len(rows) == 1
    assert rows[0]["decidedBy"] == "yolo"
    # Still single-use: the row was consumed by the reclaim.
    assert rows[0]["status"] == "consumed"


def test_yolo_still_consumes_once_per_call(approvals):
    emitter = _Emitter()
    authorize = make_effect_authorizer(approvals, "run_yolo", emitter)
    # A fresh ctx per tool call is the registry's real call-scope behavior.
    assert asyncio.run(authorize(_Tool(), {"a": 1}, _Ctx(yolo=True))) is True
    assert asyncio.run(authorize(_Tool(), {"a": 1}, _Ctx(yolo=True))) is True
    # Each call created and consumed its own single-use approval (no silent pass).
    rows = approvals.list_kind("mcp_tool")
    assert len(rows) == 2
    assert all(r["decidedBy"] == "yolo" and r["status"] == "consumed" for r in rows)


def test_yolo_never_auto_approves_money_guardrail_or_critical_risk(approvals):
    ctx = _Ctx(yolo=True)
    money = approvals.request_kind(
        kind="money_guardrail", request_key="money:1", digest="d1",
        effect="external_action", run_id="run_yolo", risk="high",
    )
    assert _yolo_auto_approvable(approvals, ctx, money["id"]) is False

    critical = approvals.request_kind(
        kind="computer_finance", request_key="finance:1", digest="d2",
        effect="external_action", run_id="run_yolo", risk="critical",
    )
    assert _yolo_auto_approvable(approvals, ctx, critical["id"]) is False

    # And the pause path really keeps waiting (does not decide) for them.
    reclaimed = []

    async def scenario():
        try:
            await asyncio.wait_for(
                _await_then_reclaim(
                    approvals, money["id"], lambda: reclaimed.append(True) or {"id": money["id"]},
                    None, ctx, "d1", {}, event_type="approval.approved",
                ),
                timeout=0.15,
            )
        except asyncio.TimeoutError:
            return "still-waiting"
        return "returned"

    assert asyncio.run(scenario()) == "still-waiting"
    assert reclaimed == []
    row = approvals.get(money["id"])
    assert row and row["status"] == PENDING
    assert approvals.get(critical["id"])["status"] == PENDING


def test_yolo_does_not_bypass_deny_class_commands(approvals):
    """A deny-class shell command is refused before any approval exists."""
    emitter = _Emitter()
    authorize = make_shell_authorizer()
    ctx = _Ctx(yolo=True)
    ctx.approvals = approvals
    ctx.emitter = emitter

    class _Ws:
        id = "ws_yolo"

    ctx.workspace = _Ws()
    assert asyncio.run(authorize(_Tool(), {"command": "rm -rf /"}, ctx)) is False
    assert not [e for e in emitter.events if e[0] == "approval.requested"]
    assert approvals.list() == []
