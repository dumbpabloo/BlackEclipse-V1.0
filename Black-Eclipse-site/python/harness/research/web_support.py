"""Pure helpers shared by the web research engine.

Moved out of `web_engine.py` to keep that orchestrator under the module size
ceiling. Every function here is deterministic and side-effect free: budget
shaping, deterministic calculations/claim synthesis, coverage/answer assembly
and snapshot deltas. Nothing here performs I/O or talks to a provider/model.
"""

from __future__ import annotations

import re
from typing import Any, Optional

from .web_contracts import (
    Claim,
    Evidence,
    ResearchDepth,
    ResearchRequest,
    ResearchStatus,
    SourceConflict,
    WebResearchMandate,
)
from .web_coverage import answered_questions as _answered_questions

# Bound the raw text returned to the model and to the HTTP surface. The
# EvidenceStore keeps the FULL text; only the tool/router payload is trimmed.
_PUBLIC_RAW_CHARS = 8_000


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def _research_id(question: str) -> str:
    import hashlib
    import time as _t

    slug = re.sub(r"[^a-z0-9]+", "_", (question or "research").lower())[:40].strip("_")
    return f"wr_{slug}_{hashlib.sha256((question + str(_t.time())).encode()).hexdigest()[:8]}"


def _budget_dict(request: ResearchRequest) -> dict[str, Any]:
    return {
        "maxQueries": request.maxQueries,
        "maxFetches": request.maxSources * 2,
        "maxSources": request.maxSources,
        "maxSeconds": request.maxTimeSeconds,
        "maxCost": request.maxCost,
    }


def _stopping_criteria(request: ResearchRequest) -> list[str]:
    criteria = [
        f"minimum {request.minSources} independent sources",
        "all required sub-questions answered",
        "material claims supported by cited evidence",
        "major conflicts resolved or documented",
    ]
    if request.primarySourcesRequired:
        criteria.append("primary sources checked where required")
    if request.pointInTime:
        criteria.append("no evidence known after the point-in-time cutoff")
    criteria.append("budget respected")
    return criteria


def _research_type(mandate: WebResearchMandate) -> str:
    intent = mandate.intent.value
    if intent in ("financial_research", "market_research"):
        return "financial"
    if intent in ("news", "current_event"):
        return "news"
    if intent == "academic_research":
        return "academic"
    if intent == "learning":
        return "learning"
    return "default"


_BOILERPLATE_HINTS = (
    "accept all cookies", "cookie policy", "cookie settings", "privacy policy",
    "terms of service", "terms of use", "skip to main content", "skip to content",
    "all rights reserved", "sign in to", "log in to", "subscribe to our newsletter",
    "enable javascript", "javascript is disabled", "advertisement",
)

_CLAIM_STOP_TOKENS = frozenset({
    "the", "and", "for", "with", "that", "this", "from", "what", "when", "where",
    "how", "who", "why", "does", "did", "are", "was", "were", "will", "latest",
    "current", "about", "into", "over", "news", "research", "analyze", "analysis",
    "have", "has", "been", "their", "they", "them", "than", "then", "also",
})

_NUMERIC_SIGNAL_RE = re.compile(r"(?:\$\d|\d+(?:\.\d+)?%|\b\d[\d,]*(?:\.\d+)?\s*(?:billion|million|thousand|bn|m)\b)", re.IGNORECASE)


def _first_material_sentence(text: str, *, min_chars: int = 40, max_chars: int = 240) -> str:
    if not text:
        return ""
    # Skip markdown headings and short boilerplate.
    for chunk in re.split(r"(?<=[.!?])\s+", text.replace("\n", " ")):
        cleaned = chunk.strip()
        if len(cleaned) >= min_chars:
            return cleaned[:max_chars]
    return ""


