"""Tests for Research Engine gap fixes: symbol routing, Risk X-Ray, CSV exports, RunCard & CLI."""

from __future__ import annotations

import csv
import io
import json
import sqlite3
from typing import Any

import pytest

from harness.quant.cli import run_cli as quant_cli
from harness.quant.errors import ExperimentNotFound
from harness.quant.report_export import (
    render_equity_curve_csv,
    render_trades_csv,
    render_walkforward_folds_csv,
)
from harness.quant.risk_xray import build_risk_xray, render_risk_xray_markdown
from harness.quant.run_card import (
    build_run_card,
    find_experiment_by_digest,
    verify_replay_against_manifest,
)
from harness.quant.symbols import parse_symbol_route, split_symbol


# ── Phase 3: source-routing prefixes ────────────────────────────────────────


@pytest.mark.parametrize("raw,source,dataset,symbol,market", [
    ("local:AAPL.US", "local", None, "AAPL", "US"),
    ("LOCAL:US:SPY", "local", None, "SPY", "US"),
    ("jdds:SPY", "jdds", None, "SPY", None),
    ("jdds:HOSE:VNM", "jdds", None, "VNM", "VN"),
    ("custom:my_ds:PETR4.SA", "custom", "my_ds", "PETR4", "BR"),
    ("custom:desk_csv:BTC-USD", "custom", "desk_csv", "BTC-USD", None),
    ("US:SPY", None, None, "SPY", "US"),
    ("SPY", None, None, "SPY", None),
    ("WEIRD:THING", None, None, "WEIRD:THING", None),
])
def test_parse_symbol_route(raw, source, dataset, symbol, market):
    route = parse_symbol_route(raw)
    assert route.source == source
    assert route.dataset == dataset
    assert route.symbol == symbol
    assert route.market == market


def test_split_symbol_backwards_compatible():
    assert split_symbol("US:SPY") == ("SPY", "US")
    assert split_symbol("WEIRD:THING") == ("WEIRD:THING", None)


# ── Phase 2: Risk X-Ray & CSV exports ───────────────────────────────────────


def test_risk_xray_reports_available_and_unavailable_honestly():
    exp = {
        "id": "exp_1",
        "strategyId": "strat_a",
        "strategyVersion": "1.0.0",
        "kind": "backtest",
        "metrics": {"max_drawdown": -0.12, "trade_count": 42},
        "warnings": [
            {"code": "IS_OOS_DIVERGENCE", "message": "weak OOS"},
            {"code": "INFO_ONLY", "message": "ignored"},
        ],
    }
    artifact = {
        "drawdownCurve": [{"ts": "2024-01-02", "drawdown": -0.05}, {"ts": "2024-01-10", "drawdown": -0.12}],
    }
    xray = build_risk_xray(exp, artifact)
    assert "drawdown" in xray["availableSections"]
    assert "overfittingChecks" in xray["availableSections"]
    assert "tailRisk" in xray["unavailableSections"]
    assert "walkForward" in xray["unavailableSections"]
    assert "regimeAttribution" in xray["unavailableSections"]
    assert xray["sections"]["drawdown"]["worstPoint"] == {"ts": "2024-01-10", "drawdown": -0.12}
    assert xray["sections"]["overfittingChecks"]["flagCount"] == 1
    assert xray["sections"]["tailRisk"]["status"] == "UNAVAILABLE"

    md = render_risk_xray_markdown(xray)
    assert "UNAVAILABLE" in md
    assert "exp_1" in md


def test_walkforward_folds_equity_and_trades_csv():
    artifact = {
        "payload": {
            "windows": [
                {
                    "train": {"start": "2024-01-01", "end": "2024-03-01"},
                    "test": {"start": "2024-03-02", "end": "2024-04-01"},
                    "inSample": {"total_return": 0.10, "sharpe": 1.5, "max_drawdown": -0.04, "trade_count": 12},
                    "outOfSample": {"total_return": 0.04, "sharpe": 0.8, "max_drawdown": -0.06, "trade_count": 5},
                    "oosAvailable": True,
                    "bestParams": {"fast": 10},
                }
            ],
            "combinedEquity": [
                {"index": 0, "ts": "2024-03-02", "equity": 100000.0},
                {"index": 1, "ts": "2024-03-03", "equity": 100500.0},
            ],
        },
        "trades": [
            {"symbol": "SPY", "side": "buy", "pnl": 250.0, "qty": 10},
        ],
    }
    folds_rows = list(csv.DictReader(io.StringIO(render_walkforward_folds_csv(artifact))))
    assert len(folds_rows) == 1
    assert folds_rows[0]["fold"] == "1"
    assert folds_rows[0]["oos_available"] == "True"
    assert folds_rows[0]["oos_sharpe"] == "0.8"

    eq_rows = list(csv.DictReader(io.StringIO(render_equity_curve_csv(artifact))))
    assert len(eq_rows) == 2
    assert eq_rows[1]["equity"] == "100500.0"

    trade_rows = list(csv.DictReader(io.StringIO(render_trades_csv(artifact))))
    assert len(trade_rows) == 1
    assert trade_rows[0]["symbol"] == "SPY"


