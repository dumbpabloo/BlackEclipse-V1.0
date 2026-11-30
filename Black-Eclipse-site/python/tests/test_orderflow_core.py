"""Orderflow core: parity with the browser module and the documented rules.

No network, no database. Every expectation is hand-computed and mirrors
``src/lib/chart/orderflow/orderflow.test.ts`` so the two engines cannot drift.
"""

from __future__ import annotations

import pytest

from harness.orderflow import (
    Trade,
    build_footprint,
    footprint_imbalances,
    price_to_ticks,
    round_to_step_nearest,
    round_to_step_side,
    step_decimals,
    ticks_to_price,
    track_naked_pocs,
    volume_profile,
)


def trade(time: int = 0, price: float = 100.0, qty: float = 1.0, side: str = "buy") -> Trade:
    return Trade(time=time, price=price, qty=qty, side=side)  # type: ignore[arg-type]


def test_tick_units_round_trip_and_round_half_up():
    assert step_decimals(0.01) == 2
    assert step_decimals(1e-8) == 8
    assert price_to_ticks(100.126, 0.01) == 10013
    assert ticks_to_price(10013, 0.01) == 100.13
    assert round_to_step_nearest(100.5, 1) == 101
    assert round_to_step_nearest(100.49, 1) == 100
    assert round_to_step_side(100.126, "sell", 0.01) == 100.12
    assert round_to_step_side(100.126, "buy", 0.01) == 100.13


def test_footprint_splits_sides_and_derives_delta():
    columns = build_footprint(
        [
            trade(0, 100.0, 2, "buy"),
            trade(1, 100.0, 3, "sell"),
            trade(2, 100.5, 4, "buy"),
            trade(2, 101.0, 1, "sell"),
            trade(60_001, 101.0, 7, "buy"),
        ],
        bucket_ms=60_000,
        step=0.5,
    )
    assert [column.start for column in columns] == [0, 60_000]
    first = columns[0]
    assert (first.buy, first.sell, first.delta) == (6, 4, 2)
    at_100 = next(level for level in first.levels if level.price == 100)
    assert (at_100.buy, at_100.sell, at_100.buy_count, at_100.sell_count) == (2, 3, 1, 1)


def test_poc_is_highest_volume_with_a_higher_price_tiebreak():
    [column] = build_footprint(
        [trade(0, 100, 2), trade(0, 101, 2)],
        bucket_ms=60_000,
        step=1,
    )
    assert column.poc == 101
    assert column.max_cluster == {
        "bid_ask": 2,
        "volume_profile": 2,
        "delta_profile": 2,
    }


def test_footprint_does_not_synthesise_empty_buckets():
    columns = build_footprint([trade(0), trade(180_000)], bucket_ms=60_000, step=1)
    assert [column.start for column in columns] == [0, 180_000]


def test_side_binning_moves_edge_prints():
    prints = [trade(0, 100.6, 1, "sell"), trade(0, 100.6, 1, "buy")]
    nearest = build_footprint(prints, bucket_ms=60_000, step=1)
    assert [level.price for level in nearest[0].levels] == [101]
    side = build_footprint(prints, bucket_ms=60_000, step=1, side_rounding=True)
    assert [level.price for level in side[0].levels] == [100, 101]


def test_diagonal_imbalance_flags_sell_against_the_cell_above():
    [column] = build_footprint(
        [
            trade(0, 100, 30, "sell"),
            trade(0, 101, 10, "buy"),
            trade(0, 99, 1, "sell"),
        ],
        bucket_ms=60_000,
        step=1,
    )
    marks = footprint_imbalances(column, threshold_percent=200)
    assert any(
        mark.price == 100 and mark.side == "sell" and mark.ratio_percent == 300
        for mark in marks
    )
    assert all(mark.side != "buy" for mark in marks)


def test_a_lone_level_never_compares_with_itself():
    [column] = build_footprint(
        [trade(0, 100, 5, "buy"), trade(0, 100, 5, "sell")],
        bucket_ms=60_000,
        step=1,
    )
    assert footprint_imbalances(column, threshold_percent=10) == []


def test_volume_profile_poc_and_upward_value_area():
    profile = volume_profile(
        [
            trade(0, 100, 5),
            trade(0, 101, 3, "sell"),
            trade(0, 102, 1),
            trade(0, 103, 1),
        ],
        step=1,
    )
    assert (profile.total, profile.poc) == (10, 100)
    assert profile.value_area is not None
    assert (profile.value_area.val, profile.value_area.vah) == (100, 102)
    assert profile.value_area.volume == 9


def test_value_area_expands_down_without_recounting_the_poc_row():
    profile = volume_profile(
        [
            trade(0, 90, 2),
            trade(0, 91, 2),
            trade(0, 100, 5),
            trade(0, 101, 1),
        ],
        step=1,
    )
    assert profile.value_area is not None
    assert (profile.value_area.val, profile.value_area.vah) == (90, 100)
    assert profile.value_area.volume == 9


def test_profile_time_window_and_empty_input():
    windowed = volume_profile(
        [trade(1_000, 100, 1), trade(2_000, 200, 1)],
        step=1,
        start=1_500,
        end=2_500,
    )
    assert [level.price for level in windowed.levels] == [200]
    empty = volume_profile([], step=0.5)
    assert empty.levels == [] and empty.poc is None and empty.value_area is None


def test_naked_poc_is_filled_by_a_later_range_only():
    from harness.orderflow.profile import ProfileRange

    lines = track_naked_pocs(
        [
            ProfileRange(start=0, low=99, high=101, poc=100),
            ProfileRange(start=1, low=99.5, high=102, poc=101.5),
            ProfileRange(start=2, low=102, high=104, poc=103),
        ]
    )
    assert (lines[0].price, lines[0].start, lines[0].end, lines[0].status) == (100, 0, 1, "filled")
    assert (lines[1].price, lines[1].end, lines[1].status) == (101.5, None, "naked")
    assert lines[2].status == "naked"

    [only] = track_naked_pocs([ProfileRange(start=0, low=90, high=110, poc=100)])
    assert only.status == "naked"


def test_invalid_step_is_named():
    with pytest.raises(ValueError):
        step_decimals(0)
    with pytest.raises(ValueError):
        build_footprint([], bucket_ms=0, step=1)
