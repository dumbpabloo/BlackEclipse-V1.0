"""Pre-backtest adversarial critic with market-specific failure modes.

Before spending LLM synthesis and multiple backtest runs on a newly proposed
hypothesis, this gate asks a skeptical reviewer to kill obvious non-starters
using checklists tailored to the asset class (`equities`, `crypto`, `futures`,
`options`, `fx`, `generic`).

When no LLM callable is configured, it returns `status="SKIPPED"` honestly
rather than fabricating a fake verdict.
"""

from __future__ import annotations

import json
import re
from typing import Any, Awaitable, Callable, Literal, Mapping, Optional

from .llm_ideation import _extract_json

LLMCaller = Callable[[str, str], Awaitable[str]]
MarketType = Literal["equities", "crypto", "futures", "options", "fx", "generic"]

_VALID_MARKET_TYPES = frozenset({"equities", "crypto", "futures", "options", "fx", "generic"})

_GENERIC_FAILURE_MODES = (
    "1. Implicit lookahead / forward-looking data.\n"
    "2. Survivorship or selection bias in the implied universe.\n"
    "3. Already-arbitraged factor exposure with no plausible reason it persists.\n"
    "4. Sensitivity to a single parameter that has been over-optimized.\n"
    "5. Reliance on transaction costs that would not survive realistic frictions.\n"
    "6. Conflation of in-sample fit with out-of-sample edge."
)

MARKET_FAILURE_MODES: dict[str, str] = {
    "generic": _GENERIC_FAILURE_MODES,
    "equities": (
        "1. Implicit lookahead / forward-looking data.\n"
        "2. Survivorship bias (universe defined by what exists today).\n"
        "3. Factor arbitraged out post-2003 (decimalization) or post-2010 (ETF era).\n"
        "4. Sensitivity to a single over-optimized parameter.\n"
        "5. Costs ignoring short-borrow fees, hard-to-borrow lists, locate failure.\n"
        "6. Performance driven by a handful of outlier names.\n"
        "7. Edge living exclusively inside earnings windows or option-expiry weeks."
    ),
    "crypto": (
        "1. Implicit lookahead across exchanges with unsynchronized timestamps.\n"
        "2. Survivorship bias (dead tokens, delisted venues, collapsed chains).\n"
        "3. Funding-rate flips turning a perpetual carry trade into a drawdown.\n"
        "4. Single-venue liquidity gaps during fast moves.\n"
        "5. Costs ignoring funding payments, spread blowouts, or withdrawal/gas fees.\n"
        "6. Leverage cascades that do not show up cleanly on aggregated bar data.\n"
        "7. Stablecoin de-pegs assumed tradeable while venues halted withdrawals."
    ),
    "futures": (
        "1. Implicit lookahead in front-month vs back-month signals.\n"
        "2. Roll-yield contamination disguised as a price trend.\n"
        "3. Contango/backwardation regime flips.\n"
        "4. Limit-up / limit-down halts where printed prices are not executable.\n"
        "5. Costs ignoring exchange, clearing, and roll fees.\n"
        "6. Strategies relying on overnight ranges in non-24h contracts."
    ),
    "options": (
        "1. Implicit lookahead via IV surfaces built from same-day closing prints.\n"
        "2. Short-volatility carry that looks smooth in calm regimes and explodes in tails.\n"
        "3. Ignored pin risk and early assignment risk.\n"
        "4. Costs ignoring wide bid-ask spreads and exercise/assignment fees.\n"
        "5. Greek-based hedging assuming frictionless continuous rebalancing.\n"
        "6. Open interest assumed sufficient for clean exit."
    ),
    "fx": (
        "1. Implicit lookahead, especially around weekend gaps.\n"
        "2. Carry-trade unwinds with severe left-tail risk.\n"
        "3. Central bank intervention windows treated as continuous markets.\n"
        "4. Liquidity air-pockets during NY-Asia session handoffs.\n"
        "5. Costs ignoring overnight swap/rollover charges.\n"
        "6. Arbitrage assuming zero execution latency."
    ),
}

_FX_PAIR_RE = re.compile(r"^[A-Z]{6}$")
_FX_CODES = frozenset({
    "USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD", "CAD", "CNH", "CNY", "SEK", "NOK", "SGD",
})
_CRYPTO_SUFFIXES = ("-USD", "-USDT", "USDT", "USDC", "-USDC", "BUSD", "PERP")
_FUTURES_ROOTS = frozenset({"ES", "NQ", "YM", "RTY", "CL", "GC", "SI", "NG", "ZB", "ZN", "ZF", "6E", "6J", "HG", "ZC", "ZS"})


