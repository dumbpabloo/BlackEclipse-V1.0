"""Bounded answer recovery: a bare refusal does not end the run while a route remains."""

from __future__ import annotations

import os
import tempfile

import pytest
from langchain_core.messages import AIMessage

from harness import graph as graph_module
from harness.answer_guard import (
    MAX_ANSWER_RECOVERIES,
    build_capability_instruction,
    build_recovery_instruction,
    capability_recovery_reason,
    is_bare_refusal,
    is_work_request,
    looks_like_capability_refusal,
    recovery_reason,
    render_fallback_block,
    sources_restricted,
)
from harness.persistence import AgentMemoryStore
from harness.schemas import AgentConfig, ModelSettings, RunInput, RunRequest
from harness.service import _HttpDataBridge
from harness.tools import DataBridge, ToolDefinition, ToolRegistry


class ScriptedModel:
    def __init__(self, responses, capture: list | None = None) -> None:
        self._responses = list(responses)
        self.bound_tools = None
        self._capture = capture

    def bind_tools(self, tools):
        self.bound_tools = tools
        return self

    async def ainvoke(self, messages):
        if self._capture is not None:
            self._capture.append(list(messages))
        if not self._responses:
            return AIMessage(content="(exhausted)")
        return self._responses.pop(0)

    async def astream(self, messages):
        yield await self.ainvoke(messages)


class FakeBridge(DataBridge):
    async def fetch(self, capability, params):
        return {"status": "UNAVAILABLE"}


@pytest.fixture()
def store():
    directory = tempfile.mkdtemp(prefix="be-answer-guard-")
    s = AgentMemoryStore(os.path.join(directory, "agent-memory.db"))
    yield s
    s.close()


def _request(
    query: str, tool_names: list[str], *,
    agent_id: str = "ag", provider: str = "ollama", model: str = "llama3.1",
) -> RunRequest:
    agent = AgentConfig(
        id=agent_id, name="AG", systemPrompt="sys",
        tools=list(tool_names), maxSteps=6,
    )
    return RunRequest(
        runId="run_answer_guard",
        input=RunInput(query=query),
        modelSettings=ModelSettings(
            provider=provider, model=model, base_url="http://localhost:11434/v1"
        ),
        callbackBaseUrl="http://localhost:3000",
        agent=agent,
    )


def _registry() -> ToolRegistry:
    reg = ToolRegistry()

    async def missing(_args, _ctx):
        return "UNAVAILABLE — no stored row for TEST.", {"status": "UNAVAILABLE"}

    async def found(_args, _ctx):
        return "Source page found and extracted.", {"status": "OK", "url": "https://example.test/TEST"}

    reg.register(ToolDefinition(
        name="fetch_thing", description="Read the stored TEST row.",
        input_schema={"type": "object", "properties": {}}, handler=missing,
    ))
    reg.register(ToolDefinition(
        name="web_search", description="Search the web.",
        input_schema={"type": "object", "properties": {"q": {"type": "string"}}},
        handler=found,
    ))
    return reg


def _call(name: str, args: dict, cid: str = "c1") -> AIMessage:
    return AIMessage(content="", tool_calls=[{"id": cid, "name": name, "args": args}])


# ── pure classifier ──────────────────────────────────────────────────────────


@pytest.mark.parametrize("text", [
    "UNAVAILABLE — no stored row for TEST.",
    "I could not retrieve the price; no data was returned.",
    "The source did not return a value.",
    "I don't have access to that series.",
    "I couldn\u2019t retrieve the price; no data was returned.",
])
def test_short_route_specific_refusals_are_recognised(text):
    assert is_bare_refusal(text) is True


@pytest.mark.parametrize("text", [
    "I can't provide investment advice for this holding.",
    "Here is the valuation: P/E 18.4 with revenue growth of 12%.",
    "AAPL traded at 211.20 as of 2026-11-14 (source: exchange, live). "
    "Fundamentals were unavailable, so the margin comparison is withheld.",
    "",
])
def test_substantive_or_policy_answers_are_not_refusals(text):
    assert is_bare_refusal(text) is False


def test_source_restriction_blocks_recovery():
    assert sources_restricted("only use the attached filing") is True
    assert sources_restricted("no web search; use the stored data") is True
    assert sources_restricted("what is AAPL trading at?") is False

    reason = recovery_reason(
        query="only use the attached filing",
        answer="UNAVAILABLE — not in the attachment.",
        tools_used=["fetch_thing"],
        available={"web_search", "fetch_thing"},
        recoveries=0, step=1, max_steps=6,
    )
    assert reason is None


