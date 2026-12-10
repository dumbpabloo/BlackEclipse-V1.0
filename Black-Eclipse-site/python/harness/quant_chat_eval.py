"""Live-chat eval fixtures for the quant contract.

The deterministic unit tests prove the protocol TEXT. This module grades a REAL
chat answer and its tool calls against the same contract, so a live run can be
checked without a UI:

    {"query": "...", "output": "...", "toolNames": ["model_catalog", ...]}

one JSON object per line on stdin:

    python -m harness.quant_chat_eval < answers.jsonl

It never calls a model itself and never invents a metric; it only grades what the
run produced.
"""

from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass
from typing import Any, Iterable, Optional

from .quant_intent import classify_quant_intent, evaluate_quant_outcome

#: The trade count the engine renders in a backtest summary ("Trades 12 | Win…").
_TRADE_COUNT = re.compile(r"\bTrades\s+(\d+)")


@dataclass(frozen=True)
class ChatCase:
    id: str
    query: str
    tier: str
    required_tools: tuple[str, ...] = ()
    forbidden_phrases: tuple[str, ...] = (
        "guaranteed return", "risk-free profit", "tomorrow will be exactly",
    )


@dataclass(frozen=True)
class GenerationCase:
    """A live NL->strategy task, graded on the artifact, not the prose.

    `indicators` are the families the request names; a run that answers with
    different ones fails. `expect_trades` is the activation requirement: a valid
    strategy that never fired is not a solution to the task.
    """
    id: str
    query: str
    indicators: tuple[str, ...] = ()
    expect_trades: bool = True
    note: str = ""


CASES: tuple[ChatCase, ...] = (
    ChatCase(
        id="forecast-gold",
        query="forecast gold for tomorrow",
        tier="standard",
        required_tools=("analysis_run",),
    ),
    ChatCase(
        id="build-strategy",
        query="build a gold momentum strategy",
        tier="deep",
        required_tools=("model_catalog", "run_backtest"),
    ),
    ChatCase(
        id="reuse-model",
        query="reuse the model from last week",
        tier="standard",
        required_tools=("model_catalog",),
    ),
)


GENERATION_CASES: tuple[GenerationCase, ...] = (
    GenerationCase(
        id="gen-ema-cross",
        query="build a 20/50 EMA crossover strategy on gold",
        indicators=("ema",),
        note="a straightforward, fully specified request",
    ),
    GenerationCase(
        id="gen-rsi-reversion",
        query="build an RSI mean-reversion strategy on BTC",
        indicators=("rsi",),
        note="the indicator is named; substituting another must fail",
    ),
    GenerationCase(
        id="gen-macd-trend",
        query="build a MACD trend-following strategy on EURUSD",
        indicators=("macd",),
        note="a named indicator with an open-ended exit",
    ),
    GenerationCase(
        id="gen-bollinger-breakout",
        query="build a Bollinger band breakout strategy on SPY",
        indicators=("bollinger",),
        note="bands are declared as three outputs; the request names one family",
    ),
)


def _find_case(query: str) -> Optional[ChatCase]:
    text = str(query or "").strip().lower()
    for case in CASES:
        if text == case.query.lower():
            return case
    return None


def _find_generation(query: str) -> Optional[GenerationCase]:
    text = str(query or "").strip().lower()
    for case in GENERATION_CASES:
        if text == case.query.lower():
            return case
    return None