# ── Phase 1: RunCard, digest lookup & replay verification ───────────────────


class _FakeStore:
    def __init__(self, rows: list[tuple[str, str]], experiments: dict[str, dict[str, Any]]):
        self._db = sqlite3.connect(":memory:")
        self._db.row_factory = sqlite3.Row
        self._db.execute("CREATE TABLE QuantRunManifest (experimentId TEXT PRIMARY KEY, digest TEXT)")
        self._db.executemany("INSERT INTO QuantRunManifest (experimentId, digest) VALUES (?, ?)", rows)
        self._experiments = experiments

    def get_experiment(self, exp_id: str) -> dict[str, Any]:
        return self._experiments[exp_id]


def test_build_run_card_and_digest_lookup():
    exp = {
        "id": "exp_abc",
        "kind": "backtest",
        "status": "OK",
        "strategyId": "s1",
        "strategyVersion": "1.0.0",
        "metrics": {"sharpe": 1.2},
        "warnings": [],
    }
    manifest = {
        "digest": "abcdef1234567890",
        "engineVersion": "2.0",
        "data": {"symbols": ["SPY"], "sources": {"SPY": "jdds"}, "interval": "1d", "series": {"SPY": {"sha256": "x"}}},
    }
    card = build_run_card(exp, manifest)
    assert card["manifestDigest"] == "abcdef1234567890"
    assert "--digest abcdef1234567890" in card["replayCommand"]

    store = _FakeStore([("exp_abc", "abcdef1234567890"), ("exp_xyz", "ab99990000111122")], {"exp_abc": exp})
    assert find_experiment_by_digest(store, "abcdef")["id"] == "exp_abc"
    with pytest.raises(ExperimentNotFound, match="hexadecimal"):
        find_experiment_by_digest(store, "%")
    with pytest.raises(ExperimentNotFound, match="ambiguous"):
        find_experiment_by_digest(store, "ab")
    with pytest.raises(ExperimentNotFound, match="no experiment found"):
        find_experiment_by_digest(store, "deadbeef")


def test_risk_xray_preserves_zero_values():
    exp = {"id": "exp_zero", "strategyId": "s", "strategyVersion": "1", "kind": "backtest",
           "metrics": {"var_95": 0.0, "deflated_sharpe": 0.0}}
    xray = build_risk_xray(exp, {}, monte_carlo={"probabilityOfLoss": 0.0, "p05": 0.0, "trials": 100})
    assert xray["sections"]["tailRisk"]["status"] == "AVAILABLE"
    assert xray["sections"]["tailRisk"]["var95"] == 0.0
    assert xray["sections"]["tailRisk"]["monteCarlo"]["probabilityOfLoss"] == 0.0
    assert xray["sections"]["overfittingChecks"]["deflatedSharpe"] == 0.0


def test_verify_replay_against_manifest():
    m1 = {"digest": "aaa", "engineVersion": "1", "data": {"series": {"SPY": {"sha256": "h1"}}}}
    m2 = {"digest": "aaa", "engineVersion": "1", "data": {"series": {"SPY": {"sha256": "h2"}}}}
    res = verify_replay_against_manifest(m1, m2, {"sharpe": 1.0}, {"sharpe": 1.0})
    assert res["dataDrifted"] is True
    assert res["manifestMatch"] is False
    assert res["metricsComparison"]["reproduced"] is True


# ── Phase 1: Quant CLI ──────────────────────────────────────────────────────


def test_quant_cli_route_and_alpha_zoos(capsys):
    assert quant_cli(["route", "local:AAPL.US", "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["source"] == "local"
    assert out["symbol"] == "AAPL"
    assert out["market"] == "US"

    assert quant_cli(["alpha", "zoos", "--json"]) == 0
    zoos = json.loads(capsys.readouterr().out)
    ids = {z["id"] for z in zoos["zoos"]}
    assert {"gtja191", "alpha101", "qlib158", "academic", "fundamental"}.issubset(ids)
    assert zoos["totalFactors"] > 0


# ── Phase 5: Universal Broker CSV Importer ──────────────────────────────────


def test_broker_csv_importer_formats_and_skips():
    from harness.quant.broker_csv import parse_broker_csv

    generic = "timestamp,symbol,side,qty,price,fee\n2024-01-02,AAPL,buy,10,185.5,1.0\n2024-01-03,,buy,5,100,0\n"
    res = parse_broker_csv(generic)
    assert res["format"] == "generic"
    assert res["tradeCount"] == 1
    assert res["skippedCount"] == 1
    assert res["trades"][0]["symbol"] == "AAPL"
    assert res["trades"][0]["direction"] == "long"
    assert res["totalFees"] == 1.0
    assert res["totalNotional"] == 1855.0

    ibkr = "Symbol,Date/Time,Quantity,T. Price,Comm/Fee\nSPY,2024-01-02 10:00:00,-5,470.25,-1.25\n"
    res_ibkr = parse_broker_csv(ibkr)
    assert res_ibkr["format"] == "ibkr"
    assert res_ibkr["trades"][0]["direction"] == "short"
    assert res_ibkr["trades"][0]["quantity"] == 5.0
    assert res_ibkr["trades"][0]["fee"] == 1.25
