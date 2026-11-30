"""W13: the per-provider runtime-context channel."""

from __future__ import annotations

from types import SimpleNamespace

from langchain_core.messages import ChatMessage, HumanMessage, SystemMessage

from harness.graph import _assemble_run_messages
from harness.model_runtime.context_channel import (
    build_context_message,
    context_channel_name,
    context_role,
    model_context_role,
)


def _request(provider="openai", model="gpt-5", api_style=None):
    return SimpleNamespace(
        modelSettings=SimpleNamespace(provider=provider, model=model, api_style=api_style),
        input=SimpleNamespace(query="hello", ticker=None, market=None, documents=[], history=[]),
    )


def _settings(provider="openai", api_style=None):
    return SimpleNamespace(provider=provider, api_style=api_style)


def test_the_role_follows_the_provider():
    assert context_role("openai") == "developer"
    assert context_role("custom", api_style="responses") == "developer"
    assert context_role("anthropic") == "system"
    assert context_role("glm") == "system"
    assert context_role("openrouter") == "user"
    assert context_role("custom") == "user"
    assert context_role("ollama", kind="openai") == "user"


def test_build_context_message_constructs_the_right_message():
    assert isinstance(build_context_message("x", "developer"), ChatMessage)
    assert build_context_message("x", "developer").role == "developer"
    assert isinstance(build_context_message("x", "system"), SystemMessage)
    assert isinstance(build_context_message("x", "user"), HumanMessage)
    # An unknown role degrades to system rather than inventing a role.
    assert isinstance(build_context_message("x", "nonsense"), SystemMessage)


def test_model_context_role_reads_the_catalog_and_explicit_style():
    assert model_context_role(_settings("openai")) == "developer"
    assert model_context_role(_settings("anthropic")) == "system"
    assert model_context_role(_settings("openrouter")) == "user"
    assert model_context_role(_settings("custom", api_style="responses")) == "developer"
    assert context_channel_name(_settings("openai")) == "openai:developer"


def test_the_run_message_keeps_the_slot_and_changes_only_the_role():
    openai = _assemble_run_messages(
        _request("openai"), system_prompt="SYS", history_messages=[HumanMessage(content="q1")],
        profile_block="", skill_manifest="", lesson_manifest="", memory_block="",
        dropped_block="", runtime_context="CTX",
    )
    assert isinstance(openai[0], SystemMessage)  # stable head untouched
    assert openai[-1] == HumanMessage(content="hello")
    ctx = openai[-2]
    assert isinstance(ctx, ChatMessage) and ctx.role == "developer" and ctx.content == "CTX"

    anthropic = _assemble_run_messages(
        _request("anthropic", "claude"), system_prompt="SYS",
        history_messages=[HumanMessage(content="q1")], profile_block="", skill_manifest="",
        lesson_manifest="", memory_block="", dropped_block="", runtime_context="CTX",
    )
    assert isinstance(anthropic[-2], SystemMessage)
    assert anthropic[-2].content == "CTX"

    gateway = _assemble_run_messages(
        _request("openrouter", "some/model"), system_prompt="SYS",
        history_messages=[HumanMessage(content="q1")], profile_block="", skill_manifest="",
        lesson_manifest="", memory_block="", dropped_block="", runtime_context="CTX",
    )
    assert isinstance(gateway[-2], HumanMessage)
    assert gateway[-2].content == "CTX"


def test_an_empty_runtime_context_adds_no_message():
    messages = _assemble_run_messages(
        _request(), system_prompt="SYS", history_messages=[],
        profile_block="", skill_manifest="", lesson_manifest="", memory_block="",
        dropped_block="", runtime_context="",
    )
    assert len(messages) == 2 and isinstance(messages[-1], HumanMessage)
