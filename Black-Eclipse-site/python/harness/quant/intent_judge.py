"""Advisory semantic review of a strategy against the idea that produced it.

The deterministic guard (`quant_intent.requested_indicators`) can only check
names it can see: "RSI", "MACD", "Bollinger". Most real requests describe
*behaviour* — "buy the pullback to a rising intraday EMA", "enter on a flag
breakout after a gap fill" — and no string check can decide whether the spec
encodes that.

This module is the judge for the residue. Rules, in order:

1. **Deterministic first.** If the request names indicators, the string check
   already decided; the model is never asked. `review_strategy_intent` returns
   `judgedBy: "deterministic"` and the caller keeps that verdict.
2. **Advisory only.** A verdict here is never a pass/fail gate and never
   overrides a deterministic check. It is a second opinion attached to the run.
3. **Bounded and total.** One bounded prompt, one parse, no tools, no
   transcript. A missing model, a timeout or unparsable text degrades to
   `available: false` — never an exception and never an invented verdict.
4. **The spec, not the code.** The judge sees the declared indicators, the rule
   tree flattened to readable text, and the risk/sizing summary. It does not see
   market data, so it cannot grade profitability — only fidelity to the idea.

Fidelity, not quality: this answers "did we build what was asked?", never "is it
profitable?". That is the Edge Verdict's job.
"""

from __future__ import annotations

import json
import re
from typing import Any, Optional

#: Behavioural phrasing that names no indicator. These are the requests where a
#: deterministic check cannot help and a semantic review earns its cost.
_FUZZY_TERMS: tuple[str, ...] = (
    "pullback", "pull back", "retracement", "retrace", "dip",
    "flag pattern", "flag breakout", "pennant", "wedge", "triangle",
    "gap fill", "gap-fill", "fill the gap", "liquidity sweep", "stop hunt",
    "reversal", "higher high", "lower low", "market structure",
    "break of structure", "consolidation", "squeeze", "range break",
    "mean reversion", "mean-reverting", "oversold", "overbought",
    "trailing the trend", "ride the trend", "trade the range",
    "risk-on", "capitulation", "accumulation", "distribution",
)

_MAX_SPEC_CHARS = 4_000
_MAX_REQUEST_CHARS = 2_000

_PROMPT = """You are reviewing whether a trading strategy specification implements
the trading idea it was generated from. You are NOT judging profitability, risk
of loss, or whether the idea is sound. You are judging FIDELITY only.

Decide which of three verdicts applies:

- "match": every element the idea states is present in the spec (an equivalent
  formalization counts, e.g. "trend filter" implemented as EMA(200)).
- "partial": the core idea is present but a stated element is missing or was
  replaced by something clearly different.
- "mismatch": the spec implements a different idea (a generic template that does
  not express what was asked).

Rules:
1. Only use the idea and the spec below. Never invent a requirement the idea
   does not state.
2. An unspecified detail (a parameter the idea leaves open) is NOT a gap.
3. List at most four missing elements, each in the idea's own words.
4. Reply with JSON on one line and nothing else:
   {"verdict": "match|partial|mismatch", "missing": ["..."], "reason": "one sentence"}

Idea:
{request}

Specification:
{spec}"""


def fuzzy_terms(request: str) -> list[str]:
    """Behavioural phrases in the request that no indicator name covers."""
    text = re.sub(r"\s+", " ", str(request or "").strip().lower())
    return [term for term in _FUZZY_TERMS if term in text]


def needs_semantic_review(request: str, named_indicators: list[str]) -> bool:
    """Should the model be asked at all?

    True whenever the request describes behavioural structure (`fuzzy_terms`)
    that indicator-name matching alone cannot verify — including mixed requests
    like "buy the pullback to rising EMA(20) after a gap fill". Pure indicator
    requests ("RSI below 30") have no fuzzy terms and stay deterministic.
    """
    return bool(fuzzy_terms(request))


def spec_summary(spec: Any) -> str:
    """A compact, readable rendering of the parts fidelity depends on."""
    lines: list[str] = []
    indicators = list(getattr(spec, "indicators", []) or [])
    if indicators:
        rendered = []
        for decl in indicators:
            params = ", ".join(f"{k}={v}" for k, v in sorted((decl.params or {}).items()))
            rendered.append(f"{decl.type}({params})" if params else str(decl.type))
        lines.append("Indicators: " + "; ".join(rendered))
    else:
        lines.append("Indicators: none declared")

    rules = getattr(spec, "rules", None)
    if rules is not None:
        from .rules import describe  # noqa: PLC0415 - avoid a cycle at import time

        for side, node in (
            ("entry.long", getattr(rules.entry, "long", None)),
            ("entry.short", getattr(rules.entry, "short", None)),
            ("exit.long", getattr(rules.exit, "long", None)),
            ("exit.short", getattr(rules.exit, "short", None)),
        ):
            if node is not None:
                lines.append(f"{side}: {describe(node)}")
        exit_rules = rules.exit
        if getattr(exit_rules, "stop_loss", None) is not None:
            stop = exit_rules.stop_loss
            lines.append(f"stop_loss: {stop.type} {stop.value}")
        if getattr(exit_rules, "take_profit", None) is not None:
            tp = exit_rules.take_profit
            lines.append(f"take_profit: {tp.type} {tp.value}")
        if getattr(exit_rules, "trailing_stop", None) is not None:
            trail = exit_rules.trailing_stop
            lines.append(f"trailing_stop: {trail.type} {trail.value}")

    sizing = getattr(spec, "position_sizing", None)
    if sizing is not None:
        value = getattr(sizing, "value", None)
        lines.append(
            f"position_sizing: {sizing.type}" + ("" if value is None else f" {value}")
        )
    frames = getattr(spec, "timeframes", None)
    if frames is not None:
        lines.append(f"timeframes: {frames.primary}"
                     + (f" (+{', '.join(frames.confirmation)})" if frames.confirmation else ""))
    return "\n".join(lines)[:_MAX_SPEC_CHARS]


def build_review_prompt(request: str, spec: Any) -> str:
    return _PROMPT.format(
        request=str(request or "").strip()[:_MAX_REQUEST_CHARS],
        spec=spec_summary(spec),
    )


def parse_review(text: str) -> Optional[dict[str, Any]]:
    """Read the judge's strict JSON, tolerating a fenced block or stray prose."""
    raw = str(text or "").strip()
    if not raw:
        return None
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.IGNORECASE).strip()
    match = re.search(r"\{.*\}", raw, re.DOTALL)
    if match is None:
        return None
    try:
        data = json.loads(match.group(0))
    except (ValueError, TypeError):
        return None
    if not isinstance(data, dict):
        return None
    verdict = str(data.get("verdict") or "").strip().lower()
    if verdict not in ("match", "partial", "mismatch"):
        return None
    missing = data.get("missing")
    if not isinstance(missing, list):
        missing = []
    return {
        "verdict": verdict,
        "missing": [str(item).strip() for item in missing if str(item).strip()][:4],
        "reason": str(data.get("reason") or "").strip()[:400],
    }


def unavailable(reason: str) -> dict[str, Any]:
    """The honest answer when no semantic opinion was formed."""
    return {
        "available": False,
        "judgedBy": "none",
        "verdict": None,
        "missing": [],
        "reason": reason,
    }


__all__ = [
    "build_review_prompt",
    "fuzzy_terms",
    "needs_semantic_review",
    "parse_review",
    "spec_summary",
    "unavailable",
]
