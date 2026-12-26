"""Deterministic quant-intent classifier + per-run quant protocol.

Mirrors `trading_intent.py`: lexical, pure, no model call. The classifier decides
whether a turn is genuinely quantitative (analysis, forecast, strategy, model,
factor, financial model, risk) and the block appended to `runtime_context` gives
the model the appropriate working protocol.

It grants nothing. The bound tool set, permissions and effects are enforced
elsewhere; a miss only means the model keeps the generic finance guidance.

Bias: a wrong `standard`/`deep` only adds guidance and a plan event. Forcing a
model on a plain lookup is still a bad answer, so quotes, news, filings and
concept explanations stay `none`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any, Iterable, Literal, Optional

QuantTier = Literal["none", "light", "standard", "deep"]
QuantKind = Literal[
    "lookup", "analysis", "forecast", "strategy", "model",
    "financial_model", "factor", "risk", "trade", "discovery",
    "literature_review", "method_comparison", "method_reproduction",
    "research_discovery", "quant_model_development", "research_extension",
]
Confidence = Literal["certain", "likely", "unsure"]

# A directive that asks Eclipse to construct something, rather than to look it up.
_BUILD_VERBS = (
    "build", "create", "make", "design", "train", "develop", "construct",
    "implement", "write", "code", "prototype", "set up", "assemble", "engineer",
)

# A model-shaped artifact. Specific phrases first; the bare nouns are included
# because "build a model" / "build a strategy" is exactly the demand we want to
# route to the synthesis protocol.
_MODEL_OBJECTS = (
    "quant model", "trading model", "alpha model", "factor model",
    "statistical model", "risk model", "volatility model", "predictive model",
    "forecasting model", "ml model", "machine learning model",
    "trading strategy", "quant strategy", "momentum strategy",
    "mean reversion strategy", "trading algorithm", "trading bot",
    "strategy", "factor", "alpha model", "alpha factor", "signal",
    "backtest", "pipeline", "predictor", "classifier", "forecaster", "model",
)

# A code-build task must not be mistaken for quantitative research. `alpha.py`,
# `model.py` and `print(...)` are code, not an alpha/model request; the guard
# only applies when no genuine quant term is present.
_CODE_TASK_TERMS = (
    ".py", ".ts", ".tsx", ".js", ".jsx", "def ", "print(", "function ",
    "class ", "import ", "small package", "package:",
)
_CODE_TASK_QUANT_TERMS = (
    "backtest", "quant", "forecast", "portfolio", "volatility", "drawdown",
    "monte carlo", "optimi", "alpha model", "alpha factor", "trading model",
    "quant model", "factor model", "machine learning", "predict",
)

# Distinctive quantitative vocabulary. A hit plus an analysis verb/asset/horizon
# is enough for `standard`; a build verb plus a model object is `deep`.
_STRONG_TERMS = (
    "backtest", "back-test", "backtesting", "walk-forward", "walk forward",
    "walkforward", "out-of-sample", "out of sample", "oos", "monte carlo",
    "monte-carlo", "bootstrap", "sharpe", "sortino", "calmar",
    "information ratio", "alpha", "factor", "cointegration", "stationarity",
    "autocorrelation", "regression", "volatility", "drawdown", "value at risk",
    "var", "expected shortfall", "cvar", "optimize", "optimise", "optimization",
    "parameter sweep", "robustness", "sensitivity", "regime", "quantile",
    "risk parity", "mean-variance", "mean variance", "black-litterman",
    "black litterman", "information coefficient", "feature engineering",
    "cross-validation", "cross validation", "purged", "leakage", "forecast",
    "predict", "prediction", "scenario", "simulate", "simulation",
    "stress test", "stress-test", "quant", "quantitative", "statistical",
    "signal", "model", "strategy",
)

# Validation/deep-work vocabulary. Combined with a model/strategy/factor object
# it means the user wants a real research cycle, not a one-off number.
_DEEP_TERMS = (
    "walk-forward", "walk forward", "out-of-sample", "out of sample",
    "robustness", "multiple testing", "purged", "cross-validation",
    "cross validation", "overfitting", "parameter stability", "paper trade",
    "live test", "promote", "validate the strategy", "validate the model",
    "optimize", "optimise", "parameter sweep", "sensitivity",
)

# Discovery is the core of quant mode: the user wants METHODS, not a one-off
# number and not necessarily a fully specified strategy. These phrases route to
# the method library / structure scan / hypothesis / mining protocol.
_DISCOVERY_TERMS = (
    "what methods", "which methods", "methods can i", "methods should i",
    "find a method", "find methods", "find a strategy", "find me a strategy",
    "find strategies", "what strategy", "which strategy", "give me ideas",
    "ideas for trading", "discover", "discovery", "invent",
    "new method", "new strategy", "trading ideas", "strategy ideas",
    "what works", "what should i trade", "setups", "set up now",
    "screen for", "scan for", "scan the market", "mine", "mining",
    "research ideas", "alpha ideas", "edge ideas", "generate ideas",
    "what strategies", "which strategies", "strategy library",
    "trading idea", "way to trade", "alpha collection",
)

# Natural-language discovery phrasing with adjectives between verb and noun
# (e.g. "find me a good strategy", "find a simple trading idea",
# "find a safe way to trade").
_NATURAL_DISCOVERY_RE = re.compile(
    r"\b(?:find|suggest|recommend|give)\s+(?:me\s+)?(?:a|an|some|any)?\s*"
    r"(?:[a-z]+\s+){0,2}"
    r"(?:strategy|strategies|method|methods|trading\s+idea|trading\s+ideas|"
    r"way\s+to\s+trade|setup|setups)\b",
    re.IGNORECASE,
)


def _is_discovery_query(text: str) -> bool:
    return any(_has(text, k) for k in _DISCOVERY_TERMS) or bool(_NATURAL_DISCOVERY_RE.search(text))

# Research-work vocabulary. These are specific phrases: a bare "research" is
# too common ("research the company"), so it only counts with a paper/literature
# object or an explicit method/research phrase.
_RESEARCH_TERMS = (
    "research paper", "research papers", "literature review", "review the literature",
    "academic", "published research", "published paper", "paper on", "papers on",
    "find papers", "find a paper", "cite", "citations", "citation", "literature",
    "survey of", "prior research", "existing research", "research the",
)
_COMPARISON_TERMS = (
    "compare methods", "compare the methods", "compare models", "method comparison",
    "compare garch", "compare the approaches", "alternatives to", "which method",
    "which model", "which approach",
)
_REPRODUCTION_TERMS = (
    "reproduce", "replicate", "replication", "implement the paper",
    "implement the methodology", "reproduce the paper", "reproduce the method",
)
_MODEL_DEV_TERMS = (
    "research-backed", "research backed", "research-driven", "research driven",
    "develop a model from research", "build a model from research",
    "research to model", "research-to-model",
)
_INDEPENDENT_TERMS = (
    "research gap", "novel hypothesis", "independent research",
    "original hypothesis", "test the hypothesis", "new hypothesis",
)

_PREDICTION_PHRASES = (
    "will rise", "will fall", "will go up", "will go down", "where will",
    "how high", "how low", "price target", "predict", "prediction", "forecast",
)

# "will gold rise tomorrow" / "what will gold do next week" are predictions
# even though the exact phrase table above does not contain them.
_PREDICTION_RE = re.compile(
    r"\bwill\s+[^.?!]{0,80}?\b(?:rise|fall|go up|go down|increase|decrease|"
    r"drop|rally|crash|climb|decline)\b"
    r"|\bwhat will\b[^.?!]{0,80}?\bdo\b",
    re.IGNORECASE,
)

_METRIC_TERMS = (
    "return", "returns", "volatility", "drawdown", "sharpe", "sortino",
    "beta", "correlation", "covariance", "var", "value at risk", "cagr",
    "max drawdown", "win rate", "profit factor", "atr", "rsi",
    "moving average", "z-score", "z score",
)

_ANALYSIS_VERBS = (
    "calculate", "compute", "analyse", "analyze", "measure", "estimate",
    "derive", "evaluate", "test", "run", "plot", "chart", "visualize",
    "visualise", "simulate", "backtest", "optimize", "optimise", "compare",
)

_ASSET_TERMS = (
    "gold", "silver", "oil", "brent", "copper", "natural gas", "xauusd",
    "xau/usd", "gc=f", "s&p", "spx", "nasdaq", "ftse", "nifty", "dax",
    "eurusd", "gbpusd", "usdjpy", "btc", "bitcoin", "eth", "ethereum",
    "portfolio", "equity", "equities", "stock", "stocks", "bond", "bonds",
    "option", "options", "future", "futures", "crypto", "forex", "fx",
    "commodity", "commodities", "index", "indices", "etf",
)

_HORIZON_TERMS = (
    "tomorrow", "next day", "1-day", "one-day", "1 day", "5-day", "five-day",
    "week", "weekly", "month", "monthly", "quarter", "quarterly", "year",
    "yearly", "intraday", "hourly", "daily", "horizon", "forward",
    "next week", "next month", "next year",
)

# Plain retrieval / explanation signals. They suppress quant mode unless a
# stronger signal is also present.
_LOOKUP_TERMS = (
    "price", "quote", "trading at", "market cap", "market capitalization",
    "p/e", "pe ratio", "earnings", "dividend", "news", "headline", "filing",
    "10-k", "10-q", "annual report", "profile", "summary", "summarize",
    "list", "show me",
)
_EXPLAIN_TERMS = (
    "explain", "what is", "what's", "what does", "how does", "how do",
    "define", "meaning of", "difference between", "teach me",
    "walk me through",
)

_FOLLOW_UPS = (
    "do it", "do that", "go ahead", "proceed", "continue", "run it",
    "run that", "yes please", "sounds good", "and then", "same for",
)

# A request to use what already exists. This is a quant turn even without a
# build verb, and the protocol tells the model to check `model_catalog`.
_REUSE_TERMS = (
    "reuse", "re-use", "use the model", "use the strategy", "use the factor",
    "existing model", "existing strategy", "existing factor", "same model",
    "last model", "previous model", "catalog",
)

# Catalog inventory questions ("what models do we have", "list my strategies")
# are reuse/catalog turns. Kept as a targeted pattern instead of bare plural
# nouns so discovery phrasing ("find strategies") is not misread as reuse.
_CATALOG_QUERY_RE = re.compile(
    r"\b(?:what|which)\s+(?:models?|experiments?|factors?)\b"
    r"|\b(?:list|show(?:\s+me)?)\s+(?:my\s+|all\s+|the\s+|our\s+)?"
    r"(?:models?|strategies|experiments?|factors?)\b",
    re.IGNORECASE,
)

_TRADE_PRECEDENCE = "trade"


def _norm(text: Any) -> str:
    return re.sub(r"\s+", " ", str(text or "").strip().lower())


def _has(text: str, term: str) -> bool:
    """Whole-word match for bare tokens; substring for phrases/punctuation."""
    term = term.lower()
    if not term:
        return False
    if re.fullmatch(r"[a-z0-9]+", term):
        return re.search(rf"\b{re.escape(term)}\b", text) is not None
    return term in text


def _first(text: str, terms: tuple[str, ...]) -> Optional[str]:
    for term in terms:
        if _has(text, term):
            return term
    return None


def _prediction_hit(text: str) -> Optional[str]:
    hit = _first(text, _PREDICTION_PHRASES)
    if hit:
        return hit
    match = _PREDICTION_RE.search(text)
    return match.group(0) if match else None


def _history_content(turn: Any) -> tuple[str, str]:
    if isinstance(turn, dict):
        return str(turn.get("role") or ""), str(turn.get("content") or "")
    return str(getattr(turn, "role", "")), str(getattr(turn, "content", ""))


def _prior_quant_intent(history: Optional[list[Any]]) -> Optional["QuantIntent"]:
    for turn in reversed(history or []):
        role, content = _history_content(turn)
        if role != "user" or not content.strip():
            continue
        prior = classify_quant_intent(content)
        if prior.tier != "none":
            return prior
        # Only the most recent user turn matters.
        break
    return None


def _research_kind(text: str) -> Optional[QuantKind]:
    """The research sub-kind, or None when the turn is not research work."""
    if any(_has(text, k) for k in _INDEPENDENT_TERMS):
        return "research_extension"
    if any(_has(text, k) for k in _MODEL_DEV_TERMS):
        return "quant_model_development"
    if any(_has(text, k) for k in _REPRODUCTION_TERMS):
        return "method_reproduction"
    if any(_has(text, k) for k in _COMPARISON_TERMS):
        return "method_comparison"
    if any(_has(text, k) for k in _RESEARCH_TERMS):
        return "literature_review"
    return None


def _kind(text: str, *, build: bool) -> QuantKind:
    research = _research_kind(text)
    if research is not None:
        return research
    if _is_discovery_query(text):
        return "discovery"
    if any(_has(text, k) for k in (
        "dcf", "lbo", "three-statement", "three statement", "comps",
        "valuation model", "financial model",
    )):
        return "financial_model"
    if any(_has(text, k) for k in (
        "factor", "alpha", "information coefficient", "quantile",
    )):
        return "factor"
    if any(_has(text, k) for k in (
        "strategy", "backtest", "signal", "entry", "exit", "rules",
    )):
        return "strategy"
    if build and any(_has(text, k) for k in ("model", "train", "pipeline", "predictor")):
        return "model"
    if _prediction_hit(text):
        return "forecast"
    if any(_has(text, k) for k in (
        "risk model", "value at risk", "var", "stress test", "drawdown",
        "volatility", "expected shortfall",
    )):
        return "risk"
    if any(_has(text, k) for k in (
        "model", "train", "ml", "machine learning", "classifier", "predictor",
    )):
        return "model"
    return "analysis"


def _missing(text: str, kind: QuantKind) -> tuple[str, ...]:
    missing: list[str] = []
    if kind in ("forecast", "model", "strategy", "factor", "risk", "discovery") and not _first(
        text, _ASSET_TERMS
    ):
        missing.append("instrument or asset class" if kind == "discovery"
                       else "instrument or universe")
    if kind in ("forecast", "strategy") and not _first(text, _HORIZON_TERMS):
        missing.append("horizon")
    return tuple(missing)


@dataclass(frozen=True)
class QuantIntent:
    """One deterministic verdict about a turn's quantitative depth."""

    tier: QuantTier
    kind: QuantKind
    confidence: Confidence = "likely"
    signals: tuple[str, ...] = ()
    reasons: tuple[str, ...] = ()
    missing: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        """JSON-safe record for the `quant.plan` run event."""
        return {
            "tier": self.tier,
            "kind": self.kind,
            "confidence": self.confidence,
            "signals": list(self.signals),
            "reasons": list(self.reasons),
            "missing": list(self.missing),
        }


