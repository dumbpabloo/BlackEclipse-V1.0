"""Orderflow engine extensions: TPO, tape/ladder/flow, depth heatmap grid.

Expected numbers mirror ``src/lib/orderflow/tape.ts`` and
``src/lib/orderflow/depth-map.ts``; both twins must agree on the same fixtures.
"""

from __future__ import annotations

from harness.orderflow import (
    Trade,
    big_prints,
    build_depth_grid,
    build_ladder,
    build_tape,
    build_tpo,
    capability_report,
    summarize_flow,
    value_area,
)


def t(time: int, price: float, qty: float = 1.0, side: str = "buy"):
    return Trade(time=time, price=price, qty=qty, side=side)  # type: ignore[arg-type]


def test_tape_ladder_flow_and_big_prints():
    trades = [
        t(1_000, 100, 2, "buy"),
        t(2_000, 100, 3, "sell"),
        t(3_000, 101, 5, "buy"),
    ]
    tape = build_tape(trades, limit=2)
    assert [row["ts"] for row in tape] == [3_000, 2_000]
    assert tape[0]["notional"] == 505

    ladder = build_ladder(trades, step=1)
    assert ladder["buyVolume"] == 7
    assert ladder["sellVolume"] == 3
    assert ladder["delta"] == 4
    assert ladder["poc"] == 101
    assert [level["price"] for level in ladder["levels"]] == [101, 100]

    flow = summarize_flow(trades)
    assert flow == {
        "buyVolume": 7.0, "sellVolume": 3.0, "delta": 4.0,
        "buyShare": 0.7, "prints": 3, "cvd": 4.0,
    }
    big = big_prints(trades, threshold=400, limit=10)
    assert [row["notional"] for row in big] == [505]

    area = value_area(ladder)
    assert (area["poc"], area["vah"], area["val"]) == (101, 101, 100)
    assert area["total"] == 10


def test_tpo_profile_matches_browser_rules():
    trades = [
        t(0, 100, 1, "buy"),
        t(1_000, 101, 1, "sell"),
        t(1_800_000, 100, 1, "buy"),
        t(1_800_001, 102, 1, "buy"),
    ]
    profile = build_tpo(trades, bucket_ms=1_800_000, step=1)
    assert profile["periods"] == 2
    assert profile["total"] == 4
    assert profile["poc"] == 100
    counts = {level["price"]: level["count"] for level in profile["levels"]}
    assert counts == {102: 1, 101: 1, 100: 2}
    assert profile["valueLow"] == 100
    assert profile["valueHigh"] == 101

    empty = build_tpo([], step=1)
    assert empty["levels"] == [] and empty["poc"] is None


def test_depth_grid_matches_ts_fixture():
    grid = build_depth_grid(
        [{"ts": 1_000, "bids": [[100, 5]], "asks": [[101, 4]]}],
        from_ms=0, to_ms=20_000, res_ms=10_000, price_step=1,
    )
    assert grid["columns"] == 3
    assert grid["rows"] == 2
    assert grid["lo"] == 100
    assert grid["hi"] == 102
    assert grid["known"] == [True, True, True]
    assert grid["shares"] == [[5.0, 5.0, 5.0], [4.0, 4.0, 4.0]]
    assert grid["reference"] == 5.0
    assert grid["knownUntil"] == 1_000


def test_depth_grid_marks_unknown_columns_and_empty_window():
    grid = build_depth_grid(
        [{"ts": 25_000, "bids": [[100, 2]], "asks": [[101, 3]]}],
        from_ms=0, to_ms=30_000, res_ms=10_000, price_step=1,
    )
    assert grid["known"] == [False, False, True, True]
    assert grid["shares"][0] == [None, None, 2.0, 2.0]
    assert grid["shares"][1] == [None, None, 3.0, 3.0]

    empty = build_depth_grid([], from_ms=0, to_ms=30_000, res_ms=10_000)
    assert empty["rows"] == 0
    assert empty["shares"] == []
    assert "no depth snapshots" in empty["reason"]


def test_capability_report_names_missing_inputs():
    report = capability_report(symbol="AAPL", trades=0, depth=0)
    assert report["trades"] is False and report["depth"] is False
    assert "no stored prints" in report["reason"]
    ok = capability_report(symbol="BTCUSDT", trades=10, depth=5, depth_history=3)
    assert ok["trades"] and ok["depth"] and ok["depthHistory"]
    assert ok["reason"] is None
