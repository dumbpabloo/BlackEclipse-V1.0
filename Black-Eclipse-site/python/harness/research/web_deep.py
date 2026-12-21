"""Adaptive deep-research controls: round policy, gaps, and next-round queries.

Pure and deterministic. This module decides WHAT to research next from the
engine's own verified state (unanswered sub-questions, unresolved conflicts,
missing primary/source types) and how many rounds/breadth to allow. It never
fetches, never writes evidence and never grants tokens to a source.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Literal, Optional

from .web_contracts import (
    QueryPlan,
    ResearchDepth,
    ResearchGap,
    ResearchIntent,
    ResearchPlan,
    ResearchRound,
    SourceType,
    WebResearchMandate,
)
from .web_planner import extract_entity, extract_year

MAX_ROUNDS_CAP = 8
MAX_BREADTH_CAP = 12

_ROUNDS_BY_DEPTH: dict[ResearchDepth, int] = {
    ResearchDepth.QUICK: 1,
    ResearchDepth.STANDARD: 1,
    ResearchDepth.DEEP: 3,
    ResearchDepth.FINANCIAL: 2,
    ResearchDepth.FORENSIC: 4,
}

_BREADTH_BY_DEPTH: dict[ResearchDepth, int] = {
    ResearchDepth.QUICK: 2,
    ResearchDepth.STANDARD: 4,
    ResearchDepth.DEEP: 4,
    ResearchDepth.FINANCIAL: 4,
    ResearchDepth.FORENSIC: 5,
}

_ACADEMIC_TYPES = {SourceType.ACADEMIC}
_NEWS_TYPES = {SourceType.NEWS, SourceType.ANALYST, SourceType.INDUSTRY}
_VIDEO_TYPES = {SourceType.VIDEO, SourceType.COURSE, SourceType.TUTORIAL}


@dataclass(frozen=True)
class RoundPolicy:
    max_rounds: int
    breadth: int
    depth: ResearchDepth

    def queries_for_round(self, round_index: int) -> int:
        """Breadth decays by half each layer (minimum 1); round 0 is full."""
        if round_index <= 0:
            return self.breadth
        decayed = math.ceil(self.breadth / (2 ** round_index))
        return max(1, min(self.breadth, decayed))


def effective_round_policy(
    depth: ResearchDepth,
    *,
    max_rounds: Optional[int] = None,
    breadth: Optional[int] = None,
) -> RoundPolicy:
    rounds = _ROUNDS_BY_DEPTH.get(depth, 1) if max_rounds is None else int(max_rounds)
    width = _BREADTH_BY_DEPTH.get(depth, 4) if breadth is None else int(breadth)
    return RoundPolicy(
        max_rounds=max(1, min(rounds, MAX_ROUNDS_CAP)),
        breadth=max(1, min(width, MAX_BREADTH_CAP)),
        depth=depth,
    )


def query_kind_for(
    intent: ResearchIntent, source_types: list[SourceType],
    *, origin: str = "initial",
) -> Literal["web", "news", "academic", "video"]:
    """Choose a search connector kind from the mandate's declared source types."""
    types = set(source_types or [])
    if types and types <= _ACADEMIC_TYPES or intent == ResearchIntent.ACADEMIC_RESEARCH:
        return "academic"
    if types and types <= _VIDEO_TYPES:
        return "video"
    if types and types <= _NEWS_TYPES:
        return "news"
    if intent in (ResearchIntent.NEWS, ResearchIntent.CURRENT_EVENT):
        return "news"
    if intent == ResearchIntent.LEARNING and SourceType.VIDEO in types:
        return "video"
    return "web"