def _best_material_sentence(
    text: str,
    *,
    query: str = "",
    sub_questions: Optional[list[str]] = None,
    metric_span: Optional[str] = None,
    min_chars: int = 40,
    max_chars: int = 280,
) -> str:
    """Select the most relevant non-boilerplate sentence from `text`.

    Deterministic and model-free: filters out markdown headings and common web
    boilerplate, then ranks candidate sentences by query/sub-question token
    overlap, structured metric span presence, and quantitative signal. Falls
    back to `_first_material_sentence` when no candidate beats the baseline.
    """
    if not text:
        return ""
    # Strip markdown heading lines before sentence splitting so titles don't glue
    # onto the first paragraph.
    body_lines = [
        line.strip()
        for line in text.splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    cleaned_body = " ".join(body_lines)
    raw_sentences = [
        s.strip()
        for s in re.split(r"(?<=[.!?])\s+", cleaned_body)
        if len(s.strip()) >= min_chars
    ]
    if not raw_sentences:
        return _first_material_sentence(text, min_chars=min_chars, max_chars=max_chars)

    q_blob = " ".join([query or "", *(sub_questions or [])]).lower()
    q_tokens = {
        t for t in re.findall(r"[a-z0-9]{3,}", q_blob)
        if t not in _CLAIM_STOP_TOKENS
    }
    span_low = (metric_span or "").strip().lower()

    best_sentence = ""
    best_score = -1.0
    had_boilerplate = False
    for idx, sent in enumerate(raw_sentences[:80]):
        low = sent.lower()
        if any(hint in low for hint in _BOILERPLATE_HINTS):
            had_boilerplate = True
            continue
        # Skip pure link/nav breadcrumbs (too many separators/slashes).
        if sent.count("|") >= 3 or sent.count(" / ") >= 3:
            had_boilerplate = True
            continue
        s_tokens = set(re.findall(r"[a-z0-9]{3,}", low))
        overlap = (len(q_tokens & s_tokens) / max(1, len(q_tokens))) if q_tokens else 0.0
        score = overlap * 3.0
        if span_low and span_low in low:
            score += 2.0
        if _NUMERIC_SIGNAL_RE.search(sent):
            score += 0.45
        # Slight preference for earlier sentences when relevance ties.
        score -= idx * 0.005
        if score > best_score:
            best_score = score
            best_sentence = sent

    if best_sentence:
        return best_sentence[:max_chars]
    if had_boilerplate:
        return ""
    return _first_material_sentence(text, min_chars=min_chars, max_chars=max_chars)


def _has_injection(text: str) -> bool:
    """True when text carries instruction-like content that must not become a claim."""
    try:
        from .web_security import get_boundary

        return get_boundary().assess(text).suspicious
    except Exception:  # noqa: BLE001
        return False


def _calculations_for(evidence: list[Evidence]) -> list[Any]:
    """Deterministic derived metrics from structured evidence, reusing Phase-4 calcs.

    Only ever computes from values the engine extracted with provenance. A
    calculation that cannot be performed honestly is dropped (never fabricated).
    """
    # Group structured observations by metric; a metric needs two distinct periods.
    by_metric: dict[str, list[Evidence]] = {}
    for ev in evidence:
        if ev.structuredValue is None or not isinstance(ev.provenance, dict):
            continue
        metric = str(ev.provenance.get("metric") or "").strip()
        if metric:
            by_metric.setdefault(metric, []).append(ev)

    calculations: list[Any] = []
    for metric, items in by_metric.items():
        ordered = sorted(
            (e for e in items if e.period),
            key=lambda e: _year_of(e.period),
        )
        distinct_periods = {e.period for e in ordered}
        if len(ordered) < 2 or len(distinct_periods) < 2:
            continue
        first, last = ordered[0], ordered[-1]
        try:
            from .calculations import period_change

            observations = [
                {"date": e.period, "value": _as_float(e.structuredValue)}
                for e in (first, last)
            ]
            result = period_change(
                _as_float(first.structuredValue),
                _as_float(last.structuredValue),
                observations=observations,
            )
            result.inputEvidenceIds = [first.evidenceId, last.evidenceId]
            result.identity = last.entityId
            calculations.append(result)
        except Exception:  # noqa: BLE001 - an impossible calculation is dropped
            continue
    return calculations


def _calculation_claims(calculations: list[Any]) -> list[Claim]:
    claims: list[Claim] = []
    for calc in calculations:
        value = getattr(calc, "value", None)
        claims.append(
            Claim(
                text=f"{getattr(calc, 'metric', 'change')} changed by {value:.2f}% (computed deterministically)".strip()
                if value is not None
                else f"{getattr(calc, 'metric', 'change')} could not be computed",
                kind="CALCULATION",
                evidenceIds=list(getattr(calc, "inputEvidenceIds", []) or []),
                calculationId=getattr(calc, "calculationId", None),
                status="CALCULATED",
                confidence=0.95,
            )
        )
    return claims


def _as_float(value: Any) -> float:
    return float(str(value).replace(",", "").replace("$", "").strip())


def _year_of(period: Optional[str]) -> int:
    match = re.search(r"((?:19|20)\d{2})", period or "")
    return int(match.group(1)) if match else 0


def _build_coverage(
    mandate: WebResearchMandate,
    evidence: list[Evidence],
    conflicts: list[SourceConflict],
    independent_sources: int,
    citation_report: dict[str, Any],
) -> dict[str, Any]:
    primary = sum(
        1 for e in evidence
        if getattr(e.sourceType, "value", e.sourceType) in (
            "official_filing", "government", "regulator", "investor_relations"
        )
    )
    material_conflicts = [c for c in conflicts if c.material and c.status == "UNRESOLVED"]
    answered, coverage_method, question_scores = _answered_questions(mandate, evidence)
    unmet: list[str] = []
    if independent_sources < mandate.minSources:
        unmet.append(f"only {independent_sources} independent sources (need {mandate.minSources})")
    if mandate.primarySourcesRequired and primary == 0:
        unmet.append("primary sources were required but none were retrieved")
    if mandate.crossValidationRequired and independent_sources < 2:
        unmet.append("cross-validation was required but only one independent source was retrieved")
    if material_conflicts:
        unmet.append(f"{len(material_conflicts)} unresolved material conflict(s)")
    if mandate.citationsRequired and not citation_report["ok"]:
        unmet.append("citation validation failed")
    coverage_ratio = min(1.0, independent_sources / max(1, mandate.minSources))
    if not unmet:
        status = "COMPLETE"
    elif evidence:
        status = "SUFFICIENT" if independent_sources >= mandate.minSources else "NEEDS_MORE_RESEARCH"
    else:
        status = "NEEDS_MORE_RESEARCH"
    return {
        "status": status,
        "independentSources": independent_sources,
        "primarySources": primary,
        "evidenceCount": len(evidence),
        "answeredQuestions": answered,
        "questionsTotal": len(mandate.subQuestions),
        "coverageMethod": coverage_method,
        "questionScores": question_scores,
        "coverage": round(coverage_ratio, 4),
        "sourceCoverage": round(coverage_ratio, 4),
        "unmet": unmet,
        "citationCoverage": citation_report["coverage"],
        "conflicts": len(conflicts),
        "unresolvedConflicts": len(material_conflicts),
        "isCompletionClaimHonest": bool(not unmet),
    }


def _stop_reason(coverage: dict[str, Any], mandate: WebResearchMandate) -> str:
    if coverage["status"] == "COMPLETE":
        return "stopping_criteria_met"
    if coverage["independentSources"] == 0:
        return "provider_routes_unavailable"
    return "unresolved_requirements_remain"


def _synthesize(
    mandate: WebResearchMandate,
    sources: list[dict[str, Any]],
    claims: list[Claim],
    conflicts: list[SourceConflict],
    coverage: dict[str, Any],
    rejections: list[dict[str, Any]],
    citation_report: dict[str, Any],
) -> str:
    """Deterministic answer. Distinguishes FACT, CALCULATION, INFERENCE, UNCERTAINTY.

    The model is never the source of truth: this text is assembled from verified
    claims, disclosed conflicts and explicit gaps. It never claims completeness the
    coverage gate did not establish.
    """
    lines: list[str] = []
    supported = [c for c in claims if c.status in ("SUPPORTED", "CALCULATED")]
    partial = [c for c in claims if c.status in ("PARTIALLY_SUPPORTED", "AMBIGUOUS")]
    contradicted = [c for c in claims if c.status in ("CONTRADICTED", "OUTDATED", "UNSUPPORTED")]

    lines.append(f"Research: {mandate.objective}")
    lines.append(
        f"Coverage: {coverage['status']} — {coverage['independentSources']} independent source(s), "
        f"{coverage['evidenceCount']} evidence item(s), {coverage['primarySources']} primary."
    )
    if supported:
        lines.append("")
        lines.append("Findings (evidence-backed):")
        lines.extend(f"- {c.text}" for c in supported[:12])
    if partial:
        lines.append("")
        lines.append("Partially supported (verify before relying on):")
        lines.extend(f"- {c.text}" for c in partial[:8])
    if contradicted:
        lines.append("")
        lines.append("Not established / conflicting (removed from findings):")
        for c in contradicted[:8]:
            reason = "; ".join(c.issues[:2]) if c.issues else c.status.lower()
            lines.append(f"- [{c.status}] {reason}")
    if conflicts:
        lines.append("")
        lines.append("Conflicts:")
        for conflict in conflicts[:6]:
            detail = conflict.explanation or "unresolved — sources disagree"
            lines.append(f"- {conflict.metric} {conflict.period or ''}: {conflict.status} ({detail})")
    if coverage["unmet"]:
        lines.append("")
        lines.append("Gaps (research incomplete):")
        lines.extend(f"- {item}" for item in coverage["unmet"])
    if rejections:
        lines.append("")
        lines.append(f"Excluded {len(rejections)} item(s) (point-in-time/freshness):")
        lines.extend(f"- {r['reason']}" for r in rejections[:5])
    if not citation_report["ok"] and citation_report["issues"]:
        lines.append("")
        lines.append("Citation issues:")
        lines.extend(f"- {issue}" for issue in citation_report["issues"][:5])
    if not lines:
        lines.append("No usable evidence was retrieved, so no factual answer can be established.")
    return "\n".join(lines)


def _evidence_public(ev: Evidence) -> dict[str, Any]:
    """A model/UI-safe evidence view: full provenance, bounded raw text.

    The stored record keeps the complete `rawText`; this view trims it so a deep
    run cannot blow the tool-result bound or an API response.
    """
    data = ev.model_dump()
    raw = data.get("rawText") or ""
    if len(raw) > _PUBLIC_RAW_CHARS:
        data["rawText"] = raw[:_PUBLIC_RAW_CHARS]
        data["rawTextTruncated"] = True
        data["rawTextChars"] = len(raw)
    return data


def _snapshot_delta(previous: dict[str, Any], result: Any) -> dict[str, Any]:
    """What changed between the previous snapshot and the new run.

    Compares source URLs and their content hashes so a caller can report new,
    changed and dropped sources plus newly-added evidence ids — without deleting
    any prior record.
    """
    prev_sources = {s.get("canonicalUrl"): s.get("contentHash") for s in previous.get("sources") or []}
    new_sources = {s.get("canonicalUrl"): s.get("contentHash") for s in result.sources}
    added = [url for url in new_sources if url not in prev_sources]
    dropped = [url for url in prev_sources if url not in new_sources]
    changed = [
        url for url in new_sources
        if url in prev_sources and new_sources[url] != prev_sources[url]
    ]
    prev_evidence = {e.get("evidenceId") for e in previous.get("evidence") or []}
    new_evidence = {e.evidenceId for e in result.evidence}
    return {
        "sourcesAdded": added,
        "sourcesDropped": dropped,
        "sourcesChanged": changed,
        "evidenceAdded": sorted(new_evidence - prev_evidence),
        "evidenceRemoved": sorted(prev_evidence - new_evidence),
        "snapshotId": result.snapshotId,
    }


__all__ = [
    "_PUBLIC_RAW_CHARS",
    "_budget_dict",
    "_stopping_criteria",
    "_research_type",
    "_first_material_sentence",
    "_has_injection",
    "_calculations_for",
    "_calculation_claims",
    "_as_float",
    "_year_of",
    "_build_coverage",
    "_stop_reason",
    "_synthesize",
    "_research_id",
    "_evidence_public",
    "_snapshot_delta",
]
