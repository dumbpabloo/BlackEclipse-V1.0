"""Opt-in REAL MetaTrader 5 DEMO smoke test for the bot runner.

Run only when ``BE_MT5_REAL_DEMO=1`` and a DEMO MT5 terminal is logged in on
Windows. It uses a temporary Eclipse database and a fresh magic number, places
one minimum-volume demo order through the real AutomationEngine -> trading
runner -> LiveStrategyService -> BrokerService -> MT5 adapter chain, verifies
the duplicate-run refusal, closes the position explicitly, and proves no
position with the QA magic remains on the demo account.
"""

from __future__ import annotations

import asyncio
import os
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("BE_MT5_REAL_DEMO") != "1",
    reason="set BE_MT5_REAL_DEMO=1 to run the real MT5 demo smoke",
)

STRATEGY_ID = "qa_mt5_demo_smoke"
VERSION = "1.0.0"


def _terminal_path() -> str:
    configured = os.environ.get("BE_MT5_TERMINAL_PATH")
    if configured:
        return configured
    for candidate in (
        r"C:\Program Files\MetaTrader 5\terminal64.exe",
        r"C:\Program Files\MetaTrader 5 Terminal\terminal64.exe",
    ):
        if Path(candidate).exists():
            return candidate
    raise AssertionError("no MetaTrader 5 terminal64.exe found for the real demo smoke")


def _spec() -> dict:
    return {
        "strategy": {
            "id": STRATEGY_ID, "name": "QA real MT5 demo smoke", "version": VERSION,
            "description": "QA-only always-long EURUSD M1 smoke strategy",
        },
        "universe": {"symbols": ["EURUSD"]},
        "timeframes": {"primary": "1m"},
        "rules": {
            "entry": {"long": {"conditions": [
                {"left": {"ref": "close"}, "op": ">", "right": {"value": 0}},
            ]}},
            "exit": {"long": {"conditions": [
                {"left": {"ref": "close"}, "op": "<", "right": {"value": 0}},
            ]}},
        },
        "position_sizing": {"type": "percent_risk", "value": 0.5},
        "risk": {
            "max_position_pct": 10, "max_open_positions": 1,
            "max_daily_loss_pct": 3, "max_risk_per_trade_pct": 0.5,
            "allow_long": True, "allow_short": False,
        },
        "execution": {
            "commission": {"type": "none", "value": 0},
            "slippage": {"type": "percentage", "value": 0.001},
            "spread": {"type": "bps", "value": 1.2},
            "fill_at": "next_open",
        },
    }


