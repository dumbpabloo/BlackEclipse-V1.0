"""Detailed bot-mode QA: lifecycle activation, one-time schedules, sessions."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from harness.automation import trading_policy
from harness.automation.service import AutomationError, AutomationService
from harness.automation.store import AutomationStore
from harness.persistence import AgentMemoryStore


class _FakeEngine:
    def __init__(self):
        self._active = {}

    def refresh_schedule(self, automation_id):
        return None


def _service(tmp_path):
    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    store = AutomationStore(memory)
    svc = AutomationService(SimpleNamespace(), store, _FakeEngine())
    return svc, store, memory


def _trading_draft(**patch):
    payload = {
        "name": "QA draft trader",
        "state": "draft",
        "trigger": {"type": "manual"},
        "action": {
            "type": "run_strategy", "objective": "trade EURUSD",
            "config": {
                "strategyId": "s1", "strategyVersion": "1.0.0",
                "mode": "demo", "connectionId": "brk_demo",
                "symbols": ["EURUSD"], "timeframe": "M1",
                "volume": 0.01, "stopLossPoints": 30, "takeProfitPoints": 45,
                "maxOrdersPerDay": 2, "dryRun": False,
            },
        },
        "execution": {"misfire": "skip"},
        "executionAuthority": {"tier": "l1", "maxMarginPerOrder": 100},
    }
    payload.update(patch)
    return payload


def test_a_draft_trading_bot_cannot_be_enabled_before_prepare(tmp_path):
    svc, _store, memory = _service(tmp_path)
    try:
        bot = svc.create(_trading_draft())
        assert bot.state == "draft"
        with pytest.raises(AutomationError) as excinfo:
            svc.enable(bot.id)
        codes = {issue.code for issue in excinfo.value.issues}
        assert "TRADING_NOT_PREPARED" in codes
        assert "CONSENT_REQUIRED" in codes
        assert svc.get(bot.id).state == "draft"
    finally:
        memory.close()


def test_one_time_in_the_past_cannot_create_an_active_bot_or_be_enabled(tmp_path):
    svc, _store, memory = _service(tmp_path)
    try:
        with pytest.raises(AutomationError) as active_exc:
            svc.create({
                "name": "Past active", "state": "active",
                "trigger": {"type": "one_time", "runAt": "2020-01-01T00:00:00Z"},
                "action": {"type": "run_agent", "objective": "x"},
            })
        assert "ONE_TIME_IN_PAST" in {i.code for i in active_exc.value.issues}

        draft = svc.create({
            "name": "Past draft", "state": "draft",
            "trigger": {"type": "one_time", "runAt": "2020-01-01T00:00:00Z"},
            "action": {"type": "run_agent", "objective": "x"},
        })
        with pytest.raises(AutomationError) as enable_exc:
            svc.enable(draft.id)
        assert "ONE_TIME_IN_PAST" in {i.code for i in enable_exc.value.issues}
        assert svc.get(draft.id).state == "draft"
    finally:
        memory.close()


def test_malformed_session_weekdays_fail_closed():
    now = datetime(2026, 11, 17, 10, 0, tzinfo=timezone.utc)
    for weekdays in (["Monday"], [1, "bad"], [7], [-1], "kaboom"):
        state = trading_policy.session_state(
            now,
            {"timezone": "UTC", "weekdays": weekdays, "start": "08:00", "end": "20:00"},
        )
        assert state["open"] is False, weekdays
        assert "weekday" in (state["reason"] or "").lower(), weekdays
    # Explicit empty list still means every weekday, as the form uses.
    assert trading_policy.session_state(
        now,
        {"timezone": "UTC", "weekdays": [], "start": "08:00", "end": "20:00"},
    )["open"] is True


def test_trading_validation_refuses_malformed_session_window(tmp_path):
    svc, _store, memory = _service(tmp_path)
    try:
        bad_windows = [
            ({"timezone": "UTC", "weekdays": ["Monday"], "start": "08:00", "end": "20:00"},
             "INVALID_SESSION_WEEKDAYS"),
            ({"timezone": "UTC", "weekdays": [1, 7], "start": "08:00", "end": "20:00"},
             "INVALID_SESSION_WEEKDAYS"),
            ({"timezone": "UTC", "weekdays": [1, 2], "start": "24:00", "end": "20:00"},
             "INVALID_SESSION_TIME"),
            ({"timezone": "UTC", "weekdays": [1, 2], "start": "08:00", "end": "8pm"},
             "INVALID_SESSION_TIME"),
            ({"timezone": "Mars/Olympus", "weekdays": [1], "start": "08:00", "end": "20:00"},
             "INVALID_TIMEZONE"),
        ]
        for index, (session, code) in enumerate(bad_windows):
            payload = _trading_draft(name=f"Bad session {index}")
            payload["action"] = {
                **payload["action"],
                "config": {**payload["action"]["config"], "session": session},
            }
            with pytest.raises(AutomationError) as excinfo:
                svc.create(payload)
            assert code in {issue.code for issue in excinfo.value.issues}, (session, excinfo.value.issues)
    finally:
        memory.close()


def test_pause_patch_disable_and_delete_actually_revoke_mandates_and_stop_trials(
    tmp_path, monkeypatch,
):
    memory = AgentMemoryStore(str(tmp_path / "agent-memory-lifecycle.db"))
    store = AutomationStore(memory)
    revoked: list[tuple[str, str]] = []
    stopped: list[str] = []

    class _Brokers:
        def revoke_mandates_for_bot(self, bot_id, keep_mandate_id=""):
            revoked.append((bot_id, keep_mandate_id))
            return [{"id": "mnd_1"}]

    class _Live:
        def __init__(self, _store):
            pass

        def stop_by_bot(self, bot_id, keep_trial_id=""):
            stopped.append(bot_id)
            return [{"id": "live_1"}]

    import harness.quant.live as live_module

    monkeypatch.setattr(live_module, "LiveStrategyService", _Live)
    svc = AutomationService(SimpleNamespace(brokers=_Brokers(), quant_store=store),
                            store, _FakeEngine())
    try:
        def make(name):
            return svc.create({
                "name": name, "state": "active",
                "trigger": {"type": "manual"},
                "action": {"type": "run_agent", "objective": "trade",
                           "config": {"mode": "demo", "consent": {"kind": "standing"}}},
                "execution": {"misfire": "skip"},
            })

        one = make("Pause trader")
        svc.pause(one.id)
        assert one.id in [x[0] for x in revoked]
        assert one.id in stopped

        two = make("Patch disable trader")
        svc.update(two.id, {"state": "disabled"})
        assert two.id in [x[0] for x in revoked]
        assert stopped.count(two.id) == 1

        three = make("Delete trader")
        assert svc.delete(three.id) is True
        assert three.id in [x[0] for x in revoked]
        assert stopped.count(three.id) == 1
    finally:
        memory.close()


def test_session_boundaries_timezone_and_overnight():
    # Asia/Karachi is UTC+5 year-round; 2026-11-17 is a Tuesday.
    kt = timezone(timedelta(hours=5))
    session = {
        "timezone": "Asia/Karachi", "weekdays": [2],
        "start": "22:00", "end": "04:00",
    }
    assert trading_policy.session_state(
        datetime(2026, 11, 17, 3, 0, tzinfo=kt), session)["open"] is True
    assert trading_policy.session_state(
        datetime(2026, 11, 17, 4, 1, tzinfo=kt), session)["open"] is False
    assert trading_policy.session_state(
        datetime(2026, 11, 17, 12, 0, tzinfo=kt), session)["open"] is False
    assert trading_policy.session_state(
        datetime(2026, 11, 17, 23, 0, tzinfo=kt), session)["open"] is True
    # Monday local: weekday outside the window.
    assert trading_policy.session_state(
        datetime(2026, 11, 16, 23, 0, tzinfo=kt), session)["open"] is False
    # The same instant expressed in UTC resolves identically.
    same_instant = datetime(2026, 11, 16, 22, 0, tzinfo=timezone.utc)
    assert trading_policy.session_state(same_instant, session)["open"] is True


def test_live_mandate_gate_with_real_definition_proof_and_ramp(monkeypatch):
    from types import SimpleNamespace

    from harness.automation.model import AutomationDefinition
    from harness.trade.authority import check_mandate_creation
    from harness.trade.model import TradeRefused

    ticket = 111
    fills = [
        {
            "dealTicket": ticket * 10 + i, "orderTicket": ticket, "positionTicket": ticket,
            "symbol": "EURUSD", "side": "sell", "entry": "out", "volume": 0.1,
            "price": 1.1, "commission": 0.0, "swap": 0.0, "profit": 0.3,
            "dealtAt": 1_700_000_000 + i * 50_000, "magic": 7,
        }
        for i in range(35)
    ]

    class _Connections:
        def list_fills(self, connection_id, limit=1000):
            return fills

    service = SimpleNamespace(
        ledger_orders=lambda *_a, **_k: [
            {"automationId": "auto_proof", "connectionId": "brk_demo", "ticket": ticket}
        ],
        _connection=lambda _cid: SimpleNamespace(mode="demo"),
        connections=_Connections(),
    )

    def _definition(with_oos=True):
        config = {"maxOrdersPerDay": 8, "symbols": ["EURUSD"]}
        if with_oos:
            config["proof"] = {"outOfSample": {
                "trades": 60, "expectancy": 0.25, "costsIncluded": True,
                "maxDrawdownPct": 8.0,
            }}
        return AutomationDefinition(
            id="auto_proof", name="Proof bot", state="active",
            trigger={"type": "manual"},
            action={"type": "run_strategy", "objective": "trade", "config": config},
            execution_authority={
                "tier": "l2", "max_margin_per_order": 400, "max_open_positions": 1,
            },
            created_at="2026-12-01T00:00:00+00:00", updated_at="2026-12-01T00:00:00+00:00",
        )

    definition = _definition(True)
    monkeypatch.setattr("harness.trade.authority.bot_definition", lambda _id: definition)
    # probe stage allows 25% of 400 margin and 25% of 8 orders (2).
    check_mandate_creation(
        service, bot_id="auto_proof", bot_version=definition.version,
        max_margin=100, max_orders=2, mode="live",
    )
    with pytest.raises(TradeRefused) as ramp_exc:
        check_mandate_creation(
            service, bot_id="auto_proof", bot_version=definition.version,
            max_margin=150, max_orders=2, mode="live",
        )
    assert ramp_exc.value.code == "RAMP_CAP_EXCEEDED"

    no_proof = _definition(False)
    monkeypatch.setattr("harness.trade.authority.bot_definition", lambda _id: no_proof)
    with pytest.raises(TradeRefused) as proof_exc:
        check_mandate_creation(
            service, bot_id="auto_proof", bot_version=no_proof.version,
            max_margin=100, max_orders=2, mode="live",
        )
    assert proof_exc.value.code == "PROOF_INSUFFICIENT"


def test_failed_reprepare_on_real_service_keeps_working_bot_state(tmp_path, monkeypatch):
    from fastapi import HTTPException
    from harness.routers import bot_trading
    from harness.routers.bot_trading import PrepareBody

    memory = AgentMemoryStore(str(tmp_path / "agent-memory-reprepare.db"))
    store = AutomationStore(memory)
    revocations = []

    class _Brokers:
        def revoke_mandates_for_bot(self, bot_id, keep_mandate_id=""):
            revocations.append((bot_id, keep_mandate_id))
            return []

    svc = AutomationService(SimpleNamespace(brokers=_Brokers(), quant_store=None),
                            store, _FakeEngine())
    try:
        bot = svc.create({
            "name": "Working demo bot", "state": "active",
            "trigger": {"type": "manual"},
            "action": {
                "type": "run_strategy", "objective": "trade",
                "config": {
                    "strategyId": "s1", "strategyVersion": "1.0.0", "mode": "demo",
                    "connectionId": "brk_demo", "symbols": ["EURUSD"],
                    "timeframe": "M1", "volume": 0.01, "stopLossPoints": 30,
                    "takeProfitPoints": 45, "maxOrdersPerDay": 2,
                    "maxSymbols": 4, "dryRun": False, "trialId": "live_working",
                    "consent": {
                        "version": 1, "kind": "standing", "modes": ["demo"],
                        "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
                        "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 2,
                                   "maxMarginPerOrder": 100, "maxOpenPositions": 2},
                        "phrase": "old",
                    },
                },
            },
            "execution": {"misfire": "skip"},
            "executionAuthority": {"tier": "l1", "maxMarginPerOrder": 100},
        })
        before_version = bot.version
        stops = []

        class _Live:
            def preflight_prepare(self, **_kwargs):
                raise ValueError("CONFIRMATION_REQUIRED: wrong phrase")

            def stop_by_bot(self, bot_id, keep_trial_id=""):
                stops.append(bot_id)
                return []

        monkeypatch.setattr(bot_trading, "_svc", lambda: svc)
        monkeypatch.setattr(bot_trading, "_live", lambda: _Live())
        monkeypatch.setattr(bot_trading, "service", SimpleNamespace(brokers=_Brokers()),
                            raising=False)
        with pytest.raises(HTTPException) as excinfo:
            bot_trading.prepare_trading(
                bot.id,
                PrepareBody(
                    strategyId="s1", strategyVersion="1.0.0", mode="demo",
                    connectionId="brk_demo", symbols=["EURUSD"], maxOrders=2,
                    maxMargin=100, confirmation="wrong",
                ),
                _=True,
            )
        assert excinfo.value.status_code == 400
        after = svc.get(bot.id)
        assert after.version == before_version
        assert after.state == "active"
        assert after.action.config["trialId"] == "live_working"
        assert after.action.config["consent"]["phrase"] == "old"
        assert stops == [] and revocations == []
    finally:
        memory.close()


def test_daily_session_break_is_not_critical_for_metals_but_crypto_gap_stays_critical():
    from harness.quant.data_quality import inspect_bars

    def bars(start):
        out = []
        for i in list(range(0, 24)) + list(range(36, 60)):
            when = start + timedelta(minutes=5 * i)
            out.append({
                "timestamp": when.isoformat(), "open": 4000.0, "high": 4001.0,
                "low": 3999.0, "close": 4000.5, "volume": 1,
            })
        return out

    rows = bars(datetime(2026, 12, 14, 21, 0, tzinfo=timezone.utc))
    commodity = inspect_bars(rows, interval="5m", symbol="XAUUSD", asset_class="commodity")
    assert commodity["gate"]["allowed"], commodity["critical"]
    assert any(g["classification"] == "session_break" for g in commodity["gaps"])

    crypto = inspect_bars(rows, interval="5m", symbol="XAUUSD", asset_class="crypto")
    assert not crypto["gate"]["allowed"], "crypto trades 24/7; the same gap is missing data"

    midday = bars(datetime(2026, 12, 15, 9, 0, tzinfo=timezone.utc))
    active = inspect_bars(midday, interval="5m", symbol="XAUUSD", asset_class="commodity")
    assert not active["gate"]["allowed"], "a gap during active trading hours stays critical"


def test_single_bar_series_cannot_pass_the_quality_gate():
    from harness.quant.data_quality import inspect_bars

    report = inspect_bars([{
        "timestamp": "2026-12-15T00:00:00+00:00", "open": 1.07, "high": 1.071,
        "low": 1.069, "close": 1.07, "volume": 1,
    }], interval="1m", symbol="EURUSD", asset_class="fx")
    assert report["gate"]["allowed"] is False
    assert any("at least 2" in reason for reason in report["critical"])
