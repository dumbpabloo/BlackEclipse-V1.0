"""The goal JUDGE must use the CURRENT credential, not the spawn-time snapshot.

A scheduled goal turn carries the operator's credential per request, but the
judge resolves its own ModelSettings inside the long-lived Python process. When
that resolution preferred ``HARNESS_TASK_API_KEY`` (a snapshot taken at spawn),
fixing a key in Settings left the judge calling the provider with the dead key:
the goal blocked with "the judge could not answer: 401 Invalid credential"
while the turn itself had just succeeded with the new key.
"""

from __future__ import annotations

import pytest

from harness.goals import goal_runtime
from harness.model_credentials import CredentialResolution


class _Goal:
    model_provider = "opencode-go"
    model_name = "deepseek-v4.1-flash"
    model_base_url = ""


def test_judge_prefers_the_fresh_vault_key_over_the_env_snapshot(monkeypatch):
    monkeypatch.setenv("HARNESS_TASK_API_KEY", "stale-env-key")
    monkeypatch.setattr(
        "harness.model_credentials.resolve_credentials",
        lambda *a, **k: CredentialResolution(api_key="fresh-vault-key", status="ok"),
    )

    settings = goal_runtime._settings_for(_Goal(), judge=True)

    assert settings.api_key == "fresh-vault-key"


def test_judge_falls_back_to_the_env_key_when_the_vault_has_none(monkeypatch):
    monkeypatch.setenv("HARNESS_TASK_API_KEY", "env-only-key")
    monkeypatch.setattr(
        "harness.model_credentials.resolve_credentials",
        lambda *a, **k: CredentialResolution(status="absent", detail="no key"),
    )

    settings = goal_runtime._settings_for(_Goal(), judge=True)

    assert settings.api_key == "env-only-key"


def test_judge_keeps_the_vault_base_url_and_reports_a_delivery_failure(monkeypatch):
    monkeypatch.delenv("HARNESS_TASK_API_KEY", raising=False)
    monkeypatch.delenv("HARNESS_JOB_API_KEY", raising=False)
    monkeypatch.setattr(
        "harness.model_credentials.resolve_credentials",
        lambda *a, **k: CredentialResolution(
            base_url="https://vault.example/v1", status="undelivered",
        ),
    )

    settings = goal_runtime._settings_for(_Goal(), judge=True)

    assert settings.api_key in (None, "")
    assert settings.key_status == "undelivered"
    assert settings.base_url == "https://vault.example/v1"
