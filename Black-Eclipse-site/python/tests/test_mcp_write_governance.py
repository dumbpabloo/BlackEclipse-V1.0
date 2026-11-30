"""W8 adversarial tests: MCP writes need approval AND a bound effect token."""

from __future__ import annotations

import asyncio

import pytest

from harness.mcp.approvals import ApprovalStore, make_effect_authorizer
from harness.persistence import AgentMemoryStore
from harness.security.effect_tokens import EffectTokenBroker, enforce_call, reset_broker
from harness.tools import ToolContext


class _Tool:
    def __init__(self, name: str = "mcp__srv__write", effect: str = "write") -> None:
        self.name = name
        self.effect = effect
        self.effect_metadata = {"serverId": "srv", "tool": "write"}
        self.effect_risk = "high"
        self.effect_action_summary = "Write one record on the test server."


@pytest.fixture(autouse=True)
def _tokens(monkeypatch):
    monkeypatch.setenv("HARNESS_EFFECT_TOKENS", "enforce")
    reset_broker(EffectTokenBroker(secret="test-secret-that-is-long-enough"))
    yield
    reset_broker(None)


def _store(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    return memory, ApprovalStore(memory)


def _ctx() -> ToolContext:
    return ToolContext(run_id="run_mcp", log=lambda *_: None, tenant_id="tenant_a")


def _approve(approvals: ApprovalStore, args: dict) -> None:
    record = approvals.request(
        server_id="srv", tool="write", eclipse_tool="mcp__srv__write",
        effect="write", args=args, run_id="run_mcp",
    )
    approvals.decide(record["id"], approve=True)


def test_a_write_without_approval_is_refused_and_mints_no_token(tmp_path):
    memory, approvals = _store(tmp_path)
    try:
        authorize = make_effect_authorizer(approvals, "run_mcp")
        ctx = _ctx()
        assert asyncio.run(authorize(_Tool(), {"value": "x"}, ctx)) is False
        assert not getattr(ctx, "effect_token", "")
        assert approvals.list("pending")
    finally:
        memory.close()


def test_a_denied_write_is_refused_and_mints_no_token(tmp_path):
    memory, approvals = _store(tmp_path)
    try:
        record = approvals.request(
            server_id="srv", tool="write", eclipse_tool="mcp__srv__write",
            effect="write", args={"value": "x"}, run_id="run_mcp",
        )
        approvals.decide(record["id"], approve=False, reason="no")
        authorize = make_effect_authorizer(approvals, "run_mcp")
        ctx = _ctx()
        assert asyncio.run(authorize(_Tool(), {"value": "x"}, ctx)) is False
        assert not getattr(ctx, "effect_token", "")
    finally:
        memory.close()


def test_an_approved_write_mints_a_single_use_token_bound_to_the_arguments(tmp_path):
    memory, approvals = _store(tmp_path)
    try:
        _approve(approvals, {"value": "x"})
        authorize = make_effect_authorizer(approvals, "run_mcp")
        ctx = _ctx()
        assert asyncio.run(authorize(_Tool(), {"value": "x"}, ctx)) is True
        assert getattr(ctx, "effect_token", "")

        # Exact call: one execution allowed.
        assert enforce_call(ctx, "mcp__srv__write", {"value": "x"}).ok
        # Replay of the same token: refused.
        replay = enforce_call(ctx, "mcp__srv__write", {"value": "x"})
        assert replay.ok is False
        assert "already used" in replay.reason
    finally:
        memory.close()


def test_a_changed_argument_cannot_use_the_old_approval_or_token(tmp_path):
    memory, approvals = _store(tmp_path)
    try:
        _approve(approvals, {"value": "x"})
        authorize = make_effect_authorizer(approvals, "run_mcp")
        ctx = _ctx()
        assert asyncio.run(authorize(_Tool(), {"value": "x"}, ctx)) is True
        token = getattr(ctx, "effect_token", "")
        assert enforce_call(ctx, "mcp__srv__write", {"value": "y"}).ok is False

        # A fresh call with changed args has no matching approval: refused and a
        # fresh pending request is created.
        fresh = _ctx()
        assert asyncio.run(authorize(_Tool(), {"value": "y"}, fresh)) is False
        assert not getattr(fresh, "effect_token", "")
        assert approvals.list("pending")
        assert token
    finally:
        memory.close()


def test_a_tampered_token_is_refused(tmp_path):
    memory, approvals = _store(tmp_path)
    try:
        _approve(approvals, {"value": "x"})
        authorize = make_effect_authorizer(approvals, "run_mcp")
        ctx = _ctx()
        assert asyncio.run(authorize(_Tool(), {"value": "x"}, ctx)) is True
        token = str(getattr(ctx, "effect_token", ""))
        body, _, signature = token.partition(".")
        ctx.effect_token = body + "." + ("A" * len(signature))
        assert enforce_call(ctx, "mcp__srv__write", {"value": "x"}).ok is False
    finally:
        memory.close()