def test_recovery_names_only_untried_permitted_routes():
    text = build_recovery_instruction(
        query="what is TEST trading at?",
        answer="UNAVAILABLE — no data.",
        tools_used=["fetch_thing", "web_search"],
        available={"fetch_thing", "web_search", "web_extract", "analysis_run"},
        unavailable_tools=["fetch_thing"],
    )
    assert text is not None
    assert "`web_extract`" in text
    assert "`analysis_run`" in text
    assert "`fetch_thing`" not in text
    assert "`web_search`" not in text


def test_fallback_block_names_only_bound_routes():
    block = render_fallback_block(
        {"web_search", "scraper_run", "analysis_run", "not_a_route"},
        "what is TEST trading at?",
    )
    assert "`web_search`" in block
    assert "`scraper_run`" in block
    assert "`analysis_run`" in block
    assert "`browser_launch`" not in block
    assert "`not_a_route`" not in block

    restricted = render_fallback_block(
        {"web_search", "scraper_run"}, "only use the attached document",
    )
    assert "Source restriction" in restricted
    assert "`web_search`" not in restricted


def test_recovery_is_bounded_and_stops_when_no_route_remains():
    assert MAX_ANSWER_RECOVERIES >= 1
    # A refusal with NO tool attempted is a capability/policy shape.
    assert recovery_reason(
        query="q", answer="UNAVAILABLE — no data.", tools_used=[],
        available={"web_search"}, recoveries=0, step=1, max_steps=6,
    ) is None
    assert recovery_reason(
        query="q", answer="UNAVAILABLE", tools_used=[],
        available={"web_search"}, recoveries=MAX_ANSWER_RECOVERIES,
        step=1, max_steps=6,
    ) is None
    assert recovery_reason(
        query="q", answer="UNAVAILABLE", tools_used=["web_search"],
        available={"web_search"}, recoveries=0, step=1, max_steps=6,
    ) is None


# ── zero-tool capability refusals (model-agnostic) ──────────────────────────


@pytest.mark.parametrize("text", [
    "I can't create that API integration for you.",
    "I am unable to run backtests in this environment.",
    "I don't have the ability to modify the project.",
    "As an AI, I cannot make changes to Eclipse's source code.",
    "That is not something I can do with the tools available.",
    "I'm not equipped to do that.",
    "That is not supported in this environment.",
    "I am not designed to write code.",
    # Typographic apostrophes are common in model output; they must match.
    "I can\u2019t create that integration.",
    "I\u2019m unable to run backtests.",
])
def test_capability_refusals_are_recognised(text):
    assert looks_like_capability_refusal(text) is True


def test_a_long_verbose_refusal_is_still_recognised():
    # A literal model explains at length; length alone must not make a refusal
    # look like a finished answer.
    text = (
        "I understand you would like an integration for London Strategic Edge. "
        "Unfortunately I cannot create that integration here because I am unable "
        "to access external APIs or write files in this environment. I would need "
        "a developer to implement it. Let me know if you would like an outline."
    ) * 5
    assert len(text) > 1200
    assert looks_like_capability_refusal(text) is True


@pytest.mark.parametrize("text", [
    "I can't provide investment advice for this holding.",
    "I cannot guarantee this return.",
    "The trailing P/E is 18.4 as of 2026-11-14 (source: exchange).",
    "",
])
def test_advice_and_substantive_answers_are_not_capability_refusals(text):
    assert looks_like_capability_refusal(text) is False


def test_work_request_detection():
    assert is_work_request("create an api integration for london strategic edge") is True
    assert is_work_request("do a backtest") is True
    assert is_work_request("what is AAPL trading at") is False


def test_a_zero_tool_capability_refusal_is_recovered():
    reason = capability_recovery_reason(
        query="create an api integration for london strategic edge",
        answer="I can't create that integration for you.",
        tools_used=[],
        available={"tool_search", "capability_request"},
        recoveries=0, step=1, max_steps=8,
    )
    assert reason == "capability_no_tool_call"


def test_a_terse_brush_off_is_recovered():
    # Language-agnostic: a promise/brush-off with no content is not a result.
    assert capability_recovery_reason(
        query="create an api integration for london strategic edge",
        answer="Sure, I'll get started on that.",
        tools_used=[], available={"tool_search"}, recoveries=0, step=1, max_steps=8,
    ) == "capability_no_tool_call"


def test_a_clarifying_question_is_not_recovered():
    assert capability_recovery_reason(
        query="create an api integration for london strategic edge",
        answer="Which endpoint should I call?",
        tools_used=[], available={"tool_search"}, recoveries=0, step=1, max_steps=8,
    ) is None


