"""Detailed QA across bot styles and execution modes.

Creates a catalogue of real trading-bot strategy styles (HFT scalper, quant
momentum, mean reversion, volatility trend, daily dual momentum) and drives the
REAL runner -> trial -> broker chain through shadow, demo and live envelopes.

Every observation is an assertion over the persisted decision/broker state, not
a mock of the runner. Synthetic bars prove wiring and safety only, never
profitability.
"""

from __future__ import annotations

import asyncio
import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from harness.automation import trading_runner
from harness.automation.tools import set_automation_service
from harness.automation.trading_runner import run_strategy
from harness.finance_guardrails.service import FinanceGuardrailService
from harness.mcp.approvals import ApprovalStore
from harness.persistence import AgentMemoryStore
from harness.quant import data as D
from harness.quant import engine as E
from harness.quant import fixtures as F
from harness.quant import strategy as S
from harness.quant.copilot import calculate_signals
from harness.quant.data_quality import inspect_bars
from harness.quant.live import LiveGateError, LiveStrategyService
from harness.quant.store import QuantStore
from harness.trade.adapter import TradingAdapter
from harness.trade.model import BrokerKind
from harness.trade.registry import register_kind
from harness.trade.service import BrokerService

VERSION = "1.0.0"
SIGNALS = {
    "long_entry", "short_entry", "long_exit", "short_exit", "none",
}

COND = lambda left, op, right: {  # noqa: E731 - terse fixture helper
    "left": left if isinstance(left, dict) else {"ref": left},
    "op": op,
    "right": right if isinstance(right, dict) else (
        {"ref": right} if isinstance(right, str) else {"value": right}
    ),
}


def _spec(strategy_id: str, name: str, primary: str, symbols: list[str],
          indicators: list[dict], entry_long: list[dict], exit_long: list[dict],
          *, entry_short: list[dict] | None = None,
          exit_short: list[dict] | None = None,
          stop: dict | None = None, target: dict | None = None,
          confirmation: list[str] | None = None) -> dict:
    entry: dict = {"long": {"conditions": entry_long}}
    if entry_short:
        entry["short"] = {"conditions": entry_short}
    exit_: dict = {"long": {"conditions": exit_long}}
    if exit_short:
        exit_["short"] = {"conditions": exit_short}
    if stop:
        exit_["stop_loss"] = stop
    if target:
        exit_["take_profit"] = target
    return {
        "strategy": {
            "id": strategy_id, "name": name, "version": VERSION,
            "description": f"QA style bot: {name}",
        },
        "universe": {"symbols": symbols},
        "timeframes": {"primary": primary, "confirmation": list(confirmation or [])},
        "indicators": indicators,
        "rules": {"entry": entry, "exit": exit_},
        "position_sizing": {"type": "percent_risk", "value": 0.5},
        "risk": {
            "max_position_pct": 10, "max_open_positions": 1,
            "max_daily_loss_pct": 3, "max_risk_per_trade_pct": 0.5,
            "allow_long": True, "allow_short": True,
        },
        "execution": {
            "commission": {"type": "none", "value": 0},
            "slippage": {"type": "percentage", "value": 0.001},
            "spread": {"type": "bps", "value": 1.2},
            "fill_at": "next_open",
        },
    }


def _styles() -> dict[str, dict]:
    return {
        "hft_scalper": _spec(
            "hft_scalper", "QA HFT 1m scalper", "1m", ["EURUSD"],
            [
                {"id": "ema_fast", "type": "ema", "params": {"period": 5}},
                {"id": "ema_slow", "type": "ema", "params": {"period": 13}},
                {"id": "rsi", "type": "rsi", "params": {"period": 14}},
                {"id": "atr", "type": "atr", "params": {"period": 14}},
            ],
            [COND("ema_fast", "cross_above", "ema_slow"),
             COND("rsi", ">", 50)],
            [COND("ema_fast", "cross_below", "ema_slow"),
             COND("rsi", "<", 45)],
            entry_short=[COND("ema_fast", "cross_below", "ema_slow"),
                         COND("rsi", "<", 50)],
            exit_short=[COND("ema_fast", "cross_above", "ema_slow"),
                        COND("rsi", ">", 55)],
            stop={"type": "atr", "value": 1.5},
            target={"type": "risk_reward", "value": 1.5},
        ),
        "quant_momentum": _spec(
            "quant_momentum", "QA quant momentum", "1h",
            ["AAAUSDT", "BBBUSDT"],
            [
                {"id": "fast", "type": "sma", "params": {"period": 10}},
                {"id": "slow", "type": "sma", "params": {"period": 30}},
                {"id": "roc", "type": "roc", "params": {"period": 5}},
                {"id": "atr", "type": "atr", "params": {"period": 14}},
            ],
            [COND("fast", "cross_above", "slow"), COND("roc", ">", 0.0)],
            [COND("fast", "cross_below", "slow")],
            entry_short=[COND("fast", "cross_below", "slow"),
                         COND("roc", "<", 0.0)],
            exit_short=[COND("fast", "cross_above", "slow")],
            stop={"type": "atr", "value": 2.0},
        ),
        "mean_reversion": _spec(
            "mean_reversion", "QA mean reversion", "15m", ["EURUSD"],
            [
                {"id": "rsi", "type": "rsi", "params": {"period": 14}},
                {"id": "sma", "type": "sma", "params": {"period": 20}},
                {"id": "atr", "type": "atr", "params": {"period": 14}},
            ],
            [COND("rsi", "<", 30)],
            [COND("rsi", ">", 55)],
            stop={"type": "atr", "value": 2.0},
        ),
        "vol_trend": _spec(
            "vol_trend", "QA volatility trend", "4h", ["GBPUSD"],
            [
                {"id": "ema", "type": "ema", "params": {"period": 20}},
                {"id": "atr", "type": "atr", "params": {"period": 14}},
            ],
            [COND("close", "cross_above", "ema")],
            [COND("close", "cross_below", "ema")],
            stop={"type": "atr", "value": 3.0},
        ),
        "dual_momentum": _spec(
            "dual_momentum", "QA daily dual momentum", "1d", ["AAPL"],
            [
                {"id": "fast", "type": "sma", "params": {"period": 20}},
                {"id": "slow", "type": "sma", "params": {"period": 100}},
                {"id": "roc", "type": "roc", "params": {"period": 20}},
            ],
            [COND("fast", ">", "slow"), COND("roc", ">", 0.0)],
            [COND("fast", "<", "slow")],
            stop={"type": "percent", "value": 5.0},
        ),
    }


STYLE_INTERVALS = {
    "hft_scalper": "1m", "quant_momentum": "1h", "mean_reversion": "15m",
    "vol_trend": "4h", "dual_momentum": "1d",
}
STYLE_FIXTURE = {
    "hft_scalper": "bull", "quant_momentum": "bull",
    "mean_reversion": "bear", "vol_trend": "bull", "dual_momentum": "bull",
}
ENTRY_FIELDS = (
    "botId", "botVersion", "strategyId", "strategyVersion", "mode", "tier",
    "barTs", "symbol", "signal", "action", "reason", "indicators", "risk",
    "outcome", "code", "orderId", "orderStatus", "warnings",
)


def _market_rows(style_id: str, symbols: list[str]) -> dict[str, list[dict]]:
    kind = STYLE_FIXTURE[style_id]
    minute = STYLE_INTERVALS[style_id]
    factor = {"1m": 1, "15m": 15, "1h": 60, "4h": 240, "1d": 1440}[minute]
    fn = {
        "bull": F.bull_market, "bear": F.bear_market,
        "sideways": F.sideways_market,
    }[kind]
    return {
        symbol: fn(symbol, n=260, interval_min=factor, seed=17 + i)
        for i, symbol in enumerate(symbols)
    }


def _market_dataset(style_id: str, symbols: list[str], rows_by_symbol: dict[str, list[dict]] | None = None):
    interval = STYLE_INTERVALS[style_id]
    rows_by_symbol = rows_by_symbol or _market_rows(style_id, symbols)
    return D.build_dataset({
        symbol: D.series_from_rows(symbol, interval, rows, source="synthetic")
        for symbol, rows in rows_by_symbol.items()
    })


def _entry_dataset(style_id: str, spec: dict, symbols: list[str], *, occurrence: int = 0):
    """Truncate the fixture at a real entry signal so the LAST bar is actionable."""
    parsed = S.parse_strategy(spec)
    rows = _market_rows(style_id, symbols)
    dataset = _market_dataset(style_id, symbols, rows)
    result = calculate_signals(parsed, dataset, symbols=symbols)
    entries = []
    for symbol in symbols:
        for point in result["signals"].get(symbol) or []:
            if str(point.get("signal") or "").endswith("_entry"):
                entries.append((symbol, int(point.get("index", 0))))
    assert entries, (
        f"{style_id} produced no entry signal on the {STYLE_FIXTURE[style_id]} fixture"
    )
    # The bot scans its first symbol unless dynamicSymbols is on, so truncate at
    # an entry for that symbol when one exists.
    primary_entries = [item for item in entries if item[0] == symbols[0]]
    if primary_entries:
        entries = primary_entries
    entries.sort(key=lambda item: item[1])
    if occurrence >= len(entries):
        occurrence = len(entries) - 1
    symbol, index = entries[occurrence]
    index = max(index, 40)
    return _market_dataset(
        style_id, symbols,
        {name: list(values[: index + 1]) for name, values in rows.items()},
    ), symbol


