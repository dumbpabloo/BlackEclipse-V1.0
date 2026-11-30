"""W13: native Responses-API access, the reasoning dial and trace preservation."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from harness import models
from harness.model_runtime.providers import adapter_for
from harness.model_runtime.providers.responses import ResponsesAdapter
from harness.model_runtime.providers.thinking import (
    ReasoningItem,
    deserialize_items,
    dropped_reasons,
    extract_reasoning_items,
    replayable_for,
    serialize_items,
)
from harness.schemas import ModelSettings


def _capture(monkeypatch) -> dict:
    captured: dict = {}

    class _FakeChatOpenAI:
        def __init__(self, **kwargs):
            captured.update(kwargs)

    import langchain_openai  # noqa: PLC0415

    monkeypatch.setattr(langchain_openai, "ChatOpenAI", _FakeChatOpenAI)
    return captured


def test_the_responses_style_is_a_connection_option_not_an_ambiguous_row():
    # One OpenAI provider row keeps base-URL resolution unambiguous; the native
    # wire protocol is selected per connection/run.
    assert "openai-responses" not in models.PROVIDER_CATALOG
    providers = {p["id"]: p for p in models.list_providers()}
    assert providers["openai"]["apiStyle"] == "chat"
    assert providers["openai"]["subscription"] is False
    spec = models.PROVIDER_CATALOG["openai"]
    assert spec.api_style == "chat"
    assert spec.subscription is False


def test_the_responses_kind_maps_to_the_responses_adapter():
    assert isinstance(adapter_for(kind="openai_responses"), ResponsesAdapter)
    # A plain OpenAI row keeps the chat adapter.
    assert not isinstance(adapter_for(kind="openai", provider_id="openai"), ResponsesAdapter)


def test_building_a_responses_model_selects_that_wire_protocol(monkeypatch):
    captured = _capture(monkeypatch)
    models.build_chat_model(ModelSettings(
        provider="openai", model="gpt-5", api_key="sk-test", api_style="responses",
    ))
    assert captured["use_responses_api"] is True
    assert captured["output_version"] == "responses/v1"
    assert "include" not in captured


def test_the_default_openai_row_stays_on_chat_completions(monkeypatch):
    captured = _capture(monkeypatch)
    models.build_chat_model(ModelSettings(provider="openai", model="gpt-4o-mini", api_key="sk-test"))
    assert "use_responses_api" not in captured
    assert "output_version" not in captured


def test_reasoning_effort_and_trace_preservation_are_passed_through(monkeypatch):
    captured = _capture(monkeypatch)
    models.build_chat_model(ModelSettings(
        provider="openai", model="gpt-5", api_key="sk-test", api_style="responses",
        reasoning_effort="high", preserve_reasoning=True,
    ))
    assert captured["reasoning_effort"] == "high"
    assert captured["include"] == ["reasoning.encrypted_content"]


def test_an_unknown_reasoning_effort_is_refused_by_the_contract():
    with pytest.raises(ValidationError):
        ModelSettings(provider="openai", model="gpt-5", reasoning_effort="ultra")
    with pytest.raises(ValidationError):
        ModelSettings(provider="openai", model="gpt-5", api_style="grpc")


def test_responses_reasoning_items_are_extracted_and_replayed():
    message = {
        "role": "assistant",
        "content": [
            {"type": "text", "text": "Let me think."},
            {
                "type": "reasoning",
                "id": "rs_1",
                "encrypted_content": "opaque-blob",
                "summary": [{"type": "summary_text", "text": "checked the numbers"}],
            },
        ],
    }
    items = extract_reasoning_items(message, provider="openai-responses", api_style="responses")
    assert len(items) == 1
    assert items[0].style == "responses"
    assert items[0].payload["encrypted_content"] == "opaque-blob"

    assert replayable_for(items, target_style="responses") == items
    assert replayable_for(items, target_style="anthropic") == []
    reasons = dropped_reasons(items, target_style="anthropic")
    assert reasons and reasons[0]["reason"] == "provider_mismatch"
    # An OpenAI-compatible chat endpoint has no reasoning channel at all.
    assert dropped_reasons(items, target_style="chat")[0]["reason"] == "unsupported_target"


def test_anthropic_thinking_blocks_replay_only_to_anthropic():
    message = {
        "content": [
            {"type": "thinking", "thinking": "step one", "signature": "sig-abc"},
            {"type": "text", "text": "Answer."},
        ]
    }
    items = extract_reasoning_items(message, provider="anthropic", api_style="anthropic")
    assert len(items) == 1 and items[0].style == "anthropic"
    assert replayable_for(items, target_style="anthropic") == items
    assert replayable_for(items, target_style="responses") == []


def test_a_text_only_answer_has_no_reasoning_trace():
    assert extract_reasoning_items({"content": "plain text"}, provider="openai") == []
    assert extract_reasoning_items(
        {"content": [{"type": "text", "text": "no trace"}]}, provider="openai",
    ) == []


def test_trace_records_round_trip_and_malformed_records_are_dropped():
    items = [
        ReasoningItem(provider="openai-responses", style="responses", payload={"encrypted_content": "x"}),
        ReasoningItem(provider="anthropic", style="anthropic", payload={"signature": "s"}),
    ]
    records = serialize_items(items)
    assert deserialize_items(records) == items
    assert deserialize_items([{"provider": "x"}, None, {"style": "responses"}]) == []


def test_a_missing_payload_is_named_not_replayed():
    empty = ReasoningItem(provider="openai-responses", style="responses", payload={})
    assert replayable_for([empty], target_style="responses") == []
    assert dropped_reasons([empty], target_style="responses")[0]["reason"] == "missing_payload"
