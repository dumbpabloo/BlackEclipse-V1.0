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