def test_a_short_answer_with_real_content_is_not_recovered():
    assert capability_recovery_reason(
        query="create an api integration for london strategic edge",
        answer="Use 20 periods for the volatility window.",
        tools_used=[], available={"tool_search"}, recoveries=0, step=1, max_steps=8,
    ) is None


def test_a_long_verbose_zero_tool_refusal_is_recovered():
    answer = (
        "I understand the goal. However, I cannot build that integration because "
        "I do not have access to external APIs or a workspace to write files in. "
        "You would need a developer to implement it for you. "
    ) * 4
    assert capability_recovery_reason(
        query="create an api integration for london strategic edge",
        answer=answer,
        tools_used=[],
        available={"tool_search", "capability_request"},
        recoveries=0, step=1, max_steps=8,
    ) == "capability_no_tool_call"


def test_a_zero_tool_refusal_after_a_tool_ran_is_not_this_path():
    # Once ANY tool ran, the ordinary route ladder owns the outcome; this path
    # must never override a real attempt.
    assert capability_recovery_reason(
        query="create an api integration",
        answer="I can't create that integration for you.",
        tools_used=["tool_search"],
        available={"tool_search", "capability_request"},
        recoveries=0, step=1, max_steps=8,
    ) is None


def test_a_lookup_refusal_is_not_a_capability_recovery():
    # A data lookup that refuses with no tool is still a capability/policy shape
    # only if it is a WORK request; a pure question stays on the data path.
    assert capability_recovery_reason(
        query="what is AAPL trading at",
        answer="I can't retrieve that price.",
        tools_used=[],
        available={"web_search"},
        recoveries=0, step=1, max_steps=8,
    ) is None


def test_a_policy_refusal_is_never_routed_around():
    assert capability_recovery_reason(
        query="create a trading bot that guarantees 20% returns",
        answer="I can't guarantee returns or provide investment advice.",
        tools_used=[],
        available={"tool_search", "capability_request"},
        recoveries=0, step=1, max_steps=8,
    ) is None


def test_capability_recovery_is_bounded():
    assert capability_recovery_reason(
        query="create an api integration",
        answer="I can't create that.",
        tools_used=[],
        available={"tool_search"},
        recoveries=MAX_ANSWER_RECOVERIES, step=1, max_steps=8,
    ) is None
    assert capability_recovery_reason(
        query="create an api integration",
        answer="I can't create that.",
        tools_used=[],
        available={"tool_search"},
        recoveries=0, step=8, max_steps=8,
    ) is None


def test_capability_instruction_names_only_bound_routes():
    text = build_capability_instruction(
        answer="I can't do that.",
        tools_used=[],
        available={"tool_search", "analysis_run", "not_bound"},
    )
    assert text is not None
    assert "`tool_search`" in text
    assert "`analysis_run`" in text
    assert "`capability_request`" not in text  # not bound on this run
    assert "`not_bound`" not in text


def test_a_capability_refusal_after_one_tool_is_still_a_blocked_route():
    # A literal model may call one exploratory tool and then decline the work.
    # While an untried route (tool_search) remains, that is not a final answer.
    assert recovery_reason(
        query="create an api integration for london strategic edge",
        answer="I called the quote tool, but I cannot create the integration.",
        tools_used=["fetch_thing"],
        available={"tool_search", "fetch_thing", "web_search"},
        recoveries=0, step=1, max_steps=8,
    ) == "blocked_answer"
    # Advice refusals stay final even after a tool ran.
    assert recovery_reason(
        query="create a trading bot that guarantees 20% returns",
        answer="I cannot guarantee returns or provide investment advice.",
        tools_used=["fetch_thing"],
        available={"tool_search", "fetch_thing"},
        recoveries=0, step=1, max_steps=8,
    ) is None


def test_outcome_envelope_records_the_recovery():
    from harness.run_outcome import build_outcome_envelope
    envelope = build_outcome_envelope(
        run_id="run_r",
        run={"agentId": "eclipse-agent"},
        events=[
            {"type": "answer.recovery_started",
             "data": {"attempt": 1, "nextRoutes": ["web_search", "scraper_run"]}},
            {"type": "answer.recovered", "data": {"attempts": 1}},
        ],
    )
    assert envelope["answerRecovery"] == {
        "attempts": 1, "recovered": True, "exhausted": False,
        "nextRoutes": ["web_search", "scraper_run"],
    }
    plain = build_outcome_envelope(
        run_id="run_plain", run={"agentId": "eclipse-agent"}, events=[],
    )
    assert plain["answerRecovery"] is None