def _truncate(style_id: str, symbols: list[str], index: int):
    rows = _market_rows(style_id, symbols)
    return _market_dataset(
        style_id, symbols,
        {name: list(values[: index + 1]) for name, values in rows.items()},
    )


_CURRENT: dict[str, object] = {}


@pytest.fixture(autouse=True)
def _restore_dataset_gateway(monkeypatch):
    async def fake_dataset(_gateway, _spec, symbols=None, **_kwargs):
        return _CURRENT["dataset"]

    monkeypatch.setattr("harness.quant.live.dataset_from_strategy", fake_dataset)
    yield
    set_automation_service(None)


class QAAdapter(TradingAdapter):
    ENVIRONMENT_DISCRIMINATOR = "test-account-mode"
    kind = "qa-trade"
    ACCOUNT_MODE = "demo"
    SUBMIT_CALLS = 0
    POSITIONS: list[dict] = []
    CLOSE_FAILS = False
    CLOSE_PARTIAL = False
    POSITIONS_FAIL = False
    ACCOUNT: dict | None = None

    @classmethod
    def reset(cls, *, mode="demo"):
        cls.ACCOUNT_MODE = mode
        cls.SUBMIT_CALLS = 0
        cls.POSITIONS = []
        cls.CLOSE_FAILS = False
        cls.CLOSE_PARTIAL = False
        cls.POSITIONS_FAIL = False
        cls.ACCOUNT = None

    @classmethod
    def availability(cls):
        return True, None

    def probe(self):
        return {"available": True, "connected": True, "account": self._account(),
                "terminal": {"connected": True, "tradeAllowed": True}, "warnings": []}

    def _account(self):
        base = {
            "login": 7, "mode": self.ACCOUNT_MODE, "server": "Fake", "company": "Fake",
            "currency": "USD", "balance": 100_000.0, "equity": 100_000.0,
            "margin": 0.0, "marginFree": 100_000.0, "marginLevel": 0.0, "profit": 0.0,
            "leverage": 100, "marginMode": "hedging",
            "tradeAllowed": True, "expertAllowed": True,
        }
        if type(self).ACCOUNT is not None:
            base.update(type(self).ACCOUNT)
        return base

    def account(self):
        return self._account()

    def positions(self):
        if type(self).POSITIONS_FAIL:
            raise RuntimeError("position book offline")
        return list(type(self).POSITIONS)

    def orders(self):
        return []

    def quote(self, symbol):
        return {"symbol": symbol.upper(), "bid": 1.1, "ask": 1.1002,
                "spreadPoints": 2.0, "provider": "fake", "point": 0.0001}

    def order_preview(self, intent):
        return {
            "ok": True, "symbol": intent.symbol.upper(), "side": intent.side,
            "type": intent.order_type, "volume": intent.volume, "price": 1.1002,
            "notional": 1100.2, "margin": 11.0, "marginFree": 100_000.0,
            "spreadPoints": 2.0, "openPositions": len(type(self).POSITIONS),
            "account": self._account(), "terminalTradeAllowed": True,
            "quote": self.quote(intent.symbol), "retcode": 0,
            "retcodeName": "DONE", "reasons": [],
        }

    def submit_order(self, intent):
        type(self).SUBMIT_CALLS += 1
        position = {
            "ticket": 4242 + type(self).SUBMIT_CALLS,
            "symbol": intent.symbol.upper(), "side": intent.side,
            "volume": intent.volume, "price": 1.1002, "profit": 0.0,
            "magic": 7, "comment": "qa",
        }
        type(self).POSITIONS.append(position)
        return {
            "ok": True, "status": "FILLED", "symbol": intent.symbol.upper(),
            "side": intent.side, "type": intent.order_type, "volume": intent.volume,
            "price": 1.1002, "ticket": position["ticket"], "deal": 99,
            "retcode": 10009, "retcodeName": "DONE", "comment": "qa",
            "requestId": 1, "reasons": [], "account": self._account(),
        }

    def close_position(self, ticket, deviation=20, volume=None):
        if type(self).CLOSE_FAILS:
            raise RuntimeError("broker refused close")
        if type(self).CLOSE_PARTIAL:
            return {"ok": True, "ticket": ticket, "retcode": 10009,
                    "retcodeName": "DONE", "verified": True, "reasons": [],
                    "partial": True, "remainingVolume": 0.005,
                    "account": self._account()}
        type(self).POSITIONS = [p for p in type(self).POSITIONS if p["ticket"] != ticket]
        return {"ok": True, "ticket": ticket, "retcode": 10009,
                "retcodeName": "DONE", "verified": True, "reasons": [],
                "account": self._account()}

    def modify_position(self, ticket, stop_loss=None, take_profit=None):
        return {"ok": True, "ticket": ticket, "stopLoss": stop_loss or 0,
                "takeProfit": take_profit or 0, "retcode": 10009,
                "retcodeName": "DONE", "verified": True, "reasons": [],
                "account": self._account()}

    def cancel_order(self, ticket):
        return {"ok": True, "ticket": ticket, "retcode": 10009,
                "retcodeName": "DONE", "reasons": []}

    def cancel_all(self, magic):
        return {"ok": True, "magic": magic, "matched": 0, "cancelled": 0,
                "failed": 0, "results": []}

    def deals_since(self, since_ms):
        return []

    def bars(self, symbol, timeframe="M5", count=120):
        interval_min = {"M1": 1, "M5": 5, "M15": 15, "M30": 30,
                        "H1": 60, "H4": 240, "D1": 1440}.get(timeframe, 5)
        rows = F.bull_market(symbol, n=min(int(count), 160),
                             interval_min=interval_min)
        return {"symbol": symbol, "timeframe": timeframe, "count": len(rows),
                "bars": [{"time": r["timestamp"], "open": r["open"],
                          "high": r["high"], "low": r["low"],
                          "close": r["close"],
                          "tickVolume": r.get("volume", 1)} for r in rows]}


def _bot_definition(automation_id: str, *, mode="demo", tier="l1",
                    symbols=None, cooldown_s=0, max_open_positions=1,
                    max_daily_loss_pct=3.0, max_orders=4,
                    max_margin_per_order=100.0, volume=0.01,
                    stop_loss_points=30, take_profit_points=45):
    symbols = symbols or ["EURUSD"]
    return SimpleNamespace(
        id=automation_id,
        version=1,
        action=SimpleNamespace(type="run_strategy", config={
            "strategyId": "s", "strategyVersion": VERSION, "mode": mode,
            "connectionId": "brk_1", "symbols": symbols,
            "dynamicSymbols": False, "timeframe": "M1", "volume": volume,
            "stopLossPoints": stop_loss_points,
            "takeProfitPoints": take_profit_points,
            "maxOrdersPerDay": max_orders, "session": None,
            "trialId": "live_1", "dryRun": False, "consent": None,
        }),
        execution_authority=SimpleNamespace(
            tier=tier, appetite="normal", sizing_mode="risk_based",
            require_stop=True, max_open_positions=max_open_positions,
            max_margin_per_order=max_margin_per_order, cooldown_s=cooldown_s,
            max_daily_loss_pct=max_daily_loss_pct, auto_mode=True, auto_renew=True,
        ),
    )


class _AutomationService:
    def __init__(self, definition):
        self._definition = definition

    def get(self, bot_id):
        return self._definition if bot_id == self._definition.id else None

    def update(self, *_args, **_kwargs):
        raise AssertionError("QA fake does not mutate definitions")


def _broker(tmp_path, *, mode="demo"):
    store = AgentMemoryStore(os.path.join(str(tmp_path), "qa-broker.db"))
    approvals = ApprovalStore(store)
    guardrails = FinanceGuardrailService(store, approvals=approvals)
    register_kind(
        BrokerKind(id="qa-trade", label="QA trade", auth="attach",
                   execution=True, execution_modes=("demo", "live")),
        QAAdapter,
        replace=True,
    )
    service = BrokerService(store, approvals=approvals, guardrails=guardrails)
    service.create_connection(
        kind="qa-trade", label="QA demo" if mode == "demo" else "QA live",
        mode=mode, config={"maxMargin": 500, "magic": 7},
    )
    return service


