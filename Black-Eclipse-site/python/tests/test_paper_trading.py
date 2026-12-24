"""Forward paper-trading ledger: accounting, honesty and simulation-only tests."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

from harness.paper import PaperError, PaperLedger


@pytest.fixture()
def ledger(tmp_path):
    return PaperLedger(str(tmp_path / "paper.db"))


def _account(ledger, cash=100_000.0):
    return ledger.create_account(name="Test", initial_cash=cash)


def test_buy_sell_accounting_and_reconciliation(ledger):
    account = _account(ledger)
    aid = account["accountId"]
    buy = ledger.submit_order(aid, symbol="abc", side="buy", quantity=10, price=100,
                              commission=5, idempotency_key="k1")
    assert buy["status"] == "filled"
    assert buy["filledQuantity"] == 10
    acct = ledger.get_account(aid)
    assert acct["cash"] == pytest.approx(100_000 - 1005)
    pos = acct["positions"][0]
    assert pos["symbol"] == "ABC"
    assert pos["quantity"] == pytest.approx(10)
    assert pos["avgCost"] == pytest.approx(100.5)
    assert acct["realizedPnl"] == 0

    sell = ledger.submit_order(aid, symbol="ABC", side="sell", quantity=4, price=110,
                               commission=2, idempotency_key="k2")
    assert sell["status"] == "filled"
    acct = ledger.get_account(aid)
    # realised = (110 - 100.5) * 4 - 2 = 36
    assert acct["realizedPnl"] == pytest.approx(36.0)
    assert acct["positions"][0]["quantity"] == pytest.approx(6)
    assert acct["positions"][0]["avgCost"] == pytest.approx(100.5)
    assert acct["cash"] == pytest.approx(100_000 - 1005 + 440 - 2)

    report = ledger.reconcile(aid)
    assert report["ok"] is True and report["differences"] == []


def test_idempotency_key_never_double_fills(ledger):
    aid = _account(ledger)["accountId"]
    first = ledger.submit_order(aid, symbol="X", side="buy", quantity=5, price=10,
                                idempotency_key="same")
    second = ledger.submit_order(aid, symbol="X", side="buy", quantity=5, price=10,
                                 idempotency_key="same")
    assert first["orderId"] == second["orderId"]
    assert len(ledger.list_fills(aid)) == 1
    assert ledger.get_account(aid)["positions"][0]["quantity"] == 5


def test_missing_price_pending_and_mark_refuses(ledger):
    aid = _account(ledger)["accountId"]
    order = ledger.submit_order(aid, symbol="X", side="buy", quantity=1)
    assert order["status"] == "pending"
    assert order["reason"] == "PRICE_UNAVAILABLE"
    assert ledger.list_fills(aid) == []

    ledger.submit_order(aid, symbol="X", side="buy", quantity=1, price=10)
    ledger.submit_order(aid, symbol="X", side="buy", quantity=1, price=10)
    ledger.submit_order(aid, symbol="Y", side="buy", quantity=1, price=20)
    with pytest.raises(PaperError) as exc:
        ledger.mark(aid, {"X": 11})
    assert exc.value.code == "PRICE_UNAVAILABLE"
    assert exc.value.status_code == 422
    assert exc.value.detail["missing"] == ["Y"]
    assert ledger.list_marks(aid) == []

    mark = ledger.mark(aid, {"X": 11, "Y": 25})
    assert mark["nav"] == pytest.approx(100_007.0)
    assert mark["drawdown"] == 0.0
    mark2 = ledger.mark(aid, {"X": 5, "Y": 5})
    assert mark2["nav"] < mark["nav"]
    assert mark2["drawdown"] > 0


def test_insufficient_cash_and_position_rejected(ledger):
    aid = _account(ledger, cash=100.0)["accountId"]
    rejected = ledger.submit_order(aid, symbol="X", side="buy", quantity=2, price=100)
    assert rejected["status"] == "rejected"
    assert rejected["reason"] == "INSUFFICIENT_CASH"
    assert ledger.list_fills(aid) == []
    short = ledger.submit_order(aid, symbol="X", side="sell", quantity=1, price=100)
    assert short["status"] == "rejected"
    assert short["reason"] == "INSUFFICIENT_POSITION"


def test_limit_and_stop_conditions_and_cancel(ledger):
    aid = _account(ledger)["accountId"]
    open_order = ledger.submit_order(aid, symbol="X", side="buy", quantity=1,
                                     order_type="limit", limit_price=90, price=95)
    assert open_order["status"] == "open"
    assert open_order["reason"] == "CONDITION_NOT_MET"
    filled = ledger.submit_order(aid, symbol="X", side="buy", quantity=1,
                                 order_type="limit", limit_price=90, price=90)
    assert filled["status"] == "filled"
    stopped = ledger.submit_order(aid, symbol="X", side="sell", quantity=1,
                                  order_type="stop", stop_price=80, price=85)
    assert stopped["status"] == "open"
    cancelled = ledger.cancel_order(aid, open_order["orderId"])
    assert cancelled["status"] == "cancelled"
    with pytest.raises(PaperError) as exc:
        ledger.cancel_order(aid, filled["orderId"])
    assert exc.value.code == "ORDER_NOT_CANCELLABLE"


def test_binding_is_frozen(ledger):
    aid = _account(ledger)["accountId"]
    binding = ledger.bind_strategy(aid, strategy_id="s1", strategy_hash="abc",
                                   strategy_version="1.0.0", universe=["X"])
    assert binding["strategyHash"] == "abc"
    assert ledger.bind_strategy(aid, strategy_id="s1", strategy_hash="abc",
                                strategy_version="1.0.0", universe=["X"]) == binding
    with pytest.raises(PaperError) as exc:
        ledger.bind_strategy(aid, strategy_id="s1", strategy_hash="changed",
                             strategy_version="1.0.0", universe=["X"])
    assert exc.value.code == "BINDING_CONFLICT"
    with pytest.raises(PaperError):
        ledger.bind_strategy(aid, strategy_id="s2", strategy_hash="")


def test_tools_are_simulation_only_and_export(ledger, monkeypatch):
    from harness.paper import store as paper_store
    from harness.paper import tools as paper_tools

    monkeypatch.setattr(paper_store, "_DEFAULT", ledger)
    aid = ledger.create_account(name="Tool", initial_cash=10_000)["accountId"]
    ledger.submit_order(aid, symbol="X", side="buy", quantity=2, price=10)
    ledger.mark(aid, {"X": 12})

    text, order = asyncio.run(paper_tools.paper_order(
        {"account_id": aid, "symbol": "X", "side": "buy", "quantity": 1, "price": 11}, None))
    assert "simulation only" in text.lower()
    assert order["mode"] == "paper"

    _, reconciled = asyncio.run(paper_tools.paper_settle(
        {"account_id": aid, "action": "reconcile"}, None))
    assert reconciled["ok"] is True

    _, exported = asyncio.run(paper_tools.paper_export(
        {"account_id": aid, "format": "csv"}, None))
    assert "symbol" in exported["csv"] and "X" in exported["csv"]

    _, compared = asyncio.run(paper_tools.paper_compare(
        {"account_ids": [aid]}, None))
    assert compared["accounts"][0]["returnPct"] == pytest.approx(0.0004)

    source = Path(paper_store.__file__).read_text(encoding="utf-8")
    assert "harness.trade" not in source
    assert "import trade" not in source


def test_router_imports_without_side_effects():
    from harness.routers import paper as paper_router

    paths = {route.path for route in paper_router.router.routes}
    assert "/paper/accounts" in paths
    assert "/paper/accounts/{account_id}/reconcile" in paths
    assert "/paper/compare" in paths


def test_legacy_graph_paper_rows_migrate_once_into_the_new_ledger(tmp_path):
    import sqlite3

    from harness.paper.legacy import migrate_legacy_paper

    path = str(tmp_path / "legacy.db")
    db = sqlite3.connect(path)
    db.executescript(
        """
        CREATE TABLE GraphPaperAccount (
          accountId TEXT PRIMARY KEY, cash REAL, positions TEXT,
          realizedPnl REAL, createdAt TEXT, updatedAt TEXT);
        CREATE TABLE GraphPaperFill (
          id INTEGER PRIMARY KEY AUTOINCREMENT, accountId TEXT, runId TEXT,
          nodeId TEXT, symbol TEXT, side TEXT, quantity REAL, price REAL,
          notional REAL, commission REAL, createdAt TEXT);
        """
    )
    # initial 10_000; buy 10 @ 100 -> cash 9_000
    db.execute("INSERT INTO GraphPaperAccount VALUES ('legacy-1', 9000, '{}', 0, 't0', 't0')")
    db.execute(
        "INSERT INTO GraphPaperFill (accountId,symbol,side,quantity,price,notional,commission,createdAt)"
        " VALUES ('legacy-1','ABC','buy',10,100,1000,0,'t1')"
    )
    db.commit()
    db.close()

    ledger = PaperLedger(str(tmp_path / "new.db"))
    first = migrate_legacy_paper(path, ledger)
    assert first["accountsMigrated"] == 1 and first["fillsMigrated"] == 1
    account = ledger.get_account("legacy-1")
    assert account["initialCash"] == pytest.approx(10_000)
    assert account["cash"] == pytest.approx(9_000)
    assert account["positions"][0]["symbol"] == "ABC"

    second = migrate_legacy_paper(path, ledger)
    assert second["accountsSkipped"] == 1 and second["accountsMigrated"] == 0
    assert len(ledger.list_fills("legacy-1")) == 1


def test_shadow_rules_are_validated_data_not_code(ledger):
    from harness.paper.shadow import ShadowError, compare, extract_rules, validate_rules

    trades = [
        {"id": "t1", "symbol": "ABC", "setupName": "Breakout", "session": "ny",
         "direction": "long", "pnl": 100.0},
        {"id": "t2", "symbol": "XYZ", "setupName": "Reversal", "session": "asia",
         "direction": "short", "pnl": -40.0},
        {"id": "t3", "symbol": "ABC", "setupName": "Reversal", "session": "ny",
         "direction": "long", "pnl": 20.0},
    ]
    learned = extract_rules(trades)
    assert learned["rules"]["symbols"] == ["ABC", "XYZ"]
    assert any("entry" in item for item in learned["assumptions"])

    with pytest.raises(ShadowError) as exc:
        validate_rules({"python": "import os"})
    assert exc.value.code == "INVALID_RULES"

    rules = {"symbols": ["ABC"], "entry": [{"left": "close", "op": ">", "right": "open"}]}
    result = compare(rules, trades, paper_ledger=ledger, paper_account_id="")
    assert result["personal"]["netPnl"] == pytest.approx(80.0)
    assert result["ruleStrategy"]["netPnl"] == pytest.approx(120.0)
    assert result["delta"]["excludedPnlByDimension"]["symbol"] == {"XYZ": -40.0}
    assert any("paper account not supplied" in item for item in result["unresolved"])


def test_shadow_binding_is_frozen_to_the_rule_hash(ledger):
    from harness.paper.shadow import bind_shadow_account, ShadowError

    aid = _account(ledger)["accountId"]
    binding = bind_shadow_account(ledger, aid, {"symbols": ["ABC"]})
    assert binding["strategyId"].startswith("shadow:")
    same = bind_shadow_account(ledger, aid, {"symbols": ["ABC"]})
    assert same["strategyHash"] == binding["strategyHash"]
    with pytest.raises(PaperError) as exc:
        bind_shadow_account(ledger, aid, {"symbols": ["XYZ"]})
    assert exc.value.code == "BINDING_CONFLICT"


def test_flow_datasets_are_honestly_unavailable_and_gated(monkeypatch):
    import asyncio

    from harness.market import flow_tools as F

    catalog = {item["id"]: item for item in F.flow_catalog()}
    assert catalog["china_fund_flow"]["defaultEnabled"] is False
    assert catalog["china_fund_flow"]["licenseTier"] == "personal"
    assert catalog["academic_papers"]["defaultEnabled"] is True
    assert catalog["consensus_eps"]["explicitSourceOnly"] is True

    # Personal source is off by default: source-disabled refusal, not fake rows.
    disabled = asyncio.run(F.fetch_flow_dataset("china_fund_flow", {"symbol": "600519.SH"}, None))
    assert disabled["status"] == "UNAVAILABLE"
    assert disabled["code"] == "SOURCE_DISABLED"
    assert disabled["provenance"]["licenseTier"] == "personal"
    assert disabled["rows"] == []

    # Enabling the preference gates the fetch path, which then reports the
    # missing adapter explicitly instead of substituting another dataset.
    monkeypatch.setenv("HARNESS_FLOW_CHINA_FUND_FLOW", "1")
    enabled = asyncio.run(F.fetch_flow_dataset("china_fund_flow", {"symbol": "600519.SH"}, None))
    assert enabled["code"] == "PROVIDER_UNAVAILABLE"
    assert "eastmoney" in enabled["reason"]

    # Explicit-source-only (Gildata) refuses unnamed or wrong-source calls.
    unnamed = asyncio.run(F.fetch_flow_dataset("consensus_eps", {"symbol": "600519.SH"}, None))
    assert unnamed["code"] == "EXPLICIT_SOURCE_REQUIRED"
    monkeypatch.setenv("HARNESS_FLOW_CONSENSUS_EPS", "1")
    explicit = asyncio.run(F.fetch_flow_dataset(
        "consensus_eps", {"symbol": "600519.SH", "source": "gildata"}, None))
    assert explicit["code"] == "PROVIDER_UNAVAILABLE"

    try:
        F.admit_flow_request("not_a_dataset")
    except F.FlowError as exc:
        assert exc.code == "UNKNOWN_DATASET"
    else:  # pragma: no cover
        raise AssertionError("unknown dataset must be refused")


def test_flow_tools_register_with_honest_descriptions():
    from harness.market.flow_tools import FLOW_DATASETS, register_flow_tools

    class _Registry:
        def __init__(self):
            self.tools = {}

        def register(self, tool):
            self.tools[tool.name] = tool

    registry = _Registry()
    names = register_flow_tools(registry)
    assert set(names) == {f"get_{key}" for key in FLOW_DATASETS}
    assert "get_china_fund_flow" in names
    assert "UNAVAILABLE" in registry.tools["get_dragon_tiger"].description
