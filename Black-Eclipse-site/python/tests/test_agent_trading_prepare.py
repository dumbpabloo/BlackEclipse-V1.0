"""An AGENT bot can be authorized to trade live, under the same fence.

Two halves:
  * `POST /automations/{id}/trading/prepare` turns an agent's one-time phrase into
    a bot-pinned mandate plus the standing consent (no strategy trial);
  * `trade/authority.check_live_order` is the fence that decides whether THAT bot
    may reach a live account right now.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from harness.routers import bot_trading
from harness.routers.bot_trading import PrepareBody, prepare_trading
from harness.trade.authority import check_live_order


def _definition(**patch):
    base = SimpleNamespace(
        id="aut_agent",
        version=4,
        action=SimpleNamespace(
            type="run_agent",
            config={},
            objective="trade the trend",
            agent_id="agt_trader",
        ),
        execution_authority=SimpleNamespace(
            tier="l2",
            appetite="conservative",
            sizing_mode="risk_based",
            require_stop=True,
            max_open_positions=1,
            max_margin_per_order=500,
            cooldown_s=900,
            max_daily_loss_pct=3,
            auto_mode=True,
            auto_renew=True,
            learning_enabled=True,
            improve_after_failures=3,
        ),
        public=lambda: {"id": base.id, "version": base.version},
    )
    for key, value in patch.items():
        setattr(base, key, value)
    return base


class FakeBrokers:
    def __init__(self, connection=None):
        self.connection = connection or {
            "id": "brk_live", "mode": "live", "label": "MT5 live",
        }
        self.mandates: list[dict] = []

    def get_connection(self, connection_id):
        return self.connection

    def create_mandate(self, connection_id, payload):
        self.mandates.append({"connectionId": connection_id, **payload})
        return {"id": "mnd_1", "connectionId": connection_id, **payload}


class FakeSvc:
    def __init__(self, definition):
        self.definition = definition
        self.attached: list[dict] = []
        self.updates: list[dict] = []

    def get(self, automation_id):
        return self.definition if automation_id == self.definition.id else None

    def update(self, automation_id, patch):
        self.updates.append(patch)
        authority = patch.get("execution_authority") or {}
        if authority.get("tier"):
            self.definition.execution_authority.tier = authority["tier"]
        self.definition.version += 1
        return self.definition

    def attach_trading(self, automation_id, *, trial_id, consent, config_patch=None):
        self.attached.append({
            "automationId": automation_id,
            "trialId": trial_id,
            "consent": consent,
            "configPatch": config_patch,
        })
        return self.definition


@pytest.fixture()
def wiring(monkeypatch):
    definition = _definition()
    brokers = FakeBrokers()
    svc = FakeSvc(definition)
    monkeypatch.setattr(
        bot_trading, "service", SimpleNamespace(brokers=brokers),
        raising=False,
    )
    monkeypatch.setattr(bot_trading, "_svc", lambda: svc, raising=False)
    # These cases exercise the mandate wiring with a minimal broker double; the
    # real proof/ramp gates are covered by test_bot_qa_round2 and
    # test_live_ramp_e2e against BrokerService.
    monkeypatch.setattr("harness.trade.proof.live_proof_gap", lambda *_a, **_k: None)
    monkeypatch.setattr("harness.trade.ramp.ramp_gap", lambda *_a, **_k: None)
    return definition, brokers, svc


def _body(**patch):
    base = dict(
        strategyId="",
        strategyVersion="",
        mode="live",
        connectionId="brk_live",
        symbols=["EURUSD"],
        maxOrders=2,
        maxMargin=200.0,
        ttlSeconds=3600,
        confirmation="MANDATE LIVE MT5 live",
    )
    base.update(patch)
    return PrepareBody(**base)


def test_the_demo_phrase_is_the_connection_label_not_its_id():
    """`prepare` compares the label; the response must show the same phrase."""
    live = SimpleNamespace(broker=SimpleNamespace(
        get_connection=lambda _id: {"id": "brk_1", "label": "MT5 demo"},
    ))
    body = _body(mode="demo", connectionId="brk_1", confirmation="")
    assert bot_trading._required_phrase(body, live) == "MANDATE DEMO MT5 demo"


def test_a_live_authorization_grants_l2_in_the_same_action(wiring):
    definition, brokers, svc = wiring
    definition.execution_authority.tier = "l1"

    result = prepare_trading(definition.id, _body(), _=True)

    assert result["success"] is True
    assert svc.updates, "the live authorization must raise the tier"
    assert svc.updates[0]["execution_authority"]["tier"] == "l2"
    # The mandate is pinned to the NEW version (the update bumped it).
    assert brokers.mandates[0]["botVersion"] == definition.version
    assert definition.execution_authority.tier == "l2"


def test_an_agent_gets_a_bot_pinned_live_mandate(wiring):
    definition, brokers, svc = wiring
    result = prepare_trading(definition.id, _body(), _=True)

    assert result["success"] is True
    mandate = brokers.mandates[0]
    assert mandate["botId"] == definition.id
    assert mandate["botVersion"] == definition.version
    assert mandate["mode"] == "live"
    assert mandate["symbols"] == ["EURUSD"]
    assert mandate["maxMargin"] == 200.0
    assert mandate["confirmation"] == "MANDATE LIVE MT5 live"
    # The mandate is the whole authority: an agent has no strategy trial.
    assert "trial" not in result


def test_prepare_stores_the_standing_consent_on_the_bot(wiring):
    definition, _brokers, svc = wiring
    prepare_trading(definition.id, _body(), _=True)

    attached = svc.attached[0]
    assert attached["trialId"] == ""
    consent = attached["consent"]
    assert consent["kind"] == "standing"
    assert consent["modes"] == ["live"]
    assert consent["limits"]["symbols"] == ["EURUSD"]
    assert consent["limits"]["maxOrdersPerDay"] == 2
    assert consent["limits"]["maxMarginPerOrder"] == 200.0
    assert consent["revokedAt"] is None


def test_auto_mode_renews_without_retyping_the_phrase(wiring):
    definition, brokers, _svc = wiring
    result = bot_trading._prepare_agent(
        definition,
        _body(confirmation=""),
        stored={
            "kind": "standing",
            "modes": ["live"],
            "expiresAt": "2099-01-01T00:00:00Z",
            "revokedAt": None,
            "limits": {
                "symbols": ["*"],
                "maxOrdersPerDay": 9,
                "maxMarginPerOrder": 900,
                "maxOpenPositions": 9,
            },
        },
        auto=True,
    )
    assert result["success"] is True
    assert brokers.mandates[0]["botId"] == definition.id


def test_the_phrase_is_required_when_no_grant_covers_the_request(wiring):
    definition, brokers, _svc = wiring
    with pytest.raises(Exception) as excinfo:
        bot_trading._prepare_agent(
            definition, _body(confirmation="wrong phrase"), stored=None, auto=False,
        )
    assert "MANDATE LIVE MT5 live" in str(excinfo.value)
    assert brokers.mandates == []


def test_a_live_mandate_requires_l2_at_creation(monkeypatch):
    from harness.trade.authority import check_mandate_creation
    from harness.trade.model import TradeRefused

    monkeypatch.setattr(
        "harness.trade.authority.bot_definition",
        lambda _id: SimpleNamespace(
            version=4,
            execution_authority=SimpleNamespace(
                tier="l1", max_margin_per_order=500,
            ),
        ),
    )
    service = FenceService()
    # Demo authority is L1's job, and the version pin still applies.
    check_mandate_creation(
        service, bot_id="aut_agent", bot_version=4, max_margin=100, mode="demo",
    )
    with pytest.raises(TradeRefused) as excinfo:
        check_mandate_creation(
            service, bot_id="aut_agent", bot_version=4, max_margin=100, mode="live",
        )
    assert excinfo.value.code == "BOT_TIER_INSUFFICIENT"


def test_prepare_stores_the_session_window_on_an_agent_bot(wiring):
    definition, _brokers, svc = wiring
    session = {
        "timezone": "Europe/London",
        "weekdays": [1, 2, 3, 4, 5],
        "start": "08:00",
        "end": "20:00",
    }
    prepare_trading(definition.id, _body(session=session), _=True)
    assert svc.attached[0]["configPatch"]["session"] == session


def _agent_trading_definition(config):
    from harness.automation.model import AutomationDefinition

    return AutomationDefinition(
        id="aut_agent_trade",
        name="Agent trader",
        state="active",
        trigger={"type": "cron", "cron": "0 9 * * *", "timezone": "UTC"},
        action={"type": "run_agent", "objective": "trade", "config": config},
        created_at="2026-12-01T08:00:00+00:00",
        updated_at="2026-12-01T08:00:00+00:00",
    )


@pytest.mark.asyncio
async def test_an_agent_trading_bot_is_skipped_outside_its_session():
    from harness.automation.dispatcher import Dispatcher

    definition = _agent_trading_definition({
        "mode": "demo",
        # An unknown zone is a deterministic closed window (never a guess).
        "session": {"timezone": "Not/AZone", "start": "08:00", "end": "20:00"},
    })
    result = await Dispatcher(SimpleNamespace()).dispatch(
        definition, execution_id="exec_1", run_id="run_1",
    )
    assert result.state == "skipped"
    assert result.detail["decision"]["code"] == "SESSION_CLOSED"
    assert "unknown timezone" in result.detail["decision"]["reason"]


def test_an_open_session_does_not_gate_an_agent_trading_bot(monkeypatch):
    from harness.automation import trading_policy
    from harness.automation.dispatcher import Dispatcher

    monkeypatch.setattr(
        trading_policy, "session_state",
        lambda *_args, **_kwargs: {"open": True, "reason": None},
    )
    definition = _agent_trading_definition({
        "mode": "demo",
        "session": {"timezone": "UTC", "start": "08:00", "end": "20:00"},
    })
    assert Dispatcher(SimpleNamespace())._trading_session_skip(definition) is None


def test_a_plain_agent_with_a_session_config_is_not_gated():
    from harness.automation.dispatcher import Dispatcher

    definition = _agent_trading_definition({
        "session": {"timezone": "Not/AZone", "start": "08:00", "end": "20:00"},
    })
    assert Dispatcher(SimpleNamespace())._trading_session_skip(definition) is None


# ── The live fence ───────────────────────────────────────────────────────────

def _fence_definition(tier="l2"):
    return SimpleNamespace(
        id="aut_agent",
        version=4,
        execution_authority=SimpleNamespace(
            tier=tier,
            appetite="conservative",
            require_stop=True,
            max_open_positions=2,
            cooldown_s=0,
            max_margin_per_order=500,
        ),
    )


class FenceService:
    def __init__(self):
        self.connection = SimpleNamespace(id="brk_live")

    def _connection(self, connection_id):
        return self.connection

    def _magic(self, connection):
        return 7

    def positions(self, connection_id):
        return {"available": True, "data": {"positions": []}}

    def ledger_orders(self, _unused, limit=1, automation_id=""):
        return []


def _intent(**patch):
    base = {"symbol": "EURUSD", "side": "buy", "volume": 0.1, "stopLoss": 1.08}
    base.update(patch)
    return base


def test_l2_passes_the_live_fence(monkeypatch):
    monkeypatch.setattr(
        "harness.trade.authority.bot_definition", lambda _id: _fence_definition("l2"),
    )
    refusal = check_live_order(
        FenceService(), automation_id="aut_agent", connection_id="brk_live",
        mode="live", intent=_intent(),
    )
    assert refusal is None


def test_l1_is_refused_at_the_live_fence(monkeypatch):
    monkeypatch.setattr(
        "harness.trade.authority.bot_definition", lambda _id: _fence_definition("l1"),
    )
    message, detail = check_live_order(
        FenceService(), automation_id="aut_agent", connection_id="brk_live",
        mode="live", intent=_intent(),
    )
    assert detail["reason"] == "BOT_TIER_INSUFFICIENT"
    assert "L1" in message


def test_a_live_order_without_a_stop_is_refused(monkeypatch):
    monkeypatch.setattr(
        "harness.trade.authority.bot_definition", lambda _id: _fence_definition("l2"),
    )
    _message, detail = check_live_order(
        FenceService(), automation_id="aut_agent", connection_id="brk_live",
        mode="live", intent=_intent(stopLoss=None),
    )
    assert detail["reason"] == "STOP_REQUIRED"


def test_a_demo_order_is_not_this_fence_s_business():
    assert check_live_order(
        FenceService(), automation_id="aut_agent", connection_id="brk_demo",
        mode="demo", intent=_intent(),
    ) is None


# ── Find trades (the candidate scan) ────────────────────────────────────────

class ScanLive:
    async def signal(self, trial_id, *, gateway=None, symbol=None, dataset=None):
        signal = "long_entry" if symbol == "GBPUSD" else "none"
        return {
            "symbol": symbol,
            "signal": signal,
            "reason": "breakout" if signal != "none" else "no signal",
            "bar": "2026-11-17T09:00:00Z",
            "indicators": {},
        }


@pytest.mark.asyncio
async def test_scan_returns_the_actionable_symbols(wiring, monkeypatch):
    definition, _brokers, _svc = wiring
    definition.action.config = {"trialId": "live_1", "symbols": ["EURUSD", "GBPUSD"]}
    monkeypatch.setattr(bot_trading, "_live", lambda: ScanLive(), raising=False)
    monkeypatch.setattr(
        bot_trading, "service",
        SimpleNamespace(brokers=FakeBrokers(), server_market_gateway=lambda: None),
        raising=False,
    )

    result = await bot_trading.scan_trading(
        definition.id, bot_trading.ScanBody(symbols=["EURUSD", "GBPUSD"]), _=True,
    )
    assert result["scanned"] == 2
    assert result["actionable"] == ["GBPUSD"]
    assert [row["symbol"] for row in result["results"]] == ["EURUSD", "GBPUSD"]


@pytest.mark.asyncio
async def test_scan_needs_a_prepared_trial(wiring, monkeypatch):
    definition, _brokers, _svc = wiring
    definition.action.config = {"symbols": ["EURUSD"]}
    monkeypatch.setattr(
        bot_trading, "service", SimpleNamespace(brokers=FakeBrokers()), raising=False,
    )
    with pytest.raises(Exception) as excinfo:
        await bot_trading.scan_trading(
            definition.id, bot_trading.ScanBody(symbols=["EURUSD"]), _=True,
        )
    assert "prepare trading" in str(excinfo.value)