def test_real_mt5_demo_bot_round_trip_and_cleanup(tmp_path):
    from harness.automation import trading_policy
    from harness.automation.engine import AutomationEngine
    from harness.automation.facts import StaticFactProvider
    from harness.automation.store import AutomationStore
    from harness.automation.tools import set_automation_service
    from harness.automation.service import AutomationService
    from harness.finance_guardrails.service import FinanceGuardrailService
    from harness.mcp.approvals import ApprovalStore
    from harness.persistence import AgentMemoryStore
    from harness.quant import engine as QE
    from harness.quant import strategy as QS
    from harness.quant.live import LiveStrategyService
    from harness.quant.store import QuantStore
    from harness.trade.service import BrokerService

    async def _run():
        runtime_memory = AgentMemoryStore(str(tmp_path / "runtime.db"))
        quant_memory = AgentMemoryStore(str(tmp_path / "quant.db"))
        auto_memory = AgentMemoryStore(str(tmp_path / "automation.db"))
        approvals = ApprovalStore(runtime_memory)
        guardrails = FinanceGuardrailService(runtime_memory, approvals=approvals)
        broker = BrokerService(runtime_memory, approvals=approvals, guardrails=guardrails)
        qstore = QuantStore(quant_memory, artifact_root=str(tmp_path / "artifacts"))
        auto_store = AutomationStore(auto_memory)

        magic = random.randint(200_000, 899_999)
        terminal = _terminal_path()
        broker.create_connection(
            kind="mt5", label=f"QA MT5 demo {magic}", mode="demo",
            config={"terminalPath": terminal, "magic": magic, "autoLaunchTerminal": False},
        )
        connection_id = broker.list_connections()[0]["id"]

        # Verify the terminal really is a demo account with trading allowed.
        account = broker.account(connection_id)
        assert account.get("available") is True, account
        account_data = account.get("data") or {}
        assert account_data.get("mode") == "demo", account_data
        assert account_data.get("tradeAllowed") is True, account_data

        parsed = QS.parse_strategy(_spec())
        qstore.save_strategy(parsed)
        request = qstore.request_approval(STRATEGY_ID, VERSION)
        qstore.decide_approval(request["id"], approve=True)
        live = LiveStrategyService(qstore, broker=broker)
        dataset = live.broker_dataset(
            connection_id=connection_id, spec=parsed, symbols=["EURUSD"], count=300,
        )
        backtest = QE.run_backtest(parsed, dataset, QE.BacktestConfig())
        qstore.save_experiment(
            backtest, strategy_id=STRATEGY_ID, strategy_version=VERSION, kind="backtest",
        )

        class _BrokerOnlyGateway:
            async def get_historical_prices(self, *_args, **_kwargs):
                from harness.quant.errors import InvalidSymbol

                raise InvalidSymbol("QA gateway disabled; use the broker's own bars")

        root = SimpleNamespace(
            brokers=broker, quant_store=qstore, live_strategy=live,
            server_market_gateway=lambda: _BrokerOnlyGateway(),
            bus=None, registry=None,
        )
        engine = AutomationEngine(
            root, auto_store, fact_provider=StaticFactProvider({}), tick_seconds=10_000,
        )
        auto_svc = AutomationService(root, auto_store, engine)
        set_automation_service(auto_svc)
        bot = None
        try:
            bot = auto_svc.create({
                "name": f"QA real MT5 demo bot {magic}", "state": "draft",
                "trigger": {"type": "manual"},
                "action": {
                    "type": "run_strategy", "objective": "QA real demo smoke",
                    "config": {
                        "strategyId": STRATEGY_ID, "strategyVersion": VERSION,
                        "mode": "demo", "connectionId": connection_id,
                        "symbols": ["EURUSD"], "maxSymbols": 4,
                        "dynamicSymbols": False, "timeframe": "M1",
                        "volume": 0.01, "stopLossPoints": 500,
                        "takeProfitPoints": 750, "maxOrdersPerDay": 2,
                        "session": None, "dryRun": False,
                    },
                },
                "execution": {"misfire": "skip"},
                "executionAuthority": {
                    "tier": "l1", "appetite": "conservative",
                    "sizingMode": "risk_based", "requireStop": True,
                    "maxOpenPositions": 1, "maxMarginPerOrder": 100,
                    "cooldownS": 0, "maxDailyLossPct": 3,
                },
            })
            label = broker.get_connection(connection_id)["label"]
            trial = live.prepare(
                strategy_id=STRATEGY_ID, version=VERSION,
                connection_id=connection_id, symbols=["EURUSD"], mode="demo",
                timeframe="M1", volume=0.01, stop_loss_points=500,
                take_profit_points=750, max_orders=2, max_margin=100.0,
                ttl_seconds=7200, confirmation=f"MANDATE DEMO {label}",
                bot_id=bot.id, bot_version=bot.version, automation_id=bot.id,
            )
            consent = {
                "version": 1, "kind": "standing", "modes": ["demo"],
                "grantedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                "expiresAt": "2099-01-01T00:00:00Z", "revokedAt": None,
                "autoRenew": True,
                "limits": {
                    "symbols": ["EURUSD"], "maxOrdersPerDay": 2,
                    "maxMarginPerOrder": 100.0, "maxOpenPositions": 1,
                },
                "phrase": f"MANDATE DEMO {label}",
            }
            auto_svc.attach_trading(bot.id, trial_id=str(trial["id"]), consent=consent)
            auto_svc.set_state(bot.id, "active", actor="qa")

            execution_id = await engine.fire(bot.id, trigger_type="manual")
            await engine.wait_idle()
            execution = auto_store.get_execution(execution_id)
            assert execution is not None
            assert execution["state"] == "completed", execution
            decision = execution["decision"]
            assert decision is not None
            assert decision["outcome"] in ("filled", "placed"), decision
            assert decision["symbol"] == "EURUSD"
            assert decision["orderId"], decision

            ledger = broker.ledger_orders(connection_id, automation_id=bot.id, limit=20)
            assert len(ledger) == 1, ledger
            ticket = int(ledger[0]["ticket"])
            assert ticket > 0
            positions = (broker.positions(connection_id).get("data") or [])
            ours = [row for row in positions if int(row.get("magic") or 0) == magic]
            assert len(ours) == 1, ours
            position = ours[0]
            assert int(position["ticket"]) == ticket
            assert position["symbol"] == "EURUSD"
            assert float(position["volume"]) == pytest.approx(0.01)
            assert position.get("stopLoss")
            assert position.get("takeProfit")

            # A second run on the same bar must not place a duplicate order.
            second_id = await engine.fire(bot.id, trigger_type="manual")
            await engine.wait_idle()
            second = auto_store.get_execution(second_id)
            assert second is not None
            second_decision = second["decision"]
            assert second_decision["outcome"] in ("skipped", "none"), second_decision
            assert second_decision["code"] in (
                "POSITION_ALREADY_OPEN", "BAR_ALREADY_PROCESSED", None,
            ), second_decision
            assert len(broker.ledger_orders(connection_id, automation_id=bot.id, limit=20)) == 1

            # Close only our ticket explicitly (risk-reducing, no approval).
            closed = broker.close_position(connection_id, ticket)
            assert closed.get("closed") is True, closed
            remaining = ([
                row for row in (broker.positions(connection_id).get("data") or [])
                if int(row.get("ticket") or 0) == ticket
            ])
            assert remaining == []
        finally:
            # Cleanup: stop the QA trial/mandates and close any position owned by
            # this test's unique magic. Never touch other positions.
            if bot is not None:
                try:
                    live.stop_by_bot(bot.id)
                except Exception:
                    pass
                try:
                    broker.revoke_mandates_for_bot(bot.id)
                except Exception:
                    pass
            try:
                positions = broker.positions(connection_id).get("data") or []
                for row in positions:
                    if int(row.get("magic") or 0) == magic:
                        broker.close_position(connection_id, row["ticket"])
            except Exception:
                pass
            set_automation_service(None)
            for memory in (auto_memory, quant_memory, runtime_memory):
                memory.close()

    asyncio.run(_run())