def _none(reason: str, signals: tuple[str, ...] = ()) -> QuantIntent:
    return QuantIntent(
        tier="none", kind="lookup", confidence="certain",
        signals=signals, reasons=(reason,),
    )


def classify_quant_intent(
    query: str,
    history: Optional[list[Any]] = None,
    *,
    mode: Any = None,
) -> QuantIntent:
    """Classify one user turn. `mode` is an optional override ("on"/"off")."""
    text = _norm(query)
    if not text:
        return _none("empty turn")

    # Explicit user override wins over the lexical classifier.
    forced = _norm(mode)
    if forced in ("off", "false", "0", "no"):
        return _none("quant mode explicitly off")
    force_on = forced in ("on", "true", "1", "yes", "always")

    # Execution wins: a trade/close/modify turn keeps the trade surface.
    try:
        from .trading_intent import is_trade_turn  # noqa: PLC0415

        if is_trade_turn(query):
            return QuantIntent(
                tier="none", kind="trade", confidence="certain",
                signals=("trade-intent",),
                reasons=("execution turn owns the surface",),
            )
    except Exception:  # noqa: BLE001 - classification must never break a run
        pass

    build = _first(text, _BUILD_VERBS)
    model = _first(text, _MODEL_OBJECTS)
    strong = _first(text, _STRONG_TERMS)
    deep = _first(text, _DEEP_TERMS)
    metric = _first(text, _METRIC_TERMS)
    analysis = _first(text, _ANALYSIS_VERBS)
    asset = _first(text, _ASSET_TERMS)
    horizon = _first(text, _HORIZON_TERMS)
    prediction = _prediction_hit(text)
    lookup = _first(text, _LOOKUP_TERMS)
    explain = _first(text, _EXPLAIN_TERMS)
    _negated_reuse = re.search(
        r"\b(?:do\s+not|don'?t|never|without|no|avoid|stop)\s+(?:re-?using|re-?use|mention(?:ing)?)\b",
        text,
        re.IGNORECASE,
    )
    reuse = None if _negated_reuse else _first(text, _REUSE_TERMS)
    if reuse is None and not _negated_reuse and _CATALOG_QUERY_RE.search(text):
        reuse = "catalog"

    # A short follow-up ("do it", "what about silver?") inherits the prior turn.
    if not (build or strong or prediction) and text.startswith(_FOLLOW_UPS):
        prior = _prior_quant_intent(history)
        if prior is not None and prior.tier in ("standard", "deep"):
            return QuantIntent(
                tier=prior.tier, kind=prior.kind, confidence="likely",
                signals=("follow-up",), reasons=("follow-up to a quantitative turn",),
                missing=prior.missing,
            )

    discovery_hit = _is_discovery_query(text)
    signals = tuple(
        name for name, value in (
            ("build", build), ("model", model), ("strong", strong), ("deep", deep),
            ("metric", metric), ("analysis", analysis), ("asset", asset),
            ("horizon", horizon), ("prediction", prediction), ("lookup", lookup),
            ("explain", explain), ("reuse", reuse), ("discovery", discovery_hit),
        ) if value
    )

    # An explanation of a concept is not a research request, even when the
    # concept is quantitative ("explain the Sharpe ratio", "how does a backtest
    # work"). A real imperative ("backtest this strategy") still gets through.
    concept_request = (
        explain is not None
        and text.startswith(("explain", "what", "how", "why", "define", "teach", "walk"))
        and not (build or prediction or asset or horizon or reuse)
        and not any(_has(text, k) for k in (
            "backtest this", "backtest my", "backtest our", "run a",
            "calculate", "compute", "analyse", "analyze", "measure",
            "estimate", "simulate",
        ))
    )
    if concept_request:
        return _none("concept explanation", signals)
    # A plain lookup stays fast unless a quantitative signal is present.
    if lookup and not (build or strong or prediction or reuse):
        return _none("plain retrieval", signals)

    # A code-build task is not quantitative research. This guard is why
    # "write alpha.py that prints ALPHA_OK" cannot lose the file tools to a
    # quant surface; a real quant term still gets through.
    if any(term in text for term in _CODE_TASK_TERMS) and not any(
        _has(text, term) for term in _CODE_TASK_QUANT_TERMS
    ):
        return _none("code task", signals)

    # A reuse/catalog request is quantitative even without a build verb: the
    # model should look up what exists before doing anything new.
    if reuse and not build and (
        model or _has(text, "catalog") or reuse == "catalog"
        or reuse in ("models", "strategies", "experiments", "factors")
    ):
        kind = _kind(text, build=False)
        if kind == "analysis" and (
            _has(text, "catalog") or reuse == "catalog"
            or reuse in ("models", "strategies", "experiments", "factors")
        ):
            kind = "model"
        return QuantIntent(
            tier="deep" if _has(text, "backtest") or deep else "standard",
            kind=kind, confidence="likely", signals=signals,
            reasons=("reuse/catalog request",),
        )

    # Research work: reading the literature, comparing methods, reproducing a
    # method, or developing a model from research. This is deliberately before
    # discovery so "research the Kalman filter" reaches the research protocol and
    # not only the internal method library.
    research = _research_kind(text)
    if research is not None:
        research_deep = (
            build is not None or deep is not None
            or research in ("method_reproduction", "quant_model_development",
                            "research_extension")
        )
        return QuantIntent(
            tier="deep" if research_deep else "standard",
            kind=research, confidence="likely", signals=signals,
            reasons=(f"research request ({research})",),
            missing=_missing(text, "model" if research != "literature_review" else "analysis"),
        )

    # Discovery: the user wants methods, ideas or setups — the core of quant
    # mode. This is deliberately before the generic build/model branches so
    # "find me a strategy" reaches the method library rather than only the spec
    # synthesizer.
    if discovery_hit:
        deep_discovery = any(_has(text, k) for k in (
            "mine", "mining", "invent", "discover", "discovery", "new method",
            "new strategy", "combinations", "scan the market", "screen for",
        ))
        return QuantIntent(
            tier="deep" if (deep_discovery or build or deep) else "standard",
            kind="discovery", confidence="likely", signals=signals,
            reasons=("method discovery request",),
            missing=_missing(text, "discovery"),
        )

    # An explicit "act as a quant" / "use quantitative methods" is a standing
    # instruction for this turn even without a named instrument.
    if strong in ("quant", "quantitative") and not (
        build or model or deep or prediction
    ):
        kind = _kind(text, build=bool(build))
        return QuantIntent(
            tier="standard", kind=kind, confidence="likely", signals=signals,
            reasons=("explicit quantitative framing",), missing=_missing(text, kind),
        )

    # The user explicitly forced quant mode on.
    if force_on:
        kind = _kind(text, build=bool(build))
        tier: QuantTier = "deep" if build or deep else "standard"
        return QuantIntent(
            tier=tier, kind=kind, confidence="certain", signals=signals,
            reasons=("quant mode explicitly on",), missing=_missing(text, kind),
        )

    # Deep: construct/validate a real model, strategy, factor or research plan.
    if build and any(_has(text, k) for k in (
        "dcf", "lbo", "three-statement", "three statement", "comps",
        "valuation model", "financial model",
    )):
        return QuantIntent(
            tier="deep", kind="financial_model", confidence="certain",
            signals=signals, reasons=(f"build verb {build!r} + financial model",),
            missing=_missing(text, "financial_model"),
        )
    if build and (model or any(_has(text, k) for k in (
        "model", "strategy", "factor", "alpha model", "alpha factor",
        "signal", "pipeline", "algorithm", "backtest",
    ))):
        kind = _kind(text, build=True)
        return QuantIntent(
            tier="deep", kind=kind, confidence="certain", signals=signals,
            reasons=(f"build verb {build!r} + model artifact",),
            missing=_missing(text, kind),
        )
    if deep and (model or any(_has(text, k) for k in ("strategy", "factor", "model"))):
        kind = _kind(text, build=bool(build))
        return QuantIntent(
            tier="deep", kind=kind, confidence="certain", signals=signals,
            reasons=(f"validation term {deep!r} + model artifact",),
            missing=_missing(text, kind),
        )
    # "Backtest my strategy" is a full research cycle, not a single number.
    if _has(text, "backtest") and any(
        _has(text, k) for k in ("strategy", "my ", "this ", "our ")
    ):
        kind = _kind(text, build=bool(build))
        return QuantIntent(
            tier="deep", kind=kind, confidence="likely", signals=signals,
            reasons=("backtest of a named strategy",),
            missing=_missing(text, kind),
        )

    # Standard: a forecast/scenario or a multi-step quantitative question.
    if prediction and (asset or horizon or strong):
        kind = _kind(text, build=bool(build))
        return QuantIntent(
            tier="standard", kind=kind, confidence="likely", signals=signals,
            reasons=(f"prediction signal {prediction!r}",),
            missing=_missing(text, kind),
        )
    # Light: one computed metric over named data. This precedes the broader
    # `strong` branch so "calculate gold's volatility" is a single computation,
    # not a full research project.
    if metric and (analysis or asset):
        kind = _kind(text, build=False)
        return QuantIntent(
            tier="light", kind=kind, confidence="likely", signals=signals,
            reasons=(f"metric {metric!r} over named data",),
            missing=_missing(text, kind),
        )
    if strong and (analysis or asset or horizon or model):
        kind = _kind(text, build=bool(build))
        return QuantIntent(
            tier="standard", kind=kind, confidence="likely", signals=signals,
            reasons=(f"quantitative signal {strong!r}",),
            missing=_missing(text, kind),
        )

    return _none("no quantitative signal", signals)


