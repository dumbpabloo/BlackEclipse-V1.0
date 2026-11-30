"""W27: operator-secret precedence for the self-hosted always-on host."""

from __future__ import annotations

from starlette.requests import Request

from harness import deps


def _request(headers: dict[str, str]) -> Request:
    raw = [(key.lower().encode(), value.encode()) for key, value in headers.items()]
    return Request({"type": "http", "method": "GET", "path": "/", "headers": raw})


def _clear(monkeypatch):
    for name in ("HARNESS_RUNTIME_OPERATOR_TOKEN", "CRON_SECRET", "HARNESS_AUTH_SECRET"):
        monkeypatch.delenv(name, raising=False)


def test_the_vault_backed_host_token_is_accepted(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("HARNESS_RUNTIME_OPERATOR_TOKEN", "host-secret")
    assert deps._valid_operator_token(_request({"x-harness-operator": "host-secret"})) is True
    assert deps._valid_operator_token(_request({"x-harness-operator": "wrong"})) is False


def test_cron_secret_and_auth_secret_remain_fallbacks(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("CRON_SECRET", "cron-secret")
    monkeypatch.setenv("HARNESS_AUTH_SECRET", "auth-secret")
    assert deps._valid_operator_token(_request({"x-harness-operator": "cron-secret"})) is True
    assert deps._valid_operator_token(_request({"x-harness-operator": "auth-secret"})) is True
    # A bearer token is the accepted alternative transport.
    assert deps._valid_operator_token(
        _request({"authorization": "Bearer auth-secret"})
    ) is True


def test_the_host_token_wins_but_does_not_disable_the_fallbacks(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("HARNESS_RUNTIME_OPERATOR_TOKEN", "host-secret")
    monkeypatch.setenv("CRON_SECRET", "cron-secret")
    monkeypatch.setenv("HARNESS_AUTH_SECRET", "auth-secret")
    assert deps._operator_secrets() == ["host-secret", "cron-secret", "auth-secret"]
    for value in ("host-secret", "cron-secret", "auth-secret"):
        assert deps._valid_operator_token(_request({"x-harness-operator": value})) is True


def test_placeholders_and_blank_values_are_not_secrets(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("HARNESS_RUNTIME_OPERATOR_TOKEN", "change-me-to-a-random-secret")
    monkeypatch.setenv("CRON_SECRET", "   ")
    assert deps._operator_secrets() == []
    assert deps._valid_operator_token(_request({"x-harness-operator": "change-me-to-a-random-secret"})) is False


def test_a_remote_bind_is_considered_configured_with_the_host_token(monkeypatch):
    _clear(monkeypatch)
    monkeypatch.setenv("HARNESS_RUNTIME_OPERATOR_TOKEN", "host-secret")
    exposure = deps.deployment_exposure(host="10.0.0.5")
    assert exposure["operatorSecretConfigured"] is True
    assert exposure["exposed"] is False
