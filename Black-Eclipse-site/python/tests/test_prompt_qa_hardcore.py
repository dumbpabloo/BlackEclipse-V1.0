"""Hardcore QA: the answer-first prompt contract over a pinned prompt corpus.

The corpus in ``prompt_qa_v1.json`` pins, per prompt:

  * the deterministic code-profile verdict (finance vs coding turn);
  * the response-mode verdict;
  * the specialist guides the bound surface may load.

No model call is made in the classifier tests. Two graph tests then run the REAL
graph with a scripted model to prove the answer-shape recovery settles and the
coding-turn boundaries reach the actual system message.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import tempfile

import pytest
from langchain_core.messages import AIMessage

from harness import graph as graph_module
from harness.agents import ECLIPSE_AGENT
from harness.code.request_intent import classify_code_request
from harness.finance_tools import register_finance_tools
from harness.persistence import AgentMemoryStore
from harness.prompt_guides import apply_bound_guides, guide_keys
from harness.prompts import ECLIPSE_AGENT_SYSTEM_PROMPT as PROMPT
from harness.response_mode import classify_response_mode, response_mode_prompt_block
from harness.schemas import ModelSettings, RunInput, RunRequest
from harness.surface import resolve_surface_run
from harness.tools import DataBridge, ToolDefinition, ToolRegistry

HERE = os.path.dirname(__file__)
CORPUS = os.path.join(HERE, "prompt_qa_v1.json")

_DIRECT = (
    "AAPL's trailing P/E is 31.4 as of 2026-11-27 (split-adjusted; "
    "source: exchange, as of 2026-11-27)."
)
_PREAMBLE = "Great question. " + ("This is background on the topic. " * 20)


def _load() -> dict:
    with open(CORPUS, encoding="utf-8") as handle:
        return json.load(handle)


CORPUS_DATA = _load()
PROMPTS = CORPUS_DATA["prompts"]


def _by_id(prompt_id: str) -> dict:
    return next(item for item in PROMPTS if item["id"] == prompt_id)


def test_corpus_is_pinned_and_unique():
    assert CORPUS_DATA["reviewed"] is True
    ids = [item["id"] for item in PROMPTS]
    assert len(ids) == len(set(ids))
    assert all(item["prompt"].strip() for item in PROMPTS)


@pytest.mark.parametrize("item", PROMPTS, ids=lambda item: item["id"])
def test_prompt_routes_to_the_pinned_profile_and_mode(item):
    assert classify_code_request(item["prompt"]).verdict == item["codeVerdict"]
    plan = classify_response_mode(item["prompt"])
    assert plan.mode == item["mode"]
    block = response_mode_prompt_block(plan)
    assert "Answer first" in block
    assert "outside any block" in block


@pytest.mark.parametrize("item", PROMPTS, ids=lambda item: item["id"])
def test_guides_follow_the_bound_surface_only(item):
    if item.get("boundTools"):
        assert guide_keys(item["boundTools"]) == tuple(item["guides"])
        composed = apply_bound_guides(PROMPT, item["boundTools"])
        assert "## Bound-surface guides" in composed
    else:
        surface = {"market_get_quote", "finance_metrics", "clarify"}
        assert guide_keys(surface) == ()
        assert apply_bound_guides(PROMPT, surface) == PROMPT


def test_a_finance_turn_has_no_coding_boundaries():
    _resolution, prompt = resolve_surface_run(
        ECLIPSE_AGENT, ToolRegistry(), {}, None,
        provider="openai", model="gpt-4o",
    )
    assert "Coding turn boundaries" not in prompt
    assert "Model-specific coding guidance" not in prompt


@pytest.mark.parametrize("item", [i for i in PROMPTS if i.get("codeProfile")],
                         ids=lambda item: item["id"])
def test_a_coding_turn_states_its_boundaries(item):
    _resolution, prompt = resolve_surface_run(
        ECLIPSE_AGENT, ToolRegistry(), {}, item["codeProfile"],
        provider="openai", model="gpt-4o",
    )
    assert "## Coding turn boundaries" in prompt
    for rule in ("workspace", "review copy", "single-use approval", "no network"):
        assert rule in prompt


class _ScriptedModel:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls: list[list] = []
        self.bound_tools = None

    def bind_tools(self, tools):
        self.bound_tools = tools
        return self

    async def ainvoke(self, messages):
        self.calls.append(messages)
        return self.responses.pop(0)

    async def astream(self, messages):
        yield await self.ainvoke(messages)


class _Bridge(DataBridge):
    async def fetch(self, capability, params):
        return {"status": "UNAVAILABLE"}


def _run(monkeypatch, store, responses, *, autonomy=None, registry=None, run_id="qa"):
    model = _ScriptedModel(responses)
    monkeypatch.setattr(graph_module, "build_chat_model", lambda settings: model)
    request = RunRequest(
        runId=run_id,
        input=RunInput(query="what is AAPL's P/E"),
        agentId="eclipse-agent",
        modelSettings=ModelSettings(
            provider="ollama", model="m", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000",
        autonomy=autonomy,
    )
    result = asyncio.run(
        graph_module.execute_run(
            request,
            registry or _finance_registry(),
            _Bridge(),
            store,
        )
    )
    return model, result


def _finance_registry() -> ToolRegistry:
    registry = ToolRegistry()
    register_finance_tools(registry)
    return registry


def _stub(name: str, permission: str = "read") -> ToolDefinition:
    async def handler(_args, _ctx):
        return "stub", {}

    return ToolDefinition(
        name=name,
        description=f"stub {name}",
        input_schema={"type": "object", "properties": {}},
        handler=handler,
        permission=permission,
        risk="low",
    )


def test_a_preamble_is_rewritten_once_then_settles(monkeypatch, tmp_path):
    store = AgentMemoryStore(str(tmp_path / "qa.db"))
    try:
        model, result = _run(
            monkeypatch, store,
            [AIMessage(content=_PREAMBLE), AIMessage(content=_DIRECT)],
        )
        assert result.status == "completed"
        assert result.output == _DIRECT
        assert len(model.calls) == 2
        events = [event["type"] for event in store.list_events("qa")]
        assert events.count("answer.shape_fix_started") == 1
    finally:
        store.close()


def test_a_second_preamble_is_accepted_without_a_loop(monkeypatch, tmp_path):
    second = "That is a broad question. " + ("More background here. " * 20)
    store = AgentMemoryStore(str(tmp_path / "qa2.db"))
    try:
        model, result = _run(
            monkeypatch, store,
            [AIMessage(content=_PREAMBLE), AIMessage(content=second)],
        )
        assert result.status == "completed"
        assert result.output == second
        assert len(model.calls) == 2
        events = [event["type"] for event in store.list_events("qa")]
        assert events.count("answer.shape_fix_started") == 1
    finally:
        store.close()


def test_a_coding_graph_turn_gets_boundaries_and_no_finance_tools(monkeypatch, tmp_path):
    registry = _finance_registry()
    registry.register(_stub("code_edit", permission="write"))
    store = AgentMemoryStore(str(tmp_path / "qa3.db"))
    try:
        model, result = _run(
            monkeypatch, store, [AIMessage(content=_DIRECT)],
            autonomy="edit_verify", registry=registry,
        )
        assert result.status == "completed"
        system = model.calls[0][0].content
        assert "## Coding turn boundaries" in system
        bound = {getattr(tool, "name", "") for tool in (model.bound_tools or [])}
        assert "code_edit" in bound
        assert "market_get_quote" not in bound
    finally:
        store.close()


def test_the_prompt_is_small_and_has_no_duplicate_rule():
    # 23.1k after the attachments/tool_code guidance additions (2026-12-23);
    # 23.7k after the analytical-framing/retrieval-escalation guidance (2026-12-26);
    # 25k after the honest-pushback guidance (2026-12-30).
    assert len(PROMPT) <= 25_000
    assert len(PROMPT.split()) <= 3_900
    sentences = [
        re.sub(r"\s+", " ", part).strip()
        for part in re.split(r"(?<=[.!?])\s+", PROMPT)
        if len(part.strip()) > 40
    ]
    assert len(sentences) == len(set(sentences))


def test_every_prompt_tool_name_is_on_the_allowlist():
    allowed = set(ECLIPSE_AGENT.tools)
    for token in re.findall(r"`([a-z][a-z0-9_]+)`", PROMPT):
        if token in {
            "data_table", "chart", "interactive", "eclipse-response", "point_in_time",
            "result", "blocks",
            # Chart/response schema field names, not tools.
            "categories", "name", "data", "symbol", "market", "interval",
            "start", "end", "field", "series", "weight",
            # Citation source fields (url is optional; provenance fields render
            # without it). These are schema keys, never tool names.
            "url", "source", "snippet", "retrievedAt",
            # tool_code execution context keys (not tools).
            "attachments",
        }:
            continue
        assert token in allowed, token
