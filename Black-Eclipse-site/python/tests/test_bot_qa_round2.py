"""Hardcore bot-mode QA round 2: scheduling, lifecycle, trading authority.

Regression coverage for bugs found by driving the real service/router seams:
interval grids surviving restarts/edits, approval-waiting delivery, lifecycle
side effects through PATCH, trading audit, failed re-prepare not killing the
existing trial, re-preparing an agent bot replacing old mandates, and auto-mode
consent covering the requested margin cap.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from harness.automation.service import AutomationError, AutomationService
from harness.automation.store import AutomationStore
from harness.persistence import AgentMemoryStore
from harness.routers import bot_trading
from harness.routers.bot_trading import PrepareBody, prepare_trading


class _FakeEngine:
    def refresh_schedule(self, automation_id):
        return None


def _real_service(tmp_path):
    store = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    auto_store = AutomationStore(store)
    svc = AutomationService(SimpleNamespace(), auto_store, _FakeEngine())
    return svc, auto_store, store


def _manual_bot(svc, **patch):
    payload = {
        "name": "QA bot",
        "state": "active",
        "trigger": {"type": "manual"},
        "action": {"type": "run_agent", "objective": "do work"},
    }
    payload.update(patch)
    return svc.create(payload)


def test_patch_pause_runs_the_trading_stop_side_effect(tmp_path):
    svc, _store, store = _real_service(tmp_path)
    try:
        bot = _manual_bot(svc)
        calls = []
        svc._stop_trading = lambda bot_id, reason: calls.append((bot_id, reason))  # type: ignore[method-assign]
        updated = svc.update(bot.id, {"state": "paused", "name": "Renamed while pausing"})
        assert updated.state == "paused"
        assert calls == [(bot.id, "bot paused")]
    finally:
        store.close()


def test_patch_cannot_bypass_lifecycle_transitions(tmp_path):
    svc, auto_store, store = _real_service(tmp_path)
    try:
        bot = _manual_bot(svc)
        archived = bot.model_copy(update={"state": "archived"})
        auto_store.save_automation(archived, snapshot=False)
        with pytest.raises(AutomationError) as excinfo:
            svc.update(bot.id, {"state": "active"})
        assert excinfo.value.code == "INVALID_LIFECYCLE_TRANSITION"
    finally:
        store.close()


def test_attach_trading_is_written_to_the_audit_trail(tmp_path):
    svc, _store, store = _real_service(tmp_path)
    try:
        bot = svc.create({
            "name": "Agent trader",
            "state": "draft",
            "trigger": {"type": "manual"},
            "action": {"type": "run_agent", "objective": "trade", "config": {"mode": "demo"}},
            "execution": {"misfire": "skip"},
        })
        svc.attach_trading(bot.id, trial_id="live_1", consent={
            "kind": "standing", "modes": ["demo"], "expiresAt": "2099-01-01T00:00:00Z",
            "revokedAt": None, "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 2,
            "maxMarginPerOrder": 100, "maxOpenPositions": 1},
        })
        events = svc.audit(bot.id)
        assert any(e["action"] == "trading" for e in events), events
        trading_event = next(e for e in events if e["action"] == "trading")
        assert str(trading_event["detail"].get("trialId") or "") == "live_1"
    finally:
        store.close()


class _PublicDef:
    def __init__(self, bot_id="aut_trade"):
        self.id = bot_id
        self.version = 3
        self.state = "active"
        self.action = SimpleNamespace(
            type="run_strategy",
            config={"mode": "demo", "trialId": "live_old", "consent": {"kind": "standing"}},
        )
        self.execution_authority = SimpleNamespace(
            tier="l1", appetite="normal", sizing_mode="risk_based", require_stop=True,
            max_open_positions=1, max_margin_per_order=100.0, cooldown_s=900,
            max_daily_loss_pct=3.0, auto_mode=True, auto_renew=True,
            learning_enabled=True, improve_after_failures=3,
        )

    def public(self):
        return {"id": self.id, "version": self.version}


class _Svc:
    def __init__(self, definition):
        self.definition = definition
        self.attached = []

    def get(self, automation_id):
        return self.definition if automation_id == self.definition.id else None

    def update(self, automation_id, patch, **_kwargs):
        self.definition.execution_authority.tier = str(
            (patch.get("execution_authority") or {}).get("tier")
            or self.definition.execution_authority.tier
        )
        self.definition.version += 1
        return self.definition

    def attach_trading(self, automation_id, *, trial_id, consent, config_patch=None):
        self.attached.append({"trialId": trial_id, "consent": consent, "configPatch": config_patch})
        return self.definition


def _prepare_body(**patch):
    base = dict(
        strategyId="s1", strategyVersion="1.0.0", mode="demo", connectionId="brk_demo",
        symbols=["EURUSD"], maxOrders=2, maxMargin=100.0, confirmation="MANDATE DEMO MT5 demo",
    )
    base.update(patch)
    return PrepareBody(**base)


def test_failed_reprepare_does_not_stop_the_existing_trial(monkeypatch):
    definition = _PublicDef()
    svc = _Svc(definition)
    stops = []

    class _Live:
        def stop_by_bot(self, bot_id, keep_trial_id=""):
            stops.append((bot_id, keep_trial_id))
            return []

        def prepare(self, **_kwargs):
            raise RuntimeError("CONFIRMATION_REQUIRED: wrong phrase")

    monkeypatch.setattr(bot_trading, "_svc", lambda: svc)
    monkeypatch.setattr(bot_trading, "_live", lambda: _Live())

    with pytest.raises(HTTPException):
        prepare_trading(definition.id, _prepare_body(confirmation="wrong phrase"), _=True)

    assert stops == [], "a failed re-prepare must leave the working trial/mandate alive"
    assert svc.attached == []


def test_successful_reprepare_stops_old_trials_but_keeps_the_new_one(monkeypatch):
    definition = _PublicDef()
    svc = _Svc(definition)
    stops = []

    class _Live:
        def stop_by_bot(self, bot_id, keep_trial_id=""):
            stops.append((bot_id, keep_trial_id))
            return []

        def prepare(self, **_kwargs):
            return {"id": "live_new", "mode": "demo"}

    monkeypatch.setattr(bot_trading, "_svc", lambda: svc)
    monkeypatch.setattr(bot_trading, "_live", lambda: _Live())

    result = prepare_trading(definition.id, _prepare_body(), _=True)

    assert result["success"] is True
    assert stops == [(definition.id, "live_new")]
    assert svc.attached and svc.attached[0]["trialId"] == "live_new"


class _AgentBrokers:
    def __init__(self):
        self.connection = {"id": "brk_demo", "mode": "demo", "label": "MT5 demo"}
        self.mandates = [{"id": "mnd_old", "botId": "aut_agent", "mode": "demo",
                          "symbols": ["EURUSD"], "remainingOrders": 2, "revokedAt": None}]
        self.revocations = []

    def get_connection(self, connection_id):
        return self.connection

    def create_mandate(self, connection_id, payload):
        mandate = {"id": f"mnd_{len(self.mandates) + 1}", "connectionId": connection_id, **payload}
        self.mandates.append(mandate)
        return mandate

    def revoke_mandates_for_bot(self, bot_id, keep_mandate_id=""):
        revoked = []
        for mandate in self.mandates:
            if mandate.get("botId") != bot_id or mandate["id"] == keep_mandate_id:
                continue
            if not mandate.get("revokedAt"):
                mandate["revokedAt"] = "2026-12-15T00:00:00Z"
                revoked.append(mandate)
        self.revocations.append((bot_id, keep_mandate_id, len(revoked)))
        return revoked


def _agent_definition(*, tier="l1", max_margin=0.0, config=None):
    return SimpleNamespace(
        id="aut_agent", version=4, state="active",
        action=SimpleNamespace(type="run_agent", config=config or {}, objective="trade"),
        execution_authority=SimpleNamespace(
            tier=tier, appetite="normal", sizing_mode="risk_based", require_stop=True,
            max_open_positions=2, max_margin_per_order=max_margin, cooldown_s=900,
            max_daily_loss_pct=3.0, auto_mode=True, auto_renew=True,
            learning_enabled=True, improve_after_failures=3,
        ),
        public=lambda: {"id": "aut_agent", "version": 4},
    )


def _agent_svc(definition):
    svc = _Svc(definition)
    svc.attach_trading = lambda automation_id, *, trial_id, consent, config_patch=None: (
        svc.attached.append({"trialId": trial_id, "consent": consent, "configPatch": config_patch})
        or definition
    )
    return svc


def test_reprepare_agent_bot_revokes_older_mandates(monkeypatch):
    definition = _agent_definition()
    brokers = _AgentBrokers()
    svc = _agent_svc(definition)
    monkeypatch.setattr(bot_trading, "_svc", lambda: svc)
    monkeypatch.setattr(bot_trading, "service", SimpleNamespace(brokers=brokers), raising=False)

    result = bot_trading._prepare_agent(
        definition, _prepare_body(confirmation="MANDATE DEMO MT5 demo"), stored=None, auto=False,
    )

    assert result["success"] is True
    new_id = result["mandate"]["id"]
    assert new_id != "mnd_old"
    assert brokers.mandates[0].get("revokedAt"), "the previous agent mandate must be revoked"
    assert not brokers.mandates[-1].get("revokedAt")
    assert brokers.revocations == [(definition.id, new_id, 1)]


def test_auto_consent_must_cover_the_requested_margin(monkeypatch):
    stored = {
        "kind": "standing", "version": 1, "modes": ["demo"],
        "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
        "limits": {"symbols": ["*"], "maxOrdersPerDay": 10,
                   "maxMarginPerOrder": 100.0, "maxOpenPositions": 5},
    }
    definition = _agent_definition(
        tier="l1", max_margin=0.0,
        config={"mode": "demo", "consent": stored},
    )
    brokers = _AgentBrokers()
    for mandate in brokers.mandates:
        mandate["botId"] = definition.id
    svc = _agent_svc(definition)
    monkeypatch.setattr(bot_trading, "_svc", lambda: svc)
    monkeypatch.setattr(bot_trading, "service", SimpleNamespace(brokers=brokers), raising=False)

    with pytest.raises(HTTPException) as excinfo:
        prepare_trading(
            definition.id,
            PrepareBody(
                mode="demo", connectionId="brk_demo", symbols=["EURUSD"],
                maxOrders=2, maxMargin=1000.0, confirmation="",
            ),
            _=True,
        )
    assert excinfo.value.status_code == 400
    detail = excinfo.value.detail
    assert isinstance(detail, dict) and detail.get("code") == "CONFIRMATION_REQUIRED"
    # No new mandate may be minted for a margin the standing consent does not cover.
    assert len(brokers.mandates) == 1
    assert svc.attached == []


def test_bot_update_trigger_patch_preserves_omitted_schedule_fields():
    from harness.automation.model import AutomationDefinition
    from harness.automation.tools import _build_trigger

    bot = AutomationDefinition(
        id="auto_tz", name="Karachi bot", state="active",
        trigger={"type": "cron", "cron": "0 8 * * *", "timezone": "Asia/Karachi"},
        action={"type": "run_agent", "objective": "brief"},
        created_at="2026-12-01T00:00:00+00:00", updated_at="2026-12-01T00:00:00+00:00",
    )
    changed = _build_trigger({"triggerType": "cron", "cron": "30 9 * * *"}, existing=bot.trigger)
    assert changed["type"] == "cron" and changed["cron"] == "30 9 * * *"
    assert changed["timezone"] == "Asia/Karachi"  # not silently reset to UTC
    # Omitting the cron expression keeps the existing one instead of blanking it.
    timezone_only = _build_trigger({"triggerType": "cron", "timezone": "Asia/Dubai"}, existing=bot.trigger)
    assert timezone_only["cron"] == "0 8 * * *"
    assert timezone_only["timezone"] == "Asia/Dubai"
    # Same rule for interval/event/condition fields on an update.
    interval = bot.model_copy(update={"trigger": {"type": "interval", "interval_seconds": 300, "timezone": "UTC"}})
    kept = _build_trigger({"triggerType": "interval", "intervalSeconds": 600}, existing=interval.trigger)
    assert kept["intervalSeconds"] == 600 and kept["timezone"] == "UTC"


def _runner_definition():
    from types import SimpleNamespace

    return SimpleNamespace(
        id="aut_runner", version=2,
        action=SimpleNamespace(type="run_strategy", config={"mode": "demo", "timeframe": "H1"}),
        execution_authority=SimpleNamespace(tier="l1", appetite="normal"),
    )


def test_runner_never_reports_a_rejected_or_unknown_order_as_placed():
    from harness.automation import trading_runner
    from harness.automation.dispatcher import DispatchResult

    signal = {
        "symbol": "EURUSD", "signal": "long_entry", "reason": "cross",
        "bar": "2026-12-15T10:00:00Z", "indicators": {},
    }
    chosen = {"symbol": "EURUSD", "signal": "long_entry", "bar": signal["bar"], "indicators": {}}

    rejected = trading_runner._from_result(
        _runner_definition(), "s1", "1.0.0", chosen,
        {"signal": signal, "order": {"orderId": "ord_1", "status": "rejected",
                                     "reasons": ["no money"]}, "closed": []},
        False,
    )
    assert isinstance(rejected, DispatchResult)
    assert rejected.detail["decision"]["outcome"] == "refused"
    assert rejected.detail["decision"]["code"] == "ORDER_REFUSED"
    assert rejected.state == "blocked"

    for status, code in (
        ("REFUSED", "ORDER_REFUSED"),
        ("confirmation_required", "CONFIRMATION_REQUIRED"),
        ("COOLING_OFF", "COOLING_OFF"),
    ):
        result = trading_runner._from_result(
            _runner_definition(), "s1", "1.0.0", chosen,
            {"signal": signal, "order": {"orderId": "ord_2", "status": status,
                                         "reasons": ["not allowed"]}, "closed": []},
            False,
        )
        assert result.detail["decision"]["outcome"] == "refused", status
        assert result.detail["decision"]["code"] == code, status
        assert result.state == "blocked", status

    unknown = trading_runner._from_result(
        _runner_definition(), "s1", "1.0.0", chosen,
        {"signal": signal, "order": {"orderId": "ord_3", "status": "unknown",
                                     "reasons": ["check terminal"]}, "closed": []},
        False,
    )
    assert unknown.detail["decision"]["outcome"] == "failed"
    assert unknown.detail["decision"]["code"] == "ORDER_STATUS_UNKNOWN"
    assert unknown.state == "blocked", "an uncertain send must never be auto-retried"

    preview = trading_runner._from_result(
        _runner_definition(), "s1", "1.0.0", chosen,
        {"signal": signal, "order": {"allowed": True, "reasons": []}, "closed": [],
         "dryRun": True},
        True,
    )
    assert preview.detail["decision"]["outcome"] == "preview"

    filled = trading_runner._from_result(
        _runner_definition(), "s1", "1.0.0", chosen,
        {"signal": signal, "order": {"orderId": "ord_4", "status": "FILLED"}, "closed": []},
        False,
    )
    assert filled.detail["decision"]["outcome"] == "filled"


def test_runner_does_not_report_a_flat_exit_signal_as_position_already_open():
    from harness.automation import trading_runner

    signal = {
        "symbol": "EURUSD", "signal": "long_exit", "action": "close",
        "reason": "exit rule", "bar": "2026-12-15T10:00:00Z", "indicators": {},
    }
    result = trading_runner._from_result(
        _runner_definition(), "s1", "1.0.0",
        {"symbol": "EURUSD", "signal": "long_exit", "bar": signal["bar"], "indicators": {}},
        {"signal": signal, "order": None, "closed": []},
        False,
    )
    assert result.state == "skipped"
    assert result.detail["decision"]["outcome"] == "skipped"
    assert result.detail["decision"]["code"] == "NO_OPEN_POSITION"
    assert result.detail["decision"]["code"] != "POSITION_ALREADY_OPEN"


def test_live_proof_reads_the_real_action_config_and_passes_with_evidence():
    from types import SimpleNamespace

    from harness.automation.model import AutomationDefinition
    from harness.trade.proof import live_proof_gap, requirements_from

    definition = AutomationDefinition(
        id="auto_proof", name="Proven bot", state="active",
        trigger={"type": "manual"},
        action={
            "type": "run_strategy", "objective": "trade",
            "config": {"proof": {
                "outOfSample": {
                    "trades": 60, "expectancy": 0.25, "costsIncluded": True,
                    "maxDrawdownPct": 8.0,
                },
                "requirements": {"minDemoTrades": 30, "minDemoDays": 14.0},
            }},
        },
        execution_authority={"tier": "l2", "max_margin_per_order": 400},
        created_at="2026-12-01T00:00:00+00:00", updated_at="2026-12-01T00:00:00+00:00",
    )
    # Real definitions carry config on the action, not the top level.
    assert requirements_from(definition).min_demo_trades == 30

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
    assert live_proof_gap(service, definition) is None


def test_failed_preflight_never_bumps_tier_or_version_or_stops_the_old_trial(monkeypatch):
    definition = _PublicDef()
    definition.execution_authority.tier = "l0"
    definition.version = 3
    svc = _Svc(definition)
    stops = []

    class _Live:
        def preflight_prepare(self, **_kwargs):
            raise ValueError("CONFIRMATION_REQUIRED: phrase did not match")

        def stop_by_bot(self, bot_id, keep_trial_id=""):
            stops.append(bot_id)
            return []

        def prepare(self, **_kwargs):
            return {"id": "live_new"}

    monkeypatch.setattr(bot_trading, "_svc", lambda: svc)
    monkeypatch.setattr(bot_trading, "_live", lambda: _Live())

    with pytest.raises(HTTPException) as excinfo:
        prepare_trading(definition.id, _prepare_body(confirmation="wrong phrase"), _=True)

    assert excinfo.value.status_code == 400
    # Nothing about the working bot may change when a prepare gate refuses.
    assert definition.version == 3
    assert definition.execution_authority.tier == "l0"
    assert stops == []
    assert svc.attached == []


def test_agent_live_prepare_refuses_missing_proof_before_raising_tier(monkeypatch):
    definition = _agent_definition(tier="l1", max_margin=500.0, config={"mode": "demo"})
    definition.version = 7
    brokers = _AgentBrokers()
    brokers.connection = {"id": "brk_live", "mode": "live", "label": "MT5 live"}
    brokers.mandates = []
    svc = _agent_svc(definition)
    monkeypatch.setattr(bot_trading, "_svc", lambda: svc)
    monkeypatch.setattr(bot_trading, "service", SimpleNamespace(brokers=brokers), raising=False)

    with pytest.raises(HTTPException) as excinfo:
        prepare_trading(
            definition.id,
            _prepare_body(
                mode="live", connectionId="brk_live", confirmation="MANDATE LIVE MT5 live",
                maxMargin=100.0,
            ),
            _=True,
        )

    assert excinfo.value.status_code == 400
    assert excinfo.value.detail["code"] == "PROOF_INSUFFICIENT"
    assert definition.version == 7
    assert definition.execution_authority.tier == "l1"
    assert brokers.mandates == []
    assert svc.attached == []


def test_ramp_reads_the_orders_cap_from_real_action_config():
    from types import SimpleNamespace

    from harness.trade.ramp import caps_from

    definition = SimpleNamespace(
        action=SimpleNamespace(type="run_strategy", config={"maxOrdersPerDay": 6}),
        execution_authority=SimpleNamespace(tier="l2", max_margin_per_order=500),
    )
    assert caps_from(definition) == {"maxMargin": 500.0, "maxOrders": 6.0}


def test_trading_validation_refuses_zero_volume_and_zero_order_cap(tmp_path):
    svc, _store, store = _real_service(tmp_path)
    try:
        with pytest.raises(AutomationError) as excinfo:
            svc.create({
                "name": "Broken trading bot", "state": "draft",
                "trigger": {"type": "manual"},
                "action": {
                    "type": "run_strategy", "objective": "trade",
                    "config": {
                        "strategyId": "s1", "strategyVersion": "1.0.0",
                        "symbols": ["EURUSD"], "timeframe": "H1", "mode": "shadow",
                        "volume": 0, "maxOrdersPerDay": 0, "stopLossPoints": 100,
                    },
                },
            })
        codes = {issue.code for issue in excinfo.value.issues}
        assert {"VOLUME_REQUIRED", "ORDERS_REQUIRED"} <= codes
    finally:
        store.close()


class _FakeEngineWithActive(_FakeEngine):
    def __init__(self):
        self._active = {}


def test_deleting_a_bot_cancels_its_waiting_executions(tmp_path):
    store = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    auto_store = AutomationStore(store)
    svc = AutomationService(SimpleNamespace(), auto_store, _FakeEngineWithActive())
    try:
        bot = _manual_bot(svc)
        execution = auto_store.start_execution(
            bot, trigger_type="manual", trigger_ref=None,
            scheduled_for="2026-12-15T00:00:00+00:00", snapshot={}, state="waiting",
        )
        assert svc.delete(bot.id) is True
        assert svc.get(bot.id) is None
        assert auto_store.get_execution(execution["id"])["state"] == "cancelled"
    finally:
        store.close()
