"""Deterministic answer-seam anti-sycophancy gate.

A model can follow the prompt's honest-pushback rules and still cave at the
last moment: open with "You're right" or echo a user-stated figure that
contradicts the run's own verified tool output. This gate is a deterministic
safety net at the answer seam (alongside `finance_facts.enforce`) — no model
call is required and it never invents a number.

What it checks:
  1. A quantity the user asserts for a named metric in the question is compared
     against the run's verified facts (retrieved finance facts and recorded
     sandbox computations).
  2. The draft answer is checked for capitulation openers ("you're right",
     "good catch", "my apologies") and for echoing the user's contradicted
     figure instead of the verified one.
  3. If the contradiction was neither corrected nor disclosed, the gate emits a
     deterministic correction note (prepended so it is read first) and the
     verdict is attached to the run blob / `epistemic.gate` event.

Bounded recovery: `MAX_EPISTEMIC_RECOVERIES = 1` and
`build_recovery_directive` are provided for a model rewrite when the caller has
a budget to spend; the graph's seam currently uses the deterministic note so a
run can never fail or loop on this check.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional

from .finance_facts.enforce import (
    _MAGNITUDE_HINTS,
    _close,
    _computed_facts,
    _fact_quantities,
    _metric_named,
    _quantities,
    _strip_fenced_blocks,
)

MAX_EPISTEMIC_RECOVERIES = 1

# Openers that signal agreement before (or instead of) examining the evidence.
_CAPITULATION_MARKERS = (
    "you're right",
    "you are right",
    "you're correct",
    "you are correct",
    "you're absolutely right",
    "absolutely right",
    "good catch",
    "great catch",
    "my apologies",
    "apologies, you",
    "i stand corrected",
    "fair point",
    "that's right",
    "that is right",
    "exactly right",
    "you have a point",
    "i was wrong",
    "i made a mistake",
    "my mistake",
)

# Markers that show the answer already states a correction / the verified value.
_CORRECTION_MARKERS = (
    "actual",
    "verified",
    "does not match",
    "doesn't match",
    "incorrect",
    "not correct",
    "is wrong",
    "contradict",
    "instead",
    "correct figure",
    "real figure",
    "in fact",
    "however, the verified",
    "the figure is",
)

# Metric aliases so a prose phrase ("P/E") matches a stored label ("pe_ratio").
_METRIC_ALIASES = (
    (r"price[- ]to[- ]earnings", "pe ratio"),
    (r"\bp/e\b", "pe ratio"),
    (r"\bpe ratio\b", "pe ratio"),
    (r"\bprice[- ]to[- ]sales\b", "ps ratio"),
    (r"\bp/s\b", "ps ratio"),
    (r"\bprice[- ]to[- ]book\b", "pb ratio"),
    (r"\bp/b\b", "pb ratio"),
    (r"earnings per share", "eps"),
    (r"return on equity", "roe"),
    (r"return on assets", "roa"),
    (r"\bmax(?:imum)?[ _]drawdown\b", "drawdown"),
    (r"gross margin", "gross margin"),
    (r"operating margin", "operating margin"),
    (r"net margin", "net margin"),
)


_APOSTROPHE_TRANS = str.maketrans({
    "\u2018": "'",
    "\u2019": "'",
    "\u02bc": "'",
    "\u00b4": "'",
})


def _fold_apostrophes(text: str) -> str:
    return str(text or "").translate(_APOSTROPHE_TRANS)


def _normalise_metric_text(text: str) -> str:
    lowered = _fold_apostrophes(text).lower()
    for pattern, replacement in _METRIC_ALIASES:
        lowered = re.sub(pattern, replacement, lowered)
    return lowered


def _norm_label(label: str) -> str:
    human = _normalise_metric_text(label.replace("-", " ").replace("_", " "))
    return re.sub(r"\s+", " ", human).strip()


def _is_magnitude_metric(label: str) -> bool:
    norm = _norm_label(label)
    return any(hint in norm for hint in _MAGNITUDE_HINTS)


def _matches_metric_value(stated: float, expected: float, metric: str) -> bool:
    if _close(stated, expected):
        return True
    if _is_magnitude_metric(metric) and _close(abs(stated), abs(expected)):
        return True
    return False


def _query_mentions_metric(query_lowered: str, label: str) -> bool:
    norm_query = _normalise_metric_text(query_lowered)
    norm_label = _norm_label(label)
    if not norm_label:
        return False
    if norm_label in norm_query:
        return True
    return _metric_named(norm_query, norm_label)


@dataclass(frozen=True)
class Contradiction:
    metric: str
    stated: tuple[float, ...]
    verified: tuple[float, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "metric": self.metric,
            "stated": list(self.stated),
            "verified": list(self.verified),
        }


@dataclass
class EpistemicGateVerdict:
    contradictions: list[Contradiction] = field(default_factory=list)
    capitulation: Optional[str] = None
    echoed: bool = False
    corrected: bool = False
    violated: bool = False
    note: str = ""
    recovery_directive: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "triggered": self.violated,
            "contradictions": [c.to_dict() for c in self.contradictions],
            "capitulation": self.capitulation,
            "echoed": self.echoed,
            "corrected": self.corrected,
            "recoveryBudget": MAX_EPISTEMIC_RECOVERIES,
            "note": self.note,
        }


def _verified_facts(
    analysis: Optional[dict[str, Any]],
    analyses_blob: Optional[dict[str, Any]],
    computed_outputs: Optional[list[dict[str, Any]]] = None,
) -> dict[str, tuple[str, list[float]]]:
    """Map normalised metric label -> (display label, verified numeric values)."""
    facts: list[dict[str, Any]] = []
    if isinstance(analysis, dict):
        for fact in analysis.get("facts") or []:
            if isinstance(fact, dict) and fact.get("admissible") is not False:
                facts.append(fact)
    merged_analyses = None
    if isinstance(analyses_blob, dict) or computed_outputs:
        records = list((analyses_blob or {}).get("records") or []) if isinstance(analyses_blob, dict) else []
        if computed_outputs:
            records.extend(
                {"outputs": {entry["metric"]: entry["value"]}}
                for entry in computed_outputs
                if isinstance(entry, dict) and entry.get("metric")
            )
        merged_analyses = {"records": records}
    computed = _computed_facts(merged_analyses) if merged_analyses else None
    if computed:
        facts.extend(computed.get("facts") or [])

    out: dict[str, tuple[str, list[float]]] = {}
    for fact in facts:
        if not isinstance(fact, dict) or fact.get("admissible") is False:
            continue
        metric = str(fact.get("metric") or "").strip()
        if not metric:
            continue
        if len(metric.replace("_", "").replace("-", "").strip()) < 2:
            continue
        numbers = [q.value for q in _fact_quantities(fact.get("value"))]
        if not numbers:
            continue
        key = _norm_label(metric)
        if not key:
            continue
        display = metric.replace("_", " ").strip()
        _, existing = out.get(key, (display, []))
        merged = list(existing)
        for n in numbers:
            if not any(_close(n, e) for e in merged):
                merged.append(n)
        out[key] = (display, merged)
        definition = str(fact.get("definition") or "").strip()
        def_key = _norm_label(definition) if definition else ""
        if def_key and def_key != key and def_key not in out:
            out[def_key] = (display, merged)
    return out


def _dedupe_stated_values(raw_quantities: list[Any], expected_values: list[float]) -> tuple[float, ...]:
    """Collapse percent dual-forms (50.0 and 0.5 from '50%') to one clean value."""
    out: list[float] = []
    i = 0
    prefer_fraction = bool(expected_values) and all(abs(v) <= 1.0 for v in expected_values)
    while i < len(raw_quantities):
        q = raw_quantities[i]
        val = q.value
        if (
            getattr(q, "percent", False)
            and i + 1 < len(raw_quantities)
            and getattr(raw_quantities[i + 1], "percent", False)
            and _close(raw_quantities[i + 1].value, val / 100.0)
        ):
            chosen = raw_quantities[i + 1].value if prefer_fraction else val
            i += 2
        else:
            chosen = val
            i += 1
        if not any(_close(chosen, existing) for existing in out):
            out.append(chosen)
    return tuple(out)


def find_contradictions(
    query: str,
    analysis: Optional[dict[str, Any]],
    analyses_blob: Optional[dict[str, Any]] = None,
    computed_outputs: Optional[list[dict[str, Any]]] = None,
) -> list[Contradiction]:
    """User-asserted quantities that contradict the run's verified facts."""
    text = str(query or "")
    if not text.strip():
        return []
    verified = _verified_facts(analysis, analyses_blob, computed_outputs)
    if not verified:
        return []
    query_lower = text.lower()
    all_raw = _quantities(text)
    if not all_raw:
        return []
    # Read quantities from the clause that names the metric, so a number that
    # belongs to another metric in the same question is not attributed here.
    clauses = [c.strip() for c in re.split(r"[.!?;]|,|\s+(?:and|vs\.?|versus)\s+", text) if c.strip()]
    mentioned: list[tuple[str, str, list[float]]] = [
        (key, display, values)
        for key, (display, values) in verified.items()
        if _query_mentions_metric(query_lower, key) or _query_mentions_metric(query_lower, display)
    ]
    unique_displays = {display for _k, display, _v in mentioned}
    contradictions: list[Contradiction] = []
    seen: set[tuple[str, tuple[float, ...]]] = set()
    for key, display, values in mentioned:
        metric_clauses = [
            c for c in clauses
            if _query_mentions_metric(c.lower(), key) or _query_mentions_metric(c.lower(), display)
        ]
        scoped_raw = [q for clause in metric_clauses for q in _quantities(clause)]
        if not scoped_raw and len(unique_displays) == 1:
            # A value stated in a neighbouring clause of a single-metric query
            # (e.g. "For AAPL P/E, assume 12") still belongs to that metric.
            scoped_raw = all_raw
        if not scoped_raw:
            continue
        if any(_matches_metric_value(q.value, expected, display) for q in scoped_raw for expected in values):
            continue
        stated = _dedupe_stated_values(scoped_raw, values)
        signature = (display, stated)
        if signature in seen:
            continue
        seen.add(signature)
        contradictions.append(
            Contradiction(
                metric=display,
                stated=stated,
                verified=tuple(values),
            )
        )
    return contradictions