def strategy_recovery_instruction(
    query: str,
    allowed: Optional[set[str]],
    tools_used: list[str],
    *,
    attempt: int = 1,
    has_attachments: bool = False,
) -> str:
    """A bounded directive for a strategy turn that never called the engine.

    It names ONLY tools already on the run's surface. It exists because the model
    would try `scaffold_kit` (a code-write kit), get `PROFILE_DENIED`, and answer
    that it cannot find or build a strategy while `create_strategy` and
    `run_backtest` sat bound and unused.
    """
    try:
        intent = classify_quant_intent(query)
    except Exception:  # noqa: BLE001 - guidance must never break a run
        return ""
    if intent.tier not in ("standard", "deep") or intent.kind not in ("strategy", "discovery"):
        return ""
    bound = None if allowed is None else set(allowed)
    native = [
        name for name in (
            "list_strategies", "create_strategy", "validate_strategy", "run_backtest",
        )
        if bound is None or name in bound
    ]
    if not native:
        return ""
    used = {str(name) for name in tools_used if name}
    reuse_requested = "reuse" in (intent.signals or ())
    # On a fresh discovery turn (not asking to reuse a saved strategy),
    # `list_strategies` alone does NOT count as fresh discovery — require at
    # least one active research, Alpha Collection, paper, or backtest tool.
    fresh_discovery_tools = {
        "create_strategy", "validate_strategy", "run_backtest",
        "review_strategy_intent",
        "scan_market_structure", "generate_method_hypotheses",
        "list_method_families", "recommend_methods", "get_method_card",
        "synthesize_method_strategy", "combine_methods", "mine_methods",
        "mine_universe_methods", "ideate_quant_hypotheses",
        "run_quant_research_session", "quant_list_methods", "model_catalog",
        "research_search_news", "web_search", "mine_research_papers",
        "quant_run_card", "quant_risk_xray", "quant_break_suite", "quant_mine_papers",
    }
    if intent.kind == "discovery" and not reuse_requested:
        if used.intersection(fresh_discovery_tools) or any(
            name.startswith(("factors_", "research_", "alpha_")) for name in used
        ):
            return ""
    else:
        engine = fresh_discovery_tools | {"list_strategies"}
        if used.intersection(engine):
            return ""
    # An attached dataset backtest is legitimately computed directly in
    # tool_code/analysis_run over the attachment; do not push the model back
    # into the engine merely because it did not call a strategy tool.
    if has_attachments and used.intersection({"tool_code", "analysis_run"}):
        return ""
    # A single clarifying question is a legitimate first move; do not force a
    # tool call before the user answers it.
    if "clarify" in used:
        return ""
    # One attempt is enough to correct a wrong route; the generic recovery owns
    # the rest, so this can never loop.
    if attempt > 1:
        return ""
    chain = " -> ".join(f"`{name}`" for name in native)
    if intent.kind == "discovery" and not reuse_requested:
        return (
            "This is a FRESH STRATEGY DISCOVERY request and the native engine is bound. "
            "Do NOT recycle old saved strategies or answer from memory. Start by scanning "
            "market structure, searching the Alpha Collection or research papers, and "
            f"testing candidates with deterministic backtests ({chain}). These are "
            "read-only data tools: they do NOT need `code.write`, a workspace or "
            "`scaffold_kit`; never use `scaffold_kit` for a trading strategy. If an input is "
            "genuinely missing, ask ONE short question and name it; otherwise report the "
            "real tool result or UNAVAILABLE with the exact tool error."
        )
    return (
        "This is a strategy request and the native engine is bound. You have not "
        f"used it yet. Call {chain} now. These are read-only data tools: they do "
        "NOT need `code.write`, a workspace or `scaffold_kit`. Do not answer that "
        "you cannot find or build a strategy. If an input is "
        "genuinely missing, ask ONE short question and name it; do not refuse. After "
        "the engine returns, report the real result, or UNAVAILABLE with the exact "
        "tool error if it failed."
    )


