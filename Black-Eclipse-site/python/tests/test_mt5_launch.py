"""Eclipse attaches to MetaTrader 5; it never starts it on its own.

`mt5.initialize(path=...)` launches terminal64.exe whenever it is closed. Because
dashboard widgets and the journal auto-sync read the broker in the background, an
unguarded call popped the terminal open every time it was closed. The guard must
refuse BEFORE initialize unless the connection opted in.
"""

from __future__ import annotations

import pytest

import harness.trade.adapters.mt5 as mt5_module
from harness.persistence import AgentMemoryStore
from harness.trade.adapters.mt5 import AdapterUnavailable, MT5Adapter
from harness.trade.model import BrokerConfigError, TradeRefused, validate_config
from harness.trade.service import BrokerService

from mt5_sim import SimTerminal


@pytest.fixture()
def sim(monkeypatch):
    terminal = SimTerminal()
    monkeypatch.setattr(mt5_module, "_MODULE", terminal)
    monkeypatch.setattr(mt5_module, "_IMPORT_ERROR", None)
    monkeypatch.setattr(
        mt5_module, "_terminal_path", lambda config: "C:/MT5/terminal64.exe"
    )
    return terminal


def _adapter(**config):
    return MT5Adapter({"terminalPath": "C:/MT5/terminal64.exe", **config})


def test_a_closed_terminal_is_refused_without_launching(sim, monkeypatch):
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: False)
    with pytest.raises(AdapterUnavailable) as excinfo:
        _adapter().account()
    assert excinfo.value.code == "TERMINAL_NOT_RUNNING"
    assert sim.initialize_calls == 0


def test_probe_reports_a_closed_terminal_without_launching(sim, monkeypatch):
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: False)
    payload = _adapter().probe()
    assert payload["code"] == "TERMINAL_NOT_RUNNING"
    assert payload["connected"] is False
    assert payload["account"] is None
    assert sim.initialize_calls == 0


def test_a_running_terminal_is_attached(sim, monkeypatch):
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: True)
    account = _adapter().account()
    assert account["login"] == 114826727
    assert sim.initialize_calls == 1


def test_auto_launch_is_opt_in(sim, monkeypatch):
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: False)
    account = _adapter(autoLaunchTerminal=True).account()
    assert account["login"] == 114826727
    assert sim.initialize_calls == 1


def test_explicit_login_credentials_are_passed_to_initialize(sim, monkeypatch):
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: True)
    monkeypatch.setenv("MT5_TEST_PASSWORD", "s3cret-pw")
    account = _adapter(
        login="114826727", server="Demo-Server", credentialRef="MT5_TEST_PASSWORD"
    ).account()
    assert account["login"] == 114826727
    kwargs = sim.initialize_kwargs[-1]
    assert kwargs["path"] == "C:/MT5/terminal64.exe"
    assert kwargs["login"] == 114826727
    assert kwargs["password"] == "s3cret-pw"
    assert kwargs["server"] == "Demo-Server"


def test_vault_credential_and_json_secret_are_resolved(sim, monkeypatch):
    import harness.trade.adapters.credentials as credentials_module

    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: True)
    monkeypatch.setattr(
        credentials_module, "_resolve_vault_secret", lambda name: "vault-pw"
    )
    _adapter(login="12345", credentialRef="secret://vault/mt5_brk_1").account()
    assert sim.initialize_kwargs[-1]["password"] == "vault-pw"

    monkeypatch.setenv(
        "MT5_JSON_CRED",
        '{"login": "555", "password": "json-pw", "server": "JSON-Server"}',
    )
    _adapter(credentialRef="MT5_JSON_CRED").account()
    kwargs = sim.initialize_kwargs[-1]
    assert kwargs["login"] == 555
    assert kwargs["password"] == "json-pw"
    assert kwargs["server"] == "JSON-Server"