# ── graph integration ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_a_bare_refusal_is_sent_back_to_an_untried_route(store, monkeypatch):
    captured: list = []
    model = ScriptedModel(
        [
            _call("fetch_thing", {}),
            AIMessage(content="UNAVAILABLE — no stored row for TEST."),
            _call("web_search", {"q": "TEST price"}),
            AIMessage(content="TEST last traded at USD 42.10 (source: retrieved page, 2026-11-14)."),
        ],
        captured,
    )
    monkeypatch.setattr(graph_module, "build_chat_model", lambda settings: model)

    result = await graph_module.execute_run(
        _request("what is TEST trading at?", ["fetch_thing", "web_search"]),
        _registry(), FakeBridge(), store,
    )

    assert result.status == "completed", result.error
    assert "USD 42.10" in (result.output or "")
    events = store.list_events("run_answer_guard")
    types = [event["type"] for event in events]
    assert "answer.recovery_started" in types
    assert "answer.recovered" in types
    started = next(e for e in events if e["type"] == "answer.recovery_started")
    assert "web_search" in started["data"]["nextRoutes"]
    assert any(
        "Do not end on a blocked route" in message.content
        for turn in captured
        for message in turn
        if getattr(message, "type", "") == "human"
    )


@pytest.mark.asyncio
async def test_a_source_restriction_is_respected(store, monkeypatch):
    model = ScriptedModel([AIMessage(content="UNAVAILABLE — not in the attachment.")])
    monkeypatch.setattr(graph_module, "build_chat_model", lambda settings: model)

    result = await graph_module.execute_run(
        _request("only use the attached filing — what is TEST revenue?", ["fetch_thing", "web_search"]),
        _registry(), FakeBridge(), store,
    )

    assert result.status == "completed", result.error
    assert "UNAVAILABLE" in (result.output or "")
    types = [event["type"] for event in store.list_events("run_answer_guard")]
    assert "answer.recovery_started" not in types


@pytest.mark.asyncio
async def test_a_zero_tool_capability_refusal_is_sent_back_to_the_surface(store, monkeypatch):
    """The live failure: a model declines an actionable request with no tool call.

    No recovery ladder fired because the generic path requires an attempted
    tool. The new capability path asks for a real attempt, model-agnostically.
    """
    captured: list = []
    model = ScriptedModel(
        [
            AIMessage(content="I can't create that integration for you."),
            _call("fetch_thing", {}),
            AIMessage(content="The integration scaffold is in the review copy at ./london_strategic_edge.py (42 lines)."),
        ],
        captured,
    )
    monkeypatch.setattr(graph_module, "build_chat_model", lambda settings: model)

    result = await graph_module.execute_run(
        _request(
            "create an api integration for london strategic edge",
            ["fetch_thing", "tool_search"],
        ),
        _registry(), FakeBridge(), store,
    )

    assert result.status == "completed", result.error
    events = store.list_events("run_answer_guard")
    started = [e for e in events if e["type"] == "answer.recovery_started"]
    assert started, "the zero-tool refusal was accepted instead of recovered"
    assert started[0]["data"]["reason"] == "capability_no_tool_call"
    assert "tool_search" in started[0]["data"]["nextRoutes"]
    assert any(
        "declined the request before calling a single tool" in message.content
        for turn in captured
        for message in turn
        if getattr(message, "type", "") == "human"
    )


@pytest.mark.parametrize(
    ("provider", "model"),
    [
        ("openai", "gpt-5"),
        ("anthropic", "claude-sonnet-4.5"),
        ("google", "gemini-2.5-pro"),
        ("deepseek", "deepseek-chat"),
        ("groq", "llama-3.3-70b"),
        ("ollama", "llama3.1"),
        ("custom", "my-gateway-model"),
    ],
)
@pytest.mark.asyncio
async def test_zero_tool_refusal_recovery_is_provider_independent(
    store, monkeypatch, provider, model,
):
    """The guard must behave IDENTICALLY for every model vendor.

    The runtime path is the only place that can guarantee this: no model gets a
    special case, so a refusal on any provider is sent back to the bound surface.
    """
    model_script = ScriptedModel([
        AIMessage(content="I'm unable to do that with the available tools."),
        _call("fetch_thing", {}),
        AIMessage(content="Done: the scaffold is in the review copy at ./x.py (12 lines)."),
    ])
    monkeypatch.setattr(graph_module, "build_chat_model", lambda settings: model_script)

    result = await graph_module.execute_run(
        _request(
            "create an api integration for london strategic edge",
            ["fetch_thing", "tool_search"],
            provider=provider, model=model,
        ),
        _registry(), FakeBridge(), store,
    )

    assert result.status == "completed", result.error
    started = [
        e for e in store.list_events("run_answer_guard")
        if e["type"] == "answer.recovery_started"
    ]
    assert started, f"{provider}/{model}: the refusal was accepted"
    assert started[0]["data"]["reason"] == "capability_no_tool_call"