def initial_query_plans(
    mandate: WebResearchMandate, plan: ResearchPlan,
) -> list[QueryPlan]:
    """Convert a deterministic plan into round-0 QueryPlans (always bounded)."""
    if plan.queryPlans:
        return list(plan.queryPlans)
    kind = query_kind_for(mandate.intent, list(mandate.sourceTypes))
    out: list[QueryPlan] = []
    for idx, query in enumerate(plan.queries or []):
        text = _clean(query)
        if not text:
            continue
        qkind = kind
        low = text.lower()
        if any(w in low for w in ("research paper", "peer-reviewed", "journal", "arxiv", "doi", "study")):
            qkind = "academic"
        elif any(w in low for w in ("lecture", "tutorial", "course", "video", "youtube")):
            qkind = "video"
        elif kind == "web" and any(w in low for w in ("latest news", "headlines", "breaking news")):
            qkind = "news"
        out.append(QueryPlan(
            id=f"q0_{idx}", query=text, kind=qkind,
            subQuestionId=(plan.subQuestions[idx].id if idx < len(plan.subQuestions) else None),
            origin="initial", priority=max(1, 100 - idx), roundIndex=0,
        ))
    return out


def _clean(text: Any, limit: int = 300) -> str:
    value = re.sub(r"\s+", " ", str(text or "")).strip()
    return value[:limit]


def _norm_key(query: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (query or "").lower()).strip()


def _seen_queries(plan: ResearchPlan, rounds: list[ResearchRound]) -> set[str]:
    seen: set[str] = set()
    for q in plan.queries or []:
        key = _norm_key(q)
        if key:
            seen.add(key)
    for qp in plan.queryPlans or []:
        key = _norm_key(qp.query)
        if key:
            seen.add(key)
    for round_row in rounds or []:
        for qp in round_row.queries or []:
            key = _norm_key(qp.query)
            if key:
                seen.add(key)
    return seen


def build_gaps(
    mandate: WebResearchMandate,
    coverage: dict[str, Any],
    conflicts: list[Any],
    plan: Optional[ResearchPlan] = None,
) -> list[ResearchGap]:
    """Structured gaps from coverage/conflicts/primary/source requirements."""
    gaps: list[ResearchGap] = []
    subquestions = list(mandate.subQuestions or (plan.subQuestions if plan else []) or [])
    scores = list(coverage.get("questionScores") or [])
    answered = int(coverage.get("answeredQuestions") or 0)
    total = len(subquestions) or int(coverage.get("questionsTotal") or 0)

    if total and answered < total:
        pending: list[tuple[int, Any]] = []
        if len(scores) == len(subquestions):
            for idx, sq in enumerate(subquestions):
                if float(scores[idx] or 0.0) < 0.5:
                    pending.append((idx, sq))
        else:
            # Keyword coverage exposes no per-question score; take the trailing
            # required questions that are not counted as answered.
            start = max(0, min(answered, len(subquestions)))
            pending = list(enumerate(subquestions))[start:]
        for idx, sq in pending[:4]:
            sq_id = getattr(sq, "id", None)
            question = _clean(getattr(sq, "question", "") or "", 180)
            gaps.append(ResearchGap(
                kind="unanswered_subquestion",
                detail=f"sub-question not yet corroborated: {question}",
                subQuestionId=sq_id,
                priority=80 - idx,
            ))

    for conflict in conflicts or []:
        status = str(getattr(conflict, "status", "") or "")
        material = bool(getattr(conflict, "material", True))
        if status == "UNRESOLVED" and material:
            metric = str(getattr(conflict, "metric", "") or "metric")
            period = getattr(conflict, "period", None)
            gaps.append(ResearchGap(
                kind="unresolved_conflict",
                detail=f"unresolved material conflict on {metric} {period or ''}".strip(),
                metric=metric, period=period, priority=90,
            ))

    if mandate.primarySourcesRequired and int(coverage.get("primarySources") or 0) == 0:
        gaps.append(ResearchGap(
            kind="missing_primary",
            detail="primary source required but none retrieved",
            priority=85,
        ))

    source_types = [st for st in (mandate.sourceTypes or []) if st]
    if source_types and int(coverage.get("independentSources") or 0) < mandate.minSources:
        gaps.append(ResearchGap(
            kind="missing_source_type",
            detail="requested source types not sufficiently covered",
            priority=60,
        ))
    gaps.sort(key=lambda g: -g.priority)
    return gaps[:8]