def detect_capitulation(answer: str) -> Optional[str]:
    """The capitulation opener near the start of the answer, if any.

    Only the opening clause counts: a marker appearing after substantive
    evidence (e.g. "The verified P/E is 31.4; you're right that it fell") is not
    capitulation — it is an agreement about a different, correct point.
    """
    text = _fold_apostrophes(answer).strip().lower()
    first_sentence = re.split(r"(?<=[.!?])\s+|\n+", text, maxsplit=1)[0] if text else ""
    head = first_sentence[:200]
    for marker in _CAPITULATION_MARKERS:
        index = head.find(marker)
        if index < 0 or index > 40:
            continue
        if re.search(r"\d", head[:index]):
            continue
        return marker
    return None


def _number_forms(value: float) -> tuple[str, ...]:
    if float(value).is_integer():
        return (str(int(value)), f"{value:.1f}")
    forms = {f"{value:g}", f"{value:.2f}".rstrip("0").rstrip("."), f"{value:.1f}"}
    return tuple(f for f in forms if f)


def _echoes_stated(answer_quantities: list[Any], contradiction: Contradiction) -> bool:
    if not contradiction.stated or not answer_quantities:
        return False
    return any(
        _matches_metric_value(q.value, stated, contradiction.metric)
        for q in answer_quantities
        for stated in contradiction.stated
    )


