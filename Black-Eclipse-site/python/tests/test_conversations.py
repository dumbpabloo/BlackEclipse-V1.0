"""Persistent multi-bot conversations over the team/A2A runtime."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from harness.conversations.service import ConversationError, ConversationService
from harness.tasks.scheduler import TaskRunOutcome

from team_helpers import drain, make_host, make_scheduler


class FakeAutomation:
    def __init__(self, definitions):
        self._by_id = {d.id: d for d in definitions}

    def list(self, *, limit=1000, **_):
        return list(self._by_id.values())[:limit]

    def get(self, bot_id):
        return self._by_id.get(bot_id)

    def add(self, definition):
        self._by_id[definition.id] = definition


def _bot(bot_id: str, name: str, objective: str = "") -> SimpleNamespace:
    return SimpleNamespace(
        id=bot_id,
        name=name,
        description=f"{name} purpose",
        tags=["bot"],
        state="active",
        created_at="2026-01-01T00:00:00Z",
        limits=SimpleNamespace(max_tokens=None, max_tool_calls=None, max_cost=None),
        action=SimpleNamespace(type="run_agent", agent_id="eclipse-agent", objective=objective),
    )


def _setup(tmp_path):
    host = make_host(tmp_path)
    automation = FakeAutomation([
        _bot("auto_alpha", "Alpha", "macro research"),
        _bot("auto_beta", "Beta", "risk review"),
    ])
    conversations = ConversationService(host, team=host.team, automation=automation)
    return host, automation, conversations


@pytest.mark.asyncio
async def test_create_resolves_all_bots_and_pending_new_bots(tmp_path):
    _, automation, conversations = _setup(tmp_path)
    room = conversations.create_conversation(name="eclipse-gold-rush", members="all")
    assert room["name"] == "eclipse-gold-rush"
    assert room["memberIds"] == ["auto_alpha", "auto_beta"]
    assert room["turnPolicy"] == "broadcast"
    assert room["pendingBots"] == []

    automation.add(_bot("auto_gamma", "Gamma", "new bot"))
    view = conversations.get_conversation(room["id"])
    assert view["memberIds"] == ["auto_alpha", "auto_beta"]
    assert [b["id"] for b in view["pendingBots"]] == ["auto_gamma"]

    joined = conversations.set_members(room["id"], all_bots=True)
    assert joined["memberIds"] == ["auto_alpha", "auto_beta", "auto_gamma"]
    assert joined["pendingBots"] == []


@pytest.mark.asyncio
async def test_broadcast_post_uses_team_tasks_and_records_ordered_attributed_history(tmp_path):
    host, _, conversations = _setup(tmp_path)
    room = conversations.create_conversation(name="eclipse-gold-rush", members="all")
    result = await conversations.post_message(room["id"], "Give me one take.")
    assert result["policy"] == "broadcast"
    assert result["targets"] == ["auto_alpha", "auto_beta"]
    assert len(result["messages"]) == 3
    assert [m["seq"] for m in result["messages"]] == [1, 2, 3]
    assert result["messages"][0]["role"] == "operator"
    assert [m["role"] for m in result["messages"][1:]] == ["bot:auto_alpha", "bot:auto_beta"]
    assert result["messages"][1]["status"] == "pending"

    async def executor(task, context, run_id):
        bot_id = (task.metadata or {}).get("botId")
        output = f"answer from {bot_id}"
        host.store.create_run(run_id, "roombot", {"query": "room"})
        host.store.update_run(run_id, status="completed", output=output, totalTokens=12)
        return TaskRunOutcome(status="completed", output=output, run_id=run_id)

    scheduler = make_scheduler(host, executor)
    await drain(scheduler, host)
    # Wait for the room watcher to fold the completed task results in.
    history = await conversations.wait_for_turn(room["id"], turn_root=result["turnRoot"], timeout_s=5)
    bot_messages = [m for m in history if m["role"].startswith("bot:")]
    assert [m["status"] for m in bot_messages] == ["done", "done"]
    assert [m["authorId"] for m in bot_messages] == ["auto_alpha", "auto_beta"]
    assert bot_messages[0]["content"] == "answer from auto_alpha"
    assert bot_messages[1]["content"] == "answer from auto_beta"

    # Restart: a fresh service over the same store sees the room and transcript.
    restarted = ConversationService(host, team=host.team, automation=None)
    loaded = restarted.get_conversation(room["id"])
    assert loaded["name"] == "eclipse-gold-rush"
    assert loaded["memberIds"] == ["auto_alpha", "auto_beta"]
    reloaded_history = restarted.history(room["id"])
    assert [m["id"] for m in reloaded_history] == [m["id"] for m in history]


@pytest.mark.asyncio
async def test_routed_and_round_robin_send_one_member_not_a_fan_out(tmp_path):
    host, _, conversations = _setup(tmp_path)
    room = conversations.create_conversation(
        name="desk", members="all", turn_policy="round_robin",
    )

    async def executor(task, context, run_id):
        host.store.create_run(run_id, "roombot", {"query": "room"})
        host.store.update_run(run_id, status="completed", output="ok")
        return TaskRunOutcome(status="completed", output="ok", run_id=run_id)

    first = await conversations.post_message(room["id"], "one")
    assert first["targets"] == ["auto_alpha"]
    await drain(make_scheduler(host, executor), host)
    await conversations.wait_for_turn(room["id"], turn_root=first["turnRoot"], timeout_s=5)

    second = await conversations.post_message(room["id"], "two")
    assert second["targets"] == ["auto_beta"]
    await drain(make_scheduler(host, executor), host)
    await conversations.wait_for_turn(room["id"], turn_root=second["turnRoot"], timeout_s=5)

    routed = await conversations.post_message(room["id"], "risk review", policy="routed")
    assert routed["targets"] == ["auto_beta"]


@pytest.mark.asyncio
async def test_conversation_tools_create_members_and_post_end_to_end(tmp_path):
    from harness.a2a.tools import register_a2a_tools
    from harness.agents import ECLIPSE_AGENT
    from harness.automation.tools import set_automation_service
    from harness.conversations.tools import CONVERSATION_TOOLS, register_conversation_tools
    from harness.tasks.bootstrap import install_task_layer
    from harness.tools import ToolRegistry

    from a2a_helpers import tool_context

    host, automation, _ = _setup(tmp_path)
    install_task_layer(host)
    set_automation_service(automation)
    registry = ToolRegistry()
    register_a2a_tools(registry)
    added = register_conversation_tools(registry)
    assert set(added) == set(CONVERSATION_TOOLS)
    assert set(CONVERSATION_TOOLS) <= set(ECLIPSE_AGENT.tools)
    ctx = tool_context(host.store, registry=registry, bus=host.bus)

    created = await registry.execute(
        "conversation_create", "ct1", {"name": "eclipse-gold-rush"}, ctx,
    )
    assert created.ok
    room = created.data["conversation"]
    assert room["memberIds"] == ["auto_alpha", "auto_beta"]
    listed = await registry.execute("conversation_list", "ct1b", {}, ctx)
    assert listed.ok
    # The model sees the tool TEXT, so the room id must be in it (the bot
    # cannot post to a room whose id was only in the structured payload).
    assert room["id"] in listed.text
    assert "eclipse-gold-rush" in listed.text

    automation.add(_bot("auto_delta", "Delta", "later bot"))
    got = await registry.execute("conversation_get", "ct2", {"conversationId": room["id"]}, ctx)
    assert [b["id"] for b in got.data["conversation"]["pendingBots"]] == ["auto_delta"]
    await registry.execute(
        "conversation_set_members", "ct3",
        {"conversationId": room["id"], "add": ["auto_delta"]}, ctx,
    )
    updated = await registry.execute(
        "conversation_get", "ct4", {"conversationId": room["id"]}, ctx,
    )
    assert updated.data["conversation"]["memberIds"] == ["auto_alpha", "auto_beta", "auto_delta"]

    posted = await registry.execute(
        "conversation_post", "ct5",
        {"conversationId": room["id"], "content": "status?", "policy": "broadcast"}, ctx,
    )
    assert posted.ok
    assert posted.data["targets"] == ["auto_alpha", "auto_beta", "auto_delta"]
    assert len(posted.data["messages"]) == 4

    async def executor(task, context, run_id):
        host.store.create_run(run_id, "roombot", {"query": "room"})
        host.store.update_run(run_id, status="completed", output="done")
        return TaskRunOutcome(status="completed", output="done", run_id=run_id)

    await drain(make_scheduler(host, executor), host)
    for _ in range(60):
        hist = await registry.execute(
            "conversation_history", "ct6", {"conversationId": room["id"]}, ctx,
        )
        statuses = [m["status"] for m in hist.data["messages"] if m["role"].startswith("bot:")]
        if statuses and all(s == "done" for s in statuses):
            break
        await asyncio.sleep(0.1)
    assert statuses == ["done", "done", "done"]


def test_room_name_is_validated_text(tmp_path):
    _, _, conversations = _setup(tmp_path)
    with pytest.raises(ConversationError):
        conversations.create_conversation(name="   ", members="all")
    room = conversations.create_conversation(
        name="<script>alert(1)</script>", members="all",
    )
    assert room["name"] == "<script>alert(1)</script>"
    # The id, not the name, is the addressing key.
    assert room["id"] != room["name"]
