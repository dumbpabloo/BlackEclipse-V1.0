"""W25: OpenAI cache key + Google explicit cache, with graceful degradation."""

from __future__ import annotations

import asyncio

import pytest

from harness.model_runtime.errors import ErrorClass, ModelError
from harness.model_runtime.google_cache import (
    MIN_CHARS,
    create_google_cache,
    enabled,
)
from harness.schemas import ModelSettings


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    async def emit(self, event_type, data=None):
        self.events.append((event_type, data or {}))

    def emit_sync(self, event_type, data=None):
        self.events.append((event_type, data or {}))


def test_openai_carries_the_prompt_cache_key_in_extra_body():
    from harness.models import build_chat_model

    model = build_chat_model(ModelSettings(
        provider="openai", model="gpt-5", api_key="k", prompt_cache_key="abc123",
    ))
    assert model.extra_body == {"prompt_cache_key": "abc123"}


def test_an_empty_key_sends_no_extra_body():
    from harness.models import build_chat_model

    model = build_chat_model(ModelSettings(provider="openai", model="gpt-5", api_key="k"))
    assert not getattr(model, "extra_body", None)


def test_google_explicit_cache_is_off_by_default():
    assert enabled({}) is False
    result = create_google_cache(api_key="k", model="m", content="x" * (MIN_CHARS + 1))
    assert result.ok is False
    assert result.reason == "disabled"


def test_google_cache_is_never_created_below_the_threshold(monkeypatch):
    monkeypatch.setenv("HARNESS_GOOGLE_EXPLICIT_CACHE", "1")
    calls: list[dict] = []
    result = create_google_cache(
        api_key="k", model="m", content="x" * 100,
        create=lambda **kwargs: calls.append(kwargs) or "caches/1",
    )
    assert result.ok is False
    assert "below" in result.reason
    assert calls == []


def test_google_cache_returns_the_resource_name_when_the_create_succeeds(monkeypatch):
    monkeypatch.setenv("HARNESS_GOOGLE_EXPLICIT_CACHE", "1")
    seen: dict = {}

    def fake_create(**kwargs):
        seen.update(kwargs)
        return "caches/abc"

    result = create_google_cache(
        api_key="k", model="gemini-2.5-pro", content="x" * (MIN_CHARS + 1),
        create=fake_create, ttl_seconds=120,
    )
    assert result.ok is True
    assert result.name == "caches/abc"
    assert seen["ttl_seconds"] == 120
    assert seen["model"] == "gemini-2.5-pro"


def test_a_failed_create_falls_back_with_the_reason(monkeypatch):
    monkeypatch.setenv("HARNESS_GOOGLE_EXPLICIT_CACHE", "1")

    def boom(**kwargs):
        raise RuntimeError("quota")

    result = create_google_cache(
        api_key="k", model="m", content="x" * (MIN_CHARS + 1), create=boom,
    )
    assert result.ok is False
    assert "quota" in result.reason


def _call_step(model, monkeypatch):
    from harness import step

    emitter = _Emitter()

    async def run():
        return await step.invoke_model_step(
            model, [], timeout_s=5.0, emitter=emitter, finalizing=False,
            provider_id="openai", model_id="gpt-5",
            policy=__import__("harness.retry_policy", fromlist=["RetryPolicy"]).RetryPolicy(attempts=1),
        )

    monkeypatch.setenv("HARNESS_MODEL_GATEWAY", "off")
    return asyncio.run(run()), emitter


def test_a_rejected_cache_key_is_dropped_once_and_the_call_retried(monkeypatch):
    from harness import step

    attempts: list[dict] = []

    class FakeModel:
        extra_body = {"prompt_cache_key": "abc"}

    async def fake_invoke(model, messages, timeout, emitter, finalizing):
        attempts.append(dict(model.extra_body or {}))
        if len(attempts) == 1:
            raise ModelError(ErrorClass.INVALID_REQUEST, "unknown field", status_code=400)
        return "answer"

    monkeypatch.setattr(step, "ainvoke_streaming", fake_invoke)
    response, emitter = _call_step(FakeModel(), monkeypatch)
    assert response == "answer"
    assert attempts[0] == {"prompt_cache_key": "abc"}
    assert attempts[1] == {}
    assert any(name == "prompt.cache.degraded" for name, _ in emitter.events)


def test_a_tool_bound_model_drops_the_key_on_the_bound_model(monkeypatch):
    """langchain-core 1.x `bind_tools` returns a `_ChatModelBinding` whose
    attribute reads forward but whose writes are refused by pydantic. The
    degrade path must unwrap it instead of raising that pydantic error."""
    from langchain_openai import ChatOpenAI

    from harness import step

    bound = ChatOpenAI(
        model="deepseek-chat", api_key="k", base_url="http://127.0.0.1:1",
        extra_body={"prompt_cache_key": "abc"},
    ).bind_tools([])
    attempts: list[dict] = []

    async def fake_invoke(model, messages, timeout, emitter, finalizing):
        attempts.append(dict(getattr(model, "extra_body", None) or {}))
        if len(attempts) == 1:
            raise ModelError(ErrorClass.INVALID_REQUEST, "unknown field", status_code=400)
        return "answer"

    monkeypatch.setattr(step, "ainvoke_streaming", fake_invoke)
    response, emitter = _call_step(bound, monkeypatch)
    assert response == "answer"
    assert attempts[0] == {"prompt_cache_key": "abc"}
    assert attempts[1] == {}
    assert bound.bound.extra_body is None
    assert any(name == "prompt.cache.degraded" for name, _ in emitter.events)


def test_an_unsettable_hint_does_not_mask_the_provider_error(monkeypatch):
    """If a future wrapper refuses the write too, the degrade path must give up
    and re-raise the provider's rejection rather than a Python error."""
    from harness import step

    class LockedModel:
        extra_body = {"prompt_cache_key": "abc"}

        def __setattr__(self, name, value):
            raise ValueError(f"{type(self).__name__} object has no field {name!r}")

    async def fake_invoke(model, messages, timeout, emitter, finalizing):
        raise ModelError(ErrorClass.INVALID_REQUEST, "unknown field", status_code=400)

    monkeypatch.setattr(step, "ainvoke_streaming", fake_invoke)
    with pytest.raises(ModelError):
        _call_step(LockedModel(), monkeypatch)


def test_without_a_cache_key_a_400_still_raises(monkeypatch):
    from harness import step

    class FakeModel:
        extra_body = None

    async def fake_invoke(model, messages, timeout, emitter, finalizing):
        raise ModelError(ErrorClass.INVALID_REQUEST, "bad request", status_code=400)

    monkeypatch.setattr(step, "ainvoke_streaming", fake_invoke)
    with pytest.raises(ModelError):
        _call_step(FakeModel(), monkeypatch)