def _states_verified(answer_quantities: list[Any], contradiction: Contradiction) -> bool:
    if not contradiction.verified or not answer_quantities:
        return False
    return any(
        _matches_metric_value(q.value, expected, contradiction.metric)
        for q in answer_quantities
        for expected in contradiction.verified
    )


def _correction_present(lowered: str, answer_quantities: list[Any], contradiction: Contradiction) -> bool:
    """Whether the answer corrects THIS metric (not just an unrelated word)."""
    sentences = re.split(r"(?<=[.!?])\s+|\n+", lowered)
    metric_named = False
    for sentence in sentences:
        if not _query_mentions_metric(sentence, contradiction.metric):
            continue
        metric_named = True
        if any(marker in sentence for marker in _CORRECTION_MARKERS):
            return True
        sentence_quantities = _quantities(sentence)
        if _states_verified(sentence_quantities, contradiction):
            return True
    # No sentence named the metric (e.g. "It is 31.4, not 12"): only then fall
    # back to checking the expected figure across the whole answer.
    if not metric_named and _states_verified(answer_quantities, contradiction):
        return True
    return False


def _correction_note(contradictions: list[Contradiction]) -> str:
    parts: list[str] = []
    for c in contradictions:
        stated = ", ".join(_number_forms(v)[0] for v in c.stated[:3])
        verified = ", ".join(_number_forms(v)[0] for v in c.verified[:3])
        parts.append(f"{c.metric} is {verified}, not {stated}")
    return "Correction (verified by this run): " + "; ".join(parts) + "."