def test_bridge_secret_resolves_from_the_vault(monkeypatch):
    import harness.trade.adapters.credentials as credentials_module
    import harness.trade.adapters.mt4_bridge as bridge_module

    monkeypatch.setattr(
        credentials_module, "_resolve_vault_secret", lambda name: "vault-bridge-token"
    )
    # _resolve_secret now delegates to the shared resolver (vault + env refs).
    assert bridge_module._resolve_secret(
        {"bridgeSecretRef": "secret://vault/broker_brk_1"}
    ) == "vault-bridge-token"


def test_vault_ref_http_resolution_shape(monkeypatch):
    import json
    import urllib.request

    import harness.trade.adapters.credentials as credentials_module

    captured = {}

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return json.dumps({"status": "OK", "value": "vault-pw"}).encode()

    def fake_urlopen(request, timeout=None):
        captured["url"] = request.full_url
        captured["capability"] = json.loads(request.data.decode())["capability"]
        captured["name"] = json.loads(request.data.decode())["params"]["name"]
        captured["auth"] = request.get_header("Authorization")
        return FakeResponse()

    monkeypatch.setenv("HARNESS_CALLBACK_URL", "http://127.0.0.1:3999")
    monkeypatch.setenv("CRON_SECRET", "op-token")
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    assert credentials_module.resolve_secret_value(
        "secret://vault/broker_brk_1"
    ) == "vault-pw"
    assert captured["url"] == "http://127.0.0.1:3999/api/harness/data"
    assert captured["capability"] == "broker_secret_resolve"
    assert captured["name"] == "broker_brk_1"
    assert captured["auth"] == "Bearer op-token"


def test_terminal_path_is_optional_and_auto_discovered(tmp_path, monkeypatch):
    import harness.trade.adapters.mt5_launch as launch_module

    broker_dir = tmp_path / "MyBroker MT5"
    broker_dir.mkdir()
    exe = broker_dir / "terminal64.exe"
    exe.write_text("stub", encoding="utf-8")
    monkeypatch.setattr(launch_module, "_TERMINAL_CANDIDATES", ())
    monkeypatch.setattr(launch_module.shutil, "which", lambda name: None)
    monkeypatch.setenv("MT5_TERMINAL_PATH", "")
    monkeypatch.setenv("BE_MT5_PATH", "")
    monkeypatch.setenv("ProgramFiles", str(tmp_path))
    monkeypatch.setenv("ProgramFiles(x86)", str(tmp_path / "missing"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "missing"))
    # Blank path and a stale configured path both fall back to discovery.
    assert launch_module.discover_terminal_path({}) == str(exe)
    assert launch_module.discover_terminal_path({"terminalPath": "C:/nope/terminal64.exe"}) == str(exe)


def test_login_without_server_reports_clear_server_hint(sim, monkeypatch):
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: True)
    monkeypatch.setenv("MT5_TEST_PASSWORD", "pw")
    sim.disconnect = True  # initialize fails
    with pytest.raises(AdapterUnavailable) as excinfo:
        _adapter(login="114826727", credentialRef="MT5_TEST_PASSWORD").account()
    assert excinfo.value.code == "MT5_SERVER_REQUIRED"
    assert "server name" in excinfo.value.reason


def test_login_without_password_is_a_named_refusal(sim, monkeypatch):
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: True)
    with pytest.raises(AdapterUnavailable) as excinfo:
        _adapter(login="114826727").account()
    assert excinfo.value.code == "MT5_PASSWORD_REQUIRED"
    assert sim.initialize_calls == 0


def test_launch_policy_is_a_persistable_boolean():
    config = validate_config({"autoLaunchTerminal": "false", "portable": "0"})
    assert config["autoLaunchTerminal"] is False
    assert config["portable"] is False
    assert validate_config({"autoLaunchTerminal": True})["autoLaunchTerminal"] is True
    with pytest.raises(BrokerConfigError):
        validate_config({"autoLaunchTerminal": "sometimes"})


