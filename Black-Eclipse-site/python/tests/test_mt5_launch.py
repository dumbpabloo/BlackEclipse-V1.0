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