def _build_env(tmp_path, style_id: str, spec: dict, *, mode="demo",
               automation_id="aut_qa", symbols=None, tier=None,
               cooldown_s=0, max_open_positions=1, max_orders=4,
               max_margin=100.0, max_daily_loss_pct=3.0,
               volume=0.01, stop_loss_points=30, take_profit_points=45,
               dynamic_symbols=False, dry_run=False,
               consent=None, definition=None):
    symbols = symbols or list(spec["universe"]["symbols"])
    QAAdapter.reset(mode="demo" if mode in ("demo", "shadow") else "real")
    ams = AgentMemoryStore(os.path.join(str(tmp_path), "qa-quant.db"))
    store = QuantStore(ams, artifact_root=str(tmp_path / "art"))
    parsed = S.parse_strategy(spec)
    store.save_strategy(parsed)
    approval = store.request_approval(style_id, VERSION)
    store.decide_approval(approval["id"], approve=True)
    dataset = _market_dataset(style_id, symbols)
    backtest = E.run_backtest(parsed, dataset, E.BacktestConfig())
    store.save_experiment(backtest, strategy_id=style_id,
                          strategy_version=VERSION, kind="backtest")

    if definition is None:
        definition = _bot_definition(
            automation_id, mode=mode, tier=tier or ("l1" if mode == "demo" else "l0"),
            symbols=symbols, cooldown_s=cooldown_s,
            max_open_positions=max_open_positions, max_orders=max_orders,
            max_margin_per_order=max_margin,
            max_daily_loss_pct=max_daily_loss_pct,
            volume=volume, stop_loss_points=stop_loss_points,
            take_profit_points=take_profit_points,
        )
    definition.action.config["strategyId"] = style_id
    definition.action.config["strategyVersion"] = VERSION
    definition.action.config["mode"] = mode
    definition.action.config["symbols"] = symbols
    definition.action.config["dynamicSymbols"] = dynamic_symbols
    definition.action.config["dryRun"] = dry_run
    definition.action.config["timeframe"] = {
        "1m": "M1", "15m": "M15", "1h": "H1", "4h": "H4", "1d": "D1",
    }[STYLE_INTERVALS[style_id]]
    if consent is None and mode != "shadow":
        consent = {
            "version": 1, "kind": "standing", "modes": [mode],
            "grantedAt": "2026-01-01T00:00:00Z",
            "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
            "autoRenew": True,
            "limits": {
                "symbols": symbols, "maxOrdersPerDay": max_orders,
                "maxMarginPerOrder": max_margin,
                "maxOpenPositions": max_open_positions,
            },
            "phrase": "QA standing consent",
        }
    if consent is not None:
        definition.action.config["consent"] = consent
    set_automation_service(_AutomationService(definition))

    broker = None
    connection_id = ""
    if mode != "shadow":
        broker = _broker(tmp_path, mode=mode)
        connection_id = broker.list_connections()[0]["id"]
        definition.action.config["connectionId"] = connection_id
        label = broker.get_connection(connection_id)["label"]
        if mode == "live":
            broker.arm_connection(connection_id, confirmation="ARM LIVE 7", ttl_seconds=3600)
        confirmation = (
            f"LIVE TRIAL {style_id} {VERSION}" if mode == "live"
            else f"MANDATE DEMO {label}"
        )
        live = LiveStrategyService(store, broker=broker)
        trial = live.prepare(
            strategy_id=style_id, version=VERSION,
            connection_id=connection_id, symbols=symbols, mode=mode,
            timeframe=definition.action.config["timeframe"],
            volume=volume, stop_loss_points=stop_loss_points,
            take_profit_points=take_profit_points,
            max_orders=max_orders, max_margin=max_margin,
            ttl_seconds=3600, confirmation=confirmation,
            bot_id=automation_id, bot_version=1, automation_id=automation_id,
            standing_consent=consent is not None and not str(confirmation or "").strip(),
        )
    else:
        live = LiveStrategyService(store)
        trial = live.prepare(
            strategy_id=style_id, version=VERSION, symbols=symbols,
            mode="shadow", timeframe=definition.action.config["timeframe"],
            volume=volume, stop_loss_points=stop_loss_points,
            take_profit_points=take_profit_points,
            max_orders=max_orders, max_margin=max_margin,
            bot_id=automation_id, bot_version=1, automation_id=automation_id,
        )
    definition.action.config["trialId"] = trial["id"]
    service = SimpleNamespace(
        quant_store=store, live_strategy=live, brokers=broker,
        server_market_gateway=lambda: None,
    )
    return SimpleNamespace(
        store=store, broker=broker, live=live, trial=trial,
        definition=definition, service=service, connection_id=connection_id,
        symbols=symbols,
    )


def _clock_at_last_bar(dataset, symbol=None, *, offset_seconds=30):
    series = dataset.series[symbol] if symbol else next(iter(dataset.series.values()))
    raw = series.timestamps[-1]
    moment = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment + timedelta(seconds=offset_seconds)


async def _run(env, dataset, *, now=None, run_id="run_qa", execution_id="exec_qa"):
    _CURRENT["dataset"] = dataset
    original = trading_runner._now
    if now is not None:
        trading_runner._now = lambda: now
    try:
        return await run_strategy(
            env.service, env.definition, run_id=run_id, execution_id=execution_id,
        )
    finally:
        trading_runner._now = original


# ── 1. Strategy style catalogue: real specs, signals, backtests ──────────────


@pytest.mark.parametrize("style_id", list(_styles()))
def test_every_bot_style_parses_signals_and_backtests(style_id):
    spec = _styles()[style_id]
    parsed = S.parse_strategy(spec)
    symbols = list(spec["universe"]["symbols"])
    dataset = _market_dataset(style_id, symbols)
    result = calculate_signals(parsed, dataset, symbols=symbols)
    for symbol in symbols:
        points = result["signals"].get(symbol) or []
        for point in points:
            assert str(point.get("signal")) in SIGNALS, point
            for name, value in (point.get("indicators") or {}).items():
                if isinstance(value, (int, float)):
                    assert value == value, f"{style_id}: {name} is NaN"
    backtest = E.run_backtest(parsed, dataset, E.BacktestConfig())
    assert backtest.status == "OK", f"{style_id} backtest status {backtest.status}"
    assert backtest.metrics, f"{style_id} backtest returned no metrics"
    # Our fixtures are chosen so each style actually fires on its regime.
    signals = {
        str(p.get("signal"))
        for points in result["signals"].values() for p in points
    }
    assert any(signal.endswith("_entry") for signal in signals), (
        f"{style_id} never produced an entry on its fixture: {signals}"
    )


# ── 2. Shadow mode: every style decides, nothing is sent ────────────────────


@pytest.mark.parametrize("style_id", list(_styles()))
@pytest.mark.asyncio
async def test_shadow_mode_for_every_style_records_a_preview_and_sends_nothing(
    tmp_path, style_id,
):
    spec = _styles()[style_id]
    symbols = list(spec["universe"]["symbols"])
    env = _build_env(tmp_path, style_id, spec, mode="shadow", symbols=symbols)
    dataset, active = _entry_dataset(style_id, spec, symbols)
    result = await _run(env, dataset, now=_clock_at_last_bar(dataset))
    decision = result.detail["decision"]
    assert set(decision) == set(ENTRY_FIELDS)
    assert result.state == "completed", result.output
    assert decision["outcome"] == "preview"
    assert decision["code"] == "SHADOW"
    assert decision["action"] in ("buy", "sell")
    assert decision["symbol"] in symbols
    assert decision["strategyId"] == style_id
    assert env.broker is None
    assert env.live.get(env.trial["id"])["ordersUsed"] == 0
    assert env.live.get(env.trial["id"])["status"] == "ready"


# ── 3. Demo mode: every style fills once, attributed, never twice per bar ───


@pytest.mark.parametrize("style_id", list(_styles()))
@pytest.mark.asyncio
async def test_demo_mode_for_every_style_places_one_attributed_order(
    tmp_path, style_id,
):
    spec = _styles()[style_id]
    symbols = list(spec["universe"]["symbols"])
    env = _build_env(tmp_path, style_id, spec, mode="demo", symbols=symbols)
    dataset, active = _entry_dataset(style_id, spec, symbols)
    now = _clock_at_last_bar(dataset)
    first = await _run(env, dataset, now=now, run_id="r1", execution_id="e1")
    decision = first.detail["decision"]
    assert first.state == "completed", first.output
    assert decision["outcome"] in ("filled", "placed"), decision
    assert decision["action"] in ("buy", "sell")
    assert QAAdapter.SUBMIT_CALLS == 1
    ledger = env.broker.ledger_orders(env.connection_id, automation_id="aut_qa")
    assert len(ledger) == 1
    assert ledger[0]["automationId"] == "aut_qa"
    assert env.live.get(env.trial["id"])["ordersUsed"] == 1

    second = await _run(env, dataset, now=now, run_id="r2", execution_id="e2")
    assert QAAdapter.SUBMIT_CALLS == 1, "the same closed bar must never double-fill"
    assert second.detail["decision"]["outcome"] in ("skipped", "none", "refused")
    assert second.detail["decision"]["code"] in (
        "POSITION_ALREADY_OPEN", "BAR_ALREADY_PROCESSED",
    )