def _has_tool(available: Optional[set[str]], name: str) -> bool:
    return available is None or name in available


_NO_CODE_PHRASES = (
    "no code", "no coding", "without code", "without any code",
    "do not write code", "don't write code", "dont write code",
    "do not use code", "don't use code", "dont use code",
    "do not use scaffold_kit", "don't use scaffold_kit", "dont use scaffold_kit",
    "without scaffold_kit", "no scaffold_kit",
)

#: Tools that must leave the surface when the user explicitly asks for no code.
#: The native strategy engine is read-only and stays bound.
NO_CODE_TOOLS = frozenset({
    "tool_code", "scaffold_kit", "capability_build", "run_python_strategy",
    "terminal_run", "execute_command", "shell_run", "command_run",
    "write_file", "create_file", "code_edit", "apply_diff",
    "shell_spawn", "start_process",
})

CATALOG_CONDITIONALS = (
    "if none", "if there are none", "if there is none", "if no strategy",
    "if no strategies", "if empty", "if it is empty", "if the list is empty",
    "if there are no strategies", "if there isn't", "if there aren't",
)

#: "short" is overloaded: "short-term"/"short timeframe" is a horizon, while
#: "short strategy"/"sell short" is a trade side. The horizon phrases are removed
#: before the side check so a short-horizon long strategy is not misread.
_SHORT_TERM_PHRASES = (
    "short term", "short-term", "short timeframe", "short time frame",
    "short horizon", "short duration", "short period", "shorter term",
    "shorter-term",
)
_SHORT_SIDE_PHRASES = (
    "short strategy", "short-only", "short only", "short selling",
    "short-selling", "sell short", "selling short", "go short", "short side",
    "short bias", "short-bias", "bearish strategy", "profit from a decline",
    "profit from declines", "bet against", "downside strategy",
)
_LONG_SIDE_PHRASES = (
    "long strategy", "long-only", "long only", "buy and hold strategy",
    "bullish strategy", "long side",
)


def requested_trade_side(query: str) -> Optional[str]:
    """The explicit side a create-strategy request asked for, or None.

    Deterministic and narrow: a generic "create a strategy" returns None; only
    an explicit short/long instruction does. This is what stops "create me a
    short strategy" from silently producing a long-only spec.
    """
    text = _norm(query)
    for phrase in _SHORT_TERM_PHRASES:
        text = text.replace(phrase, " ")
    if any(_has(text, phrase) for phrase in _SHORT_SIDE_PHRASES):
        return "short"
    if any(_has(text, phrase) for phrase in _LONG_SIDE_PHRASES):
        return "long"
    return None


def explicit_no_code(query: str) -> bool:
    """True when the user explicitly ruled out code execution/writes."""
    text = _norm(query)
    return any(_has(text, phrase) for phrase in _NO_CODE_PHRASES)


#: Explicit indicator names → the `IndicatorSpec.type` values that satisfy them.
#: Only unambiguous names are listed: a request that says "RSI" must produce an
#: RSI, but a request that says "momentum" names no indicator and is not checked.
_INDICATOR_TERMS: tuple[tuple[tuple[str, ...], tuple[str, ...]], ...] = (
    (("rsi", "relative strength index"), ("rsi",)),
    (("macd",), ("macd",)),
    (("ema", "exponential moving average"), ("ema",)),
    (("sma", "simple moving average"), ("sma",)),
    (("vwap",), ("vwap",)),
    (("atr", "average true range"), ("atr",)),
    (("adx", "average directional"), ("adx",)),
    (("obv", "on balance volume"), ("obv",)),
    (("mfi", "money flow index"), ("mfi",)),
    (("cci", "commodity channel"), ("cci",)),
    (("bollinger", "bbands"), ("bollinger",)),
    (("stochastic", "stoch"), ("stochastic",)),
    (("donchian",), ("donchian",)),
    (("keltner",), ("keltner",)),
    (("williams",), ("williams_r",)),
    (("rate of change", "roc"), ("roc",)),
)


def requested_indicators(query: str) -> list[str]:
    """Indicator families an explicit request names, as `IndicatorSpec.type`s.

    Deterministic and narrow, like `requested_trade_side`: only a name written in
    the request counts. This is what stops "an RSI mean-reversion strategy" from
    being answered with an SMA crossover that compiles, runs, trades — and is not
    the strategy anyone asked for.
    """
    text = _norm(query)
    found: list[str] = []
    for phrases, families in _INDICATOR_TERMS:
        if any(_has(text, phrase) for phrase in phrases):
            for family in families:
                if family not in found:
                    found.append(family)
    return found


def indicator_mismatch(query: str, declared: Any) -> Optional[dict[str, Any]]:
    """The indicator families a spec is missing, or None when it is honest.

    Shared by `create_strategy` and QuantBench so the refusal and its test can
    never drift apart.
    """
    required = requested_indicators(query)
    if not required:
        return None
    present = {str(t).strip().lower() for t in (declared or ())}
    missing = [name for name in required if name not in present]
    if not missing:
        return None
    return {
        "expected": required,
        "missing": missing,
        "declared": sorted(present),
    }


def catalog_only_turn(query: str) -> bool:
    """True for "what strategies exist? If none, propose one" style turns.

    The creation is CONDITIONAL on the inventory being empty. When it is not
    empty, the correct action is to report it and stop — not to mine or build an
    extra candidate.
    """
    text = _norm(query)
    asks_inventory = any(_has(text, phrase) for phrase in (
        "what strategies", "which strategies", "list strategies",
        "existing strategies", "strategy library", "strategies do we have",
        "strategies do i have", "strategies we already have",
    ))
    return asks_inventory and any(_has(text, phrase) for phrase in CATALOG_CONDITIONALS)


def apply_no_code_surface(allowed: Optional[set[str]], resolution: Any):
    """Remove every code-execution/write tool for an explicit no-code turn."""
    if not allowed:
        return allowed, resolution
    kept = {name for name in allowed if name not in NO_CODE_TOOLS}
    if kept == allowed:
        return allowed, resolution
    from dataclasses import replace  # noqa: PLC0415

    return kept, replace(resolution, allowed=frozenset(kept), boundTools=len(kept))



