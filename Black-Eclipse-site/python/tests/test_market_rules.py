"""Market execution rules: limits, lots, settlement, taxes, shorting."""

from __future__ import annotations

import pytest

from harness.quant import market_rules as mr
from harness.quant.strategy import StrategySpec, validate_strategy


def _spec(**overrides) -> StrategySpec:
    base = dict(
        id="s1",
        name="Test",
        universe={"symbols": ["AAPL"]},
    )
    base.update(overrides)
    return StrategySpec(**base)


# -- lot rounding ------------------------------------------------------------


def test_a_share_floors_to_a_whole_100_share_lot():
    rules = mr.rules_for("a_share")
    assert rules.round_size(350) == 300
    assert rules.round_size(99) == 0
    assert rules.round_size(100) == 100


def test_a_share_never_returns_a_partial_lot():
    rules = mr.rules_for("a_share")
    assert rules.round_size(150.9) == 100


def test_fractional_market_keeps_precision():
    rules = mr.rules_for("crypto")
    assert rules.round_size(0.123456789) == pytest.approx(0.12345679, abs=1e-9)


def test_non_positive_and_non_finite_sizes_are_zero():
    rules = mr.rules_for("us_equity")
    for value in (0, -5, float("nan"), float("inf")):
        assert rules.round_size(value) == 0.0


# -- price limits ------------------------------------------------------------


def test_a_share_band_by_board():
    rules = mr.rules_for("a_share")
    assert rules.band(100.0, "main") == (90.0, 110.0)
    assert rules.band(100.0, "chinext") == (80.0, 120.0)
    assert rules.band(100.0, "beijing") == (70.0, 130.0)


def test_a_share_unknown_board_is_not_treated_as_the_loosest():
    assert mr.rules_for("a_share").band(100.0, None) is None
    assert mr.rules_for("a_share").band(100.0, "unknown") is None


def test_us_has_no_band():
    assert mr.rules_for("us_equity").band(100.0, "main") is None


# -- settlement --------------------------------------------------------------


def test_a_share_blocks_same_day_sell():
    ok, reason = mr.rules_for("a_share").can_sell(bought_today=True)
    assert ok is False and "T+1" in reason


def test_a_share_allows_next_day_sell():
    assert mr.rules_for("a_share").can_sell(bought_today=False) == (True, "")


def test_us_allows_same_day_sell():
    assert mr.rules_for("us_equity").can_sell(bought_today=True)[0] is True


# -- shorting ----------------------------------------------------------------


def test_a_share_bans_retail_shorts():
    ok, reason = mr.rules_for("a_share").can_short()
    assert ok is False and "short" in reason


def test_crypto_allows_shorts():
    assert mr.rules_for("crypto").can_short()[0] is True


# -- taxes -------------------------------------------------------------------


def test_a_share_stamp_duty_is_sell_side_only():
    rules = mr.rules_for("a_share")
    assert rules.sell_tax(100_000) == pytest.approx(50.0 + 1.0)   # 5bps + 0.1bps
    assert rules.buy_tax(100_000) == pytest.approx(1.0)          # transfer only


def test_hk_stamp_duty_is_both_sides():
    rules = mr.rules_for("hk_equity")
    assert rules.sell_tax(100_000) == pytest.approx(100.0)
    assert rules.buy_tax(100_000) == pytest.approx(100.0)


def test_zero_notional_has_no_tax():
    assert mr.rules_for("a_share").sell_tax(0) == 0.0


# -- registry ----------------------------------------------------------------


def test_unknown_market_raises_with_the_known_list():
    with pytest.raises(KeyError) as exc:
        mr.rules_for("nasdaq")
    assert "a_share" in str(exc.value)


def test_describe_is_json_shaped():
    payload = mr.rules_for("a_share").describe()
    assert payload["id"] == "a_share"
    assert payload["settleBuyDays"] == 1
    assert payload["allowsShort"] is False


# -- spec integration --------------------------------------------------------


def test_spec_defaults_to_us_equity():
    assert _spec().market == "us_equity"


def test_unknown_market_fails_validation():
    issues = validate_strategy(_spec(market="nasdaq"))
    assert any(issue.code == "UNKNOWN_MARKET" for issue in issues)


def test_a_share_with_shorting_fails_validation():
    issues = validate_strategy(_spec(market="a_share", universe={"symbols": ["600519"]}))
    assert any(issue.code == "MARKET_SHORT_NOT_PERMITTED" for issue in issues)


def test_a_share_without_shorting_validates_cleanly():
    issues = validate_strategy(
        _spec(market="a_share", universe={"symbols": ["600519"]}, risk={"allow_short": False})
    )
    assert not [i for i in issues if i.code == "MARKET_SHORT_NOT_PERMITTED"]


def test_market_survives_the_serialized_spec():
    spec = _spec(market="a_share", universe={"symbols": ["600519"]})
    assert spec.to_dict()["market"] == "a_share"


# -- venue expansion (Vibe-Trading parity) ----------------------------------

