"""W13: persist reasoning items and replay them into the next turn."""

from __future__ import annotations

import os
import tempfile
from types import SimpleNamespace

os.environ.setdefault(
    "AGENT_MEMORY_DB_PATH",
    os.path.join(tempfile.mkdtemp(prefix="be-reasoning-"), "agent-memory.db"),
)

import pytest  # noqa: E402
from langchain_core.messages import AIMessage, HumanMessage  # noqa: E402

from harness.model_runtime.reasoning_replay import (  # noqa: E402
    MAX_REPLAY_BYTES,
    ReasoningTraceStore,
    apply_replay,
    load_for_request,
    reasoning_style,
    save_from_response,
)
from harness.model_runtime.providers.thinking import ReasoningItem  # noqa: E402
from harness.persistence import AgentMemoryStore  # noqa: E402


@pytest.fixture()
def store(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "am.db"))
    yield memory
    memory.close()


def _settings(provider="openai", api_style="responses"):
    return SimpleNamespace(provider=provider, api_style=api_style)


def _request(session="sess_1", provider="openai", api_style="responses"):
    return SimpleNamespace(
        sessionId=session, conversationId=None, runId="run_1",
        modelSettings=_settings(provider, api_style),
    )


def _response(provider="openai", style="responses"):
    if style == "anthropic":
        content = [{"type": "thinking", "thinking": "step", "signature": "sig-1"},
                   {"type": "text", "text": "answer"}]
    else:
        content = [{"type": "reasoning", "id": "rs_1", "encrypted_content": "blob"},
                   {"type": "text", "text": "answer"}]
    return SimpleNamespace(content=content)


def test_a_responses_trace_is_saved_per_session_and_replayed():
    memory_store = None
    try:
        memory_store = AgentMemoryStore(os.path.join(tempfile.mkdtemp(), "am.db"))
        assert save_from_response(memory_store, _request(), _response()) is True
        items = ReasoningTraceStore(memory_store).load("sess_1", "openai", "responses")
        assert [item.payload["encrypted_content"] for item in items] == ["blob"]

        history = [HumanMessage(content="q"), AIMessage(content="previous answer")]
        outcome = load_for_request(memory_store, _request(), history)
        assert outcome.applied == 1
        merged = outcome.messages[-1]
        assert isinstance(merged, AIMessage)
        assert isinstance(merged.content, list)
        assert merged.content[0]["encrypted_content"] == "blob"
        assert merged.content[-1] == {"type": "text", "text": "previous answer"}
        # The original list is untouched.
        assert history[-1].content == "previous answer"
    finally:
        if memory_store is not None:
            memory_store.close()


def test_a_different_session_provider_or_style_gets_no_replay(store):
    save_from_response(store, _request(), _response())
    assert ReasoningTraceStore(store).load("other", "openai", "responses") == []
    assert ReasoningTraceStore(store).load("sess_1", "anthropic", "responses") == []

    # A chat-completions target drops the Responses item with a named reason.
    outcome = load_for_request(
        store, _request(api_style="chat"),
        [HumanMessage(content="q"), AIMessage(content="a")],
    )
    assert outcome.applied == 0
    # `chat` is not a saveable style, so the request never even loads it.
    assert outcome.messages[-1].content == "a"


def test_an_anthropic_signed_thinking_block_round_trips(store):
    request = _request(provider="anthropic", api_style="anthropic")
    assert save_from_response(store, request, _response(style="anthropic")) is True
    assert reasoning_style(request.modelSettings) == "anthropic"
    outcome = load_for_request(store, request, [HumanMessage(content="q"), AIMessage(content="a")])
    assert outcome.applied == 1
    assert outcome.messages[-1].content[0]["signature"] == "sig-1"


def test_a_chat_response_saves_nothing(store):
    assert save_from_response(store, _request(api_style="chat"), _response()) is False
    assert ReasoningTraceStore(store).load("sess_1", "openai", "chat") == []


def test_replay_off_by_env(store, monkeypatch):
    monkeypatch.setenv("HARNESS_REASONING_REPLAY", "off")
    assert save_from_response(store, _request(), _response()) is False
    outcome = load_for_request(store, _request(), [HumanMessage(content="q"), AIMessage(content="a")])
    assert outcome.applied == 0


def test_no_session_or_no_assistant_message_degrades_honestly(store):
    assert save_from_response(store, _request(session=None), _response()) is False

    items = [ReasoningItem("openai", "responses", {"encrypted_content": "x"})]
    outcome = apply_replay([HumanMessage(content="q")], items, style="responses")
    assert outcome.applied == 0
    assert outcome.dropped and outcome.dropped[-1]["reason"] == "no_assistant_message"


def test_an_oversized_trace_is_dropped_not_truncated(store):
    huge = ReasoningItem("openai", "responses", {"encrypted_content": "x" * (MAX_REPLAY_BYTES + 1)})
    saved = ReasoningTraceStore(store).save("sess_1", "openai", "responses", [huge], "run_1")
    assert saved is False
    assert store._db.execute("SELECT COUNT(*) AS n FROM HarnessReasoningTrace").fetchone()["n"] == 0


def test_the_store_replaces_the_latest_trace(store):
    first = [ReasoningItem("openai", "responses", {"encrypted_content": "one"})]
    second = [ReasoningItem("openai", "responses", {"encrypted_content": "two"})]
    traces = ReasoningTraceStore(store)
    traces.save("sess_1", "openai", "responses", first, "run_1")
    traces.save("sess_1", "openai", "responses", second, "run_2")
    assert [item.payload["encrypted_content"] for item in traces.load("sess_1", "openai", "responses")] == ["two"]