def quant_intent_block(
    intent: QuantIntent,
    *,
    available: Optional[set[str]] = None,
    query: str = "",
    has_attachments: bool = False,
) -> str:
    """The per-turn quant protocol, or "" when the turn is not quantitative.

    `available` is the run's bound tool names. Tool-specific lines are omitted
    when the tool is not bound, so the block never advertises an unavailable
    action.
    """
    if intent.tier == "none":
        return ""

    lines: list[str] = [
        f"# Quant protocol — {intent.tier} ({intent.kind})",
        "",
        "This turn is a quantitative request. Work as a quant researcher / quant "
        "developer: frame it, get the data, compute with tools, validate, and "
        "deliver an artifact. Do not stop at commentary.",
    ]

    if intent.kind in ("strategy", "discovery") and has_attachments:
        lines.append(
            "ATTACHED DATA IS AVAILABLE: the user's files are readable via "
            "`register_local_dataset` (preferred: registers a CSV/TSV/Parquet file "
            "as a versioned dataset usable in `run_backtest`, `run_walk_forward`, "
            "`run_monte_carlo`, `mine_methods`, and Strategy Studio via "
            "`dataSource={kind:'local', dataset, version}`). Label results as computed "
            "from the local file (unverified). Only fall back to `tool_code` / "
            "`analysis_run` (e.g. `pd.read_csv(attachments[\"data.csv\"])`) for exploratory "
            "inspection or formats the engine cannot ingest."
        )

    if intent.kind in ("strategy", "discovery"):
        # The native strategy engine is a read-only surface. Say so explicitly:
        # the model used to reach for `scaffold_kit` (which needs `code.write`),
        # get `PROFILE_DENIED`, and conclude it could not build a strategy at all.
        native = [
            name for name in (
                "list_strategies", "create_strategy", "validate_strategy",
                "run_backtest", "run_walk_forward", "run_robustness_analysis",
            )
            if _has_tool(available, name)
        ]
        if native:
            chain = " -> ".join(f"`{name}`" for name in native)
            lines.append(
                "The native strategy engine is bound to this run: " + chain + ".\n"
                "These are read-only tools. They do NOT require `code.write` and do "
                "NOT need a code workspace. Build or reuse the strategy with the "
                "bound chain above, validate it, then backtest it. "
                "Do not use `scaffold_kit` for a trading strategy, and do not refuse "
                "because a code-write route is unavailable."
            )
        requested_side = requested_trade_side(query)
        if requested_side == "short":
            lines.append(
                "The user explicitly asked for a SHORT strategy. `rules.entry.short` "
                "and `rules.exit.short` must be populated, with `risk.allow_short: "
                "true` and `risk.allow_long: false`. A long-only spec is the wrong "
                "answer to this request. If the short setup is genuinely not "
                "defensible, say why in one sentence and offer a short alternative; "
                "do not silently build the long version."
            )
        elif requested_side == "long":
            lines.append(
                "The user explicitly asked for a LONG strategy. Populate "
                "`rules.entry.long` and `rules.exit.long`, with `risk.allow_long: "
                "true` and `risk.allow_short: false`."
            )

    if query and catalog_only_turn(query):
        lines.append(
            "This is an INVENTORY-FIRST request: the user asked what already "
            "exists and made creation conditional on the answer being empty. "
            "Call `list_strategies` first. If it returns any strategy, report the "
            "inventory and STOP — do not mine, synthesize, create or backtest a "
            "new candidate. Only propose one when the list is genuinely empty."
        )
    if query and explicit_no_code(query):
        lines.append(
            "The user explicitly asked for NO CODE. Use only native tools. Do not "
            "run a program, write files, or use a code-write kit. The native "
            "strategy engine is read-only and remains the correct route."
        )


    if intent.kind == "literature_review":
        lines.append(
            "This is a LITERATURE / METHOD REVIEW turn. Work in this order: "
            "(a) check what already exists (`model_catalog`, `quant_list_methods`); "
            "(b) plan search topics and search the academic connectors "
            "(`research_search_papers`) — do not search one generic phrase; "
            "(c) fetch and read the accessible document (`research_get_paper`); "
            "(d) extract the method with page-level provenance "
            "(`research_extract_method`); (e) compare it with the existing catalog "
            "(`research_compare_methods`); (f) state explicitly what is established "
            "by the literature, what Eclipse inferred, and what Eclipse did not "
            "reproduce. Do not run a full model-development cycle unless asked."
        )
    elif intent.kind == "method_comparison":
        lines.append(
            "This is a METHOD COMPARISON turn. Identify the candidate methods from "
            "the literature and the internal knowledge base, extract their actual "
            "mathematics and assumptions, then compare them with an explained "
            "suitability score (`research_compare_methods`) against the user's "
            "objective, data, instrument and frequency. Print the factors and the "
            "caveats. Do not present the top score as a profit probability."
        )
    elif intent.kind == "method_reproduction":
        lines.append(
            "This is a METHOD REPRODUCTION turn. Keep two claims separate: "
            "(1) reproduction — implement the paper's procedure and compare its "
            "estimates with the published benchmark (`quant_reproduce_method`); "
            "(2) trading adaptation — apply it to the user's market, which is a "
            "different claim. Run the reproduction first, record deviations "
            "honestly, then validate the checks that are possible "
            "(`quant_validate_method`). Never call a profitable adaptation a "
            "reproduction."
        )
    elif intent.kind == "quant_model_development":
        lines.append(
            "This is a RESEARCH-TO-MODEL turn. Sequence: literature search → read "
            "and extract → compare candidates → choose a baseline and alternatives "
            "→ reproduce the chosen method → run a bounded experiment → validate "
            "(out-of-sample, costs, multiple testing, robustness) → register the "
            "method and build a Quant Research Dossier (`quant_build_dossier`). "
            "Reuse an existing model/method before building a duplicate."
        )
    elif intent.kind == "research_extension":
        lines.append(
            "This is an INDEPENDENT RESEARCH turn. First search the existing "
            "literature; an empty search is NOT evidence that a research gap "
            "exists. State the gap only if the evidence supports it. Then write "
            "competing falsifiable hypotheses, name the established methods they "
            "combine, define the data and the experiment, and report positive, "
            "negative and inconclusive results — including failed trials."
        )
    elif intent.kind == "discovery":
        # Name ONLY the discovery tools this run actually has. Advertising a tool
        # the surface does not carry is what made a strategy request end in a
        # refusal: the model was told to call `list_method_families`/`mine_methods`
        # while the bound schema held only the native strategy engine.
        steps: list[str] = []
        if _has_tool(available, "scan_market_structure"):
            steps.append(
                "scan the actual series (`scan_market_structure`) and explain what "
                "the data looks like before proposing anything"
            )
        if _has_tool(available, "run_quant_research_session"):
            steps.append(
                "run the unrestricted iterative quant research loop "
                "(`run_quant_research_session`) first — it ideates novel hypotheses "
                "from market structure and literature, synthesizes custom multi-indicator "
                "strategies beyond the 5 canned templates, auto-repairs 0-trade rules, "
                "tests IS/OOS + 2x cost stress, and tracks Deflated Sharpe across trials"
            )
        elif _has_tool(available, "ideate_quant_hypotheses"):
            steps.append(
                "ideate fresh falsifiable hypotheses (`ideate_quant_hypotheses`) "
                "grounded in market structure and Alpha Collection / paper research"
            )
        if _has_tool(available, "create_strategy") or _has_tool(available, "save_python_strategy"):
            steps.append(
                "DESIGN NOVEL STRATEGIES — do NOT default to Donchian breakout or "
                "recycle saved `trend_donchian_breakout_*` strategies unless the user "
                "explicitly asked for Donchian or asked to reuse an existing strategy. "
                "Test at least 3 genuinely distinct strategy families matched to the "
                "scanned market structure (e.g. volatility-targeted momentum, "
                "overnight/session premium, mean-reversion with regime filter, "
                "volatility compression/expansion, or custom multi-factor Python "
                "strategies via `save_python_strategy` + `run_python_strategy` or "
                "`create_strategy` + `run_backtest`). Use `diagnose_experiment` to "
                "refine weak or 0-trade candidates into v2/v3"
            )
        if _has_tool(available, "mine_methods"):
            steps.append(
                "optionally check the method library"
                + (" (`list_method_families`)" if _has_tool(available, "list_method_families") else "")
                + " and run `mine_methods` or `synthesize_method_strategy` as quick "
                "baseline benchmarks to compare your custom strategy against — never treat "
                "the 5 templates as the ceiling"
            )
        elif _has_tool(available, "list_method_families"):
            steps.append(
                "optionally consult the method library (`list_method_families`) for "
                "baseline ideas"
            )
        if any(_has(_norm(query), p) for p in (
            "trading bot", "automate", "paper trade", "live trade", "deploy", "schedule",
        )):
            steps.append(
                "persist the best concrete strategy to the registry and create the "
                "requested bot in paused/paper/monitor mode (`bot_create`) even if no "
                "live/demo trading mandate is active yet — then state the exact 1-step "
                "setting to enable unattended demo execution"
            )
        steps.append(
            "deliver the best real strategy with plain-language trading rules (entry, "
            "exit, sizing, regime, invalidation), its honest IS/OOS/cost-stress numbers, "
            "and a clear status label (`Validated`, `Paper-Only / Needs Refinement`, or "
            "`Exploratory`) — never lead with a bare 'No'"
        )
        letters = "abcdefghij"
        ordered = "\n".join(
            f"   {letters[index]}. {step};"
            for index, step in enumerate(steps)
        ).rstrip(";")
        lines.append(
            "This is a QUANT RESEARCH / DISCOVERY turn. Act as an unrestricted quant "
            "researcher: do NOT answer from memory, do NOT recycle saved strategies, and "
            "do NOT stop after canned templates lose. Work in this order:\n" + ordered + "\n"
            "Always deliver a concrete, saved, runnable strategy (and bot if asked) with "
            "honest measured metrics — never fabricate profitability, and never leave the "
            "user empty-handed."
        )
    elif intent.kind == "financial_model":
        lines.append(
            "Build the financial model with the modelling tools and audit its "
            "inputs; a valuation is an estimate, never a reported fact."
        )
    elif intent.kind == "factor":
        lines.append(
            "Use the factor lab: definition -> evaluation -> quantile portfolio -> "
            "validation. Do not present a raw correlation as an alpha."
        )
    elif intent.kind == "strategy":
        if _has_tool(available, "create_strategy") or _has_tool(available, "run_backtest"):
            if has_attachments:
                lines.append(
                    "Prefer the strategy engine (spec -> validate -> backtest -> "
                    "costs -> walk-forward -> robustness) when the data source is "
                    "declared and loadable by the engine. If the data is the user's "
                    "attached file, compute the backtest directly from "
                    "`attachments[...]` in `tool_code` instead of searching for an "
                    "import route or answering UNAVAILABLE; do not hand-roll it in "
                    "prose — the sandbox program must compute the actual numbers."
                )
            else:
                lines.append(
                    "Use the strategy engine (spec -> validate -> backtest -> costs -> "
                    "walk-forward -> robustness). Do not hand-roll a backtest in prose "
                    "and do not use a code-write kit for it."
                )
        norm_q = _norm(query)
        if any(_has(norm_q, p) for p in (
            "option", "options", "iron condor", "straddle", "strangle",
            "covered call", "vertical spread", "put spread", "call spread", "butterfly",
        )):
            lines.append(
                "Options strategy: use option analytics (`price_option`, Greeks/IV) and "
                "`backtest_option_chain` (supports `profit_target_pct`, `stop_loss_pct`, "
                "and `exit_dte` early-exit rules). State honestly that historical chain "
                "backtesting is European/cash-settled without early assignment."
            )
        if any(_has(norm_q, p) for p in (
            "futures", "continuous contract", "roll yield", "contango", "backwardation",
        )):
            lines.append(
                "Futures strategy: construct a continuous proxy via `splice_continuous` "
                "(explicit `roll_dates` or automatic roll inference) and label results as "
                "continuous-proxy backtests rather than deliverable contracts."
            )
        if _has_tool(available, "run_python_strategy"):
            lines.append(
                "Choose the right strategy format: use declarative `StrategySpec` "
                "(`create_strategy`) for simple indicator rules; use the Python Strategy "
                "SDK (`save_python_strategy` + `run_python_strategy` with a `Strategy` "
                "subclass) whenever the idea needs intraday session/time-of-day filters, "
                "opening-range breakouts, market structure, custom indicators, stateful "
                "stops/partial exits, pairs/spreads, cross-sectional rotation, or ML/factor "
                "features. Always persist Python strategies so they appear in Strategy Studio."
            )
        if _has_tool(available, "diagnose_experiment"):
            lines.append(
                "Iterative research loop: after a backtest, call `diagnose_experiment` on "
                "its `experimentId` to inspect zero-trade causes, cost drag, long/short "
                "asymmetry, worst-5 trades, and intraday hour clusters. Use that evidence "
                "to propose a targeted v2/v3, re-test, and run walk-forward/OOS before "
                "concluding."
            )
        if any(_has(norm_q, p) for p in (
            "trading bot", "automate", "paper trade", "live trade", "deploy", "schedule",
        )):
            lines.append(
                "Strategy-to-Bot handoff: create, validate, and backtest the strategy first "
                "so it is persisted in the strategy registry; then create the requested "
                "trading bot (`bot_create`, e.g. `run_strategy`) in paused/paper/monitor "
                "mode even if no live/demo mandate exists yet. Live order execution always "
                "requires explicit operator consent in Trading Bots."
            )
        if not (_has_tool(available, "create_strategy") or _has_tool(available, "run_backtest")):
            lines.append(
                "State plainly which native strategy tool is missing from this run, "
                "and give the closest answer the bound tools support. Do not use a "
                "code-write kit as a substitute."
            )
    elif intent.kind == "model":
        lines.append(
            "Use the ML/statistical lab or a tested capability. A model must be "
            "trained on a declared dataset, validated out-of-sample, and compared "
            "against a naive baseline."
        )
    elif intent.kind == "forecast":
        lines.append(
            "A point prediction is not defensible. Start from a naive/random-walk "
            "baseline and report a distribution or scenario band with its assumptions."
        )
    elif intent.kind == "risk":
        lines.append(
            "Use the deterministic risk/statistics tools; state the confidence "
            "level, horizon and method."
        )

    lines.extend([
        "",
        "## Visual contract (figure-first)",
        "The reader should SEE the result before reading the numbers. When the run",
        "produces a time series or a distribution, lead with the figure that answers",
        "the question and then interpret it in prose.",
    ])
    if _has_tool(available, "render_quant_figures"):
        lines.append(
            "- Use `render_quant_figures` with the experiment id. Embed the returned "
            "`chart` blocks VERBATIM inside the one `eclipse-response` document; do "
            "not retype their data and do not describe the chart in prose only."
        )
    else:
        lines.append(
            "- Emit a `chart` block (or use `python_chart` when bound) and embed it "
            "in the answer; do not describe the chart in prose only."
        )
    lines.extend([
        "- Figure budget: light = 0-1 (a single metric is a metric tile, not a",
        "  chart); standard = 1 headline + up to 2 supporting; deep = 1 headline +",
        "  up to 5 supporting, including at least one validation figure and one risk",
        "  figure.",
        "- Which figure: performance -> equity + underwater + monthly returns;",
        "  costs -> cost waterfall; concentration -> trade distribution + trades vs",
        "  holding time; risk -> exposure + rolling risk; robustness -> Monte-Carlo,",
        "  regime attribution, parameter surface; validation -> walk-forward.",
        "- A research figure needs its own source experiment: pass",
        "  `monteCarloExperimentId` (Monte-Carlo/regime),",
        "  `optimizationExperimentId` (parameter surface), or",
        "  `walkForwardExperimentId` (walk-forward). Never point a figure at an",
        "  artifact that does not contain it.",
        "- 3D is a diagnostic, not decoration. Use the parameter surface only when",
        "  two parameters genuinely vary; never use 3D for a time series, a",
        "  composition, or a third dimension the data does not measure. When the",
        "  grid is incomplete the tool falls back to a 3D point cloud and says so.",
        "- A figure that cannot be computed is an honest `unavailable` with a reason.",
        "  Never draw a decorative chart, never invent a series, and never present a",
        "  figure as evidence: every figure is computed by Eclipse.",
    ])

    if intent.tier == "light":
        lines.extend([
            "",
            "1. Read the named series with the data tools; state provider, as-of,",
            "   interval and any gap.",
            "2. Compute with the tool (never in prose); show formula, inputs, seed",
            "   and result.",
            "3. Label the result as computed by Eclipse, not as data from a source.",
            "4. If there is a series or distribution, show the one figure that makes",
            "   it legible; a lone metric stays a number, not a chart.",
        ])
    else:
        lines.extend([
            "",
            "1. Frame it: instrument(s), venue, horizon, frequency, currency,",
            "   objective. Resolve ambiguity once; state the assumption.",
            "2. Get data: state provider, as-of, interval, adjustment and gaps.",
            "   Never proceed silently on a stale or proxy series.",
            "3. Pick the simplest defensible method. Prefer an existing model; if",
            "   none fits, compose one from the primitives or construct it.",
            "4. Compute with tools, never in prose. Show formula, inputs, seed and",
            "   output. Never invent a metric.",
            "5. Validate: in-sample vs out-of-sample/walk-forward, costs, benchmark,",
            "   sample size, multiple testing. In-sample fit is not evidence of edge.",
            "6. Deliver at least one artifact: experiment id, model id, factor id,",
            "   analysis id, chart or report. Name it.",
            "7. Caveat: label estimates and what-if; state the counter-case and what",
            "   would invalidate the view. No guaranteed return, no 'tomorrow will be X'.",
            "8. End with exactly one line: `Artifacts: <comma-separated ids>` or",
            "   `Artifacts: none — <what is missing>`. Chat is the only delivery surface.",
            "9. For gold, state the basis: spot XAUUSD vs GC=F futures; never mix them.",
        ])
        if _has_tool(available, "model_catalog"):
            lines.append(
                "Before building a new model/strategy/factor, check `model_catalog` "
                "and reuse a fitting artifact instead of rebuilding a duplicate."
            )

    if intent.tier == "deep":
        lines.extend([
            "",
            "Model synthesis: the built-in models are primitives, not a closed list.",
            "Choose the cheapest safe route: reuse a registered model/strategy/factor/"
            "recipe; configure an engine; compose primitives; one-off compute in the "
            "sandbox; build a tested reusable capability; hand off new code/tools with "
            "tests; connect an external system with operator credentials. Never "
            "self-enable an external capability.",
            "Every created model states its target, inputs, method, validation design, "
            "metrics, artifacts, limitations, reproducibility and reuse surface.",
            "Assess fitness before building: enough history, leakage risk, regime "
            "stability, sample size. If the requested model is not defensible, say so "
            "and propose the better one.",
        ])
        if _has_tool(available, "create_research_plan"):
            lines.append(
                "Write the research plan first (hypothesis, universe, period, costs, "
                "benchmark, acceptance criteria, known biases), then execute it."
            )
        if _has_tool(available, "model_catalog"):
            lines.append(
                "For a build/create request, call `model_catalog` FIRST. If a fitting "
                "strategy/model/factor exists, reuse it; do not rebuild a duplicate. "
                "If none fits, build it, then confirm the new id is registered and "
                "name it in the artifact line."
            )
        lines.append(
            "If the model family is ambiguous (valuation/DCF vs ML prediction vs "
            "trading strategy vs risk model), ask ONE clarify question with those "
            "options before building."
        )

    if intent.tier in ("standard", "deep") and intent.missing:
        lines.append(
            "Missing before a defensible answer: "
            + ", ".join(intent.missing)
            + ". Ask ONE short clarify question with concrete options; do not "
            "invent them."
        )

    lines.extend([
        "",
        "Hard rules: no look-ahead, no survivorship bias, costs always, no",
        "fabricated fills or prices, and never present a computed estimate as a",
        "reported fact.",
    ])
    return "\n".join(lines)


