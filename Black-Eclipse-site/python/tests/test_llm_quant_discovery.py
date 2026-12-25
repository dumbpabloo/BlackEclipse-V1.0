"""Focused tests for LLM-driven quant ideation, synthesis, and research loop."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone

from harness.quant.discovery.llm_ideation import ideate_hypotheses_llm
from harness.quant.discovery.llm_synthesizer import synthesize_strategy_llm
from harness.quant.discovery.research_loop import run_quant_research_session


def _synthetic_rows(n: int = 120) -> list[dict]:
    rows = []
    price = 100.0
    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    for i in range(n):
        price *= 1.003 if (i // 15) % 2 == 0 else 0.998
        rows.append({
            "timestamp": (start + timedelta(days=i)).isoformat().replace("+00:00", "Z"),
            "open": price * 0.999,
            "high": price * 1.002,
            "low": price * 0.998,
            "close": price,
            "volume": 1000.0 + i * 5.0,
        })
    return rows


def _valid_spec(symbol: str = "AAPL") -> dict:
    return {
        "strategy": {"id": "keltner_obv_test", "name": "Keltner + OBV", "version": "1.0.0"},
        "asset_class": "equity",
        "universe": {"symbols": [symbol]},
        "timeframes": {"primary": "1d"},
        "indicators": [
            {"id": "kc", "type": "keltner", "params": {"period": 14, "atr_period": 10, "mult": 1.2}},
            {"id": "atr", "type": "atr", "params": {"period": 14}},
        ],
        "rules": {
            "entry": {
                "long": {"conditions": [{"left": {"ref": "close"}, "op": "cross_above", "right": {"ref": "kc_upper"}}]},
                "short": {"conditions": [{"left": {"ref": "close"}, "op": "cross_below", "right": {"ref": "kc_lower"}}]},
            },
            "exit": {
                "long": {"conditions": [{"left": {"ref": "close"}, "op": "cross_below", "right": {"ref": "kc_middle"}}]},
                "short": {"conditions": [{"left": {"ref": "close"}, "op": "cross_above", "right": {"ref": "kc_middle"}}]},
                "stop_loss": {"type": "atr", "value": 2.0},
            },
        },
        "position_sizing": {"type": "percent_equity", "value": 50},
        "risk": {"allow_short": True, "max_risk_per_trade_pct": 2.0},
        "execution": {
            "commission": {"type": "percentage", "value": 0.05},
            "slippage": {"type": "percentage", "value": 0.05},
            "spread": {"type": "bps", "value": 2.0},
        },
    }


def test_ideation_unavailable_without_llm() -> None:
    result = asyncio.run(
        ideate_hypotheses_llm(symbol="AAPL", diagnostics={"structure": "trending"}, llm_call=None)
    )
    assert result["status"] == "UNAVAILABLE"
    assert result["hypotheses"] == []


def test_ideation_skips_duplicate_prior_title() -> None:
    async def fake_llm(system: str, user: str) -> str:
        return json.dumps([
            {"title": "Old Idea", "thesis": "Already tested"},
            {"title": "Keltner Expansion Break", "thesis": "Volatility compression breakouts persist."},
        ])

    result = asyncio.run(
        ideate_hypotheses_llm(
            symbol="AAPL",
            diagnostics={"structure": "volatility_clustered"},
            prior_hypotheses=[{"id": "hyp_1", "title": "Old Idea", "status": "rejected"}],
            llm_call=fake_llm,
            count=2,
        )
    )
    assert result["status"] == "OK"
    assert result["skippedDuplicates"] == 1
    assert len(result["hypotheses"]) == 1
    assert result["hypotheses"][0]["title"] == "Keltner Expansion Break"


def test_synthesizer_auto_repairs_invalid_first_attempt() -> None:
    calls = {"n": 0}

    async def fake_llm(system: str, user: str) -> str:
        calls["n"] += 1
        if calls["n"] == 1:
            return "not valid json {"
        return json.dumps(_valid_spec("AAPL"))

    result = asyncio.run(
        synthesize_strategy_llm(
            {"id": "hyp_1", "title": "Keltner Expansion", "thesis": "Breakout after compression"},
            symbol="AAPL",
            llm_call=fake_llm,
            max_repairs=2,
        )
    )
    assert result["status"] == "OK"
    assert result["valid"] is True
    assert result["attempts"] == 2


def test_research_loop_counts_real_trials_and_critiques() -> None:
    async def fake_llm(system: str, user: str) -> str:
        if "senior quantitative researcher" in system:
            return json.dumps([
                {"title": "Keltner Breakout v1", "thesis": "Range expansion persists."},
            ])
        if "quantitative strategy engineer" in system:
            return json.dumps(_valid_spec("AAPL"))
        if "skeptical quant portfolio manager" in system:
            return json.dumps([
                {
                    "hypothesisId": "placeholder",
                    "verdict": "promote_candidate",
                    "diagnosis": "Positive OOS.",
                    "nextAction": "Run walk-forward.",
                }
            ])
        return "[]"

    result = asyncio.run(
        run_quant_research_session(
            _synthetic_rows(120),
            symbol="AAPL",
            goal="find a volatility breakout strategy",
            llm_call=fake_llm,
            use_literature=False,
            max_rounds=1,
            candidates_per_round=1,
        )
    )
    assert result["status"] == "OK"
    assert result["trialCount"] == 1
    assert len(result["rounds"]) == 1
