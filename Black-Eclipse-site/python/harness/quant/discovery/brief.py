"""Stage 1 (Ask) — ResearchBrief, 3-Lane Router, and Track Selector.

Turns a natural-language request (from chat, CLI, or UI) into a structured
`ResearchBrief` with:
  * Speed lane: `quick` (<=10s), `audit` (<=45s), or `lab` (<=180s / background)
  * Track: `investor` (fundamental/thesis) vs. `quant_ds` (signals/strategies/factors)
  * Persona: `investor`, `quant`, or `data_scientist`
  * Source-routed symbols (`local:`, `jdds:`, `custom:`, or bare/exchange tickers)
  * Explicit anti-p-hacking & time budgets
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional

from ..symbols import SymbolRoute, parse_symbol_route

LANES: tuple[str, ...] = ("quick", "audit", "lab")
TRACKS: tuple[str, ...] = ("investor", "quant_ds")
PERSONAS: tuple[str, ...] = ("investor", "quant", "data_scientist")

LANE_TIME_BUDGETS_SEC: dict[str, int] = {
    "quick": 10,
    "audit": 45,
    "lab": 180,
}

LANE_KNOWLEDGE_TIERS: dict[str, tuple[str, int]] = {
    "quick": ("local_only", 0),
    "audit": ("local_and_targeted", 2),
    "lab": ("full_funnel", 5),
}

_LAB_RE = re.compile(
    r"\b(discover|find\s+(?:me\s+)?(?:a|an|some)?\s*(?:[a-z]+\s+){0,2}"
    r"(?:ideas?|strateg(?:y|ies)|way\s+to\s+trade|methods?)|"
    r"combine|improve|optimize|evolve|hunt|"
    r"alpha\s+(?:collection|zoo)|research\s+papers?|math\s+alphas?|"
    r"beat\s+the|research\s+loop|build\s+a\s+strategy|feature\s+selection)\b",
    re.IGNORECASE,
)
_AUDIT_RE = re.compile(
    r"\b(audit|break|stress[\s-]?test|falsify|walk[\s-]?forward|monte\s+carlo|"
    r"risk\s+x[\s-]?ray|validate|check\s+my\s+strategy|overfit)\b",
    re.IGNORECASE,
)
_QUANT_RE = re.compile(
    r"\b(backtest|sharpe|drawdown|factor|alpha\d*|gtja\d*|qlib\d*|signal|"
    r"moving\s+average|momentum|mean[\s-]?reversion|strateg(?:y|ies)|walk[\s-]?forward|"
    r"trading\s+idea|way\s+to\s+trade|"
    r"ic|information\s+coefficient|bootstrap|monte\s+carlo|feature|ml|model)\b",
    re.IGNORECASE,
)
_DS_RE = re.compile(
    r"\b(feature|ic|information\s+coefficient|random\s+control|purged\s+cv|"
    r"notebook|parquet|ml\s+lab|leakage|permutation|cross[\s-]?sectional)\b",
    re.IGNORECASE,
)
_SYMBOL_TOKEN_RE = re.compile(
    r"\b((?:local|jdds|custom):[A-Za-z0-9_.:-]{1,32}|"
    r"[A-Z]{2,6}-USD[T]?|"
    r"[A-Z]{1,5}\.[A-Z]{1,3}|"
    r"[A-Z]{2,5})\b",
    re.IGNORECASE,
)
_STOP_TOKENS = frozenset({
    "I", "A", "AN", "THE", "AND", "OR", "FOR", "IN", "ON", "AT", "TO", "OF",
    "IS", "IT", "BE", "AS", "BY", "DO", "IF", "MY", "ME", "US", "UK", "EU",
    "AI", "ML", "API", "DCF", "LBO", "ETF", "SEC", "ROI", "ROE", "PE", "EPS",
    "USD", "EUR", "GBP", "JPY", "BUY", "SELL", "ARE", "NOT", "ALL", "CAN",
    "HOW", "WHY", "WHAT", "WHEN", "FIND", "TEST", "RUN", "LAB", "ASK", "OOS",
    "MA", "EMA", "SMA", "RSI", "VAR", "CVAR", "IC", "DSR", "CSV", "HTML",
})


@dataclass(frozen=True)
class ResearchBudgets:
    time_budget_sec: int = 45
    max_trials: int = 25
    max_improve_rounds: int = 3
    holdout_fraction: float = 0.20
    embargo_bars: int = 5
    max_holdout_peeks: int = 5
    knowledge_tier: str = "local_and_targeted"
    max_papers: int = 2

    def to_dict(self) -> dict[str, Any]:
        return {
            "timeBudgetSec": self.time_budget_sec,
            "maxTrials": self.max_trials,
            "maxImproveRounds": self.max_improve_rounds,
            "holdoutFraction": self.holdout_fraction,
            "embargoBars": self.embargo_bars,
            "maxHoldoutPeeks": self.max_holdout_peeks,
            "knowledgeTier": self.knowledge_tier,
            "maxPapers": self.max_papers,
        }


@dataclass(frozen=True)
class ResearchBrief:
    query: str
    lane: str
    track: str
    persona: str
    routes: tuple[SymbolRoute, ...] = ()
    as_of: Optional[str] = None
    budgets: ResearchBudgets = field(default_factory=ResearchBudgets)

    def to_dict(self) -> dict[str, Any]:
        return {
            "schemaVersion": "research-brief-1",
            "query": self.query,
            "lane": self.lane,
            "track": self.track,
            "persona": self.persona,
            "symbols": [r.to_dict() for r in self.routes],
            "asOf": self.as_of,
            "budgets": self.budgets.to_dict(),
        }


def _extract_routes(query: str, explicit_symbols: Optional[list[str]] = None) -> tuple[SymbolRoute, ...]:
    if explicit_symbols:
        return tuple(parse_symbol_route(s) for s in explicit_symbols if str(s or "").strip())
    seen: set[str] = set()
    routes: list[SymbolRoute] = []
    for match in _SYMBOL_TOKEN_RE.finditer(query or ""):
        token = match.group(1).rstrip(".,;:!?")
        if not token:
            continue
        low = token.lower()
        if low.startswith(("local:", "jdds:", "custom:")):
            route = parse_symbol_route(token)
        else:
            upper = token.upper()
            if token != upper and not upper.endswith(("-USD", "-USDT")):
                continue
            if upper in _STOP_TOKENS:
                continue
            route = parse_symbol_route(upper)
        key = f"{route.source or ''}:{route.dataset or ''}:{route.symbol}:{route.market or ''}"
        if route.symbol and key not in seen:
            seen.add(key)
            routes.append(route)
    return tuple(routes)


def build_research_brief(
    query: str,
    *,
    lane: Optional[str] = None,
    persona: Optional[str] = None,
    symbols: Optional[list[str]] = None,
    as_of: Optional[str] = None,
    max_trials: int = 25,
    max_improve_rounds: int = 3,
    holdout_fraction: float = 0.20,
    embargo_bars: int = 5,
) -> ResearchBrief:
    """Classify a user request into a lane, track, persona, routes, and budgets."""
    text = str(query or "").strip()

    # Persona & Track (reject explicit typos loudly)
    if persona is not None and str(persona).strip():
        cand_persona = str(persona).strip().lower()
        if cand_persona not in PERSONAS:
            raise ValueError(f"unsupported persona {persona!r}; expected one of {PERSONAS}")
        chosen_persona = cand_persona
    elif _DS_RE.search(text):
        chosen_persona = "data_scientist"
    elif _QUANT_RE.search(text):
        chosen_persona = "quant"
    else:
        chosen_persona = "investor"

    track = "investor" if chosen_persona == "investor" else "quant_ds"

    # Lane (reject explicit typos loudly)
    if lane is not None and str(lane).strip():
        cand_lane = str(lane).strip().lower()
        if cand_lane not in LANES:
            raise ValueError(f"unsupported lane {lane!r}; expected one of {LANES}")
        chosen_lane = cand_lane
    elif _LAB_RE.search(text):
        chosen_lane = "lab"
    elif _AUDIT_RE.search(text):
        chosen_lane = "audit"
    else:
        chosen_lane = "quick"

    knowledge_tier, max_papers = LANE_KNOWLEDGE_TIERS[chosen_lane]
    budgets = ResearchBudgets(
        time_budget_sec=LANE_TIME_BUDGETS_SEC[chosen_lane],
        max_trials=max(1, int(max_trials)),
        max_improve_rounds=0 if chosen_lane != "lab" else max(0, int(max_improve_rounds)),
        holdout_fraction=min(max(float(holdout_fraction), 0.05), 0.40),
        embargo_bars=max(0, int(embargo_bars)),
        knowledge_tier=knowledge_tier,
        max_papers=max_papers,
    )
    return ResearchBrief(
        query=text,
        lane=chosen_lane,
        track=track,
        persona=chosen_persona,
        routes=_extract_routes(text, symbols),
        as_of=as_of,
        budgets=budgets,
    )


__all__ = [
    "LANES",
    "LANE_TIME_BUDGETS_SEC",
    "PERSONAS",
    "TRACKS",
    "ResearchBrief",
    "ResearchBudgets",
    "build_research_brief",
]