_QUANT_SURFACE_PREFIXES = (
    "market_", "financial_", "research_", "macro_", "history_", "backfill_",
    "portfolio_", "ml_", "stats_", "factor_", "capability_", "broker_",
    "ql_", "mcp__", "plug_", "plugin_",
)
_QUANT_SURFACE_EXTRA = frozenset({
    # Data and research
    "get_quote", "get_historical_prices", "get_ohlcv", "get_volume",
    "get_orderbook", "get_trades", "get_market_cap", "get_supply",
    "get_funding_rate", "get_open_interest", "get_options_chain",
    "get_fx_rate", "get_bond_data", "get_tvl", "get_onchain_metric",
    "get_liquidations", "get_long_short_ratio", "get_market_snapshot",
    "get_fundamentals", "get_news", "get_source_health", "get_coverage",
    "get_capability_matrix", "get_research_health", "history_catalog",
    "backfill_history", "stream_market_data",
    # Compute, artifacts, synthesis and response contract
    "analysis_run", "python_chart", "eclipse_report", "deliverable_verify", "clarify", "memory",
    # Read-only document tools: a quant turn must be able to open/query an
    # attached PDF/CSV/office document without losing the compute surface.
    "document_open", "document_inspect", "document_search", "document_extract",
    "document_analyze", "document_query", "document_compare", "document_render",
    "document_capabilities", "document_context",
    "response_block_schema", "response_style_guide", "response_validate",
    "financial_model_build", "financial_model_audit",
    "model_catalog",
    # Code-first reachability. A quant turn narrows the surface; without these
    # bridges a code-first run can neither search for nor invoke a hidden tool,
    # and `bound_surface` treats the surface as unreachable. Keeping them is what
    # lets "find me a strategy" discover the native engine on any agent build.
    "tool_search", "tool_invoke", "tool_code", "load_tool_schema",
    "harness_inspect", "read_tool_output",
    # Orchestration bridges. `/subagents` rewrites the turn into a delegation
    # directive, and the directive is itself quant vocabulary ("find me a
    # trading strategy"), so this surface would otherwise delete the very tool
    # the command tells the model to call: `delegate` then comes back from
    # `tool_invoke` as "outside the surface" and the fan-out silently degrades
    # to serial work. Delegation is read-only orchestration and each child is
    # narrowed by the parent's own surface, so keeping it here cannot widen
    # authority. `delegate_async` stays listed even while its flag is off: the
    # handler refuses honestly instead of the tool vanishing mid-directive.
    "delegate", "delegate_async", "delegate_status", "delegate_result",
    "delegate_cancel", "delegate_steer", "delegate_wait",
    # Stats tools that do not share a prefix
    "run_statistical_analysis", "submit_statistical_analysis",
    "stats_capabilities", "stats_analysis_status", "stats_cancel_analysis",
    "stats_list_analyses", "stats_get_analysis", "validate_formula",
    "execute_formula",
})


