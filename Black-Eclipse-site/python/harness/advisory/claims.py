"""Deterministic extraction of actionable recommendations from an answer.

No model call. A sentence yields a claim only when it carries an actionable
directive (`buy`, `sell`, `rebalance`, …) AND a tradable token — a symbol or a
numeric target (weight / amount / share count). Ordinary conversation, and an
opinion with neither, is never flagged, so the gate stays silent unless there is
a concrete recommendation to verify.

Matching is deliberately conservative: a false "unverified" would be noise, so a
sentence must be unambiguous to become a claim.
"""

from __future__ import annotations

import re

from .model import AdvisoryClaim

# ── Directives ────────────────────────────────────────────────────────────────
# Ordered longest-first so "go long" wins over "long" and "add to" over "add".
_DIRECTIVES: tuple[tuple[str, str], ...] = (
    ("go long", "buy"),
    ("go short", "short"),
    ("take profits", "sell"),
    ("take profit", "sell"),
    ("add to", "add"),
    ("rebalance", "rebalance"),
    ("allocate", "allocate"),
    ("hedge", "hedge"),
    ("harvest", "harvest"),
    ("reduce", "reduce"),
    ("increase", "increase"),
    ("trim", "trim"),
    ("exit", "exit"),
    ("buy", "buy"),
    ("sell", "sell"),
    ("short", "short"),
    ("add", "add"),
)
_DIRECTIVE_MAP = {word: action for word, action in _DIRECTIVES}
_DIRECTIVE_RE = re.compile(
    r"\b(" + "|".join(re.escape(word) for word, _ in _DIRECTIVES) + r")\b",
    re.IGNORECASE,
)

# ── Tradable tokens ───────────────────────────────────────────────────────────
# Uppercase 2–5 letter tokens with an optional exchange suffix (BRK.B, 7203.T).
_SYMBOL_RE = re.compile(r"\$?\b([A-Z]{2,5}(?:[.\-][A-Z0-9]{1,3})?)\b")

# Common uppercase words that are NOT tickers (avoid flagging prose).
_SYMBOL_STOP = frozenset({
    "I", "II", "III", "IV", "AI", "PE", "PB", "PS", "EV", "ROE", "ROA", "ROI",
    "NAV", "HHI", "EPS", "USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF", "CNY",
    "ETF", "ETFS", "IPO", "CEO", "CFO", "COO", "CTO", "GDP", "CPI", "PPI", "FED",
    "ECB", "YTD", "QOQ", "YOY", "MOQ", "USD", "P", "IRR", "NPV", "WACC", "DCF",
    "GAAP", "IFRS", "SEC", "FDA", "OK", "USA", "EU", "UK", "US", "AS", "OR", "SO",
    "IT", "IF", "IN", "ON", "TO", "OF", "AT", "IS", "BE", "BY", "WE", "NO", "DO",
    "BUY", "SELL", "ADD", "TRIM", "EXIT", "LONG", "SHORT", "HOLD", "N/A", "TBD",
    # Format/tech tokens that appear in an answer about code or UI.
    "JSON", "HTML", "CSS", "SVG", "API", "URL", "URI", "UI", "UX", "ID", "SQL",
    "HTTP", "HTTPS", "SDK", "CLI", "PDF", "CSV", "PNG", "BARS", "VOL", "THR",
    "HOVER", "PIN", "BASE", "JS", "TS", "OK", "TODO",
    # Trade-confirmation vocabulary: a bracket table is a report, not advice.
    "ATR", "RSI", "MACD", "EMA", "SMA", "SL", "TP", "OHLC", "OHLCV",
    "CFD", "PIP", "PIPS", "LOT", "LOTS", "MT4", "MT5", "BE", "RR",
    # Financial-metric / modelling vocabulary: these are quantities, not
    # instruments. Without this, "exit FCFF to 3%" and "add ADV" became
    # recommendations (audit T04/T18 false positives).
    "FCFF", "FCF", "FCFE", "EBITDA", "EBIT", "EBT", "NOPAT", "COGS", "OPEX",
    "CAPEX", "CAGR", "ROIC", "ROCE", "MOIC", "XIRR", "MIRR", "EVA", "PEG",
    "YTM", "OAS", "DV01", "BP", "BPS", "AUM", "ADV", "TV", "PV", "FV", "PMT",
    "APR", "APY", "LLM", "ML", "RAG", "ETL", "ROA", "ROI",
    "AUC", "ROC", "RMSE", "MAE", "MSE", "SHAP", "F1", "PR", "PNL", "KS",
    # Accounting-method / FX vocabulary, not tickers: "buy FX FIFO LIFO" was
    # flagged as a recommendation from a cost-basis explanation (QA B6).
    "FIFO", "LIFO", "AVCO", "FX",
    # Econometric test vocabulary, not tickers: "exit ADF" was flagged from a
    # cointegration answer (QA C9).
    "ADF", "KPSS", "EG", "PP", "VECM", "GARCH",
})

# A directive used as a noun ("entry/exit", "the second buy", "a sell-off")
# is a report about mechanics, not an imperative recommendation.
_NON_IMPERATIVE_PRECEDERS = frozenset({
    "the", "a", "an", "this", "that", "these", "those", "second", "third",
    "first", "next", "each", "any", "no", "one", "its", "their", "your",
})