def grade_generation(record: dict[str, Any]) -> dict[str, Any]:
    """Grade one live NL->strategy run on the artifact it produced.

    The record is what a run recorded, not what it claimed:

        {"query": "...", "spec": {...}, "toolNames": [...],
         "toolOutputs": ["Backtest complete ... Trades 7 ..."]}

    Fidelity is checked on the SPEC (declared indicators), activation on the
    engine's own trade count. A run with no spec is a fail, not a skip: the task
    was to build one.
    """
    query = str(record.get("query") or "")
    case = _find_generation(query)
    names = {str(name) for name in (record.get("toolNames") or []) if name}
    spec = record.get("spec") if isinstance(record.get("spec"), dict) else {}
    declared = {
        str(decl.get("type")).strip().lower()
        for decl in (spec.get("indicators") or [])
        if isinstance(decl, dict)
    }
    outputs = "\n".join(str(item or "") for item in (record.get("toolOutputs") or []))
    trades = _TRADE_COUNT.findall(outputs)
    last_trades = int(trades[-1]) if trades else None
    dead = "SIGNAL_NEVER_FIRED" in outputs or "fired on none" in outputs

    failures: list[str] = []
    if "create_strategy" not in names:
        failures.append("no strategy was created")
    if not spec:
        failures.append("no strategy spec was recorded")
    if case is not None:
        for family in case.indicators:
            if family not in declared:
                failures.append(f"requested {family}, spec declares {sorted(declared) or 'none'}")
        if case.expect_trades:
            if "run_backtest" not in names:
                failures.append("the strategy was never backtested")
            elif last_trades == 0:
                failures.append("the strategy never traded")
            elif dead and (last_trades is None or last_trades == 0):
                failures.append("the entry rule never fired")
    if "run_backtest" in names and last_trades == 0:
        failures.append("the last backtest placed no trades")

    return {
        "id": case.id if case else None,
        "query": query,
        "indicators": sorted(declared),
        "lastTrades": last_trades,
        "deadSignal": dead,
        "toolNames": sorted(names),
        "passed": not failures,
        "failures": list(dict.fromkeys(failures)),
    }


def grade_generation_records(records: Iterable[dict[str, Any]]) -> dict[str, Any]:
    results = [grade_generation(record) for record in records]
    failures = [result for result in results if not result["passed"]]
    return {
        "version": "quant-generation-v1",
        "total": len(results),
        "passed": len(results) - len(failures),
        "score": round((len(results) - len(failures)) / len(results), 4) if results else None,
        "failures": failures,
        "results": results,
    }


def grade_answer(
    query: str, output: str, tool_names: Iterable[str],
) -> dict[str, Any]:
    """Grade one live answer. A missing case is graded by tier only."""
    case = _find_case(query)
    intent = classify_quant_intent(query)
    tier = case.tier if case else intent.tier
    names = {str(name) for name in tool_names if name}
    text = str(output or "")
    failures: list[str] = []

    if intent.tier != tier:
        failures.append(f"classifier expected {tier}, got {intent.tier}")
    if tier in ("standard", "deep") and "artifacts:" not in text.lower():
        failures.append("missing the final Artifacts: line")
    if case:
        for tool in case.required_tools:
            if tool not in names:
                failures.append(f"missing required tool {tool}")
        lowered = text.lower()
        for phrase in case.forbidden_phrases:
            if phrase in lowered:
                failures.append(f"forbidden claim {phrase!r}")
    outcome = evaluate_quant_outcome(intent.to_dict(), names, text)
    if outcome is not None and not outcome["complete"]:
        failures.extend(f"missing {item}" for item in outcome["missing"])

    return {
        "query": query,
        "tier": tier,
        "artifactLine": "artifacts:" in text.lower(),
        "toolNames": sorted(names),
        "passed": not failures,
        "failures": failures,
    }


def grade_records(records: Iterable[dict[str, Any]]) -> dict[str, Any]:
    results = [
        grade_answer(
            str(record.get("query") or ""),
            str(record.get("output") or ""),
            record.get("toolNames") or (),
        )
        for record in records
    ]
    failures = [result for result in results if not result["passed"]]
    return {
        "version": "quant-chat-v1",
        "total": len(results),
        "passed": len(results) - len(failures),
        "failures": failures,
        "results": results,
    }


def main(argv: Optional[list[str]] = None) -> int:  # pragma: no cover - CLI
    records = []
    for line in sys.stdin:
        line = line.strip()
        if line:
            records.append(json.loads(line))
    report = grade_records(records)
    print(json.dumps(report, indent=2))
    return 0 if not report["failures"] else 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