@lru_cache(maxsize=1)
def _quant_surface_names() -> frozenset[str]:
    """Every engine tool name, imported lazily so a missing layer cannot break
    the classifier. The surface is a KEEP list; an import failure only means
    that layer's tools are not added."""
    names: set[str] = set()
    for module, attr in (
        (".quant.tools", "QUANT_TOOLS"),
        (".quantlibs.tools", "QUANTLIB_TOOLS"),
        (".stats.tools", "STATS_TOOLS"),
        (".factors.tools", "FACTOR_TOOLS"),
        (".ml.tools", "ML_TOOLS"),
        (".market.research_tools", "RESEARCH_DATA_TOOLS"),
    ):
        try:
            mod = __import__(f"{__package__}{module}", fromlist=[attr])  # noqa: PLC0415
            names.update(getattr(mod, attr) or ())
        except Exception:  # noqa: BLE001 - an absent layer simply contributes none
            continue
    return frozenset(names)


def _is_quant_surface_tool(name: str, engine_names: frozenset[str]) -> bool:
    if name in engine_names or name in _QUANT_SURFACE_EXTRA:
        return True
    return name.startswith(_QUANT_SURFACE_PREFIXES)


def apply_quant_surface(
    query: str,
    allowed: Optional[set[str]],
    resolution: Any,
    *,
    history: Optional[list[Any]] = None,
    mode: Any = None,
    authoring: bool = False,
) -> tuple[Optional[set[str]], Any]:
    """Narrow a quantitative turn to the data/compute/artifact surface.

    It can only REMOVE tools, and only for `standard`/`deep` turns. A lookup or a
    trade turn is untouched. The keep list is the engines' own declared names
    plus the data, research, portfolio, broker-read and response tools they need.
    An automation-authoring turn ALSO keeps the automation, conversation and
    trade-execution tools so "find a strategy, create bots, place a demo trade"
    still reaches bot_create/order_preview without keeping the whole 1000-tool
    catalogue in the prompt.
    """
    if not allowed:
        return allowed, resolution
    intent = classify_quant_intent(query, history, mode=mode)
    if intent.tier not in ("standard", "deep"):
        return allowed, resolution
    names = _quant_surface_names()
    kept = {name for name in allowed if _is_quant_surface_tool(name, names)}
    if authoring:
        try:
            from .automation.tools import TOOL_NAMES as _AUTOMATION  # noqa: PLC0415
            from .conversations.tools import CONVERSATION_TOOLS as _CONVERSATION  # noqa: PLC0415
            from .trading_intent import TRADE_SURFACE_TOOLS as _TRADE  # noqa: PLC0415

            extras = set(_AUTOMATION) | set(_CONVERSATION) | set(_TRADE)
            kept |= {name for name in allowed if name in extras}
        except Exception:  # noqa: BLE001 - a missing layer must not break narrowing
            pass
    if len(kept) < 4 or len(kept) >= len(allowed):
        return allowed, resolution
    from dataclasses import replace  # noqa: PLC0415

    return kept, replace(
        resolution, allowed=frozenset(kept), boundTools=len(kept)
    )


def is_automation_run(request: Any) -> bool:
    """True for a scheduled/manual bot execution, not an interactive chat turn."""
    context = getattr(getattr(request, "input", None), "context", None)
    return isinstance(context, dict) and bool(context.get("automationRun"))


_AUTOMATION_AUTHORING_RE = re.compile(
    r"\b(?:bots?|chatrooms?|group chat|conversations?|automations?|automate|"
    r"scheduled agents?|agent teams?|trading teams?|team of agents?|multi-agent)\b",
    re.IGNORECASE,
)


def is_automation_authoring_turn(query: Any) -> bool:
    """True for a chat turn that creates/edits bots, rooms or scheduled agents.

    Such a turn often quotes a strategy ("convert our strategy into a team of
    bots"), so the quant classifier would otherwise strip the automation and
    conversation tools the request itself needs.
    """
    return bool(_AUTOMATION_AUTHORING_RE.search(str(query or "")))


_VISUAL_AUTHORING_RE = re.compile(
    r"\bvisual_(?:preview|render)\b|\binline\s+(?:html\s+)?visuals?\b|"
    r"\binteractive\s+(?:html|visual|dashboard|calculator|chart|card|widget)\b|"
    r"\bvisual\s+(?:card|dashboard|validator|preview|render)\b|"
    r"\beclipse-response\b|\bmermaid\b|"
    r"\b(?:build|create|make|design|generate|render|draw|show)\b[^.\n]{0,80}"
    r"\b(?:dashboard|calculator|chart|diagram|visual|card|widget|infographic)\b",
    re.IGNORECASE,
)
_VISUAL_EXPLICIT_RE = re.compile(
    r"\bvisual_(?:preview|render)\b|\binline\s+(?:html\s+)?visuals?\b|"
    r"\bvisual\s+card\b|\beclipse-response\b",
    re.IGNORECASE,
)
_CODE_DELIVERABLE_RE = re.compile(
    r"\b(?:workspace|repo|repository|files?|tests?|pytest|unit test|component|"
    r"api|endpoint|commit|branch|pull request|pr|package|module|website|app)\b",
    re.IGNORECASE,
)


def is_visual_authoring_turn(query: Any) -> bool:
    """True for an inline visual/widget request answered by `visual_render`.

    The visual is published as a durable visual artifact in the thread, not as
    a workspace code deliverable, so wrapping the turn in a CODE goal made the
    background verifier demand test runs and files it can never receive and
    retried the same prompt into a blocked task. A request that also names a
    real code deliverable (workspace/tests/files/component/API) stays a durable
    CODE task unless it explicitly asks for visual_render/inline visual.
    """
    text = str(query or "")
    if not _VISUAL_AUTHORING_RE.search(text):
        return False
    if _VISUAL_EXPLICIT_RE.search(text):
        return True
    return not bool(_CODE_DELIVERABLE_RE.search(text))


def apply_intent_surfaces(
    request: Any,
    allowed: Optional[set[str]],
    resolution: Any,
) -> tuple[Optional[set[str]], Any]:
    """Apply trade precedence first, then the quant surface. Never widens."""
    if is_automation_run(request):
        # A bot's objective is an operational brief, not a chat request: lexical
        # trade/quant classifiers must not narrow away its room/tool surface.
        return allowed, resolution
    from .trading_intent import apply_trade_surface  # noqa: PLC0415

    query = request.input.query
    authoring = is_automation_authoring_turn(query)
    context = getattr(request.input, "context", None)
    # A task-dispatched turn is never a live execution turn. Its brief also
    # quotes the previous verdict, whose words ("order", "position", "open")
    # must not re-classify the run and swap its surface for the trade tools.
    task_run = bool(context.get("taskRun")) if isinstance(context, dict) else False
    if not task_run and not authoring:
        allowed, resolution = apply_trade_surface(query, allowed, resolution)
    if explicit_no_code(query):
        allowed, resolution = apply_no_code_surface(allowed, resolution)
    mode = context.get("quantMode") if isinstance(context, dict) else None
    return apply_quant_surface(
        query, allowed, resolution,
        history=getattr(request.input, "history", None), mode=mode,
        authoring=authoring,
    )


_ARTIFACT_RE = re.compile(
    r"\b(?:exp|experiment|strat|strategy|model|mdl|dataset|ds|factor|fac|"
    r"feature|feat|analysis|capability|cap|artifact|art|"
    r"dsr|dossier|lit|rep|impl|mth|method)_[A-Za-z0-9-]{4,}\b"
)
_OOS_TERMS = (
    "out-of-sample", "out of sample", "walk-forward", "walk forward", "oos",
    "holdout", "hold-out",
)
_COST_TERMS = (
    "commission", "slippage", "spread", "transaction cost", "trading cost",
    "impact cost",
)
_COMPUTE_PREFIXES = (
    "analysis_run", "run_", "plot_", "render_", "calculate_", "compute_", "ml_",
    "stats_", "factor_", "python_chart", "portfolio_", "price_option",
    "implied_volatility", "build_", "create_strategy", "compile_", "generate_",
    "simulate_", "model_catalog", "research_", "quant_",
)
#: Tools that produce a series or distribution worth drawing. The figure check
#: only applies when one of these ran, so "explain the Sharpe ratio" in quant
#: mode is never forced to render a chart.
_SERIES_TOOLS = frozenset({
    "run_backtest", "run_event_driven_backtest", "run_portfolio_backtest",
    "run_python_strategy", "run_walk_forward", "run_monte_carlo",
    "run_regime_monte_carlo", "optimize_parameters", "run_sensitivity_analysis",
    "run_robustness_analysis", "plot_equity_curve", "plot_drawdown",
})