# A number-only directive ("trim 5%") is advice only in a position context.
# Without one it is a modelling parameter ("exit FCFF to 3%"), not a trade.
_POSITION_CONTEXT_RE = re.compile(
    r"\b(portfolio|position|holding|allocation|weight|exposure|book|account|"
    r"shares?|units?|stake|long|short)\b",
    re.IGNORECASE,
)

_PERCENT_RE = re.compile(r"(\d+(?:\.\d+)?)\s?%")
_DOLLAR_RE = re.compile(r"\$\s?(\d[\d,]*(?:\.\d+)?)\s?([kKmMbB])?")
_SHARES_RE = re.compile(r"\b(\d[\d,]*)\s+shares?\b", re.IGNORECASE)
_RATIO_RE = re.compile(r"\b(\d{1,3})\s*/\s*(\d{1,3})\b")

_SUFFIX = {"k": 1_000.0, "m": 1_000_000.0, "b": 1_000_000_000.0}

# Code is not prose. A model-authored app or snippet is full of directive words
# (`add`, `trim`, `exit`, `reduce`), CSS percentages (50%, 100%) and SHOUTING
# identifiers (BARS, VOL, THR, HOVER, PIN, BASE, JSON). Scanning it produced
# imaginary "recommendations" for those tokens. The gate reads only prose:
# fenced blocks and inline code are removed before sentences are extracted.
_FENCE_RE = re.compile(r"```[\s\S]*?```|~~~[\s\S]*?~~~")
_INLINE_CODE_RE = re.compile(r"`[^`\n]*`")


def _prose_only(text: str) -> str:
    return _INLINE_CODE_RE.sub(" ", _FENCE_RE.sub(" ", text or ""))


def _parse_numbers(sentence: str) -> tuple[list[float], list[str]]:
    """Every numeric target in a sentence, as floats + the labels that named them."""
    values: list[float] = []
    labels: list[str] = []

    for match in _PERCENT_RE.finditer(sentence):
        values.append(float(match.group(1)))
        labels.append(match.group(0).strip())

    for match in _DOLLAR_RE.finditer(sentence):
        amount = float(match.group(1).replace(",", ""))
        suffix = (match.group(2) or "").lower()
        if suffix:
            amount *= _SUFFIX[suffix]
        values.append(amount)
        labels.append(match.group(0).strip())

    for match in _SHARES_RE.finditer(sentence):
        values.append(float(match.group(1).replace(",", "")))
        labels.append(match.group(0).strip())

    for match in _RATIO_RE.finditer(sentence):
        values.append(float(match.group(1)))
        values.append(float(match.group(2)))
        labels.append(match.group(0).strip())

    return values, labels


def _symbols(sentence: str) -> list[str]:
    found: list[str] = []
    for match in _SYMBOL_RE.finditer(sentence):
        symbol = match.group(1)
        if symbol.upper() in _SYMBOL_STOP:
            continue
        if symbol not in found:
            found.append(symbol)
    return found


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", text or "") if s.strip()]


def _is_table_row(sentence: str) -> bool:
    """A markdown table row is a field/value report, never a recommendation.

    "| Take profit | 4055.00 |" used to become a "sell" claim (the directive
    `take profit` plus the token `ATR` from a neighbouring cell), which disclosed
    a filled order as unverified advice.
    """
    return sentence.count("|") >= 2


def _dedupe_target(labels: list[str]) -> str | None:
    if not labels:
        return None
    # Keep the first label — the most descriptive of the recommendation's shape.
    return labels[0]


def extract_claims(answer: str) -> list[AdvisoryClaim]:
    """Every actionable recommendation in `answer`, in the order it appears.

    A claim needs a directive AND (a symbol OR a numeric target). Duplicates on
    (action, symbols, target) collapse to one.
    """
    claims: list[AdvisoryClaim] = []
    seen: set[tuple[str, tuple[str, ...], str | None]] = set()

    for sentence in _sentences(_prose_only(answer)):
        if _is_table_row(sentence):
            continue
        directive = None
        for candidate in _DIRECTIVE_RE.finditer(sentence):
            start, end = candidate.span()
            # "entry/exit", "take-profit", "buy/sell" are compound labels.
            if (start > 0 and sentence[start - 1] in "/-") or (
                end < len(sentence) and sentence[end] == "/"
            ):
                continue
            before = re.findall(r"[A-Za-z']+", sentence[:start])
            if before and before[-1].lower() in _NON_IMPERATIVE_PRECEDERS and (
                candidate.group(1).lower() in ("buy", "sell", "add", "exit", "short", "run")
            ):
                continue
            directive = candidate
            break
        if directive is None:
            continue
        action = _DIRECTIVE_MAP[directive.group(1).lower()]

        symbols = tuple(_symbols(sentence))
        values, labels = _parse_numbers(sentence)
        if not symbols and not values:
            continue
        # A number alone is not a trade: require a position/portfolio context
        # so a modelling parameter ("exit FCFF to 3%") is never advice.
        if not symbols and not _POSITION_CONTEXT_RE.search(sentence):
            continue

        target = _dedupe_target(labels)
        key = (action, symbols, target)
        if key in seen:
            continue
        seen.add(key)
        claims.append(
            AdvisoryClaim(
                action=action,
                symbols=symbols,
                target=target,
                values=tuple(values),
                sentence=sentence,
            )
        )
    return claims


__all__ = ["extract_claims"]
