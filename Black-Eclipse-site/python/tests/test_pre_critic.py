"""Unit tests for asset-class pre-backtest adversarial critic."""

from __future__ import annotations

import asyncio
import json

from harness.quant.discovery.pre_critic import (
    build_pre_critic_prompt,
    infer_market_type,
    review_hypothesis_pre_backtest,
)
from harness.quant.discovery.research_loop import run_quant_research_session


def test_infer_market_type_covers_asset_classes() -> None:
    assert infer_market_type("AAPL") == "equities"
    assert infer_market_type("BTC-USD") == "crypto"
    assert infer_market_type("SOLUSDT") == "crypto"
    assert infer_market_type("ES=F") == "futures"
    assert infer_market_type("EURUSD") == "fx"
    assert infer_market_type("EURUSD=X") == "fx"
    assert infer_market_type("SPY250117C00500000") == "options"
    assert infer_market_type("AAPL", override="futures") == "futures"


def test_prompt_uses_market_specific_checklist() -> None:
    assert "funding" in build_pre_critic_prompt("crypto").lower()
    assert "contango" in build_pre_critic_prompt("futures").lower()
    assert "pin risk" in build_pre_critic_prompt("options").lower()
    assert "swap" in build_pre_critic_prompt("fx").lower()


def test_pre_critic_skipped_without_llm() -> None:
    res = asyncio.run(
        review_hypothesis_pre_backtest({"title": "Test"}, market_type="equities", llm_call=None)
    )
    assert res["status"] == "SKIPPED"
    assert res["passes"] is True


def test_pre_critic_kill_skips_synthesis_in_research_loop() -> None:
    from datetime import datetime, timedelta, timezone

    synth_called = {"count": 0}
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    rows = [
        {
            "timestamp": (start + timedelta(days=i)).isoformat().replace("+00:00", "Z"),
            "open": 100.0 + i * 0.1,
            "high": 101.0 + i * 0.1,
            "low": 99.0 + i * 0.1,
            "close": 100.5 + i * 0.1,
            "volume": 1000.0,
        }
        for i in range(100)
    ]

    async def fake_llm(system: str, user: str) -> str:
        if "senior quantitative researcher" in system:
            return json.dumps([{"title": "Short Vol Carry", "thesis": "Always earns premium."}])
        if "KILL flawed ideas BEFORE" in system:
            return json.dumps({
                "verdict": "kill",
                "reasoning": "Ignores tail risk and pin risk.",
                "killReasons": ["short-vol tail risk"],
            })
        if "quantitative strategy engineer" in system:
            synth_called["count"] += 1
            return "{}"
        return "[]"

    result = asyncio.run(
        run_quant_research_session(
            rows,
            symbol="SPY250117C00500000",
            goal="harvest vol",
            llm_call=fake_llm,
            use_literature=False,
            use_pre_critic=True,
            max_rounds=1,
            candidates_per_round=1,
        )
    )
    assert synth_called["count"] == 0
    assert result["trialCount"] == 0
    assert result["rounds"][0]["trials"][0]["status"] == "pre_critic_killed"
