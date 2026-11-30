"""W7: deterministic cards projected from a tool payload."""

from __future__ import annotations

from harness.tool_cards import build_tool_card


def test_quote_card_reads_the_payload_not_the_model():
    data = {
        "symbol": "AAPL",
        "price": 210.42,
        "changePercent": 1.25,
        "volume": 51_000_000,
        "status": "OK",
        "envelope": {
            "provider": "jdds",
            "qualityVerdict": "VALID",
            "observationTimestamp": "2026-11-29T14:00:00Z",
            "stale": False,
        },
    }
    card = build_tool_card("market_get_quote", data)
    assert card["kind"] == "quote"
    assert card["symbol"] == "AAPL"
    assert card["source"] == "jdds"
    assert card["status"] == "ok"
    assert card["asOf"] == "2026-11-29T14:00:00Z"
    fields = {field["label"]: field["value"] for field in card["fields"]}
    assert fields["Price"] == "210.42"
    assert fields["Change %"] == "1.25"
    assert len(card["payloadSha256"]) == 64


def test_a_stale_envelope_is_a_stale_card():
    card = build_tool_card(
        "market_get_quote",
        {"symbol": "AAPL", "price": 1, "envelope": {"stale": True, "qualityVerdict": "STALE"}},
    )
    assert card["status"] == "stale"
    assert card["fields"]


def test_price_history_card_bounds_the_table():
    rows = [
        {"date": f"2026-01-{index + 1:02d}", "close": 100 + index}
        for index in range(20)
    ]
    card = build_tool_card("market_get_ohlcv", {"symbol": "AAPL", "rows": rows})
    assert card["kind"] == "price_history"
    assert card["table"]["columns"][0]["key"] == "date"
    assert len(card["table"]["rows"]) == 8
    fields = {field["label"]: field["value"] for field in card["fields"]}
    assert fields["Observations"] == "20"
    assert fields["Last"] == "119.0"


def test_web_search_and_screener_cards_use_results_rows():
    web = build_tool_card(
        "research_search",
        {"results": [{"title": "A", "url": "https://a.test", "snippet": "x"}]},
    )
    assert web["kind"] == "web_search"
    assert web["table"]["rows"][0]["title"] == "A"

    screen = build_tool_card(
        "screen_market",
        {"rows": [{"symbol": "AAPL", "score": 9}, {"symbol": "MSFT", "score": 8}]},
    )
    assert screen["kind"] == "screener"
    assert len(screen["table"]["rows"]) == 2


def test_unknown_or_empty_shapes_fall_back_safely():
    assert build_tool_card("something_else", {"status": "OK"}) is None
    assert build_tool_card("something_else", {}) is None
    assert build_tool_card("something_else", None) is None

    generic = build_tool_card("something_else", {"alpha": 1, "beta": "two"})
    assert generic["kind"] == "generic"
    assert {field["label"] for field in generic["fields"]} == {"alpha", "beta"}


def test_the_same_payload_gets_the_same_fingerprint():
    first = build_tool_card("market_get_quote", {"symbol": "AAPL", "price": 1})
    second = build_tool_card("market_get_quote", {"symbol": "AAPL", "price": 1})
    third = build_tool_card("market_get_quote", {"symbol": "AAPL", "price": 2})
    assert first["payloadSha256"] == second["payloadSha256"]
    assert third["payloadSha256"] != first["payloadSha256"]
