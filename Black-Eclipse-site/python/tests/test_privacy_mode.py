"""Local-only privacy mode: a remote model must be refused before any request.

WHY THIS TEST EXISTS: the privacy mode is only real if the chokepoint that builds
every chat model (agent runs, jobs, automations, vision fallbacks) refuses a
remote endpoint. A UI-only guard would be bypassed by the scheduler.
"""

from __future__ import annotations

import pytest

from harness import models
from harness.schemas import ModelSettings


def test_loopback_detection() -> None:
    assert models._is_loopback_url("http://127.0.0.1:11434/v1")
    assert models._is_loopback_url("http://localhost:1234/v1")
    assert models._is_loopback_url("http://[::1]:8080/v1")
    assert not models._is_loopback_url("https://api.openai.com/v1")
    assert not models._is_loopback_url("http://localhost.evil.example/v1")
    assert not models._is_loopback_url(None)
    assert not models._is_loopback_url("not a url")


def test_remote_provider_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ECLIPSE_PRIVACY", "local-models")
    settings = ModelSettings(
        provider="openai",
        base_url="https://api.openai.com/v1",
        api_key="sk-test-not-a-real-key",
        model="gpt-test",
    )
    with pytest.raises(ValueError, match="PRIVACY_LOCAL_MODELS_ONLY"):
        models.build_chat_model(settings)


def test_remote_default_provider_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """A provider with no explicit base URL still resolves to a cloud endpoint."""
    monkeypatch.setenv("ECLIPSE_PRIVACY", "local-models")
    settings = ModelSettings(provider="anthropic", api_key="test", model="claude-test")
    with pytest.raises(ValueError, match="PRIVACY_LOCAL_MODELS_ONLY"):
        models.build_chat_model(settings)


def test_saved_off_setting_overrides_the_env_default(monkeypatch: pytest.MonkeyPatch) -> None:
    """An operator who turns local-only OFF in Settings must not stay blocked.

    WHY THIS TEST EXISTS: the runtime process is long-lived and inherits
    ECLIPSE_PRIVACY at spawn time. If the per-run setting could not override it,
    turning the switch off in the app would require restarting Eclipse — the
    exact trap that made the mode feel like an unfixable env var.
    """
    monkeypatch.setenv("ECLIPSE_PRIVACY", "local-models")
    settings = ModelSettings(
        provider="openai",
        base_url="https://api.openai.com/v1",
        api_key="sk-test-not-a-real-key",
        model="gpt-test",
        privacy_mode="off",
    )
    # The model object is never constructed here (no keys/network): the privacy
    # check is what this test exercises. The configured OpenAI package may be
    # absent in the test env, so accept that error but never the privacy one.
    try:
        models.build_chat_model(settings)
    except Exception as exc:  # noqa: BLE001 - any failure is fine except the privacy one
        assert "PRIVACY_LOCAL_MODELS_ONLY" not in str(exc)


def test_saved_on_setting_blocks_even_when_env_is_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ECLIPSE_PRIVACY", raising=False)
    settings = ModelSettings(
        provider="openai",
        base_url="https://api.openai.com/v1",
        api_key="sk-test-not-a-real-key",
        model="gpt-test",
        privacy_mode="local-models",
    )
    with pytest.raises(ValueError, match="PRIVACY_LOCAL_MODELS_ONLY"):
        models.build_chat_model(settings)


def test_saved_choice_reaches_the_shared_privacy_state(monkeypatch: pytest.MonkeyPatch) -> None:
    """Vision/decisions read the same resolved mode, not just the env."""
    from harness.privacy import app_privacy_local_models, clear_app_privacy_mode, set_app_privacy_mode

    monkeypatch.setenv("ECLIPSE_PRIVACY", "local-models")
    assert app_privacy_local_models() is True
    set_app_privacy_mode("off")
    assert app_privacy_local_models() is False
    clear_app_privacy_mode()
    assert app_privacy_local_models() is True


def test_mode_is_off_without_the_env_var(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ECLIPSE_PRIVACY", raising=False)
    assert models.privacy_local_models() is False


def test_documented_spellings(monkeypatch: pytest.MonkeyPatch) -> None:
    for value in ("local-models", "LOCAL_MODELS", "local-only", " no-cloud "):
        monkeypatch.setenv("ECLIPSE_PRIVACY", value)
        assert models.privacy_local_models() is True
    monkeypatch.setenv("ECLIPSE_PRIVACY", "off")
    assert models.privacy_local_models() is False
