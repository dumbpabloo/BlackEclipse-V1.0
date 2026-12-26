"""Phase 1 hardening tests: freshness propagation, failure cooldowns,
opposite-side & zero-price paper guards, A-share lot sizes, prediction market
calendar, and OpenAI-compatible tool-call JSON normalization.
"""

from __future__ import annotations

import datetime as dt
import json
from types import SimpleNamespace

import pytest

from harness.market.cache import MarketCache
from harness.market.calendar import assess, is_open, last_session_close, market_kind
from harness.market.quality import annotate_payload_freshness, payload_freshness
from harness.models import normalize_openai_tool_calls
from harness.paper.store import PaperError, PaperLedger


# ── 1.1 Partial-staleness propagation ────────────────────────────────────────
def test_payload_freshness_detects_missing_expired_and_future():
    now = dt.datetime(2026, 12, 25, 12, 0, 0, tzinfo=dt.timezone.utc)
    fresh = payload_freshness("2026-12-25T11:30:00Z", 3600, now=now)
    assert fresh["stale"] is False
    assert fresh["age_seconds"] == 1800.0

    expired = payload_freshness("2026-12-25T10:00:00Z", 3600, now=now)
    assert expired["stale"] is True

    future = payload_freshness("2026-12-25T12:05:00Z", 3600, now=now)
    assert future["stale"] is True

    missing = payload_freshness(None, 3600, now=now)
    assert missing["stale"] is True
    assert missing["age_seconds"] is None


def test_annotate_payload_freshness_propagates_partial_staleness():
    now = dt.datetime(2026, 12, 25, 12, 0, 0, tzinfo=dt.timezone.utc)
    overview = {
        "component_updated_at": {
            "macro": "2026-12-25T11:50:00Z",
            "etf_flows": "2026-12-23T00:00:00Z",
        },
        "categories": [
            {"category": "equities", "created_at": "2026-12-25T11:55:00Z", "items": [{"title": "x"}]},
            {"category": "crypto", "created_at": "2026-12-20T00:00:00Z", "items": [{"title": "y"}]},
        ],
    }
    out = annotate_payload_freshness(overview, max_age_seconds=3600, now=now)
    # At least one component is fresh -> available=True, but stale sibling -> stale=True.
    assert out["available"] is True
    assert out["stale"] is True
    assert out["components"]["macro"]["available"] is True
    assert out["components"]["macro"]["stale"] is False
    assert out["components"]["etf_flows"]["available"] is False
    assert out["components"]["etf_flows"]["stale"] is True
    assert out["categories"][0]["stale"] is False
    assert out["categories"][1]["stale"] is True
    assert out["categories"][1]["available"] is False


# ── 1.2 Exponential-backoff symbol failure cooldowns ─────────────────────────
def test_market_cache_failure_cooldown_backoff_and_clear():
    cache = MarketCache(failure_base_cooldown_s=60.0, failure_max_cooldown_s=240.0)
    t0 = 1000.0
    assert cache.failure_retry_after("BAD", market="us", now=t0) == 0.0

    c1 = cache.record_failure("BAD", market="us", now=t0)
    assert c1 == 60.0
    assert cache.failure_retry_after("BAD", market="us", now=t0 + 10.0) == 50.0

    c2 = cache.record_failure("BAD", market="us", now=t0 + 61.0)
    assert c2 == 120.0
    c3 = cache.record_failure("BAD", market="us", now=t0 + 200.0)
    assert c3 == 240.0
    c4 = cache.record_failure("BAD", market="us", now=t0 + 500.0)
    assert c4 == 240.0  # capped

    cache.clear_failure("BAD", market="us")
    assert cache.failure_retry_after("BAD", market="us", now=t0 + 501.0) == 0.0
    assert cache.stats()["cooldownSkips"] == 1


