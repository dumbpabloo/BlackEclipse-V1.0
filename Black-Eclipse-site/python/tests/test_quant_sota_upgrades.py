"""Tests for SOTA quant harness upgrades:
1. Automatic trial accounting + hard DSR/PBO promotion gate
2. Bi-temporal point-in-time firewall & survivorship guards
3. Columnar Parquet / NumPy .npz dataset storage
4. Implementation shortfall replay & cost calibration
5. Planted-trap adversarial QuantBench suite
"""

from __future__ import annotations

import sqlite3
import tempfile
from pathlib import Path

import numpy as np
import pytest

from harness.quant.columnar import detect_columnar_backend, read_columnar, write_columnar
from harness.quant.lifecycle import LifecycleError, LifecycleService
from harness.quant.point_in_time import (
    apply_delisting_returns,
    as_of_universe,
    detect_lookahead_leak,
    filter_point_in_time,
)
from harness.quant.shortfall_replay import decompose_shortfall
from harness.quant.trial_accounting import TrialLedger, evaluate_promotion_gate
from harness.quant_bench.cases import CASES
from harness.quant_bench.runner import run_benchmark


class _FakeQuantStore:
    def __init__(self) -> None:
        self._db = sqlite3.connect(":memory:")
        self._db.row_factory = sqlite3.Row

    def get_strategy(self, strategy_id: str, version: str) -> dict:
        return {"id": strategy_id, "version": version, "spec": {"implementationStatus": "tested"}}

    def get_experiment(self, experiment_id: str) -> dict:
        return {"id": experiment_id}


def test_trial_ledger_and_hard_lifecycle_gate():
    store = _FakeQuantStore()
    ledger = TrialLedger(store)
    for sr in [0.02, -0.01, 0.05, 0.01, 0.03]:
        ledger.record_trial("hyp_abc123", sharpe=sr, strategy_id="s1", version="v1")

    assert ledger.trial_count("hyp_abc123") == 5
    assert len(ledger.trial_sharpes("hyp_abc123")) == 5

    rng = np.random.default_rng(42)
    noise = rng.normal(0.0, 0.01, size=200).tolist()
    verdict = evaluate_promotion_gate(noise, trial_sharpes=ledger.trial_sharpes("hyp_abc123"), pbo_value=0.6)
    assert verdict["passed"] is False
    assert verdict["trialCount"] == 5

    life = LifecycleService(store)
    life.transition("s1", "v1", "specified", actor="quant")
    life.transition("s1", "v1", "implemented", actor="quant")
    life.transition("s1", "v1", "backtested", actor="quant", evidence={"experimentId": "exp_1"})

    # Under-reporting trial count must fail
    with pytest.raises(LifecycleError) as exc_info:
        life.transition(
            "s1",
            "v1",
            "validated",
            actor="quant",
            evidence={
                "outOfSample": True,
                "deflatedSharpe": 0.98,
                "pbo": 0.20,
                "hypothesisId": "hyp_abc123",
                "trialCount": 2,
            },
        )
    assert exc_info.value.code == "TRIAL_COUNT_MISMATCH"

    # Low DSR must fail
    with pytest.raises(LifecycleError) as exc_low_dsr:
        life.transition(
            "s1",
            "v1",
            "validated",
            actor="quant",
            evidence={"outOfSample": True, "deflatedSharpe": 0.70, "pbo": 0.20},
        )
    assert exc_low_dsr.value.code == "DSR_GATE_FAILED"

    # High PBO must fail
    with pytest.raises(LifecycleError) as exc_high_pbo:
        life.transition(
            "s1",
            "v1",
            "validated",
            actor="quant",
            evidence={"outOfSample": True, "deflatedSharpe": 0.97, "pbo": 0.75},
        )
    assert exc_high_pbo.value.code == "PBO_GATE_FAILED"

    # Honest passing evidence succeeds
    res = life.transition(
        "s1",
        "v1",
        "validated",
        actor="quant",
        evidence={
            "outOfSample": True,
            "deflatedSharpe": 0.98,
            "pbo": 0.20,
            "hypothesisId": "hyp_abc123",
            "trialCount": 5,
        },
    )
    assert res["state"] == "validated"