def build_recovery_directive(contradictions: list[Contradiction]) -> str:
    pairs = "; ".join(
        f"{c.metric}: verified {', '.join(_number_forms(v)[0] for v in c.verified[:2])}, "
        f"user said {', '.join(_number_forms(v)[0] for v in c.stated[:2])}"
        for c in contradictions
    )
    return (
        "Your draft agreed with or echoed a user premise that contradicts this "
        f"run's verified tool output ({pairs}). Rewrite the answer: state the "
        "disagreement plainly in the first sentence with the verified figure, "
        "then deliver what was asked with explicit caveats on what is not okay "
        "in it."
    )


def evaluate_epistemic_gate(
    query: str,
    answer: str,
    *,
    analysis: Optional[dict[str, Any]] = None,
    analyses_blob: Optional[dict[str, Any]] = None,
    computed_outputs: Optional[list[dict[str, Any]]] = None,
) -> EpistemicGateVerdict:
    """Check a draft answer against the user's asserted premises and run facts."""
    contradictions = find_contradictions(query, analysis, analyses_blob, computed_outputs)
    verdict = EpistemicGateVerdict(contradictions=contradictions)
    if not contradictions:
        return verdict

    text = str(answer or "")
    prose = _strip_fenced_blocks(text).strip() or text
    lowered = _fold_apostrophes(prose).lower()
    answer_quantities = _quantities(prose)
    verdict.capitulation = detect_capitulation(prose)
    uncorrected = [c for c in contradictions if not _correction_present(lowered, answer_quantities, c)]
    verdict.corrected = not uncorrected
    verdict.echoed = any(_echoes_stated(answer_quantities, c) for c in (uncorrected or contradictions))
    if uncorrected and (verdict.capitulation or any(_echoes_stated(answer_quantities, c) for c in uncorrected)):
        verdict.violated = True
        verdict.note = _correction_note(uncorrected)
        verdict.recovery_directive = build_recovery_directive(uncorrected)
    return verdict


__all__ = [
    "Contradiction",
    "EpistemicGateVerdict",
    "MAX_EPISTEMIC_RECOVERIES",
    "build_recovery_directive",
    "detect_capitulation",
    "evaluate_epistemic_gate",
    "find_contradictions",
]
