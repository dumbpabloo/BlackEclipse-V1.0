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