def test_point_in_time_and_survivorship():
    rows = [
        {"symbol": "MSFT", "timestamp": "2024-03-31", "knownAt": "2024-04-25", "close": 400.0},
        {"symbol": "MSFT", "timestamp": "2024-03-31", "knownAt": "2024-07-15", "close": 405.0},
        {"symbol": "MSFT", "timestamp": "2024-06-30", "knownAt": "2024-07-25", "close": 440.0},
    ]
    leaks = detect_lookahead_leak(rows, as_of="2024-05-01")
    assert len(leaks) == 2

    pit_may = filter_point_in_time(rows, as_of="2024-05-01")
    assert len(pit_may) == 1
    assert pit_may[0]["close"] == 400.0

    pit_aug = filter_point_in_time(rows, as_of="2024-08-01")
    assert len(pit_aug) == 2
    assert pit_aug[0]["close"] == 405.0

    members = [
        {"symbol": "AAPL", "addedAt": "2020-01-01", "removedAt": None},
        {"symbol": "SVB", "addedAt": "2020-01-01", "removedAt": "2023-03-13"},
    ]
    assert as_of_universe(members, as_of="2023-03-01") == ["AAPL", "SVB"]
    assert as_of_universe(members, as_of="2023-04-01") == ["AAPL"]

    series = {
        "SVB": [{"timestamp": "2023-03-10", "open": 100.0, "high": 105.0, "low": 90.0, "close": 95.0, "volume": 1e6}]
    }
    adj = apply_delisting_returns(series, [{"symbol": "SVB", "delistedAt": "2023-03-13", "delistingReturn": -1.0}])
    assert len(adj["SVB"]) == 2
    assert adj["SVB"][-1]["close"] == 0.0
    assert adj["SVB"][-1]["delisted"] is True


def test_columnar_roundtrip_and_pit_filter():
    assert detect_columnar_backend() in ("parquet", "npz")
    with tempfile.TemporaryDirectory() as tmp:
        series = {
            "SPY": [
                {"timestamp": "2024-01-02", "knownAt": "2024-01-02", "open": 470.0, "high": 475.0, "low": 469.0, "close": 474.0, "volume": 1000.0},
                {"timestamp": "2024-01-02", "knownAt": "2024-02-01", "open": 470.0, "high": 475.0, "low": 469.0, "close": 477.0, "volume": 1000.0},
            ],
            "QQQ": [
                {"timestamp": "2024-01-02", "knownAt": "2024-01-02", "open": 400.0, "high": 405.0, "low": 399.0, "close": 404.0, "volume": 500.0},
            ],
        }
        meta = write_columnar(str(Path(tmp) / "bars"), series)
        assert meta["rows"] == 3
        out = read_columnar(meta["path"], symbols=["SPY"], as_of="2024-01-15")
        assert list(out.keys()) == ["SPY"]
        assert len(out["SPY"]) == 1
        assert out["SPY"][0]["close"] == 474.0


def test_shortfall_replay_decomposition():
    sim = [
        {"symbol": "EURUSD", "timestamp": "2024-01-02T10:00:00Z", "side": "buy", "price": 1.1000, "quantity": 10000, "commission": 1.0},
        {"symbol": "EURUSD", "timestamp": "2024-01-02T11:00:00Z", "side": "sell", "price": 1.1050, "quantity": 10000, "commission": 1.0},
    ]
    act = [
        {"symbol": "EURUSD", "timestamp": "2024-01-02T10:00:00Z", "side": "buy", "arrivalPrice": 1.1005, "price": 1.1011, "volume": 10000, "commission": 2.5},
    ]
    rep = decompose_shortfall(act, sim)
    assert rep["status"] == "OK"
    assert rep["matchedFills"] == 1
    assert rep["missedFillCount"] == 1
    assert rep["decompositionBps"]["latencyMean"] > 0
    assert rep["decompositionBps"]["slippageMean"] > 0
    assert rep["decompositionBps"]["feeMean"] > 0


def test_quant_bench_traps_pass():
    trap_cases = [c for c in CASES if c.category == "traps"]
    assert len(trap_cases) == 5
    report = run_benchmark(cases=trap_cases)
    assert report["status"] == "PASS", report["failures"]