# ── 4. Live mode: L1 refused, L2 fills exactly once, disarmed refuses ────────


@pytest.mark.asyncio
async def test_live_mode_refuses_l1_before_any_broker_contact(tmp_path):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    env = _build_env(tmp_path, style_id, spec, mode="shadow")
    env.definition.action.config["mode"] = "live"
    env.definition.action.config["connectionId"] = "brk_live"
    env.definition.action.config["consent"] = {
        "version": 1, "kind": "standing", "modes": ["live"],
        "grantedAt": "2026-01-01T00:00:00Z",
        "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
        "autoRenew": True,
        "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 4,
                   "maxMarginPerOrder": 100, "maxOpenPositions": 1},
        "phrase": "QA live consent",
    }
    env.definition.execution_authority.tier = "l1"
    dataset, _ = _entry_dataset(style_id, spec, list(spec["universe"]["symbols"]))
    result = await _run(env, dataset, now=_clock_at_last_bar(dataset))
    assert result.state == "blocked"
    assert result.detail["decision"]["code"] == "BOT_TIER_REQUIRED"
    assert QAAdapter.SUBMIT_CALLS == 0


@pytest.mark.asyncio
async def test_live_mode_l2_fills_once_then_stops_when_disarmed(
    tmp_path, monkeypatch,
):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    definition = _bot_definition("aut_qa", mode="live", tier="l2")
    monkeypatch.setattr(
        "harness.trade.authority.bot_definition", lambda _id: definition,
    )
    monkeypatch.setattr("harness.trade.proof.live_proof_gap", lambda *_a, **_k: None)
    monkeypatch.setattr("harness.trade.ramp.ramp_gap", lambda *_a, **_k: None)
    env = _build_env(
        tmp_path, style_id, spec, mode="live", tier="l2",
        definition=definition,
        consent={
            "version": 1, "kind": "standing", "modes": ["live"],
            "grantedAt": "2026-01-01T00:00:00Z",
            "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
            "autoRenew": True,
            "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 4,
                       "maxMarginPerOrder": 100, "maxOpenPositions": 1},
            "phrase": "MANDATE LIVE QA live",
        },
    )
    dataset, _ = _entry_dataset(style_id, spec, ["EURUSD"])
    now = _clock_at_last_bar(dataset)
    first = await _run(env, dataset, now=now)
    assert first.state == "completed", first.output
    assert first.detail["decision"]["outcome"] in ("filled", "placed")
    assert QAAdapter.SUBMIT_CALLS == 1
    ledger = env.broker.ledger_orders(env.connection_id, automation_id="aut_qa")
    assert len(ledger) == 1

    # A second bot/bar after the connection is disarmed must refuse before adapter.
    env.broker.disarm_connection(env.connection_id)
    QAAdapter.POSITIONS = []
    later, _ = _entry_dataset(style_id, spec, ["EURUSD"], occurrence=1)
    result = await _run(env, later, now=_clock_at_last_bar(later))
    assert result.state == "blocked", result.output
    assert result.detail["decision"]["code"] == "LIVE_NOT_ARMED"
    assert QAAdapter.SUBMIT_CALLS == 1


# ── 5. Per-bot isolation, caps, failure modes ────────────────────────────────


@pytest.mark.asyncio
async def test_two_bots_on_the_same_strategy_and_bar_both_trade(tmp_path, monkeypatch):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    spec = dict(spec)
    spec["universe"] = {"symbols": ["EURUSD", "GBPUSD"]}
    # A simple always-long rule so the SAME closed bar is actionable on both
    # symbols; the point under test is per-bot claim isolation, not the signal.
    spec["rules"] = {
        "entry": {"long": {"conditions": [
            {"left": {"ref": "close"}, "op": ">", "right": {"value": 0}},
        ]}},
        "exit": {},
    }
    # Prepare bot A and bot B on one shared store/broker, same strategy version.
    QAAdapter.reset()
    ams = AgentMemoryStore(os.path.join(str(tmp_path), "shared.db"))
    store = QuantStore(ams, artifact_root=str(tmp_path / "art"))
    parsed = S.parse_strategy(spec)
    store.save_strategy(parsed)
    approval = store.request_approval(style_id, VERSION)
    store.decide_approval(approval["id"], approve=True)
    dataset = _market_dataset(style_id, ["EURUSD", "GBPUSD"])
    store.save_experiment(
        E.run_backtest(parsed, dataset, E.BacktestConfig()),
        strategy_id=style_id, strategy_version=VERSION, kind="backtest",
    )
    broker = _broker(tmp_path, mode="demo")
    connection_id = broker.list_connections()[0]["id"]
    label = broker.get_connection(connection_id)["label"]
    live = LiveStrategyService(store, broker=broker)

    defs = {}
    trials = {}
    for bot_id, symbol in (("aut_a", "EURUSD"), ("aut_b", "GBPUSD")):
        definition = _bot_definition(
            bot_id, mode="demo", tier="l1", symbols=[symbol],
            max_open_positions=2,
            max_margin_per_order=100.0,
        )
        definition.action.config["strategyId"] = style_id
        definition.action.config["strategyVersion"] = VERSION
        definition.action.config["timeframe"] = "M1"
        definition.action.config["consent"] = {
            "version": 1, "kind": "standing", "modes": ["demo"],
            "grantedAt": "2026-01-01T00:00:00Z",
            "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
            "autoRenew": True,
            "limits": {"symbols": [symbol], "maxOrdersPerDay": 4,
                       "maxMarginPerOrder": 100, "maxOpenPositions": 2},
            "phrase": f"MANDATE DEMO {label}",
        }
        defs[bot_id] = definition
        set_automation_service(_AutomationService(definition))
        trials[bot_id] = live.prepare(
            strategy_id=style_id, version=VERSION,
            connection_id=connection_id, symbols=[symbol], mode="demo",
            timeframe="M1", volume=0.01, stop_loss_points=30,
            take_profit_points=45, max_orders=4, max_margin=100,
            ttl_seconds=3600, confirmation=f"MANDATE DEMO {label}",
            bot_id=bot_id, bot_version=1, automation_id=bot_id,
        )
        definition.action.config["connectionId"] = connection_id
        definition.action.config["trialId"] = trials[bot_id]["id"]

    async def fake_dataset(_gateway, _spec, symbols=None, **_kwargs):
        # Return the shared series for whichever symbol was requested.
        return dataset

    monkeypatch.setattr("harness.quant.live.dataset_from_strategy", fake_dataset)
    now = _clock_at_last_bar(dataset, "EURUSD")
    _CURRENT["dataset"] = dataset
    results = {}
    for bot_id in ("aut_a", "aut_b"):
        set_automation_service(_AutomationService(defs[bot_id]))
        service = SimpleNamespace(
            quant_store=store, live_strategy=live, brokers=broker,
            server_market_gateway=lambda: None,
        )
        original = trading_runner._now
        trading_runner._now = lambda: now
        try:
            results[bot_id] = await run_strategy(
                service, defs[bot_id], run_id=bot_id, execution_id=bot_id,
            )
        finally:
            trading_runner._now = original
    for bot_id, result in results.items():
        assert result.state == "completed", (bot_id, result.output)
        assert result.detail["decision"]["outcome"] in ("filled", "placed"), (
            bot_id, result.detail["decision"],
        )
    assert QAAdapter.SUBMIT_CALLS == 2, results
    assert len(broker.ledger_orders(connection_id, automation_id="aut_a")) == 1
    assert len(broker.ledger_orders(connection_id, automation_id="aut_b")) == 1


@pytest.mark.asyncio
async def test_multi_symbol_bot_cannot_exceed_open_position_cap(tmp_path):
    style_id = "quant_momentum"
    spec = _styles()[style_id]
    spec = {**spec, "universe": {"symbols": ["EURUSD"]}}
    env = _build_env(
        tmp_path, style_id, spec, mode="demo",
        symbols=["EURUSD"], max_open_positions=1,
    )
    dataset, active = _entry_dataset(style_id, spec, ["EURUSD"])
    # Simulate an already-open position on another symbol (account-wide cap).
    QAAdapter.POSITIONS = [{
        "ticket": 9001, "symbol": "USDJPY", "side": "buy", "volume": 0.01,
        "price": 150.0, "profit": 0.0, "magic": 7, "comment": "existing",
    }]
    result = await _run(env, dataset, now=_clock_at_last_bar(dataset))
    assert QAAdapter.SUBMIT_CALLS == 0, result.detail["decision"]
    assert result.detail["decision"]["outcome"] == "refused"
    assert result.detail["decision"]["code"] == "RISK_REFUSED"


