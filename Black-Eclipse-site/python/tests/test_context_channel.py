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
    assert context_role("anthropic") == "user"
    assert context_role("glm") == "user"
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
    assert model_context_role(_settings("anthropic")) == "user"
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
    assert isinstance(anthropic[-2], HumanMessage)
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

def test_assembly_puts_the_cacheable_layers_before_history():
    """W25: L1/L2 must precede L3, or the reusable prefix cannot cache."""
    from langchain_core.messages import HumanMessage

    messages = _assemble_run_messages(
        _request("anthropic"),
        system_prompt="SYSTEM",
        history_messages=[HumanMessage(content="HISTORY")],
        profile_block="PROFILE",
        skill_manifest="SKILLS",
        lesson_manifest="LESSONS",
        memory_block="MEMORY",
        dropped_block="DROPPED",
        runtime_context="RUNTIME",
    )
    texts = [str(getattr(m, "content", "")) for m in messages]
    head = texts[0]
    assert isinstance(messages[0], SystemMessage)
    assert "PROFILE" in head
    assert "SKILLS" in head
    assert "LESSONS" in head
    assert "MEMORY" in head
    assert head.index("SYSTEM") < head.index("PROFILE") < head.index("SKILLS") < head.index("LESSONS") < head.index("MEMORY")
    assert texts.index("HISTORY") < next(i for i, t in enumerate(texts) if "DROPPED" in t)
    assert next(i for i, t in enumerate(texts) if "DROPPED" in t) < texts.index("RUNTIME")
    assert texts[-1] == "hello"  # the user turn is last