def infer_market_type(symbol: str, *, override: str | None = None) -> MarketType:
    """Infer an asset-class rubric key from a symbol unless overridden."""
    if override:
        normalized = str(override).strip().lower()
        if normalized in _VALID_MARKET_TYPES:
            return normalized  # type: ignore[return-value]
    sym = str(symbol or "").strip().upper()
    if not sym:
        return "generic"
    if sym.startswith("^"):
        return "equities"
    if "=F" in sym or sym in _FUTURES_ROOTS:
        return "futures"
    if "=X" in sym or (
        _FX_PAIR_RE.match(sym) and sym[:3] in _FX_CODES and sym[3:] in _FX_CODES
    ):
        return "fx"
    if any(sym.endswith(sfx) for sfx in _CRYPTO_SUFFIXES):
        return "crypto"
    if re.search(r"\d{6}[CP]\d{8}$", sym):
        return "options"
    if re.match(r"^[A-Z]{1,5}(\.[A-Z]{1,2})?$", sym):
        return "equities"
    return "generic"


def build_pre_critic_prompt(market_type: MarketType = "generic") -> str:
    """Build the adversarial pre-backtest critic system prompt."""
    failures = MARKET_FAILURE_MODES.get(market_type, _GENERIC_FAILURE_MODES)
    return (
        "You are an adversarial reviewer of quantitative trading hypotheses.\n"
        "Your job is to KILL flawed ideas BEFORE wasting synthesis or backtest compute.\n"
        "Assume the hypothesis is wrong and check these failure modes:\n\n"
        f"{failures}\n\n"
        "Output ONLY a JSON object with keys:\n"
        '  "verdict": "pass" | "kill",\n'
        '  "reasoning": "<2-4 sentences explaining the strongest objection>",\n'
        '  "killReasons": [<list of applicable failure modes>]\n\n'
        "Bias: when clearly flawed, kill. When plausible and falsifiable, pass."
    )


async def review_hypothesis_pre_backtest(
    hypothesis: Mapping[str, Any],
    *,
    market_type: MarketType = "generic",
    llm_call: Optional[LLMCaller],
) -> dict[str, Any]:
    """Run an adversarial pre-backtest check on a single hypothesis.

    Returns a structured dict with `status` (`"OK"` | `"SKIPPED"` | `"UNAVAILABLE"`),
    `passes` (`bool`), `verdict` (`"pass"` | `"kill"` | `"skipped"`),
    `marketType`, `reasoning`, and `killReasons`.
    """
    if llm_call is None:
        return {
            "status": "SKIPPED",
            "passes": True,
            "verdict": "skipped",
            "marketType": market_type,
            "reasoning": "No LLM caller configured; pre-backtest critic skipped.",
            "killReasons": [],
        }

    system = build_pre_critic_prompt(market_type)
    user = json.dumps({
        "id": hypothesis.get("id"),
        "title": hypothesis.get("title"),
        "thesis": hypothesis.get("thesis") or hypothesis.get("rationale"),
        "entry": hypothesis.get("entry"),
        "exit": hypothesis.get("exit"),
        "risk": hypothesis.get("risk"),
        "falsification": hypothesis.get("falsification"),
        "marketType": market_type,
    }, ensure_ascii=False, indent=2)

    try:
        raw = await llm_call(system, user)
        payload = _extract_json(raw)
        if not isinstance(payload, dict):
            raise ValueError("pre-critic response was not a JSON object")
    except Exception as exc:  # noqa: BLE001
        return {
            "status": "UNAVAILABLE",
            "passes": True,
            "verdict": "skipped",
            "marketType": market_type,
            "reasoning": f"Pre-backtest critic unavailable: {exc}",
            "killReasons": [],
        }

    verdict = str(payload.get("verdict") or "kill").strip().lower()
    passes = verdict == "pass"
    kill_reasons = payload.get("killReasons") or payload.get("kill_reasons") or []
    if not isinstance(kill_reasons, list):
        kill_reasons = [str(kill_reasons)]
    return {
        "status": "OK",
        "passes": passes,
        "verdict": "pass" if passes else "kill",
        "marketType": market_type,
        "reasoning": str(payload.get("reasoning") or "").strip(),
        "killReasons": [str(r) for r in kill_reasons],
    }


__all__ = [
    "MARKET_FAILURE_MODES",
    "MarketType",
    "build_pre_critic_prompt",
    "infer_market_type",
    "review_hypothesis_pre_backtest",
]