#: A rendered chart block, or a tool that explicitly draws one. Prose that
#: merely contains the word "chart" does not count.
_FIGURE_MARKER = re.compile(
    r'"(?:chartType|type)"\s*:\s*"(?:chart|auto)"|"quant"\s*:\s*\{',
    re.IGNORECASE,
)
#: The trade count the engine renders in a backtest summary ("Trades 12 | Win…").
_TRADE_COUNT_RE = re.compile(r"\bTrades\s+(\d+)")

_VALIDATION_TOOLS = frozenset({
    "run_backtest", "run_portfolio_backtest", "run_walk_forward",
    "run_robustness_analysis", "run_out_of_sample_test", "run_bootstrap_test",
    "run_multiple_testing_diagnostics", "grade_strategy_edge",
    "ml_run_experiment", "ml_compare_models", "ml_register_model",
    "run_factor_evaluation", "validate_alpha_experiment",
    "financial_model_build", "financial_model_audit", "capability_build",
    "run_python_strategy", "run_event_driven_backtest",
    # Quant Research Intelligence: extraction, reproduction, validation and the
    # durable dossier are the research-cycle evidence.
    "research_extract_method", "research_compare_methods",
    "quant_reproduce_method", "quant_validate_method",
    "quant_register_method", "quant_build_dossier",
})


def evaluate_quant_outcome(
    plan: Optional[dict[str, Any]],
    tool_names: Iterable[str],
    output: str,
    tool_outputs: Iterable[str] = (),
) -> Optional[dict[str, Any]]:
    """A derived, read-only completeness check for one quant run.

    It never blocks a run and never invents a fact: it only reports which
    deliverable is missing. `complete` means the protocol's minimum was observed
    in the tool calls and the final text, not that the analysis is correct.
    """
    if not plan or plan.get("tier") not in ("light", "standard", "deep"):
        return None
    tier = str(plan.get("tier"))
    kind = str(plan.get("kind") or "analysis")
    tools = {str(name) for name in tool_names if name}
    text = str(output or "")
    lowered = text.lower()
    artifacts = sorted(set(_ARTIFACT_RE.findall(text)))[:12]
    missing: list[str] = []

    used_compute = any(
        name.startswith(_COMPUTE_PREFIXES) or name in _VALIDATION_TOOLS
        for name in tools
    )
    if not used_compute:
        missing.append("a tool-backed computation")
    if not text.strip():
        missing.append("a final answer")

    # A run that produced a series should have DRAWN one. This is deliberately
    # narrower than "every quantitative turn needs a chart": a one-number answer
    # or a concept explanation is complete without a figure.
    plotted = bool(_FIGURE_MARKER.search(text)) or bool(
        tools & {"python_chart", "render_quant_figures"}
    )
    if tier in ("standard", "deep") and (tools & _SERIES_TOOLS) and not plotted:
        missing.append("a computed figure")

    if tier in ("standard", "deep"):
        if not artifacts and not any(
            term in lowered for term in ("artifact", "chart", "report", "experiment")
        ):
            missing.append("a named artifact")
        if tier == "deep":
            if not (tools & _VALIDATION_TOOLS):
                missing.append("a validation run (backtest/walk-forward/experiment)")
            if not any(term in lowered for term in _OOS_TERMS):
                missing.append("out-of-sample evidence")
            if not any(term in lowered for term in _COST_TERMS):
                missing.append("cost evidence")

    # A strategy turn is not complete because a backtest RAN; it is complete when
    # the strategy actually acted. The engine states the count itself, so this
    # reads its verdict rather than judging the prose. The LAST count wins: a
    # first attempt that placed nothing and a repair that placed 7 is complete.
    if kind == "strategy" and "run_backtest" in tools:
        haystack = "\n".join(str(item or "") for item in tool_outputs) or text
        counts = _TRADE_COUNT_RE.findall(haystack)
        if counts and int(counts[-1]) == 0:
            missing.append(
                "a strategy that can trade on the data (the last backtest placed none)"
            )

    return {
        "tier": tier,
        "kind": kind,
        "complete": not missing,
        "artifacts": artifacts,
        "figures": plotted,
        "toolCalls": sorted(tools)[:40],
        "missing": missing,
    }


def is_deep_quant_turn(query: str, history: Optional[list[Any]] = None) -> bool:
    """Whether this turn needs the deep research budget."""
    return classify_quant_intent(query, history).tier == "deep"


def _tool_names_from_messages(messages: Iterable[Any]) -> list[str]:
    names: list[str] = []
    for message in messages or ():
        for call in getattr(message, "tool_calls", None) or ():
            name = call.get("name") if isinstance(call, dict) else getattr(call, "name", None)
            if name:
                names.append(str(name))
        name = getattr(message, "name", None)
        if name and getattr(message, "type", "") == "tool":
            names.append(str(name))
    return names


def _tool_outputs_from_messages(messages: Iterable[Any]) -> list[str]:
    """The text of each tool result, so a check can read what a tool SAID.

    `evaluate_quant_outcome` grades completeness; without the tool text it can
    only see that a backtest ran, never what it reported.
    """
    outputs: list[str] = []
    for message in messages or ():
        if str(getattr(message, "type", "")) != "tool":
            continue
        content = getattr(message, "content", "")
        if isinstance(content, list):
            content = " ".join(str(part) for part in content)
        text = str(content or "")
        if text:
            outputs.append(text)
    return outputs


def finalize_quant_text(
    query: str,
    history: Optional[list[Any]],
    messages: Iterable[Any],
    text: str,
) -> str:
    """Append the chat contract's honest check when a quant answer omits it.

    This never rewrites the model's facts and never invents an artifact: it only
    states that no artifact id was named and, when the run's tools/text lack
    required evidence, names what is missing. A non-quant turn is unchanged.
    """
    body = str(text or "")
    intent = classify_quant_intent(query, history)
    if intent.tier not in ("light", "standard", "deep") or not body.strip():
        return body
    outcome = evaluate_quant_outcome(
        intent.to_dict(), _tool_names_from_messages(messages), body,
        _tool_outputs_from_messages(messages),
    )
    artifacts = outcome["artifacts"] if outcome else []
    # A light computed metric has no required artifact, but if the answer did
    # produce one (or names one), the same chat line applies.
    if intent.tier == "light" and not artifacts and "artifact" not in body.lower():
        return body
    additions: list[str] = []
    if "artifacts:" not in body.lower():
        if artifacts:
            additions.append(
                "Artifacts: " + ", ".join(artifacts) + " (Eclipse check)."
            )
        else:
            additions.append(
                "Artifacts: none — no artifact id was named in the answer (Eclipse check)."
            )
    from .turn_finalization import looks_like_honest_unavailability  # noqa: PLC0415
    if outcome is not None and not outcome["complete"]:
        remaining = [item for item in outcome["missing"] if item != "a named artifact"]
        if remaining and not looks_like_honest_unavailability(body):
            additions.append("Eclipse check: still missing " + ", ".join(remaining) + ".")
    if not additions:
        return body
    return body.rstrip() + "\n\n" + "\n".join(additions)

async def apply_quant_context(
    request: Any,
    allowed: Any,
    runtime_context: str,
    emitter: Any,
) -> str:
    """Append this turn's quant protocol and emit `quant.plan`. Never raises."""
    try:
        if is_automation_run(request):
            return runtime_context
        context = getattr(request.input, "context", None)
        mode = context.get("quantMode") if isinstance(context, dict) else None
        intent = classify_quant_intent(
            request.input.query, getattr(request.input, "history", None), mode=mode,
        )
        no_code = explicit_no_code(request.input.query)
        no_code_block = (
            "\n\n# No-code request\nThe user explicitly asked for NO CODE. Use only "
            "native tools; do not run a program, write files, or use a code-write kit."
        )
        if intent.tier == "none":
            return runtime_context + no_code_block if no_code else runtime_context
        has_attachments = bool(getattr(request.input, "documents", None))
        if not has_attachments:
            try:
                from .attached_files import list_context_files  # noqa: PLC0415

                has_attachments = bool(
                    list_context_files(getattr(request, "sessionId", None))
                )
            except Exception:  # noqa: BLE001 - best effort
                has_attachments = False
        block = quant_intent_block(
            intent, available=set(allowed) if allowed else None,
            query=request.input.query, has_attachments=has_attachments,
        )
        if no_code and "NO CODE" not in block:
            block = f"{block}{no_code_block}"
        await emitter.emit("quant.plan", intent.to_dict())
        return f"{runtime_context}\n\n{block}" if block else runtime_context
    except Exception:  # noqa: BLE001 - guidance must never break the run
        return runtime_context


__all__ = [
    "QuantIntent",
    "QuantKind",
    "QuantTier",
    "apply_intent_surfaces",
    "apply_no_code_surface",
    "apply_quant_context",
    "apply_quant_surface",
    "catalog_only_turn",
    "classify_quant_intent",
    "evaluate_quant_outcome",
    "explicit_no_code",
    "finalize_quant_text",
    "indicator_mismatch",
    "is_automation_run",
    "is_deep_quant_turn",
    "quant_intent_block",
    "requested_indicators",
    "requested_trade_side",
    "strategy_recovery_instruction",
]