def next_round_queries(
    mandate: WebResearchMandate,
    plan: ResearchPlan,
    *,
    coverage: dict[str, Any],
    conflicts: list[Any],
    rounds: list[ResearchRound],
    round_index: int,
    policy: RoundPolicy,
) -> list[QueryPlan]:
    """Deterministic gap/conflict-driven frontier for a subsequent round."""
    if round_index <= 0:
        return []
    gaps = build_gaps(mandate, coverage, conflicts, plan)
    if not gaps:
        return []
    seen = _seen_queries(plan, rounds)
    entity = extract_entity(mandate.question)
    year = extract_year(mandate.question)
    base_kind = query_kind_for(mandate.intent, list(mandate.sourceTypes))
    subquestions = {sq.id: sq for sq in (mandate.subQuestions or plan.subQuestions or [])}
    limit = policy.queries_for_round(round_index)
    out: list[QueryPlan] = []

    def add(raw: str, *, origin: str, kind: str = base_kind,
            sub_id: Optional[str] = None, priority: int = 50) -> None:
        text = _clean(raw)
        if not text or len(text) < 4:
            return
        key = _norm_key(text)
        if not key or key in seen:
            return
        seen.add(key)
        out.append(QueryPlan(
            id=f"r{round_index}q{len(out)}", query=text,
            kind=kind,  # type: ignore[arg-type]
            subQuestionId=sub_id, origin=origin, priority=priority,
            roundIndex=round_index,
        ))

    for gap in gaps:
        if len(out) >= limit:
            break
        if gap.kind == "unresolved_conflict":
            metric = _clean(gap.metric or "metric", 80)
            period = _clean(gap.period or "", 40)
            add(
                f"{entity} {metric} {period} official filing primary source".strip(),
                origin="conflict", kind="web", priority=gap.priority,
            )
        elif gap.kind == "missing_primary":
            add(
                f"{entity} SEC 10-K annual report official filing {year}",
                origin="gap", kind="web", priority=gap.priority,
            )
        elif gap.kind == "unanswered_subquestion":
            sq = subquestions.get(gap.subQuestionId or "")
            question = _clean(getattr(sq, "question", "") if sq else "", 240)
            if not question:
                question = _clean(gap.detail.replace("sub-question not yet corroborated: ", ""), 240)
            # Add a source-type hint when the query is otherwise too generic.
            if question and not any(word in question.lower() for word in ("source", "filing", "report", "study", "latest")):
                question = f"{question} primary source {year}"
            kind = query_kind_for(
                getattr(sq, "intent", mandate.intent) if sq else mandate.intent,
                list(getattr(sq, "sourceTypes", []) or mandate.sourceTypes or []),
            )
            add(question, origin="gap", kind=kind, sub_id=gap.subQuestionId or None,
                priority=gap.priority)
        elif gap.kind == "missing_source_type":
            kind = query_kind_for(mandate.intent, list(mandate.sourceTypes))
            if kind == "academic":
                add(f"{mandate.question} research paper study evidence",
                    origin="gap", kind="academic", priority=gap.priority)
            elif kind == "news":
                add(f"{entity} latest news {year}",
                    origin="gap", kind="news", priority=gap.priority)
            else:
                add(f"{entity} primary source evidence {year}",
                    origin="gap", kind="web", priority=gap.priority)
    return out[:limit]


def stop_reason_for_round(
    *,
    coverage: dict[str, Any],
    round_index: int,
    policy: RoundPolicy,
    elapsed_seconds: float,
    max_seconds: float,
    budget_exhausted: bool = False,
    next_queries: Optional[list[QueryPlan]] = None,
    new_evidence_count: Optional[int] = None,
) -> Optional[str]:
    """Return a stop reason if the loop should stop after this round."""
    if str(coverage.get("status") or "") == "COMPLETE":
        return "stopping_criteria_met"
    if elapsed_seconds >= max_seconds:
        return "budget_time"
    if budget_exhausted:
        return "budget_cost"
    if new_evidence_count == 0 and round_index > 0:
        return "no_new_evidence"
    if round_index + 1 >= policy.max_rounds:
        return "max_rounds_reached"
    if next_queries is not None and not next_queries:
        return "no_new_queries"
    return None


__all__ = [
    "MAX_BREADTH_CAP",
    "MAX_ROUNDS_CAP",
    "RoundPolicy",
    "build_gaps",
    "effective_round_policy",
    "initial_query_plans",
    "next_round_queries",
    "query_kind_for",
    "stop_reason_for_round",
]