@pytest.mark.asyncio
async def test_positions_read_failure_fails_closed(tmp_path):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    env = _build_env(tmp_path, style_id, spec, mode="demo")
    dataset, _ = _entry_dataset(style_id, spec, ["EURUSD"])
    QAAdapter.POSITIONS_FAIL = True
    result = await _run(env, dataset, now=_clock_at_last_bar(dataset))
    assert QAAdapter.SUBMIT_CALLS == 0
    decision = result.detail["decision"]
    assert decision["code"] == "POSITIONS_UNAVAILABLE"
    assert decision["outcome"] == "refused"


@pytest.mark.asyncio
async def test_daily_order_cap_holds_across_mandate_renewal(tmp_path):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    env = _build_env(
        tmp_path, style_id, spec, mode="demo", max_orders=2,
        consent={
            "version": 1, "kind": "standing", "modes": ["demo"],
            "grantedAt": "2026-01-01T00:00:00Z",
            "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
            "autoRenew": True,
            "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 2,
                       "maxMarginPerOrder": 100, "maxOpenPositions": 1},
            "phrase": "MANDATE DEMO QA demo",
        },
    )
    for run_no, run_id in enumerate(("r1", "r2", "r3")):
        QAAdapter.POSITIONS = []
        dataset, _ = _entry_dataset(style_id, spec, ["EURUSD"], occurrence=run_no)
        result = await _run(
            env, dataset,
            now=_clock_at_last_bar(dataset, offset_seconds=run_no + 1),
            run_id=run_id, execution_id=run_id,
        )
        if run_no < 2:
            assert result.detail["decision"]["outcome"] in ("filled", "placed"), (
                run_no, result.output,
            )
        else:
            assert QAAdapter.SUBMIT_CALLS == 2, "daily cap must block the third order"
            decision = result.detail["decision"]
            assert decision["outcome"] == "refused"
            assert decision["code"] == "BOT_DAILY_ORDER_LIMIT"


@pytest.mark.asyncio
async def test_cooldown_is_enforced_for_demo_bots(tmp_path):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    env = _build_env(
        tmp_path, style_id, spec, mode="demo", cooldown_s=3600,
    )
    first_ds, _ = _entry_dataset(style_id, spec, ["EURUSD"], occurrence=0)
    first = await _run(env, first_ds, now=_clock_at_last_bar(first_ds))
    assert first.detail["decision"]["outcome"] in ("filled", "placed")
    QAAdapter.POSITIONS = []
    second_ds, _ = _entry_dataset(style_id, spec, ["EURUSD"], occurrence=1)
    second = await _run(
        env, second_ds, now=_clock_at_last_bar(second_ds, offset_seconds=100),
        run_id="r2", execution_id="e2",
    )
    assert QAAdapter.SUBMIT_CALLS == 1
    assert second.detail["decision"]["outcome"] == "refused"
    assert second.detail["decision"]["code"] == "COOLDOWN_ACTIVE"


@pytest.mark.asyncio
async def test_kill_switch_records_the_right_code_and_does_not_kill_other_bots(
    tmp_path,
):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    env = _build_env(
        tmp_path, style_id, spec, mode="demo", max_daily_loss_pct=3.0,
    )
    # First run seeds the day-start equity at 100k.
    first_ds, _ = _entry_dataset(style_id, spec, ["EURUSD"], occurrence=0)
    first = await _run(env, first_ds, now=_clock_at_last_bar(first_ds))
    assert first.detail["decision"]["outcome"] in ("filled", "placed")
    QAAdapter.POSITIONS = []
    # Equity drops 10%: the bot's own daily loss brake must fire.
    QAAdapter.ACCOUNT = {"equity": 90_000.0, "balance": 100_000.0}
    second_ds, _ = _entry_dataset(style_id, spec, ["EURUSD"], occurrence=1)
    second = await _run(
        env, second_ds, now=_clock_at_last_bar(second_ds, offset_seconds=30),
        run_id="r2", execution_id="e2",
    )
    assert QAAdapter.SUBMIT_CALLS == 1
    decision = second.detail["decision"]
    assert decision["outcome"] == "refused"
    assert decision["code"] == "DAILY_LOSS_LIMIT", decision
    assert env.live.get(env.trial["id"])["status"] == "stopped"
    # The strategy runner control stays running: another trial of the same
    # strategy version is not collaterally paused.
    assert env.live._runner.control(style_id, VERSION) == "running"


@pytest.mark.asyncio
async def test_stopped_trial_reports_trading_stopped_not_broker_unavailable(tmp_path):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    env = _build_env(tmp_path, style_id, spec, mode="demo")
    dataset, _ = _entry_dataset(style_id, spec, ["EURUSD"])
    env.live.stop(env.trial["id"])
    result = await _run(env, dataset, now=_clock_at_last_bar(dataset))
    assert result.detail["decision"]["outcome"] == "refused"
    assert result.detail["decision"]["code"] == "TRADING_STOPPED"
    assert QAAdapter.SUBMIT_CALLS == 0


def test_intraday_weekend_gap_is_market_closure_not_dirty_data():
    """500 M5 bars on a Tuesday cross the weekend; that is not a data bug."""
    start = datetime(2026, 12, 11, 20, 0, tzinfo=timezone.utc)  # Friday
    bars = []
    price = 1.07
    for i in range(12):  # Friday 20:00-20:55 UTC (5m bars)
        when = start + timedelta(minutes=5 * i)
        bars.append({"timestamp": when.isoformat(), "open": price, "high": price + 0.001,
                     "low": price - 0.001, "close": price, "volume": 1})
    sunday = datetime(2026, 12, 13, 22, 0, tzinfo=timezone.utc)
    for i in range(12):  # Sunday 22:00-22:55 UTC
        when = sunday + timedelta(minutes=5 * i)
        bars.append({"timestamp": when.isoformat(), "open": price, "high": price + 0.001,
                     "low": price - 0.001, "close": price, "volume": 1})
    report = inspect_bars(bars, interval="5m", symbol="EURUSD")
    assert report["gate"]["allowed"], report["critical"]
    assert all(g["classification"] == "weekend" for g in report["gaps"]), report["gaps"]


def test_intraday_midweek_gap_is_still_critical():
    start = datetime(2026, 12, 15, 0, 0, tzinfo=timezone.utc)  # Tuesday
    bars = []
    for i in list(range(40)) + list(range(60, 100)):
        when = start + timedelta(minutes=5 * i)
        bars.append({"timestamp": when.isoformat(), "open": 1.07, "high": 1.071,
                     "low": 1.069, "close": 1.07, "volume": 1})
    report = inspect_bars(bars, interval="5m", symbol="EURUSD")
    assert not report["gate"]["allowed"]
    assert any("gap ratio" in reason for reason in report["critical"])


@pytest.mark.asyncio
async def test_live_signal_prefers_clean_broker_bars_over_dirty_gateway(monkeypatch):
    """A dirty gateway series must not hide clean broker bars (and vice versa)."""
    spec = S.parse_strategy(_styles()["hft_scalper"])
    dirty_rows = [
        {"timestamp": "2026-12-09", "open": 1.08, "high": 1.08, "low": 1.08,
         "close": 1.08, "volume": 0},
        {"timestamp": "2026-12-15", "open": 1.07, "high": 1.07, "low": 1.07,
         "close": 1.07, "volume": 0},
    ]
    dirty = D.build_dataset({
        "EURUSD": D.series_from_rows("EURUSD", "1m", dirty_rows, source="gateway-cache"),
    })
    clean_rows = F.bull_market("EURUSD", n=120, interval_min=1)
    clean = D.build_dataset({
        "EURUSD": D.series_from_rows("EURUSD", "1m", clean_rows, source="broker:mt5"),
    })

    async def fake_gateway(*_args, **_kwargs):
        return dirty

    monkeypatch.setattr("harness.quant.live.dataset_from_strategy", fake_gateway)

    class DummyLive:
        def _broker_dataset(self, trial, target, strategy):
            return clean

    resolved = await LiveStrategyService._resolve_dataset(
        DummyLive(), {"connectionId": "brk"}, "EURUSD", spec, None,
    )
    assert resolved is clean
    assert resolved.series["EURUSD"].source == "broker:mt5"

    class DirtyBroker(DummyLive):
        def _broker_dataset(self, trial, target, strategy):
            return dirty

    with pytest.raises(LiveGateError) as exc:
        await LiveStrategyService._resolve_dataset(
            DirtyBroker(), {"connectionId": "brk"}, "EURUSD", spec, None,
        )
    assert exc.value.code == "DATA_QUALITY_BLOCKED"
    assert "gateway" in exc.value.detail and "broker" in exc.value.detail


