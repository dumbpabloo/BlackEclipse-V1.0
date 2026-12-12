"""The trading team's deterministic improving loop.

The one behaviour that matters most: a thin sample, a healthy strategy, a losing
regime or an execution problem must NEVER produce a strategy-change proposal.
Only a statistically degraded, sample-adequate edge may.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from harness.team import preset_library as P
from harness.tools import ToolRegistry
from harness.trading_team.health import (
    BROKEN_OPS,
    DEGRADED,
    HEALTHY,
    INCONCLUSIVE,
    REGIME_OUT,
    WATCH,
    StrategyBaseline,
    TradeOutcome,
    TradingTeamPolicy,
    compute_metrics,
    evaluate_health,
    outcome_from_journal,
    outcomes_from_journal,
    review,
)
from harness.trading_team.apply import (
    ApplyError,
    apply_candidate,
    create_candidate,
    gate,
)
from harness.trading_team.attribution import outcomes_from_broker_fills
from harness.trading_team.tools import register_trading_team_tools

BASE = datetime(2026, 1, 1, tzinfo=timezone.utc)


def _rows(
    n: int = 40,
    avg_r: float = 0.95,
    spread: float = 1.5,
    span_days: float = 40,
    slippage: float = 0.1,
    regime: str | None = None,
    version: str = "1.0.0",
) -> list[dict]:
    rows: list[dict] = []
    for i in range(n):
        r = avg_r + spread if i % 2 == 0 else avg_r - spread
        entry = BASE + timedelta(days=(i * span_days) / max(1, n - 1))
        rows.append({
            "tradeId": f"t{i}",
            "botId": "bot1",
            "strategyId": "ema",
            "strategyVersion": version,
            "symbol": "EURUSD",
            "entryTs": entry.isoformat(),
            "exitTs": (entry + timedelta(hours=2)).isoformat(),
            "realizedPnl": r,
            "rMultiple": r,
            "fees": 0.0,
            "slippage": slippage,
            "regime": regime,
        })
    return rows


def _regime_rows() -> list[dict]:
    rows: list[dict] = []
    for i in range(30):
        entry = BASE + timedelta(days=i)
        r = 1.2 + (0.5 if i % 2 == 0 else -0.5)
        rows.append({
            "tradeId": f"trend{i}", "strategyId": "ema", "strategyVersion": "1.0.0",
            "entryTs": entry.isoformat(), "exitTs": (entry + timedelta(hours=1)).isoformat(),
            "realizedPnl": r, "rMultiple": r, "fees": 0.0, "slippage": 0.1,
            "regime": "trend",
        })
    for i in range(10):
        entry = BASE + timedelta(days=30 + i)
        r = 0.2 + (0.5 if i % 2 == 0 else -0.5)
        rows.append({
            "tradeId": f"chop{i}", "strategyId": "ema", "strategyVersion": "1.0.0",
            "entryTs": entry.isoformat(), "exitTs": (entry + timedelta(hours=1)).isoformat(),
            "realizedPnl": r, "rMultiple": r, "fees": 0.0, "slippage": 0.1,
            "regime": "chop",
        })
    return rows


def _baseline(**over) -> dict:
    base = {
        "strategyId": "ema", "version": "1.0.0",
        "expectedAvgR": 1.0, "expectedWinRate": 0.5,
        "expectedStdR": 1.5, "expectedSlippage": 0.2,
        "outOfSample": True, "source": "approved-backtest",
    }
    base.update(over)
    return base


def _report(rows, baseline=None, policy=None, **kw):
    return evaluate_health(
        [TradeOutcome.from_dict(row) for row in rows],
        StrategyBaseline.from_dict(baseline if baseline is not None else _baseline()),
        TradingTeamPolicy.from_dict(policy),
        now="2026-03-01T00:00:00+00:00",
        **kw,
    )


# ── metrics ─────────────────────────────────────────────────────────────────


def test_metrics_are_real_arithmetic_not_prose():
    metrics = compute_metrics(TradeOutcome.from_dict(row) for row in _rows())
    assert metrics.trades == 40
    assert metrics.wins == 20 and metrics.losses == 20
    assert abs(metrics.expectancy - 0.95) < 1e-9
    assert abs(metrics.avg_r - 0.95) < 1e-9
    assert abs(metrics.std_r - 1.5) < 1e-9
    assert metrics.profit_factor is not None
    assert metrics.max_drawdown >= 0.0


def test_max_drawdown_measures_the_peak_to_trough():
    rows = [
        {"tradeId": "a", "realizedPnl": 10, "rMultiple": 1, "exitTs": "2026-01-01"},
        {"tradeId": "b", "realizedPnl": -30, "rMultiple": -1, "exitTs": "2026-01-02"},
        {"tradeId": "c", "realizedPnl": -5, "rMultiple": -1, "exitTs": "2026-01-03"},
    ]
    metrics = compute_metrics(TradeOutcome.from_dict(row) for row in rows)
    assert metrics.max_drawdown == 35.0


# ── the default is KEEP ─────────────────────────────────────────────────────


def test_a_thin_sample_is_inconclusive_and_keeps_the_strategy():
    report = _report(_rows(n=10))
    assert report.verdict == INCONCLUSIVE
    assert report.action == "KEEP"
    assert report.inefficiency == "SAMPLE_NOISE"
    assert report.sample_sufficient is False


def test_a_short_time_span_is_inconclusive_even_with_enough_trades():
    report = _report(_rows(n=40, span_days=20))
    assert report.verdict == INCONCLUSIVE
    assert "days" in " ".join(report.reasons)


def test_a_healthy_strategy_produces_no_change():
    report = _report(_rows(avg_r=0.95))
    assert report.verdict == HEALTHY
    assert report.action == "KEEP"
    assert report.inefficiency == "NONE"
    assert report.expectancy_ratio is not None and report.expectancy_ratio > 0.9


def test_a_mild_drift_only_watches():
    report = _report(_rows(avg_r=0.75))
    assert report.verdict == WATCH
    assert report.action == "KEEP"


def test_policy_overrides_are_honoured():
    # A deliberately looser degraded line turns the same sample into WATCH.
    report = _report(_rows(avg_r=0.4), policy={"degradedExpectancyRatio": 0.1})
    assert report.verdict == WATCH
    assert report.action == "KEEP"


def test_missing_baseline_is_inconclusive_never_a_guess():
    report = evaluate_health(
        [TradeOutcome.from_dict(row) for row in _rows()],
        None,
        now="2026-03-01T00:00:00+00:00",
    )
    assert report.verdict == INCONCLUSIVE
    assert report.action == "KEEP"


def test_incomplete_attribution_is_an_operations_problem_not_a_rewrite():
    rows = _rows()
    rows[-1]["rMultiple"] = None
    report = _report(rows)
    assert report.verdict == BROKEN_OPS
    assert report.inefficiency == "DATA_QUALITY"
    assert report.action == "PAUSE_REPAIR"


def test_execution_drag_pauses_and_repairs_before_touching_the_strategy():
    report = _report(_rows(avg_r=0.95, slippage=3.0))
    assert report.verdict == BROKEN_OPS
    assert report.inefficiency == "EXECUTION_DRAG"
    assert report.action == "PAUSE_REPAIR"


def test_a_losing_regime_reduces_exposure_without_rewriting_the_edge():
    report = _report(_regime_rows(), baseline=_baseline(
        expectedAvgRByRegime={"trend": 1.2, "chop": 1.0},
    ))
    assert report.verdict == REGIME_OUT
    assert report.inefficiency == "REGIME_MISMATCH"
    assert report.action == "REDUCE"


def test_a_degraded_edge_is_the_only_path_to_a_proposal():
    report = _report(_rows(avg_r=0.4))
    assert report.verdict == DEGRADED
    assert report.inefficiency == "EDGE_DECAY"
    assert report.action == "PROPOSE_CHANGE"


# ── the change gate ─────────────────────────────────────────────────────────


def test_change_gate_refuses_a_proposal_on_anything_but_degraded():
    from harness.trading_team.health import change_gate

    healthy = _report(_rows(avg_r=0.95))
    proposal, reason = change_gate(healthy, now="2026-03-01T00:00:00+00:00")
    assert proposal is None
    assert reason.startswith("KEEP")

    inconclusive = _report(_rows(n=10))
    proposal, reason = change_gate(inconclusive, now="2026-03-01T00:00:00+00:00")
    assert proposal is None


def test_change_gate_offers_one_bounded_proposal_when_degraded():
    from harness.trading_team.health import change_gate

    report = _report(_rows(avg_r=0.4))
    proposal, reason = change_gate(report, now="2026-03-01T00:00:00+00:00")
    assert proposal is not None
    assert reason.startswith("PROPOSE_CHANGE")
    data = proposal.to_dict()
    assert data["requiresOperatorApproval"] is True
    assert data["rollbackTo"] == "1.0.0"
    assert data["acceptance"]["requiresWalkForward"] is True
    assert data["kind"] == "parameter_tune"
    assert data["apply"]["mode"] == "shadow"
    assert data["apply"]["neverAutomaticallyLive"] is True


def test_change_budget_and_cooldown_stop_churn():
    from harness.trading_team.health import change_gate

    report = _report(_rows(avg_r=0.4))
    proposal, reason = change_gate(
        report, changes_in_window=1, now="2026-03-01T00:00:00+00:00",
    )
    assert proposal is None
    assert "budget" in reason

    proposal, reason = change_gate(
        report, last_change_at="2026-02-27T00:00:00+00:00",
        now="2026-03-01T00:00:00+00:00",
    )
    assert proposal is None
    assert "cooldown" in reason


def test_review_returns_the_whole_decision_in_one_call():
    healthy = review(_rows(avg_r=0.95), _baseline(), now="2026-03-01T00:00:00+00:00")
    assert healthy["action"] == "KEEP"
    assert healthy["proposal"] is None
    assert healthy["report"]["verdict"] == HEALTHY

    broken = review(_rows(avg_r=0.4), _baseline(), now="2026-03-01T00:00:00+00:00")
    assert broken["action"] == "PROPOSE_CHANGE"
    assert broken["proposal"] is not None


# ── tools + preset ──────────────────────────────────────────────────────────


def test_journal_rows_map_to_outcomes_honestly():
    row = {
        "id": "t1", "symbol": "EURUSD", "direction": "LONG",
        "entryTime": "2026-01-01T09:00:00Z", "exitTime": "2026-01-01T11:00:00Z",
        "pnl": 2.5, "rMultiple": 0.5, "marketRegime": "trend",
        "strategyId": "ema", "commission": 0.2,
    }
    outcome = outcome_from_journal(row, strategy_version="1.0.0")
    assert outcome.trade_id == "t1"
    assert outcome.side == "LONG"
    assert outcome.realized_pnl == 2.5
    assert outcome.r_multiple == 0.5
    assert outcome.regime == "trend"
    assert outcome.strategy_version == "1.0.0"
    assert outcome.mode == "journal"
    assert outcome.fees == 0.2


def test_journal_selection_is_closed_matching_and_r_aware():
    rows = [
        {"id": "ok", "strategyId": "ema", "exitTime": "2026-01-02", "rMultiple": 1.0, "pnl": 1.0},
        {"id": "open", "strategyId": "ema", "rMultiple": 1.0, "pnl": 1.0},
        {"id": "other", "strategyId": "rsi", "exitTime": "2026-01-02", "rMultiple": 1.0, "pnl": 1.0},
        {"id": "no_r", "strategyId": "ema", "exitTime": "2026-01-02", "pnl": 1.0},
    ]
    outcomes = outcomes_from_journal(rows, strategy_id="ema", strategy_version="1.0.0")
    assert [row.trade_id for row in outcomes] == ["ok"]


def test_the_team_tools_register_idempotently():
    registry = ToolRegistry()
    first = register_trading_team_tools(registry)
    assert set(first) == {
        "trading_team_review", "trading_team_policy", "trading_team_journal_review",
        "trading_team_broker_review", "trading_team_create_candidate",
        "trading_team_apply_candidate",
    }
    assert register_trading_team_tools(registry) == []
    assert registry.get("trading_team_review") is not None


# ── broker attribution ──────────────────────────────────────────────────────


def test_broker_fills_fold_into_one_attributed_outcome():
    fills = [
        {"positionTicket": "p1", "symbol": "EURUSD", "side": "BUY", "entry": "in",
         "volume": 1.0, "price": 100.0, "commission": 0.1, "swap": 0.0,
         "profit": 0.0, "dealtAt": 1_700_000_000_000},
        {"positionTicket": "p1", "symbol": "EURUSD", "side": "BUY", "entry": "out",
         "volume": 1.0, "price": 110.0, "commission": 0.1, "swap": 0.0,
         "profit": 10.0, "dealtAt": 1_700_003_600_000},
    ]
    orders = [{
        "id": "ord_1", "ticket": "p1", "automationId": "bot1",
        "intent": {"stopLoss": 95.0},
    }]
    outcomes = outcomes_from_broker_fills(
        fills, orders, automation_id="bot1", strategy_id="ema",
        strategy_version="1.0.0", mode="demo",
    )
    assert len(outcomes) == 1
    trade = outcomes[0]
    assert trade.symbol == "EURUSD"
    assert trade.realized_pnl == pytest.approx(9.8)
    assert trade.fees == pytest.approx(0.2)
    assert trade.r_multiple == pytest.approx(2.0)  # (110-100) / (100-95)
    assert trade.bot_id == "bot1"
    assert trade.decision_id == "ord_1"
    assert trade.entry_ts and trade.exit_ts


def test_broker_attribution_refuses_to_guess_a_foreign_bot_or_a_missing_stop():
    fills = [
        {"positionTicket": "p1", "symbol": "EURUSD", "side": "BUY", "entry": "in",
         "volume": 1.0, "price": 100.0, "dealtAt": 1_700_000_000_000},
        {"positionTicket": "p1", "symbol": "EURUSD", "side": "BUY", "entry": "out",
         "volume": 1.0, "price": 90.0, "profit": -10.0, "dealtAt": 1_700_003_600_000},
    ]
    orders = [{"id": "ord_1", "ticket": "p1", "automationId": "other", "intent": {}}]
    assert outcomes_from_broker_fills(fills, orders, automation_id="bot1") == []
    outcomes = outcomes_from_broker_fills(fills, [], automation_id="")
    assert outcomes and outcomes[0].r_multiple is None


# ── the approved apply path ─────────────────────────────────────────────────


def _candidate_store(tmp_path):
    from harness.persistence import AgentMemoryStore
    from harness.quant import strategy as S
    from harness.quant.store import QuantStore

    memory = AgentMemoryStore(str(tmp_path / "memory.db"))
    store = QuantStore(memory, artifact_root=str(tmp_path / "artifacts"))
    store.save_strategy(S.parse_strategy({
        "strategy": {"id": "ema", "name": "EMA", "version": "1.0.0"},
        "universe": {"symbols": ["EURUSD"]},
        "indicators": [
            {"id": "ema_f", "type": "ema", "params": {"period": 5}},
            {"id": "ema_s", "type": "ema", "params": {"period": 20}},
        ],
        "rules": {
            "entry": {"long": {"conditions": [
                {"left": {"ref": "ema_f"}, "op": "cross_above",
                 "right": {"ref": "ema_s"}}]}},
            "exit": {},
        },
        "position_sizing": {"type": "percent_equity", "value": 90},
    }))
    return store


def test_a_candidate_is_a_new_immutable_validated_version(tmp_path):
    store = _candidate_store(tmp_path)
    candidate = create_candidate(
        store, "ema", "1.0.0",
        {"id": "hijacked", "version": "9.9.9", "name": "EMA revised"},
        bump="minor",
    )
    assert candidate["id"] == "ema"  # identity cannot be smuggled through
    assert candidate["version"] == "1.1.0"
    assert candidate["name"] == "EMA revised"
    assert {v["version"] for v in store.list_versions("ema")} == {"1.0.0", "1.1.0"}


def test_an_empty_or_invalid_candidate_is_refused(tmp_path):
    store = _candidate_store(tmp_path)
    with pytest.raises(ApplyError) as empty:
        create_candidate(store, "ema", "1.0.0", {})
    assert empty.value.code == "UPDATES_REQUIRED"

    with pytest.raises(ApplyError) as invalid:
        create_candidate(store, "ema", "1.0.0", {"rules": {}})
    assert invalid.value.code == "CANDIDATE_INVALID"


def test_the_gate_requires_a_completed_backtest_then_an_approval(tmp_path):
    store = _candidate_store(tmp_path)
    create_candidate(store, "ema", "1.0.0", {"name": "EMA revised"}, bump="minor")
    with pytest.raises(ApplyError) as no_bt:
        gate(store, "ema", "1.1.0")
    assert no_bt.value.code == "BACKTEST_REQUIRED"

    store._db.execute(
        "INSERT INTO QuantExperiment (id,strategyId,strategyVersion,kind,status,createdAt) "
        "VALUES ('exp1','ema','1.1.0','backtest','completed','2026-01-01T00:00:00Z')"
    )
    store._db.commit()
    with pytest.raises(ApplyError) as no_appr:
        gate(store, "ema", "1.1.0")
    assert no_appr.value.code == "APPROVAL_REQUIRED"

    approval = store.request_approval("ema", "1.1.0", actor="operator")
    store.decide_approval(approval["id"], approve=True, actor="operator")
    evidence = gate(store, "ema", "1.1.0")
    assert evidence["approved"] is True
    assert evidence["backtest"]["id"] == "exp1"
    assert evidence["researchComplete"] is False

    with pytest.raises(ApplyError) as no_research:
        gate(store, "ema", "1.1.0", require_research=True)
    assert no_research.value.code == "RESEARCH_REQUIRED"

    for kind in ("walk_forward", "monte_carlo", "robustness"):
        store._db.execute(
            "INSERT INTO QuantExperiment "
            "(id,strategyId,strategyVersion,kind,status,createdAt) "
            "VALUES (?,?,?,?,?,?)",
            (f"exp_{kind}", "ema", "1.1.0", kind, "ok", "2026-01-02T00:00:00Z"),
        )
    store._db.commit()
    full = gate(store, "ema", "1.1.0", require_research=True)
    assert full["researchComplete"] is True
    assert full["research"]["robustness"]["id"] == "exp_robustness"


class _FakeAction:
    type = "run_strategy"

    def __init__(self, config):
        self.config = dict(config)

    def model_copy(self, update):
        return _FakeAction(update.get("config", self.config))


class _FakeBot:
    def __init__(self, bot_id="bot1"):
        self.id = bot_id
        self.version = 3
        self.action = _FakeAction({
            "strategyId": "ema", "strategyVersion": "1.0.0", "mode": "shadow",
            "symbols": ["EURUSD"], "timeframe": "H1", "trialId": "old",
        })

    def public(self):
        return {"id": self.id, "version": self.version,
                "action": {"type": self.action.type, "config": self.action.config}}


class _FakeAutomations:
    def __init__(self, bot):
        self.bot = bot
        self.prepared = None

    def get(self, bot_id):
        return self.bot if bot_id == self.bot.id else None

    def update(self, bot_id, patch, updated_by=None):
        self.bot.action = patch["action"]
        self.bot.version += 1
        return self.bot

    def attach_trading(self, bot_id, *, trial_id, consent, config_patch=None):
        config = dict(self.bot.action.config)
        config["trialId"] = trial_id
        config.update(config_patch or {})
        self.bot.action = _FakeAction(config)
        self.prepared = {"trialId": trial_id, "consent": consent}
        return self.bot


class _FakeLive:
    def __init__(self):
        self.kwargs = None

    def prepare(self, **kwargs):
        self.kwargs = kwargs
        return {"id": "live_shadow_1", "mode": "shadow",
                "botVersion": kwargs["bot_version"]}


def test_apply_binds_a_gated_candidate_to_a_shadow_bot_and_reprepares(tmp_path):
    store = _candidate_store(tmp_path)
    create_candidate(store, "ema", "1.0.0", {"name": "EMA revised"}, bump="minor")
    store._db.execute(
        "INSERT INTO QuantExperiment (id,strategyId,strategyVersion,kind,status,createdAt) "
        "VALUES ('exp1','ema','1.1.0','backtest','completed','2026-01-01T00:00:00Z')"
    )
    store._db.commit()
    approval = store.request_approval("ema", "1.1.0", actor="operator")
    store.decide_approval(approval["id"], approve=True, actor="operator")

    automations = _FakeAutomations(_FakeBot())
    live = _FakeLive()
    result = apply_candidate(
        store=store, automations=automations, live=live, bot_id="bot1",
        strategy_id="ema", candidate_version="1.1.0", mode="shadow",
        confirmation="APPLY SHADOW ema 1.1.0",
    )
    assert result["applied"] is True
    assert result["fromVersion"] == "1.0.0"
    assert result["toVersion"] == "1.1.0"
    assert result["mode"] == "shadow"
    assert result["trialId"] == "live_shadow_1"
    assert live.kwargs["bot_version"] == 4  # prepared against the BOUND version
    config = automations.bot.action.config
    assert config["strategyVersion"] == "1.1.0"
    assert config["mode"] == "shadow"
    assert config["trialId"] == "live_shadow_1"


async def test_the_apply_tool_refuses_without_an_approval_channel(monkeypatch):
    from types import SimpleNamespace

    from harness.trading_team import tools as team_tools

    monkeypatch.setattr(team_tools, "_SERVICE", SimpleNamespace())
    text, data = await team_tools._apply_candidate_handler(
        {"botId": "bot1", "strategyId": "ema", "candidateVersion": "1.1.0"},
        SimpleNamespace(),
    )
    assert data["status"] == "approval_unavailable"
    assert data["changed"] is False
    assert "nothing changed" in text.lower()


def test_the_apply_route_wraps_the_controlled_shadow_path(monkeypatch):
    from types import SimpleNamespace

    from harness.routers import bot_trading

    captured: dict = {}
    monkeypatch.setattr(
        bot_trading, "service", SimpleNamespace(quant_store=object()),
    )
    monkeypatch.setattr(
        bot_trading, "_definition",
        lambda bot_id: SimpleNamespace(
            action=SimpleNamespace(config={"strategyId": "ema"}),
        ),
    )
    monkeypatch.setattr(bot_trading, "_svc", lambda: object())
    monkeypatch.setattr(bot_trading, "_live", lambda: object())

    def _fake_apply(**kwargs):
        captured.update(kwargs)
        return {"applied": True, "toVersion": kwargs["candidate_version"], "mode": "shadow"}

    monkeypatch.setattr(bot_trading, "apply_candidate", _fake_apply)
    body = bot_trading.ApplyCandidateBody(
        strategyId="ema", candidateVersion="1.1.0",
        confirmation="APPLY SHADOW ema 1.1.0",
    )
    result = bot_trading.apply_strategy_candidate("bot1", body, None)
    assert result["success"] is True
    assert captured["bot_id"] == "bot1"
    assert captured["mode"] == "shadow"
    assert captured["candidate_version"] == "1.1.0"
    assert captured["actor"] == "operator"


def test_the_candidate_route_creates_only_a_version(monkeypatch):
    from types import SimpleNamespace

    from harness.routers import bot_trading

    captured: dict = {}
    monkeypatch.setattr(
        bot_trading, "service", SimpleNamespace(quant_store=object()),
    )
    monkeypatch.setattr(
        bot_trading, "_definition",
        lambda bot_id: SimpleNamespace(
            action=SimpleNamespace(config={"strategyId": "ema", "strategyVersion": "1.0.0"}),
        ),
    )

    def _fake_create(store, strategy_id, base_version, updates, bump="patch"):
        captured.update({
            "strategy_id": strategy_id, "base_version": base_version,
            "updates": updates, "bump": bump,
        })
        return {"id": "ema", "version": "1.1.0"}

    monkeypatch.setattr(bot_trading, "create_candidate", _fake_create)
    body = bot_trading.CandidateBody(updates={"name": "EMA revised"}, bump="minor")
    result = bot_trading.create_strategy_candidate("bot1", body, None)
    assert result["success"] is True
    assert captured["strategy_id"] == "ema"
    assert captured["base_version"] == "1.0.0"
    assert captured["bump"] == "minor"


def test_apply_refuses_wrong_phrase_live_mode_and_ungated_versions(tmp_path):
    store = _candidate_store(tmp_path)
    automations = _FakeAutomations(_FakeBot())
    live = _FakeLive()
    with pytest.raises(ApplyError) as phrase:
        apply_candidate(
            store=store, automations=automations, live=live, bot_id="bot1",
            strategy_id="ema", candidate_version="1.1.0",
            confirmation="yes",
        )
    assert phrase.value.code == "CONFIRMATION_REQUIRED"

    with pytest.raises(ApplyError) as shadow:
        apply_candidate(
            store=store, automations=automations, live=live, bot_id="bot1",
            strategy_id="ema", candidate_version="1.1.0", mode="live",
            confirmation="APPLY SHADOW ema 1.1.0",
        )
    assert shadow.value.code == "SHADOW_ONLY"

    create_candidate(store, "ema", "1.0.0", {"name": "EMA revised"}, bump="minor")
    with pytest.raises(ApplyError) as no_bt:
        apply_candidate(
            store=store, automations=automations, live=live, bot_id="bot1",
            strategy_id="ema", candidate_version="1.1.0",
            confirmation="APPLY SHADOW ema 1.1.0",
        )
    assert no_bt.value.code == "BACKTEST_REQUIRED"


def test_the_library_route_creates_a_saved_schedulable_desk(monkeypatch):
    from types import SimpleNamespace

    from harness.routers import team as team_router

    captured: dict = {}

    class _Saved:
        def public(self) -> dict:
            payload = captured["payload"]
            return {
                "id": "aut_trading_firm",
                "name": payload["name"],
                "state": payload["state"],
                "action": payload["action"],
                "tags": payload["tags"],
            }

    class _Automation:
        def create(self, payload, created_by=None):
            captured["payload"] = payload
            captured["by"] = created_by
            return _Saved()

    monkeypatch.setattr(
        team_router, "service",
        SimpleNamespace(automation_service=lambda: _Automation()),
    )
    body = team_router.LibraryPresetDeskBody(
        variables={"strategy": "ema", "period": "90 days"},
        name="My Trading Firm",
    )
    result = team_router.create_library_desk("trading_firm", body, None)
    assert result["success"] is True
    payload = captured["payload"]
    assert captured["by"] == "operator"
    assert payload["name"] == "My Trading Firm"
    assert payload["tags"] == ["bot", "desk"]
    assert payload["trigger"] == {"type": "manual"}
    assert payload["action"]["type"] == "run_team"
    assert payload["action"]["config"]["team"]["id"] == "trading_firm"
    assert payload["action"]["objective"].startswith("Review ema over 90 days")


def test_create_desk_refuses_an_unknown_preset(monkeypatch):
    from types import SimpleNamespace

    from fastapi import HTTPException

    from harness.routers import team as team_router

    monkeypatch.setattr(team_router, "service", SimpleNamespace())
    with pytest.raises(HTTPException) as exc:
        team_router.create_library_desk(
            "no_such_preset", team_router.LibraryPresetDeskBody(), None,
        )
    assert exc.value.status_code == 404


async def test_the_journal_tool_reads_and_judges_in_one_call(monkeypatch):
    from harness import journal_tools
    from harness.trading_team import tools as team_tools

    async def _fake_request(method, path, body=None):
        assert method == "GET"
        return 200, {"trades": _rows(avg_r=0.4)}

    monkeypatch.setattr(journal_tools, "_journal_request", _fake_request)
    _text, data = await team_tools._journal_review_handler(
        {"strategyId": "ema", "strategyVersion": "1.0.0", "baseline": _baseline()},
        None,
    )
    assert data["source"]["kind"] == "journal"
    assert data["source"]["used"] == 40
    assert data["report"]["verdict"] == DEGRADED
    assert data["action"] == "PROPOSE_CHANGE"


def test_the_trading_firm_preset_is_valid_and_evidence_gated():
    preset = P.get_preset("trading_firm")
    assert preset is not None
    definition = P.render_preset(preset, strategy="ema", period="90 days")
    assert P.validate_definition(definition) == []
    assert {m.agent_id for m in definition.members} == {
        "trading-monitor", "trading-strategist", "trading-risk",
        "trading-auditor", "trading-manager",
    }
    ids = {s.id for s in definition.subtasks}
    assert {"observe", "diagnose", "strategy_review", "risk_review", "audit", "decision"} <= ids
    assert set(P.evidence_subtasks(definition)) == ids
    # A desk proposes; it never gets a second order path.
    for member in definition.members:
        assert "order_submit" not in (member.tools or []), member.agent_id


def test_the_rendered_preset_is_a_valid_saved_desk_automation():
    from harness.automation.model import AutomationDefinition
    from harness.automation.validation import is_valid, validate_automation

    preset = P.get_preset("trading_firm")
    team = P.render_preset(preset, strategy="ema", period="90 days")
    definition = AutomationDefinition(
        id="bot_trading_firm",
        name=team.name,
        version=1,
        state="active",
        trigger={"type": "manual"},
        action={
            "type": "run_team",
            "objective": team.objective,
            "config": {"teamId": team.id, "team": team.model_dump(by_alias=True)},
        },
        tags=["bot", "desk"],
        created_at="2026-12-03T00:00:00+00:00",
        updated_at="2026-12-03T00:00:00+00:00",
    )
    issues = validate_automation(definition)
    assert is_valid(issues), [issue.message for issue in issues if issue.severity == "error"]


def test_the_trading_firm_encodes_keep_as_the_default():
    preset = P.get_preset("trading_firm")
    definition = P.render_preset(preset, strategy="ema", period="90 days")
    blob = " ".join([definition.objective] + [m.instructions for m in definition.members])
    assert "KEEP" in blob
    assert "no strategy change is warranted" in blob
    assert "DEGRADED" in blob


def test_the_library_route_lists_and_runs_the_trading_firm(monkeypatch):
    import asyncio

    from harness.routers import team as team_router

    class _Run:
        def model_dump(self, by_alias: bool = True) -> dict:
            return {"id": "teamrun_x", "teamId": "trading_firm", "status": "PLANNING"}

    class _FakeTeam:
        def __init__(self) -> None:
            self.seen = None

        async def run(self, definition, model_settings=None):
            self.seen = definition
            return _Run()

    fake = _FakeTeam()
    monkeypatch.setattr(team_router, "_team", lambda: fake)

    listing = asyncio.run(team_router.list_library_presets(None))
    assert any(item["id"] == "trading_firm" for item in listing["presets"])

    body = team_router.LibraryPresetRunBody(
        variables={"strategy": "ema", "period": "90 days"},
    )
    result = asyncio.run(team_router.run_library_preset("trading_firm", body, None))
    assert result["success"] is True
    assert result["teamRun"]["teamId"] == "trading_firm"
    assert fake.seen.id == "trading_firm"
    assert "{strategy}" not in " ".join(s.objective for s in fake.seen.subtasks)