# ── 1.3 Opposite-side position guard, short/cover & valid zero-price marks ───
def test_paper_opposite_side_guard_and_short_cover_reconcile(tmp_path):
    ledger = PaperLedger(str(tmp_path / "paper.db"))
    acct = ledger.create_account(name="guard-test", initial_cash=10_000.0)
    aid = acct["accountId"]

    # Open long
    ledger.submit_order(aid, symbol="AAPL", side="buy", quantity=10, price=100.0)
    with pytest.raises(PaperError) as exc:
        ledger.submit_order(aid, symbol="AAPL", side="short", quantity=5, price=100.0)
    assert exc.value.code == "OPPOSITE_SIDE_OPEN"
    assert exc.value.status_code == 409

    # Close long, then open short
    ledger.submit_order(aid, symbol="AAPL", side="sell", quantity=10, price=110.0)
    short_order = ledger.submit_order(aid, symbol="AAPL", side="short", quantity=10, price=110.0)
    assert short_order["status"] == "filled"

    # Attempt buy while short -> blocked
    with pytest.raises(PaperError) as exc2:
        ledger.submit_order(aid, symbol="AAPL", side="buy", quantity=5, price=105.0)
    assert exc2.value.code == "OPPOSITE_SIDE_OPEN"

    # Mark short at 100 -> profit of +100 on short
    mark = ledger.mark(aid, {"AAPL": 100.0})
    assert mark["nav"] == pytest.approx(10_200.0)

    # Cover short at 100 -> realizes +100
    cover = ledger.submit_order(aid, symbol="AAPL", side="cover", quantity=10, price=100.0)
    assert cover["status"] == "filled"
    reconciled = ledger.reconcile(aid)
    assert reconciled["ok"] is True
    assert reconciled["recomputed"]["realizedPnl"] == pytest.approx(200.0)


def test_paper_mark_accepts_valid_zero_price_and_rejects_negative(tmp_path):
    ledger = PaperLedger(str(tmp_path / "paper_zero.db"))
    acct = ledger.create_account(name="zero-mark", initial_cash=1_000.0)
    aid = acct["accountId"]

    ledger.submit_order(aid, symbol="OPT_EXP", side="buy", quantity=100, price=0.50)
    # Worthless expiration / losing prediction outcome at 0.0 is valid
    mark = ledger.mark(aid, {"OPT_EXP": 0.0})
    assert mark["positionsValue"] == 0.0
    assert mark["nav"] == pytest.approx(950.0)
    assert mark["prices"]["OPT_EXP"] == 0.0

    # Negative mark is still rejected
    with pytest.raises(PaperError) as exc:
        ledger.mark(aid, {"OPT_EXP": -0.01})
    assert exc.value.code == "INVALID_NUMBER"


# ── 1.4 China A-share lot size & 24/7 prediction calendar ────────────────────
def test_paper_china_a_share_lot_size_validation(tmp_path):
    ledger = PaperLedger(str(tmp_path / "paper_cn.db"))
    acct = ledger.create_account(name="cn-lots", initial_cash=100_000.0)
    aid = acct["accountId"]

    with pytest.raises(PaperError) as exc:
        ledger.submit_order(aid, symbol="600519.SH", side="buy", quantity=50, price=10.0)
    assert exc.value.code == "INVALID_LOT_SIZE"
    assert exc.value.detail["lotSize"] == 100

    ok = ledger.submit_order(aid, symbol="600519.SH", side="buy", quantity=200, price=10.0)
    assert ok["status"] == "filled"


def test_prediction_market_calendar_is_24_7_utc():
    sat = dt.datetime(2026, 12, 26, 3, 0, 0, tzinfo=dt.timezone.utc)
    assert market_kind("polymarket") == "prediction"
    assert market_kind(None, "POLYMARKET") == "prediction"
    assert is_open("prediction", sat) is True
    assert last_session_close("prediction", sat) is None
    assessed = assess("polymarket", "2026-12-26T02:55:00Z", now=sat)
    assert assessed["kind"] == "prediction"
    assert assessed["state"] == "open"


# ── 1.5 DeepSeek / OpenAI-compatible tool-call normalization ─────────────────
def test_normalize_openai_tool_calls_parses_stringified_and_double_encoded_args():
    double_encoded = json.dumps(json.dumps({"symbol": "AAPL", "qty": 10}))
    msg = SimpleNamespace(
        additional_kwargs={
            "tool_calls": [
                {"id": "c1", "function": {"name": "buy", "arguments": double_encoded}}
            ]
        },
        tool_calls=[
            {"id": "c1", "name": "buy", "args": '{"symbol": "AAPL", "qty": 10}'}
        ],
    )
    result = SimpleNamespace(generations=[[SimpleNamespace(message=msg)]])
    normalize_openai_tool_calls(result)
    assert msg.tool_calls[0]["args"] == {"symbol": "AAPL", "qty": 10}
    assert json.loads(msg.additional_kwargs["tool_calls"][0]["function"]["arguments"]) == {
        "symbol": "AAPL",
        "qty": 10,
    }