def test_new_markets_are_registered():
    for market in (
        "in_equity", "kr_equity", "tw_equity", "vn_equity",
        "br_equity", "ar_equity", "fx_spot", "china_futures", "global_futures",
    ):
        assert mr.is_known(market)
        assert mr.rules_for(market).id == market


@pytest.mark.parametrize("market,days", [
    ("in_equity", 1), ("kr_equity", 2), ("tw_equity", 2),
    ("vn_equity", 2), ("br_equity", 2), ("ar_equity", 1),
])
def test_settlement_holds_by_market(market, days):
    rules = mr.rules_for(market)
    assert rules.settle_buy_days == days
    ok, reason = rules.can_sell(bought_today=True)
    assert ok is False and f"T+{days}" in reason


@pytest.mark.parametrize("market,lot", [
    ("in_equity", 1.0), ("kr_equity", 1.0), ("tw_equity", 1000.0),
    ("vn_equity", 100.0), ("br_equity", 1.0), ("ar_equity", 1.0),
])
def test_new_market_lot_rounding(market, lot):
    rules = mr.rules_for(market)
    assert rules.lot_size == lot
    raw = lot * 3 + lot * 0.5
    assert rules.round_size(raw) == lot * 3
    assert rules.round_size(0) == 0.0


def test_uniform_band_markets_do_not_need_a_share_boards():
    assert mr.rules_for("kr_equity").band(100.0, None) == pytest.approx((70.0, 130.0))
    assert mr.rules_for("tw_equity").band(100.0, "unknown") == pytest.approx((90.0, 110.0))
    assert mr.rules_for("vn_equity").band(100.0, "main") == pytest.approx((93.0, 107.0))
    # A-share still refuses an unknown board (multi-board market).
    assert mr.rules_for("a_share").band(100.0, "unknown") is None


def test_india_tax_stack_charges_both_sides_and_buy_stamp():
    rules = mr.rules_for("in_equity")
    # 0.1% STT both + 0.031% exchange/SEBI = 10.31 bps each side.
    assert rules.sell_tax(100_000) == pytest.approx(103.1)
    # Buy adds 0.015% stamp duty = 11.81 bps.
    assert rules.buy_tax(100_000) == pytest.approx(118.1)
    assert rules.can_short()[0] is False


def test_korea_taiwan_vietnam_sell_taxes_and_shorts():
    assert mr.rules_for("kr_equity").sell_tax(100_000) == pytest.approx(150.0)
    assert mr.rules_for("kr_equity").buy_tax(100_000) == 0.0
    assert mr.rules_for("tw_equity").sell_tax(100_000) == pytest.approx(300.0)
    assert mr.rules_for("tw_equity").commission_min == 20.0
    assert mr.rules_for("vn_equity").sell_tax(100_000) == pytest.approx(100.0)
    for market in ("kr_equity", "tw_equity", "vn_equity", "ar_equity"):
        assert mr.rules_for(market).can_short()[0] is False


def test_brazil_allows_short_and_charges_both_sides():
    rules = mr.rules_for("br_equity")
    assert rules.can_short()[0] is True
    assert rules.sell_tax(100_000) == pytest.approx(60.0)
    assert rules.buy_tax(100_000) == pytest.approx(60.0)


def test_fx_and_futures_allow_shorts_and_fractional_fx():
    assert mr.rules_for("fx_spot").round_size(0.1234567) == pytest.approx(0.123457)
    assert mr.rules_for("fx_spot").can_short()[0] is True
    assert mr.rules_for("china_futures").can_short()[0] is True
    assert mr.rules_for("global_futures").can_short()[0] is True


def test_describe_includes_new_tax_fields():
    payload = mr.rules_for("in_equity").describe()
    assert payload["transactionTaxBpsBoth"] == 10.0
    assert payload["stampDutyBpsBuy"] == 1.5
    assert payload["exchangeFeeBps"] == 0.31


@pytest.mark.parametrize("symbol,market", [
    ("AAPL.US", "us_equity"),
    ("600519.SH", "a_share"),
    ("000001.SZ", "a_share"),
    ("600519", "a_share"),
    ("0700.HK", "hk_equity"),
    ("RELIANCE.NS", "in_equity"),
    ("500325.BO", "in_equity"),
    ("005930.KS", "kr_equity"),
    ("2330.TW", "tw_equity"),
    ("VNM.VN", "vn_equity"),
    ("PETR4.SA", "br_equity"),
    ("YPF.BA", "ar_equity"),
    ("NSE:INFY", "in_equity"),
    ("KRX:005930", "kr_equity"),
    ("HOSE:VNM", "vn_equity"),
    ("B3:PETR4", "br_equity"),
])
def test_market_for_symbol_uses_explicit_venue(symbol, market):
    assert mr.market_for_symbol(symbol) == market


def test_market_for_symbol_does_not_guess_bare_tickers():
    assert mr.market_for_symbol("AAPL") is None
    assert mr.market_for_symbol("BTC-USD") is None
    assert mr.market_for_symbol("WEIRD:THING") is None
