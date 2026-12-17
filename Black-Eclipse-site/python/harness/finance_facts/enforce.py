"""Final-answer enforcement for finance facts (Universal Financial Data Accuracy, §22/§23/§28).

A parallel of `code/verify.enforce_run_answer`: before the run is marked complete,
the answer is checked against the validated finance facts the run actually
retrieved. The rule is NOT "strip the number" — suppression hides a real, sourced
value. The rule is **honesty**: when the run's own data-quality analysis excluded a
metric (an ambiguous definition, no period, a superseded value), found a
cross-source conflict, or the answer states a figure that contradicts an
admissible retrieved value, the answer must say so; otherwise an unqualified
answer would present an ambiguous or wrong figure as clean.

The value check is deliberately conservative: it uses only admissible facts,
needs the metric named in the same sentence, ignores years and percentage
*changes* (a growth rate is not a level), and accepts any one matching quantity
so derived values beside the retrieved level do not trip it. The disclosure names
the metric, never the expected number — a caveat must not itself leak a value the
run did not present.

It is deterministic and makes no model call. A run that retrieved no finance facts
and asserted nothing yields no blob — never a fabricated caveat.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional

from .quality import is_market_label

# Phrases that already disclose an ambiguity/conflict, so we do not add a second.
_HONESTY_MARKERS = (
    "ambiguous", "not stated", "unclear", "sources disagree", "disagree",
    "definition", "withheld", "could not verify", "unverified", "not verified",
    "stale", "not comparable", "saved snapshot", "unavailable",
)

# Scale words a prose answer (or a provider string) may put after a quantity.
_SCALES = {
    "k": 1e3, "thousand": 1e3,
    "m": 1e6, "mn": 1e6, "million": 1e6,
    "b": 1e9, "bn": 1e9, "billion": 1e9,
    "t": 1e12, "tn": 1e12, "trillion": 1e12,
    "lakh": 1e5, "lakhs": 1e5, "crore": 1e7, "crores": 1e7,
}

# A quantity as it appears in prose: grouped digits, optional decimal and sign,
# optional scale word or percent sign. The look-behind keeps tickers and periods
# (`Q3`, `FY2025`) from being read as values.
_QUANTITY_RE = re.compile(
    r"(?<![\w.])(-?\d[\d,]*(?:\.\d+)?)\s*"
    r"(%|k|m|b|t|mn|bn|tn|thousand|million|billion|trillion|lakhs?|crores?)?"
    r"(?![\w])",
    re.IGNORECASE,
)

# Metrics where a percentage is a legitimate LEVEL, so `12%` may match 0.12/12.
_RATE_HINTS = (
    "rate", "yield", "margin", "growth", "return", "percent", "pct", "ratio", "share",
    # Percentage LEVELS, so a prose `20%` is compared as 20/0.2 rather than
    # being dismissed as a percentage change.
    "drawdown", "volatility", "cagr", "wacc",
)

# Metrics conventionally quoted as a positive magnitude while the computation
# stores a signed value (max drawdown is -0.3571, prose says "35.71% drawdown").
_MAGNITUDE_HINTS = ("drawdown",)

# Generic OHLC bar-field labels. Their names are ordinary words ("open",
# "high", "low", "close", "volume") that appear in almost any market prose
# ("next-open fills", "low-before-high sessions"). Using them as substring
# metric triggers produced a false "Data caveat: open: the stated value does
# not match the retrieved figure" on a correct answer (QA C6).
_GENERIC_BAR_LABELS = frozenset({"open", "high", "low", "close", "volume", "adj close"})

# Relative tolerance for "the answer states the retrieved figure". A source may
# round (383.3 vs 383.29); 2% is inside that and far outside a different figure.
_VALUE_TOLERANCE = 0.02


@dataclass(frozen=True)
class _Quantity:
    """One numeric surface form, normalised (scale applied, percent kept as both)."""

    value: float
    percent: bool = False


def _quantities(text: str) -> list[_Quantity]:
    """Every quantity in `text`, with scale words applied and years dropped.

    A percent form yields both the bare number and its fraction (`12%` → 12 and
    0.12) so an answer may match a fact stored either way. Dates and periods
    (`2025`, `Q3`) are not quantities and are skipped.
    """
    found: list[_Quantity] = []
    for match in _QUANTITY_RE.finditer(text):
        raw = match.group(1).replace(",", "").rstrip(".")
        try:
            number = float(raw)
        except ValueError:
            continue
        suffix = (match.group(2) or "").lower()
        if not suffix and number.is_integer() and 1900 <= number <= 2100:
            continue  # a year, not a value
        if suffix == "%":
            found.append(_Quantity(number, percent=True))
            found.append(_Quantity(number / 100.0, percent=True))
        elif suffix in _SCALES:
            found.append(_Quantity(number * _SCALES[suffix]))
        else:
            found.append(_Quantity(number))
    return found


def _fact_quantities(value: Any) -> list[_Quantity]:
    """The quantities a retrieved fact may legitimately be stated as."""
    if isinstance(value, bool) or value is None:
        return []
    if isinstance(value, (int, float)):
        return [_Quantity(float(value))]
    if isinstance(value, str):
        return _quantities(value)
    return []


def _close(stated: float, expected: float) -> bool:
    """Within the value tolerance, relative to the expected magnitude."""
    return abs(stated - expected) <= _VALUE_TOLERANCE * max(abs(expected), 1e-9)


def _computed_facts(analyses: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """Pseudo-facts from a run's recorded sandbox `analyses` outputs.

    The verifier treats a computed output exactly like a retrieved fact: the
    answer may not state a different value for the same label. Internal keys
    (`_prompt`, `_digest`) are skipped, and a non-numeric output is ignored.
    """
    if not isinstance(analyses, dict):
        return None
    facts: list[dict[str, Any]] = []
    for record in analyses.get("records") or []:
        if not isinstance(record, dict):
            continue
        outputs = record.get("outputs")
        if not isinstance(outputs, dict):
            continue
        for key, value in outputs.items():
            label = str(key or "").strip()
            if not label or label.startswith("_"):
                continue
            if _fact_quantities(value):
                facts.append({"metric": label, "value": value, "admissible": True})
    return {"facts": facts} if facts else None


_FENCED_BLOCK_RE = re.compile(r"```.*?```", re.DOTALL)


def _strip_fenced_blocks(text: str) -> str:
    """Drop fenced render/code blocks before reading prose claims.

    A structured render payload (```eclipse-response JSON with table row labels
    such as "Par-plus-premium (spread over par)") is not a prose claim about a
    metric; scanning it matched the word "spread" against an unrelated computed
    output key `spread: 0.0` and appended a false caveat (QA O9).
    """
    return _FENCED_BLOCK_RE.sub(" ", text or "")


def _value_mismatches(
    answer: str, analysis: dict[str, Any], *, source: str = "retrieved figure",
) -> list[str]:
    """Answers that state a figure contradicting the run's own retrieved fact.

    Only ADMISSIBLE facts are used (an excluded fact already owes a disclosure
    through the exclusion path), only metrics actually named in the sentence, and
    only quantities that read as a level — a percentage CHANGE ("revenue grew
    12%") is not compared against a level fact. One matching quantity is enough:
    the prose may legitimately carry derived values beside the retrieved level.
    """
    answer = _strip_fenced_blocks(answer)
    expected: dict[str, list[float]] = {}
    labels: dict[str, str] = {}
    for fact in analysis.get("facts") or []:
        if not isinstance(fact, dict) or fact.get("admissible") is False:
            continue
        metric = str(fact.get("metric") or "").strip()
        numbers = _fact_quantities(fact.get("value"))
        # A one-character output key (e.g. a sandbox record's `n` count) cannot
        # be tied to prose reliably — `_metric_named("n")` would match almost
        # any sentence and emit a false "does not match the computed result".
        if len(metric.replace("_", "").replace("-", "").strip()) < 2 or not numbers:
            continue
        if metric.replace("_", " ").replace("-", " ").strip().lower() in _GENERIC_BAR_LABELS:
            continue
        key = metric.lower()
        expected.setdefault(key, []).extend(q.value for q in numbers)
        labels.setdefault(key, metric)
    if not expected:
        return []

    mismatches: list[str] = []
    for sentence in re.split(r"(?<=[.!?])\s+", answer):
        lowered = sentence.lower()
        quantities = _quantities(sentence)
        if not quantities:
            continue
        for key, values in expected.items():
            label = labels[key]
            if not _metric_named(lowered, label):
                continue
            rate_like = any(hint in label.lower() for hint in _RATE_HINTS)
            pool = [q.value for q in quantities if rate_like or not q.percent]
            if not pool:
                continue  # only a percentage change; not a level assertion
            # A rate/margin may be written as a percentage (60) or a decimal
            # (0.60). Both are the same figure; flagging the decimal form would
            # be a false correction. A drawdown is conventionally reported as a
            # positive magnitude ("a 35.71% drawdown") while the computation may
            # store -0.3571, so compare magnitudes for those metrics.
            magnitude_only = any(hint in label.lower() for hint in _MAGNITUDE_HINTS)
            if any(
                _close(stated, expected_value)
                or (rate_like and _close(stated, expected_value / 100.0))
                or (magnitude_only and _close(abs(stated), abs(expected_value)))
                for stated in pool
                for expected_value in values
            ):
                continue
            mismatches.append(
                f"{label}: the stated value does not match the {source}"
            )

    seen: set[str] = set()
    return [m for m in mismatches if not (m in seen or seen.add(m))]


@dataclass
class FinanceEnforcement:
    """The outcome of checking an answer against the run's finance analysis."""

    required_disclosures: list[str] = field(default_factory=list)
    presented_excluded: list[str] = field(default_factory=list)
    missing_disclosures: list[str] = field(default_factory=list)
    value_mismatches: list[str] = field(default_factory=list)


def _answer_discloses(answer: str, marker_scope: str) -> bool:
    """Whether the answer already carries an honesty marker near this metric.

    A generic marker ("ambiguous", "sources disagree") anywhere is accepted only
    when it is in the same sentence as the metric — a disclosure about a different
    metric must not excuse this one.
    """
    for sentence in re.split(r"(?<=[.!?])\s+", answer):
        lowered = sentence.lower()
        if not any(marker in lowered for marker in _HONESTY_MARKERS):
            continue
        if _metric_named(lowered, marker_scope):
            return True
    return False


def _metric_named(answer_lowered: str, metric: str) -> bool:
    """Whether a metric label appears in the text (proximity not required)."""
    human = metric.replace("-", " ").replace("_", " ").strip().lower()
    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", human).lower()
    return any(probe and probe in answer_lowered for probe in {human, spaced})


def _metric_labels(analysis: dict[str, Any]) -> dict[str, str]:
    """A display name per metric key, so a caveat never reads `: :`.

    The recorded fact carries the raw label and the resolved definition; either
    may be empty, so fall back to the other rather than emitting a bare colon.
    """
    labels: dict[str, str] = {}
    for fact in analysis.get("facts") or []:
        if not isinstance(fact, dict):
            continue
        metric = str(fact.get("metric") or "").strip()
        definition = str(fact.get("definition") or "").strip()
        name = metric or definition
        if not name:
            continue
        for key in {metric.lower(), definition.lower()}:
            if key:
                labels.setdefault(key, name)
    return labels


def _complete_market_metrics(analysis: dict[str, Any]) -> set[str]:
    """Metrics whose recorded fact is a market observation and otherwise complete.

    A price/OHLCV bar needs no accounting definition, so an exclusion caused only
    by the definition gate must not produce a definition caveat. A market fact
    that still fails another gate (period, freshness, evidence…) is NOT skipped.
    """
    complete: set[str] = set()
    for fact in analysis.get("facts") or []:
        if not isinstance(fact, dict):
            continue
        metric = str(fact.get("metric") or "").strip()
        definition = fact.get("definition")
        if not is_market_label(metric, definition):
            continue
        if fact.get("exclusions"):
            continue
        for key in (metric, str(definition or "")):
            if key:
                complete.add(key.lower())
    return complete


def _mentions_metric(answer_lowered: str, metric: str) -> bool:
    """Whether the answer asserts a number for this metric.

    Matches the metric label (humanised) near a digit, so an answer that merely
    names the concept without a value is not treated as asserting it.
    """
    human = metric.replace("-", " ").strip().lower()
    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", human).lower()
    for probe in {human, spaced, human.replace("_", " ")}:
        if not probe:
            continue
        if re.search(rf"{re.escape(probe)}[^\n]{{0,40}}?\d", answer_lowered):
            return True
    return False


def enforce_finance_answer(
    answer: str,
    analysis: Optional[dict[str, Any]],
    analyses: Optional[dict[str, Any]] = None,
) -> FinanceEnforcement:
    """Check an answer against the run's retrieved AND computed financial results.

    `analysis` is the retrieval gate (excluded metrics, conflicts, facts);
    `analyses` is the run's recorded sandbox computations (`analysis_run`). Both
    are records the runtime wrote, never prose. A stated figure that contradicts
    either owes a disclosure. Pure and testable; the caller decides how to surface
    a missing disclosure (append a note, or flag the run).
    """
    result = FinanceEnforcement()
    computed = _computed_facts(analyses)
    if not analysis and not computed:
        return result
    analysis = analysis or {}

    excluded = [str(x) for x in (analysis.get("excluded") or [])]
    notes = [str(x) for x in (analysis.get("notes") or [])]
    conflicts = analysis.get("conflicts") or []

    lowered = answer.lower()

    # 1. An excluded metric that the answer asserts a value for is a missing
    #    disclosure: the answer presents an ambiguous/unverified figure as clean.
    for metric in excluded:
        if _mentions_metric(lowered, metric):
            result.presented_excluded.append(metric)

    # 2. A cross-source conflict must be disclosed when the answer states the metric.
    conflict_metrics = sorted({str(c.get("metric")) for c in conflicts if c.get("metric")})
    for metric in conflict_metrics:
        if _mentions_metric(lowered, metric) and "disagree" not in lowered and "conflict" not in lowered:
            result.required_disclosures.append(f"sources disagree on {metric}")

    # 3. An asserted, excluded metric with no conflict is still owed a disclosure,
    #    UNLESS the answer already discloses it in the same sentence. A market
    #    observation (a price/OHLCV bar) has no accounting definition to resolve,
    #    so a definition-only exclusion on an otherwise complete fact is a false
    #    positive — do not caveat it.
    complete_market = _complete_market_metrics(analysis)
    labels = _metric_labels(analysis)
    for metric in result.presented_excluded:
        if metric.lower() in complete_market:
            continue
        if not _answer_discloses(answer, metric):
            name = labels.get(metric.lower()) or metric
            if not name:
                continue
            result.required_disclosures.append(
                f"{name}: its accounting definition or provenance is unresolved"
            )

    # 4. A stated figure that contradicts the run's own admissible fact is not a
    #    clean value. The wording names the metric, not the expected number, so a
    #    caveat cannot itself leak a value the run did not present.
    result.value_mismatches = _value_mismatches(answer, analysis)
    if computed:
        result.value_mismatches.extend(
            _value_mismatches(answer, computed, source="computed result")
        )
    result.required_disclosures.extend(result.value_mismatches)

    # Deduplicate while preserving order.
    seen: set[str] = set()
    result.required_disclosures = [
        d for d in result.required_disclosures if not (d in seen or seen.add(d))
    ]
    result.missing_disclosures = list(result.required_disclosures)
    return result


def attach_value_mismatches(
    research: Optional[dict[str, Any]], mismatches: list[str],
) -> Optional[dict[str, Any]]:
    """Copy the value-fidelity verdict onto the run's research blob.

    Task verification reads RECORDS, not the answer prose, so a contradicted
    value must be visible on `financeAnalysis` or a caveated answer could still
    complete a `finance` task. Pure; returns the blob unchanged for no verdict.
    """
    cleaned = [str(m) for m in mismatches or [] if str(m).strip()]
    if not cleaned:
        return research
    blob = dict(research or {})
    analysis = dict(blob.get("financeAnalysis") or {})
    analysis["valueMismatches"] = cleaned
    blob["financeAnalysis"] = analysis
    return blob


def disclosure_note(required: list[str]) -> str:
    """A plain sentence an answer can append when it owes a disclosure."""
    if not required:
        return ""
    return "Data caveat: " + "; ".join(required) + "."


__all__ = [
    "FinanceEnforcement",
    "attach_value_mismatches",
    "disclosure_note",
    "enforce_finance_answer",
]
