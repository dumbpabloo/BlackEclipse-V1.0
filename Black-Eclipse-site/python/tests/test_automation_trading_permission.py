"""Chat-created trading bots ask for the trading permission in the creation turn.

The gap this covers: `bot_create` saved a shadow draft with no trial and no
strategy/trading permission, so a bot created from chat could never trade even
after the operator flipped it to demo — it waited for approvals in the UI.
Now a demo strategy bot asks for the single-use `bot_authority` permission card
in chat and, once approved, records the strategy approval, raises to L1, binds
the demo trial/mandate/consent and activates the bot.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

from harness.automation import tools as bot_tools


class _Approvals:
    def __init__(self, *, claim: bool) -> None:
        self.claim = claim
        self.requests: list[dict[str, Any]] = []
        self.consumed: list[dict[str, Any]] = []

    def consume_kind(self, **kwargs: Any) -> Any:
        self.consumed.append(kwargs)
        return {"id": "appr_claim"} if self.claim else None

    def request_kind(self, **kwargs: Any) -> Any:
        self.requests.append(kwargs)
        return {"id": "appr_req"}


class _Store:
    def __init__(self, *, approved: bool = False, backtest: bool = True) -> None:
        self.approved = approved
        self.backtest = backtest
        self.requests: list[tuple[str, str]] = []
        self.decisions: list[tuple[str, bool, str]] = []

    def get_strategy(self, strategy_id: str, version: str) -> Any:
        if strategy_id != "xau-scalper" or str(version) != "1.0.0":
            return None
        return {"id": strategy_id, "version": version}

    def list_experiments(self, strategy_id: str = "", limit: int = 200) -> list[dict[str, Any]]:
        if not self.backtest:
            return []
        return [{"strategyVersion": "1.0.0", "status": "completed"}]

    def is_approved(self, strategy_id: str, version: str) -> bool:
        return self.approved

    def list_approvals(self, strategy_id: str = "") -> list[dict[str, Any]]:
        return []

    def request_approval(self, strategy_id: str, version: str, **kwargs: Any) -> dict[str, Any]:
        self.requests.append((strategy_id, version))
        return {"id": "appr_strategy", "status": "requested"}

    def decide_approval(self, approval_id: str, *, approve: bool, **kwargs: Any) -> dict[str, Any]:
        self.decisions.append((approval_id, approve, str(kwargs.get("actor") or "")))
        if approve:
            self.approved = True
        return {"id": approval_id, "status": "approved" if approve else "rejected"}


class _Brokers:
    def __init__(self) -> None:
        self.connection = {"id": "brk_demo", "mode": "demo", "label": "MT5 demo"}

    def get_connection(self, connection_id: str) -> dict[str, Any]:
        if connection_id != "brk_demo":
            raise ValueError("connection not found")
        return self.connection

    def list_connections(self) -> list[dict[str, Any]]:
        return [self.connection]


class _Definition:
    def __init__(self, bot_id: str = "bot_1", version: int = 1, tier: str = "l0",
                 state: str = "draft") -> None:
        self.id = bot_id
        self.version = version
        self.state = state
        self.action = SimpleNamespace(type="run_strategy", config={})
        self.execution_authority = SimpleNamespace(
            tier=tier, appetite="normal", sizing_mode="risk_based", require_stop=True,
            max_open_positions=2, max_margin_per_order=0.0, cooldown_s=900,
            max_daily_loss_pct=3.0, auto_mode=False, auto_renew=True,
            learning_enabled=True, improve_after_failures=3,
            model_dump=lambda **_kwargs: {
                "tier": tier, "appetite": "normal", "sizing_mode": "risk_based",
                "require_stop": True, "max_open_positions": 2,
                "max_margin_per_order": 0.0, "cooldown_s": 900,
                "max_daily_loss_pct": 3.0, "auto_mode": False, "auto_renew": True,
                "learning_enabled": True, "improve_after_failures": 3,
            },
        )

    def public(self) -> dict[str, Any]:
        return {"id": self.id, "version": self.version, "state": self.state,
                "tier": self.execution_authority.tier}


class _Service:
    def __init__(self, *, store: _Store | None = None, brokers: _Brokers | None = None) -> None:
        self.created: dict[str, Any] | None = None
        self.updates: list[dict[str, Any]] = []
        self.attached: list[dict[str, Any]] = []
        self.enabled: list[str] = []
        self.deleted: list[str] = []
        self._definition: _Definition | None = None
        self._service = SimpleNamespace(quant_store=store, brokers=brokers)

    def create(self, payload: dict[str, Any], *, created_by: str | None = None) -> _Definition:
        self.created = payload
        self._definition = _Definition()
        return self._definition

    def update(self, bot_id: str, patch: dict[str, Any], *, updated_by: str | None = None) -> _Definition:
        self.updates.append(patch)
        definition = self._definition
        assert definition is not None
        definition.execution_authority.tier = str(
            (patch.get("execution_authority") or {}).get("tier") or definition.execution_authority.tier
        )
        definition.version += 1
        return definition

    def attach_trading(self, bot_id: str, *, trial_id: str, consent: Any,
                       config_patch: dict[str, Any] | None = None) -> _Definition:
        self.attached.append({
            "botId": bot_id, "trialId": trial_id, "consent": consent,
            "configPatch": config_patch,
        })
        definition = self._definition
        assert definition is not None
        definition.action.config = {**(config_patch or {})}
        return definition

    def enable(self, bot_id: str, *, actor: str = "") -> _Definition:
        self.enabled.append(bot_id)
        definition = self._definition
        assert definition is not None
        definition.state = "active"
        return definition

    def delete(self, bot_id: str) -> bool:
        self.deleted.append(bot_id)
        return True


class _Live:
    calls: list[dict[str, Any]] = []
    fail = False

    def __init__(self, store: Any, broker: Any = None) -> None:
        self.store = store
        self.broker = broker

    def stop_by_bot(self, bot_id: str) -> list[dict[str, Any]]:
        return []

    def prepare(self, **kwargs: Any) -> dict[str, Any]:
        if type(self).fail:
            raise RuntimeError("prepare exploded")
        type(self).calls.append(kwargs)
        return {"id": "live_1", **kwargs}


def _ctx(approvals: Any = None) -> Any:
    return SimpleNamespace(
        run_id="run_1", approvals=approvals, pause_for_approval=False, emitter=None,
    )


def _demo_args(**patch: Any) -> dict[str, Any]:
    base = {
        "objective": "Trade gold scalper on demo",
        "name": "Gold demo bot",
        "strategyId": "xau-scalper",
        "strategyVersion": "1.0.0",
        "mode": "demo",
        "connectionId": "brk_demo",
        "symbols": ["XAUUSD"],
        "timeframe": "M5",
        "volume": 0.01,
        "stopLossPoints": 800,
        "takeProfitPoints": 1200,
        "maxOrdersPerDay": 2,
        "maxMarginPerOrder": 100,
        "triggerType": "manual",
    }
    base.update(patch)
    return base


def _install(monkeypatch: Any, service: _Service) -> None:
    monkeypatch.setattr(bot_tools, "_require_service", lambda: service)
    import harness.quant.live as live_module
    _Live.calls = []
    _Live.fail = False
    monkeypatch.setattr(live_module, "LiveStrategyService", _Live)


def test_demo_bot_asks_for_permission_and_creates_nothing_without_it(monkeypatch: Any) -> None:
    store = _Store()
    service = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service)
    approvals = _Approvals(claim=False)
    text, data = asyncio.run(bot_tools._create(_demo_args(), _ctx(approvals)))
    assert data["created"] is False and data["approved"] is False
    assert data["reason"] == "permission_required"
    assert service.created is None
    assert approvals.requests and approvals.requests[0]["kind"] == "bot_authority"
    assert "permission" in text.lower()
    assert store.requests == [] and store.decisions == []


def test_approved_demo_bot_is_approved_prepared_and_active(monkeypatch: Any) -> None:
    store = _Store()
    service = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service)
    text, data = asyncio.run(bot_tools._create(_demo_args(), _ctx(_Approvals(claim=True))))
    assert data["created"] is True, text
    assert data["prepared"] is True
    assert data["bot"]["state"] == "active"
    # Operator approval recorded the strategy version approval as the operator.
    assert store.requests == [("xau-scalper", "1.0.0")]
    assert store.decisions == [("appr_strategy", True, "operator")]
    # Tier raised via the existing L1 path and the trial is bot-pinned.
    assert service.updates[0]["execution_authority"]["tier"] == "l1"
    trial_call = _Live.calls[0]
    assert trial_call["mode"] == "demo"
    assert trial_call["bot_id"] == "bot_1"
    assert trial_call["standing_consent"] is True
    # Mandate/consent stored and the bot activated only after preparation.
    attached = service.attached[0]
    assert attached["trialId"] == "live_1"
    assert attached["consent"]["modes"] == ["demo"]
    assert attached["consent"]["limits"]["maxMarginPerOrder"] == 100.0
    assert attached["configPatch"]["mode"] == "demo"
    assert attached["configPatch"]["dryRun"] is False
    assert service.enabled == ["bot_1"]


def test_demo_bot_refuses_when_no_approvals_store_is_available(monkeypatch: Any) -> None:
    store = _Store()
    service = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service)
    _text, data = asyncio.run(bot_tools._create(_demo_args(), _ctx(None)))
    assert data["created"] is False and data["reason"] == "permission_required"
    assert service.created is None


def test_demo_preflight_blocks_missing_backtest_before_asking(monkeypatch: Any) -> None:
    store = _Store(backtest=False)
    service = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service)
    approvals = _Approvals(claim=True)
    text, data = asyncio.run(bot_tools._create(_demo_args(), _ctx(approvals)))
    assert data["created"] is False and data["reason"] == "BACKTEST_REQUIRED"
    assert approvals.requests == []
    assert service.created is None


def test_demo_bot_requires_a_positive_margin_cap(monkeypatch: Any) -> None:
    store = _Store()
    service = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service)
    approvals = _Approvals(claim=True)
    text, data = asyncio.run(bot_tools._create(_demo_args(maxMarginPerOrder=0), _ctx(approvals)))
    assert data["created"] is False and data["reason"] == "MAX_MARGIN_REQUIRED"
    assert approvals.requests == []
    assert service.created is None


def test_live_new_bot_is_refused_but_shadow_still_creates(monkeypatch: Any) -> None:
    store = _Store()
    service = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service)
    _text, data = asyncio.run(bot_tools._create(_demo_args(mode="live"), _ctx(_Approvals(claim=True))))
    assert data["created"] is False and data["reason"] == "live_requires_existing_bot"
    assert service.created is None

    service2 = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service2)
    _text2, data2 = asyncio.run(bot_tools._create(_demo_args(mode="shadow"), _ctx(None)))
    assert data2["created"] is True
    assert data2["prepared"] is True


def test_failed_demo_prepare_rolls_back_the_draft(monkeypatch: Any) -> None:
    store = _Store()
    service = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service)
    _Live.fail = True
    _text, data = asyncio.run(bot_tools._create(_demo_args(), _ctx(_Approvals(claim=True))))
    assert data["created"] is False and data["reason"] == "TRADING_SETUP_FAILED"
    assert service.deleted == ["bot_1"]


def test_demo_preflight_blocks_a_missing_stop_before_asking(monkeypatch: Any) -> None:
    store = _Store()
    service = _Service(store=store, brokers=_Brokers())
    _install(monkeypatch, service)
    approvals = _Approvals(claim=True)
    text, data = asyncio.run(bot_tools._create(
        _demo_args(stopLossPoints=0), _ctx(approvals),
    ))
    assert data["created"] is False and data["reason"] == "STOP_REQUIRED"
    assert approvals.requests == [], "do not ask permission for a bot that cannot be created"
    assert service.created is None
