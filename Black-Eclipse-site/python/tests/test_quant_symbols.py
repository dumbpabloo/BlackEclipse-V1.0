"""Canonical quant symbols: exchange-qualified input maps to the engine key."""

from __future__ import annotations

import pytest

from harness.quant.symbols import market_hint, normalize_symbol, split_symbol


@pytest.mark.parametrize("raw,bare,market", [
    ("SPY", "SPY", None),
    ("spy", "SPY", None),
    ("US:SPY", "SPY", "US"),
    ("NASDAQ:QQQ", "QQQ", "US"),
    ("SPY.US", "SPY", "US"),
    ("BTC-USD", "BTC-USD", None),
    ("EURUSD", "EURUSD", None),
    ("^GSPC", "^GSPC", None),
])
def test_split_symbol(raw, bare, market):
    assert split_symbol(raw) == (bare, market)
    assert normalize_symbol(raw) == bare
    assert market_hint(raw) == market


def test_unknown_namespace_is_not_silently_stripped():
    assert split_symbol("WEIRD:THING") == ("WEIRD:THING", None)


@pytest.mark.parametrize("raw,bare,hint", [
    ("RELIANCE.NS", "RELIANCE", "IN"),
    ("500325.BO", "500325", "IN"),
    ("005930.KS", "005930", "KR"),
    ("2330.TW", "2330", "TW"),
    ("6488.TWO", "6488", "TW"),
    ("VNM.VN", "VNM", "VN"),
    ("PETR4.SA", "PETR4", "BR"),
    ("YPF.BA", "YPF", "AR"),
    ("600519.SH", "600519", "CN"),
    ("000001.SZ", "000001", "CN"),
    ("NSE:INFY", "INFY", "IN"),
    ("KRX:005930", "005930", "KR"),
    ("HOSE:VNM", "VNM", "VN"),
    ("B3:PETR4", "PETR4", "BR"),
])
def test_new_venue_qualifiers_are_split(raw, bare, hint):
    assert split_symbol(raw) == (bare, hint)
    assert normalize_symbol(raw) == bare
    assert market_hint(raw) == hint
