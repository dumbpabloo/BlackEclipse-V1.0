"""W18: the opt-in headless host profile."""

from __future__ import annotations

import json

import pytest

from harness.host.headless import (
    DEFAULT_PORT,
    HeadlessConfig,
    HeadlessHostError,
    config_from_env,
    enabled,
    main,
    validate,
)


def _config(**overrides):
    base = dict(bind="127.0.0.1", port=DEFAULT_PORT, allow_remote=False,
                auth_configured=False, auth_off=False)
    base.update(overrides)
    return HeadlessConfig(**base)


def test_the_host_is_opt_in_and_local_first():
    assert enabled({}) is False
    assert enabled({"HARNESS_HEADLESS": "0"}) is False
    assert enabled({"HARNESS_HEADLESS": "1"}) is True

    with pytest.raises(HeadlessHostError) as caught:
        validate(_config(), require_enabled=True)
    assert caught.value.code == "HEADLESS_NOT_ENABLED"
    # The plan is printable without enabling anything.
    plan = validate(_config(), require_enabled=False)
    assert plan["mode"] == "headless"
    assert plan["loopbackOnly"] is True and plan["localFirst"] is True
    assert plan["runtime"] == "harness.main:app"
    assert plan["channels"] == "gateway" and plan["automation"] == "on"


def test_a_remote_bind_needs_an_explicit_opt_in_authentication_and_a_secret():
    with pytest.raises(HeadlessHostError) as caught:
        validate(_config(bind="0.0.0.0"), require_enabled=False)
    assert caught.value.code == "HEADLESS_REMOTE_NOT_ALLOWED"

    with pytest.raises(HeadlessHostError) as caught:
        validate(_config(bind="0.0.0.0", allow_remote=True), require_enabled=False)
    assert caught.value.code == "HEADLESS_AUTH_REQUIRED"
    assert "HARNESS_AUTH_SECRET" in caught.value.message

    with pytest.raises(HeadlessHostError) as caught:
        validate(_config(bind="0.0.0.0", allow_remote=True, auth_configured=True, auth_off=True),
                 require_enabled=False)
    assert caught.value.code == "HEADLESS_AUTH_REQUIRED"
    assert "HARNESS_AUTH=off" in caught.value.message

    plan = validate(_config(bind="0.0.0.0", allow_remote=True, auth_configured=True),
                    require_enabled=False)
    assert plan["loopbackOnly"] is False
    assert plan["allowRemote"] is True and plan["authConfigured"] is True


def test_the_config_reads_the_environment_and_rejects_a_bad_port():
    config = config_from_env({
        "HARNESS_HEADLESS": "1",
        "HARNESS_HEADLESS_BIND": "0.0.0.0",
        "HARNESS_HEADLESS_PORT": "9001",
        "HARNESS_HEADLESS_ALLOW_REMOTE": "1",
        "HARNESS_AUTH_SECRET": "s3cret",
    })
    assert config.bind == "0.0.0.0" and config.port == 9001
    assert config.allow_remote is True and config.auth_configured is True
    assert config.loopback is False

    with pytest.raises(HeadlessHostError) as caught:
        config_from_env({"HARNESS_HEADLESS_PORT": "not-a-number"})
    assert caught.value.code == "HEADLESS_PORT_INVALID"

    with pytest.raises(HeadlessHostError) as caught:
        validate(_config(port=70000), require_enabled=False)
    assert caught.value.code == "HEADLESS_PORT_INVALID"


def test_print_config_prints_json_and_never_starts_the_runtime(capsys, monkeypatch):
    monkeypatch.delenv("HARNESS_HEADLESS", raising=False)
    assert main(["--print-config"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["mode"] == "headless" and out["bind"] == "127.0.0.1"
    assert out["port"] == DEFAULT_PORT


def test_starting_without_the_opt_in_is_a_named_refusal(capsys, monkeypatch):
    monkeypatch.delenv("HARNESS_HEADLESS", raising=False)
    assert main([]) == 2
    assert "HEADLESS_NOT_ENABLED" in capsys.readouterr().err