def _fast_launch(monkeypatch):
    monkeypatch.setattr(mt5_module, "_AUTO_LAUNCH_BUDGET_S", 1.0)
    monkeypatch.setattr(mt5_module, "_AUTO_LAUNCH_READY_S", 0.05)
    monkeypatch.setattr(mt5_module, "_LAUNCH_POLL_S", 0.001)


def test_cold_start_retries_initialize_until_the_terminal_answers(sim, monkeypatch):
    _fast_launch(monkeypatch)
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: False)
    sim.initialize_failures = 2
    account = _adapter(autoLaunchTerminal=True).account()
    assert account["login"] == 114826727
    assert sim.initialize_calls == 3


def test_probe_also_uses_the_launch_retry_path(sim, monkeypatch):
    _fast_launch(monkeypatch)
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: False)
    sim.initialize_failures = 2
    payload = _adapter(autoLaunchTerminal=True).probe()
    assert payload["connected"] is True
    assert payload["account"]["login"] == 114826727
    assert sim.initialize_calls == 3


def test_launched_but_not_logged_in_is_a_clear_error(sim, monkeypatch):
    _fast_launch(monkeypatch)
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: False)
    sim.logged_in = False
    with pytest.raises(AdapterUnavailable) as excinfo:
        _adapter(autoLaunchTerminal=True).account()
    assert excinfo.value.code == "NOT_LOGGED_IN"
    assert "no account was logged in" in excinfo.value.reason


def test_launched_but_algo_trading_disabled_refuses_execution(sim, monkeypatch):
    _fast_launch(monkeypatch)
    monkeypatch.setattr(mt5_module, "terminal_running", lambda path=None: False)
    sim.trade_allowed = False
    adapter = _adapter(autoLaunchTerminal=True)
    # Reads still work; execution and preview refuse with the clear code.
    assert adapter.account()["login"] == 114826727
    from harness.trade.model import OrderIntent

    intent = OrderIntent(
        connection_id="brk_1", symbol="EURUSD", side="buy", order_type="market",
        volume=0.01, magic=777001,
    )
    with pytest.raises(AdapterUnavailable) as excinfo:
        adapter.order_preview(intent)
    assert excinfo.value.code == "ALGO_TRADING_DISABLED"
    assert "Algo Trading is disabled" in excinfo.value.reason


def test_new_mt5_connection_defaults_auto_launch_on(tmp_path):
    service = BrokerService(AgentMemoryStore(str(tmp_path / "broker.db")))
    created = service.create_connection(kind="mt5", label="MT5 demo", mode="demo")
    assert created["config"]["autoLaunchTerminal"] is True
    explicit_off = service.create_connection(
        kind="mt5", label="MT5 attach-only", mode="demo",
        config={"autoLaunchTerminal": False},
    )
    assert explicit_off["config"]["autoLaunchTerminal"] is False


def test_preview_retries_once_only_on_transient_launch_errors(tmp_path):
    service = BrokerService(AgentMemoryStore(str(tmp_path / "broker.db")))

    class FlakyAdapter:
        calls = 0

        def order_preview(self, intent):
            type(self).calls += 1
            raise AdapterUnavailable("IPC_FAILED", "cold start")

    flaky = FlakyAdapter()
    with pytest.raises(TradeRefused) as excinfo:
        service._adapter_preview(flaky, object())
    assert excinfo.value.code == "IPC_FAILED"
    assert FlakyAdapter.calls == 2

    class NotLoggedIn:
        calls = 0

        def order_preview(self, intent):
            type(self).calls += 1
            raise AdapterUnavailable("NOT_LOGGED_IN", "log in")

    with pytest.raises(TradeRefused) as excinfo:
        service._adapter_preview(NotLoggedIn(), object())
    assert excinfo.value.code == "NOT_LOGGED_IN"
    assert NotLoggedIn.calls == 1