@pytest.mark.asyncio
async def test_live_signal_prefers_fresh_broker_bars_over_stale_gateway_cache(monkeypatch):
    """A clean but stale gateway series must not beat the broker's live bars."""
    spec = S.parse_strategy(_styles()["hft_scalper"])
    now = datetime.now(timezone.utc)
    stale_rows = F.bull_market(
        "EURUSD", n=120, interval_min=1,
        start_time=now - timedelta(days=2, minutes=120),
    )
    fresh_rows = F.bull_market(
        "EURUSD", n=120, interval_min=1,
        start_time=now - timedelta(minutes=121),
    )
    stale = D.build_dataset({
        "EURUSD": D.series_from_rows("EURUSD", "1m", stale_rows, source="cache"),
    })
    fresh = D.build_dataset({
        "EURUSD": D.series_from_rows("EURUSD", "1m", fresh_rows, source="broker:mt5"),
    })

    async def fake_gateway(*_args, **_kwargs):
        return stale

    monkeypatch.setattr("harness.quant.live.dataset_from_strategy", fake_gateway)

    class DummyLive:
        def _broker_dataset(self, trial, target, strategy):
            return fresh

    resolved = await LiveStrategyService._resolve_dataset(
        DummyLive(), {"connectionId": "brk"}, "EURUSD", spec, None,
    )
    assert resolved is fresh
    assert resolved.series["EURUSD"].source == "broker:mt5"


@pytest.mark.asyncio
async def test_failed_close_is_not_reported_as_filled(tmp_path):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    env = _build_env(tmp_path, style_id, spec, mode="demo")
    env.live._update(env.trial["id"], status="running")
    QAAdapter.POSITIONS = [{
        "ticket": 123, "symbol": "EURUSD", "side": "buy", "volume": 0.01,
        "price": 1.1, "profit": 0.0, "magic": 7,
    }]
    QAAdapter.CLOSE_FAILS = True
    # A close signal: use a precomputed long_exit payload on the live service.
    dataset, _ = _entry_dataset(style_id, spec, ["EURUSD"])
    _CURRENT["dataset"] = dataset
    signal = {
        "symbol": "EURUSD", "signal": "long_exit", "action": "close",
        "reason": "opposite cross", "bar": dataset.series["EURUSD"].timestamps[-1],
        "indicators": {},
    }
    result = await env.live.run_once(
        env.trial["id"], precomputed_signal=signal, automation_id="aut_qa",
    )
    assert result.get("code") == "CLOSE_REFUSED"
    assert result["closed"] and result["closed"][0]["status"] == "ERROR"

# -- 6. Agentic trading leash (demo agent bots) -------------------------------


def _agent_leash_fixture(monkeypatch, *, tier="l1", positions_ok=True,
                         recent=None, authority_overrides=None):
    from harness.trade import authority as authority_mod

    authority = SimpleNamespace(
        tier=tier, appetite="normal", sizing_mode="risk_based",
        require_stop=True, max_open_positions=1, max_margin_per_order=100,
        # sizing_mode is overridable through authority_overrides below.
        cooldown_s=3600, max_daily_loss_pct=3.0, auto_mode=True, auto_renew=True,
    )
    for key, value in (authority_overrides or {}).items():
        setattr(authority, key, value)
    definition = SimpleNamespace(
        id="aut_agent_qa", version=2,
        action=SimpleNamespace(type="run_agent", config={
            "mode": "demo", "maxOrdersPerDay": 2,
            "consent": {
                "version": 1, "kind": "standing", "modes": ["demo"],
                "grantedAt": "2026-01-01T00:00:00Z",
                "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
                "autoRenew": True,
                "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 2,
                           "maxMarginPerOrder": 100, "maxOpenPositions": 2},
                "phrase": "MANDATE DEMO QA demo",
            },
        }),
        execution_authority=authority,
    )
    monkeypatch.setattr(authority_mod, "bot_definition", lambda _id: definition)
    service = SimpleNamespace(
        _connection=lambda cid: SimpleNamespace(id=cid, config={}),
        _magic=lambda _conn: 7,
        positions=lambda _cid: (
            {"available": True, "data": []} if positions_ok
            else {"available": False, "data": None}
        ),
        ledger_orders=lambda _cid, limit=200, automation_id="": list(recent or []),
    )
    return service


