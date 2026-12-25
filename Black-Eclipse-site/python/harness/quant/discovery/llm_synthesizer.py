"""Free-form LLM StrategySpec synthesizer with deterministic auto-repair.

Replaces the 5-template bottleneck in `synthesize.py` for AI-discovered ideas:
prompts the LLM with the full `INDICATOR_CATALOG` and rule DSL grammar, then
validates every output through:

  1. `parse_strategy` + `validate_strategy` (schema & indicator references),
  2. `rules.trace` on in-sample data (catches dead / never-firing conditions).

If validation fails or a rule fires 0 times, feeds the exact error/trace back
to the LLM for up to `max_repairs` retries.
"""

from __future__ import annotations

import json
from typing import Any, Awaitable, Callable, Optional

from ..data import build_dataset, series_from_rows
from ..engine import build_context
from ..indicators import INDICATOR_CATALOG
from ..rules import trace as rule_trace
from ..strategy import errors_only, parse_strategy, validate_strategy
from .llm_ideation import _extract_json
from .synthesize import infer_asset_class

LLMCaller = Callable[[str, str], Awaitable[str]]


def _indicator_summary() -> dict[str, Any]:
    summary: dict[str, Any] = {}
    for name, meta in INDICATOR_CATALOG.items():
        summary[name] = {
            "outputs": meta.get("outputs") or ["{id}"],
            "params": list((meta.get("defaults") or {}).keys()),
        }
    return summary


def build_synthesis_prompt(
    hypothesis: dict[str, Any],
    *,
    symbol: str,
    interval: str,
    repair_feedback: Optional[str] = None,
) -> tuple[str, str]:
    asset_class = infer_asset_class(symbol)
    system = (
        "You are a quantitative strategy engineer. Translate the given trading "
        "hypothesis into a valid JSON StrategySpec for the Eclipse backtest engine. "
        "Use the full expressiveness of the DSL: combine multiple indicators, regime "
        "filters (e.g. ADX, ATR/close volatility ratios, Donchian/Keltner channels, "
        "OBV/MFI flow confirmation, Bollinger/RSI/Stochastic/CCI/Williams_R/ROC/VWAP), "
        "and logical `all`/`any` groups. Always include realistic execution costs "
        "(commission 0.05%, slippage 0.05%, spread 2 bps) and an explicit stop_loss. "
        "Return ONLY valid JSON matching StrategySpec."
    )
    payload: dict[str, Any] = {
        "hypothesis": {
            "id": hypothesis.get("id"),
            "title": hypothesis.get("title"),
            "thesis": hypothesis.get("thesis"),
            "signalsDescription": hypothesis.get("signalsDescription"),
            "targetRegime": hypothesis.get("targetRegime"),
        },
        "target": {
            "symbol": symbol,
            "interval": interval,
            "asset_class": asset_class,
        },
        "availableIndicators": _indicator_summary(),
        "allowedOperators": [">", ">=", "<", "<=", "==", "!=", "cross_above", "cross_below"],
        "requiredTopLevelKeys": [
            "strategy", "asset_class", "universe", "timeframes",
            "indicators", "rules", "position_sizing", "risk", "execution",
        ],
    }
    if repair_feedback:
        payload["repairFeedback"] = repair_feedback
    return system, json.dumps(payload, ensure_ascii=False, indent=2)


def _check_spec(
    spec_dict: dict[str, Any],
    *,
    symbol: str,
    interval: str,
    sample_rows: Optional[list[dict[str, Any]]] = None,
) -> tuple[bool, list[str], dict[str, Any]]:
    """Validate schema and optionally run `rules.trace` to detect dead rules."""
    issues_out: list[str] = []
    trace_summary: dict[str, Any] = {}
    try:
        spec = parse_strategy(spec_dict)
    except Exception as exc:  # noqa: BLE001
        return False, [f"parse_strategy failed: {exc}"], {}

    issues = errors_only(validate_strategy(spec))
    if issues:
        for i in issues:
            issues_out.append(getattr(i, "message", str(i)))
        return False, issues_out, {}

    if sample_rows and len(sample_rows) >= 40:
        try:
            dataset = build_dataset({symbol: series_from_rows(symbol, interval, sample_rows, source="discovery")})
            series = dataset.series[symbol]
            ctx, _ = build_context(spec, symbol, series, {})
            entry_long = spec.rules.entry.long
            entry_short = spec.rules.entry.short
            long_fired = 0
            short_fired = 0
            stats: dict[str, dict[str, Any]] = {}
            for i in range(series.length):
                if entry_long is not None and rule_trace(entry_long, ctx, i, stats, path="entry.long"):
                    long_fired += 1
                if entry_short is not None and rule_trace(entry_short, ctx, i, stats, path="entry.short"):
                    short_fired += 1
            trace_summary = {"longEntryFired": long_fired, "shortEntryFired": short_fired}
            if long_fired == 0 and short_fired == 0:
                return False, ["Both entry.long and entry.short fired 0 times on in-sample data."], trace_summary
        except Exception as exc:  # noqa: BLE001
            # Do not block if trace itself fails unexpectedly; surface as warning.
            trace_summary = {"traceError": str(exc)}

    return True, [], trace_summary


async def synthesize_strategy_llm(
    hypothesis: dict[str, Any],
    *,
    symbol: str,
    interval: str = "1d",
    llm_call: Optional[LLMCaller],
    sample_rows: Optional[list[dict[str, Any]]] = None,
    max_repairs: int = 2,
) -> dict[str, Any]:
    """Synthesize a validated `StrategySpec` from a hypothesis using the LLM."""
    if llm_call is None:
        return {
            "status": "UNAVAILABLE",
            "valid": False,
            "spec": None,
            "issues": ["No LLM caller is configured for strategy synthesis."],
            "attempts": 0,
        }

    feedback: Optional[str] = None
    last_issues: list[str] = []
    last_spec: Optional[dict[str, Any]] = None
    last_trace: dict[str, Any] = {}

    for attempt in range(1, max(1, int(max_repairs) + 1) + 1):
        system, user = build_synthesis_prompt(
            hypothesis, symbol=symbol, interval=interval, repair_feedback=feedback,
        )
        try:
            raw_text = await llm_call(system, user)
            parsed = _extract_json(raw_text)
        except Exception as exc:  # noqa: BLE001
            last_issues = [f"invalid JSON from LLM: {exc}"]
            feedback = f"Previous output was not valid JSON ({exc}). Return ONLY a single JSON StrategySpec object."
            continue

        if not isinstance(parsed, dict):
            last_issues = ["LLM output must be a JSON object"]
            feedback = "Previous output was not a JSON object. Return a single StrategySpec JSON object."
            continue

        last_spec = parsed
        ok, issues, trace_summary = _check_spec(
            parsed, symbol=symbol, interval=interval, sample_rows=sample_rows,
        )
        last_trace = trace_summary
        if ok:
            return {
                "status": "OK",
                "valid": True,
                "spec": parsed,
                "issues": [],
                "trace": trace_summary,
                "attempts": attempt,
            }
        last_issues = issues
        feedback = (
            "Validation/trace failed with these issues:\n- "
            + "\n- ".join(issues)
            + "\nFix them while preserving the hypothesis's core economic idea."
        )

    return {
        "status": "INVALID",
        "valid": False,
        "spec": last_spec,
        "issues": last_issues,
        "trace": last_trace,
        "attempts": max(1, int(max_repairs) + 1),
    }


__all__ = [
    "build_synthesis_prompt",
    "synthesize_strategy_llm",
]