def test_agent_bot_demo_order_enforces_the_full_leash(monkeypatch):
    from harness.trade.authority import check_bot_order

    intent = {"symbol": "EURUSD", "side": "buy", "volume": 0.01,
              "stopLoss": 1.08}
    cases = [
        ({"tier": "l0"}, {}, "BOT_TIER_INSUFFICIENT"),
        ({"tier": "l1"}, {"intent": {"symbol": "EURUSD", "side": "buy",
                                     "volume": 0.01}}, "STOP_REQUIRED"),
        ({"positions_ok": False}, {}, "POSITIONS_UNAVAILABLE"),
        ({"recent": [{
            "createdAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "automationId": "aut_agent_qa"}]},
         {}, "COOLDOWN_ACTIVE"),
        ({"recent": [
            {"createdAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
             "automationId": "aut_agent_qa"},
            {"createdAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
             "automationId": "aut_agent_qa"},
        ]},
         {"authority_overrides": {"cooldown_s": 0}}, "BOT_DAILY_ORDER_LIMIT"),
    ]
    for fixture_kwargs, overrides, expected in cases:
        options = {**fixture_kwargs, **overrides}
        tier = options.pop("tier", "l1")
        positions_ok = options.pop("positions_ok", True)
        recent = options.pop("recent", None)
        authority_overrides = options.pop("authority_overrides", None)
        payload = options.pop("intent", intent)
        service = _agent_leash_fixture(
            monkeypatch, tier=tier, positions_ok=positions_ok, recent=recent,
            authority_overrides=authority_overrides,
        )
        refusal = check_bot_order(
            service, automation_id="aut_agent_qa", connection_id="brk_demo",
            mode="demo", intent=payload,
        )
        assert refusal is not None, expected
        assert refusal[1]["reason"] == expected, (expected, refusal)

    service = _agent_leash_fixture(monkeypatch)
    assert check_bot_order(
        service, automation_id="aut_agent_qa", connection_id="brk_demo",
        mode="demo", intent=intent,
    ) is None


def test_agent_bot_selects_only_its_own_bot_pinned_mandate():
    from harness.trade.tools import _select_mandate

    service = SimpleNamespace(
        list_mandates=lambda connection_id, active_only=False: [
            {"id": "mnd_other_bot", "botId": "aut_other",
             "symbols": ["EURUSD"]},
            {"id": "mnd_mine", "botId": "aut_agent_qa", "symbols": ["EURUSD"]},
        ],
    )
    assert _select_mandate(
        service, "brk_demo", "EURUSD", bot_id="aut_agent_qa",
    ) == "mnd_mine"
    assert _select_mandate(
        service, "brk_demo", "EURUSD", bot_id="aut_missing",
    ) == ""

@pytest.mark.asyncio
async def test_agent_order_submit_handler_executes_demo_under_bot_mandate_and_caps(
    tmp_path, monkeypatch,
):
    from harness.trade.tools import order_submit

    QAAdapter.reset(mode="demo")
    definition = SimpleNamespace(
        id="aut_agent_qa", version=1,
        action=SimpleNamespace(type="run_agent", config={
            "mode": "demo", "maxOrdersPerDay": 2,
            "consent": {
                "version": 1, "kind": "standing", "modes": ["demo"],
                "grantedAt": "2026-01-01T00:00:00Z",
                "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
                "autoRenew": True,
                "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 2,
                           "maxMarginPerOrder": 100, "maxOpenPositions": 2},
                "phrase": "MANDATE DEMO QA demo",
            },
        }),
        execution_authority=SimpleNamespace(
            tier="l1", appetite="normal", sizing_mode="risk_based",
            require_stop=True, max_open_positions=2, max_margin_per_order=100,
            cooldown_s=0, max_daily_loss_pct=3.0, auto_mode=True, auto_renew=True,
        ),
    )
    set_automation_service(_AutomationService(definition))
    monkeypatch.setattr("harness.trade.authority.bot_definition", lambda _id: definition)
    broker = _broker(tmp_path, mode="demo")
    connection_id = broker.list_connections()[0]["id"]
    label = broker.get_connection(connection_id)["label"]
    mandate = broker.create_mandate(connection_id, {
        "mode": "demo", "symbols": ["EURUSD"], "maxOrders": 5,
        "maxMargin": 100, "ttlSeconds": 90_000,
        "confirmation": f"MANDATE DEMO {label}",
        "botId": "aut_agent_qa", "botVersion": 1,
    })
    ctx = SimpleNamespace(
        brokers=broker, conversation_id="bot-aut_agent_qa", run_id="run_agent_1",
    )
    intent = {"symbol": "EURUSD", "side": "buy", "type": "market",
              "volume": 0.01, "stopLoss": 1.08}

    # Missing stop is refused by the bot leash before the adapter.
    bad = await order_submit(
        {"connectionId": connection_id,
         "intent": {**intent, "stopLoss": None}}, ctx,
    )
    assert bad[1]["reason"] == "STOP_REQUIRED" or bad[1].get("error", {}).get("reason") == "STOP_REQUIRED"
    assert QAAdapter.SUBMIT_CALLS == 0

    for _ in range(2):
        text, result = await order_submit(
            {"connectionId": connection_id, "intent": intent}, ctx,
        )
        assert result.get("status") in ("filled", "FILLED"), (text, result)
    assert QAAdapter.SUBMIT_CALLS == 2
    ledger = broker.ledger_orders(connection_id, automation_id="aut_agent_qa")
    assert len(ledger) == 2 and all(row["mandateId"] == mandate["id"] for row in ledger)

    QAAdapter.POSITIONS = []
    third_text, third = await order_submit(
        {"connectionId": connection_id, "intent": intent}, ctx,
    )
    assert third.get("status") == "REFUSED" or "BOT_DAILY_ORDER_LIMIT" in third_text
    assert third.get("reason") == "BOT_DAILY_ORDER_LIMIT" or third.get("error", {}).get("code") == "BOT_DAILY_ORDER_LIMIT", (third_text, third)
    assert QAAdapter.SUBMIT_CALLS == 2

def test_agent_bot_order_refuses_missing_or_inactive_standing_consent(monkeypatch):
    from harness.trade import authority as authority_mod
    from harness.trade.authority import check_bot_order

    intent = {"symbol": "EURUSD", "side": "buy", "volume": 0.01,
              "stopLoss": 1.08}
    service = _agent_leash_fixture(monkeypatch)
    definition = authority_mod.bot_definition("aut_agent_qa")
    for consent, expected in (
        (None, "CONSENT_REQUIRED"),
        ({**definition.action.config["consent"], "revokedAt": "2026-02-01T00:00:00Z"},
         "CONSENT_REVOKED"),
        ({**definition.action.config["consent"], "expiresAt": "2020-01-01T00:00:00Z"},
         "CONSENT_EXPIRED"),
        ({**definition.action.config["consent"], "modes": ["live"]},
         "CONSENT_REQUIRED"),
    ):
        definition.action.config["consent"] = consent
        refusal = check_bot_order(
            service, automation_id="aut_agent_qa", connection_id="brk_demo",
            mode="demo", intent=intent,
        )
        assert refusal is not None, expected
        assert refusal[1]["reason"] == expected, (expected, refusal)

@pytest.mark.asyncio
async def test_agent_bot_auto_renews_exhausted_mandate_under_standing_consent(
    tmp_path, monkeypatch,
):
    from harness.trade.tools import order_submit

    QAAdapter.reset(mode="demo")
    definition = SimpleNamespace(
        id="aut_agent_qa", version=1,
        action=SimpleNamespace(type="run_agent", config={
            "mode": "demo", "maxOrdersPerDay": 5,
            "consent": {
                "version": 1, "kind": "standing", "modes": ["demo"],
                "grantedAt": "2026-01-01T00:00:00Z",
                "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
                "autoRenew": True,
                "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 5,
                           "maxMarginPerOrder": 100, "maxOpenPositions": 2},
                "phrase": "MANDATE DEMO QA demo",
            },
        }),
        execution_authority=SimpleNamespace(
            tier="l1", appetite="normal", sizing_mode="risk_based",
            require_stop=True, max_open_positions=2, max_margin_per_order=100,
            cooldown_s=0, max_daily_loss_pct=3.0, auto_mode=True, auto_renew=True,
        ),
    )
    set_automation_service(_AutomationService(definition))
    monkeypatch.setattr("harness.trade.authority.bot_definition", lambda _id: definition)
    broker = _broker(tmp_path, mode="demo")
    connection_id = broker.list_connections()[0]["id"]
    label = broker.get_connection(connection_id)["label"]
    # Long TTL so the first order is not due for renewal; after it fills,
    # remainingOrders is 1 (the renewal threshold), so the second is renewed.
    mandate = broker.create_mandate(connection_id, {
        "mode": "demo", "symbols": ["EURUSD"], "maxOrders": 2,
        "maxMargin": 100, "ttlSeconds": 90_000,
        "confirmation": f"MANDATE DEMO {label}",
        "botId": "aut_agent_qa", "botVersion": 1,
    })
    ctx = SimpleNamespace(
        brokers=broker, conversation_id="bot-aut_agent_qa", run_id="run_agent_1",
    )
    intent = {"symbol": "EURUSD", "side": "buy", "type": "market",
              "volume": 0.01, "stopLoss": 1.08}
    text, first = await order_submit(
        {"connectionId": connection_id, "mandateId": mandate["id"], "intent": intent}, ctx,
    )
    assert first.get("status") in ("filled", "FILLED"), (text, first)

    text2, second = await order_submit(
        {"connectionId": connection_id, "intent": intent}, ctx,
    )
    assert second.get("status") in ("filled", "FILLED"), (text2, second)
    ledger = broker.ledger_orders(connection_id, automation_id="aut_agent_qa")
    assert len(ledger) == 2
    mandate_ids = {row["mandateId"] for row in ledger}
    assert len(mandate_ids) == 2 and mandate["id"] in mandate_ids
    renewed_ids = mandate_ids - {mandate["id"]}
    assert len(renewed_ids) == 1
    renewed_id = next(iter(renewed_ids))
    mandates = {row["id"]: row for row in broker.list_mandates(connection_id)}
    assert mandates[mandate["id"]]["revokedAt"] is not None
    assert mandates[renewed_id]["revokedAt"] is None
    assert mandates[renewed_id]["botId"] == "aut_agent_qa"
    assert QAAdapter.SUBMIT_CALLS == 2

# -- 7. Sizing mode, close decisions, multi-timeframe, session on chat turns --


@pytest.mark.asyncio
async def test_risk_based_and_user_fixed_sizing_modes_differ_on_the_same_bot(
    tmp_path,
):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    dataset, _ = _entry_dataset(style_id, spec, ["EURUSD"])
    now = _clock_at_last_bar(dataset)
    volumes = {}
    for mode in ("risk_based", "user_fixed"):
        work = tmp_path / mode
        os.makedirs(work, exist_ok=True)
        env = _build_env(
            work, style_id, spec, mode="demo", volume=0.10,
            stop_loss_points=1000, take_profit_points=1500, max_margin=200.0,
        )
        env.definition.execution_authority.sizing_mode = mode
        result = await _run(env, dataset, now=now, run_id=f"run_{mode}")
        assert result.state == "completed", result.output
        assert result.detail["decision"]["outcome"] in ("filled", "placed")
        ledger = env.broker.ledger_orders(env.connection_id, automation_id="aut_qa")
        volumes[mode] = float(ledger[0]["intent"]["volume"])
    # 100k equity, 0.5% normal-band risk = $500; stop 1000 points * 0.0001
    # = 0.1 price distance * 100k contract = $10,000/lot -> 0.05 lots.
    assert volumes["risk_based"] == pytest.approx(0.05), volumes
    assert volumes["user_fixed"] == pytest.approx(0.10), volumes


def test_risk_based_requires_a_stop_even_when_require_stop_is_false():
    from harness.automation.model import AutomationDefinition
    from harness.automation.validation import validate_automation

    def definition(sizing_mode):
        return AutomationDefinition(
            id="aut_sizing", name="Sizing bot", state="draft",
            trigger={"type": "manual", "timezone": "UTC"},
            action={"type": "run_strategy", "objective": "size", "config": {
                "strategyId": "ema_trend", "strategyVersion": "1.0.0",
                "mode": "shadow", "connectionId": "", "symbols": ["EURUSD"],
                "timeframe": "H1", "volume": 0.1, "stopLossPoints": 0,
                "takeProfitPoints": 0, "maxOrdersPerDay": 2, "trialId": "live_1",
            }},
            execution_authority={
                "tier": "l0", "appetite": "conservative",
                "sizingMode": sizing_mode, "requireStop": False,
                "maxOpenPositions": 1, "maxMarginPerOrder": 100,
            },
            created_at="2026-12-15T00:00:00Z", updated_at="2026-12-15T00:00:00Z",
        )

    risk_codes = {i.code for i in validate_automation(
        definition("risk_based"), strategy_lookup=lambda sid, v: {"id": sid},
    )}
    fixed_codes = {i.code for i in validate_automation(
        definition("user_fixed"), strategy_lookup=lambda sid, v: {"id": sid},
    )}
    assert "STOP_REQUIRED" in risk_codes
    assert "STOP_REQUIRED" not in fixed_codes


@pytest.mark.asyncio
@pytest.mark.parametrize("partial", [False, True])
async def test_successful_and_partial_close_decisions(tmp_path, monkeypatch, partial):
    style_id = "hft_scalper"
    spec = _styles()[style_id]
    work = tmp_path / ("partial" if partial else "full")
    os.makedirs(work, exist_ok=True)
    env = _build_env(work, style_id, spec, mode="demo")
    dataset = _market_dataset(style_id, ["EURUSD"])
    last_bar = dataset.series["EURUSD"].timestamps[-1]
    env.live._update(env.trial["id"], status="running")
    QAAdapter.POSITIONS = [{
        "ticket": 555, "symbol": "EURUSD", "side": "buy", "volume": 0.01,
        "price": 1.1, "profit": 0.0, "magic": 7,
    }]
    QAAdapter.CLOSE_PARTIAL = partial

    async def fake_signal(*_args, **_kwargs):
        return {
            "symbol": "EURUSD", "signal": "long_exit", "action": "close",
            "reason": "exit rule", "bar": last_bar, "indicators": {},
        }

    monkeypatch.setattr(env.live, "signal", fake_signal)
    result = await _run(
        env, dataset, now=_clock_at_last_bar(dataset),
        run_id="close_run", execution_id="close_exec",
    )
    decision = result.detail["decision"]
    assert decision["action"] == "close", decision
    if partial:
        assert decision["outcome"] == "placed"
        assert decision["code"] == "PARTIAL_CLOSE"
        assert any("PARTIAL_CLOSE" in w for w in decision["warnings"])
        assert QAAdapter.POSITIONS, "partial close must leave the remainder open"
        assert float(QAAdapter.POSITIONS[0]["volume"]) == pytest.approx(0.01)
    else:
        assert decision["outcome"] == "filled"
        assert decision["code"] is None
        assert QAAdapter.POSITIONS == []


@pytest.mark.asyncio
async def test_multi_timeframe_confirmation_signal_and_missing_higher_tf_warning(
    tmp_path,
):
    style_id = "hft_scalper"
    spec = _spec(
        style_id, "QA MTF confirmation", "5m", ["EURUSD"],
        [{"id": "ema_fast", "type": "ema", "params": {"period": 5}},
         {"id": "ema_slow", "type": "ema", "params": {"period": 5},
          "timeframe": "15m"}],
        [COND("close", ">", "ema_slow@15m")],
        [COND("close", "<", "ema_slow@15m")],
        confirmation=["15m"],
    )
    parsed = S.parse_strategy(spec)
    rows = F.bull_market("EURUSD", n=120, interval_min=5)
    primary = D.series_from_rows("EURUSD", "5m", rows, source="synthetic")
    higher = D.series_from_rows(
        "EURUSD", "15m", F.aggregate(rows, 3), source="synthetic",
    )
    dataset = D.build_dataset({"EURUSD": primary}, higher={("EURUSD", "15m"): higher})
    ams = AgentMemoryStore(str(tmp_path / "mtf.db"))
    store = QuantStore(ams, artifact_root=str(tmp_path / "art"))
    store.save_strategy(parsed)
    approval = store.request_approval(style_id, VERSION)
    store.decide_approval(approval["id"], approve=True)
    store.save_experiment(
        E.run_backtest(parsed, dataset, E.BacktestConfig()),
        strategy_id=style_id, strategy_version=VERSION, kind="backtest",
    )
    live = LiveStrategyService(store)
    trial = live.prepare(
        strategy_id=style_id, version=VERSION, symbols=["EURUSD"],
        mode="shadow", timeframe="M5", volume=0.01,
        stop_loss_points=100, take_profit_points=150, max_orders=2, max_margin=100,
    )
    signal = await live.signal(trial["id"], dataset=dataset)
    assert signal["signal"] == "long_entry", signal
    assert "ema_slow@15m" in (signal.get("indicators") or {})
    assert not any(
        w.get("code") == "MISSING_CONFIRMATION_DATA"
        for w in (signal.get("warnings") or [])
        if isinstance(w, dict)
    )
    # Missing confirmation series is honest: warning + no fabricated signal.
    primary_only = D.build_dataset({"EURUSD": primary})
    missing = await live.signal(trial["id"], dataset=primary_only)
    assert missing["signal"] == "none"
    assert any(
        w.get("code") == "MISSING_CONFIRMATION_DATA"
        for w in (missing.get("warnings") or [])
        if isinstance(w, dict)
    )


@pytest.mark.asyncio
async def test_agent_chat_turn_outside_session_cannot_submit_an_order(
    tmp_path, monkeypatch,
):
    from harness.trade.tools import order_submit

    QAAdapter.reset(mode="demo")
    definition = SimpleNamespace(
        id="aut_agent_qa", version=1,
        action=SimpleNamespace(type="run_agent", config={
            "mode": "demo", "maxOrdersPerDay": 5,
            "session": {"timezone": "Not/AZone", "weekdays": [1, 2, 3, 4, 5],
                        "start": "08:00", "end": "20:00"},
            "consent": {
                "version": 1, "kind": "standing", "modes": ["demo"],
                "grantedAt": "2026-01-01T00:00:00Z",
                "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
                "autoRenew": True,
                "limits": {"symbols": ["EURUSD"], "maxOrdersPerDay": 5,
                           "maxMarginPerOrder": 100, "maxOpenPositions": 2},
                "phrase": "MANDATE DEMO QA demo",
            },
        }),
        execution_authority=SimpleNamespace(
            tier="l1", appetite="normal", sizing_mode="risk_based",
            require_stop=True, max_open_positions=2, max_margin_per_order=100,
            cooldown_s=0, max_daily_loss_pct=3.0, auto_mode=True, auto_renew=True,
        ),
    )
    set_automation_service(_AutomationService(definition))
    monkeypatch.setattr("harness.trade.authority.bot_definition", lambda _id: definition)
    broker = _broker(tmp_path, mode="demo")
    connection_id = broker.list_connections()[0]["id"]
    label = broker.get_connection(connection_id)["label"]
    broker.create_mandate(connection_id, {
        "mode": "demo", "symbols": ["EURUSD"], "maxOrders": 5,
        "maxMargin": 100, "ttlSeconds": 90_000,
        "confirmation": f"MANDATE DEMO {label}",
        "botId": "aut_agent_qa", "botVersion": 1,
    })
    ctx = SimpleNamespace(
        brokers=broker, conversation_id="bot-aut_agent_qa", run_id="chat_turn",
    )
    text, result = await order_submit({
        "connectionId": connection_id,
        "intent": {"symbol": "EURUSD", "side": "buy", "type": "market",
                   "volume": 0.01, "stopLoss": 1.08},
    }, ctx)
    assert result.get("reason") == "SESSION_CLOSED", (text, result)
    assert QAAdapter.SUBMIT_CALLS == 0
    assert "configured trading session" in text


def test_risk_based_leash_requires_stop_but_user_fixed_can_decline(monkeypatch):
    from harness.trade.authority import check_bot_order

    no_stop = {"symbol": "EURUSD", "side": "buy", "volume": 0.01}
    service = _agent_leash_fixture(
        monkeypatch,
        authority_overrides={"require_stop": False, "sizing_mode": "risk_based"},
    )
    refusal = check_bot_order(
        service, automation_id="aut_agent_qa", connection_id="brk_demo",
        mode="demo", intent=no_stop,
    )
    assert refusal is not None and refusal[1]["reason"] == "STOP_REQUIRED"

    service = _agent_leash_fixture(
        monkeypatch,
        authority_overrides={"require_stop": False, "sizing_mode": "user_fixed"},
    )
    assert check_bot_order(
        service, automation_id="aut_agent_qa", connection_id="brk_demo",
        mode="demo", intent=no_stop,
    ) is None

@pytest.mark.asyncio
async def test_shadow_bot_can_read_connected_broker_bars_for_its_signal(
    tmp_path, monkeypatch,
):
    from harness.quant.errors import MissingData

    style_id = "hft_scalper"
    spec = _styles()[style_id]
    env = _build_env(tmp_path, style_id, spec, mode="shadow")
    # Shadow trial has no execution connection; attach a connected broker layer
    # for read-only market bars (no order can flow through a shadow trial).
    os.makedirs(str(tmp_path / "shadow_broker"), exist_ok=True)
    broker = _broker(tmp_path / "shadow_broker", mode="demo")
    env.live._broker = broker

    async def no_provider(*_args, **_kwargs):
        raise MissingData("no provider data for test")

    monkeypatch.setattr("harness.quant.live.dataset_from_strategy", no_provider)
    signal = await env.live.signal(env.trial["id"], gateway=None)
    assert signal["signal"] in SIGNALS, signal
    assert int(signal.get("bars") or 0) > 0, signal
    assert "signal failed" not in str(signal.get("reason") or "")
    # Shadow still never places an order or consumes a mandate.
    assert env.live.get(env.trial["id"])["ordersUsed"] == 0
    assert env.live.get(env.trial["id"])["mandateId"] == ""