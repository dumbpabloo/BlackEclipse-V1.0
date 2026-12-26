"""The Evidence-Driven Web Research Engine.

One orchestrator ties the web-research contracts together into one first-class
capability, without duplicating any existing subsystem:

    question → intent → brief/mandate → plan → (provider registry, fallback)
      → adaptive rounds (gap/conflict-driven frontier)
      → search → ranked/diverse fetch plan → extract (bridge) → browser escalation
      → normalize → evidence store → freshness/point-in-time → source ranking
      → conflict detection → deterministic calculations → claim verification
      → citations/passages → notes → coverage → synthesis → optional cited report
      → status / round checkpoints / snapshot / persistence

It reuses the existing Phase-4 pieces and the shared transport (TS
`web_fetch`/`web_search` via the DataBridge), browser runtime, SSRF guard and
memory primitives. It never builds a second agent loop, tool registry, data
plane, browser or memory. All state is cumulative across rounds in ONE evidence
store and ONE snapshot chain.
"""

from __future__ import annotations

import asyncio
import hashlib
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from .web_contracts import (
    Claim,
    Evidence,
    QueryPlan,
    ResearchDepth,
    ResearchGap,
    ResearchNote,
    ResearchPlan,
    ResearchRequest,
    ResearchRound,
    ResearchState,
    ResearchStatus,
    SourceConflict,
    WebResearchMandate,
    evidence_id,
    source_id,
)
from .web_brief import brief_text, derive_brief
from .web_deep import (
    build_gaps,
    effective_round_policy,
    initial_query_plans,
    next_round_queries,
    stop_reason_for_round,
)
from .web_extract import FetchResult, enrich_structured, fetch, fetch_to_evidence, segment_markdown
from .web_browser import browser_extract
from .web_fetch_planner import plan_fetches
from .web_freshness import filter_admissible
from .web_intent import classify_intent
from .web_notes import build_notes
from .web_planner import PlanInput, plan_research
from .web_providers import SearchProviderRegistry, build_default_registry
from .web_quality import compute_quality
from .web_pricing import CostLedger
from .web_graph import build_graph
from .web_report import build_deterministic_report, maybe_model_report
from .web_sources import SourceFamily, dedupe_news, make_source, rank_source, resolve_entity
from .web_store import EvidenceStore
from .web_support import (
    _PUBLIC_RAW_CHARS,
    _budget_dict,
    _build_coverage,
    _calculations_for,
    _calculation_claims,
    _evidence_public,
    _research_id,
    _research_type,
    _snapshot_delta,
    _stopping_criteria,
    _stop_reason,
    _synthesize,
)
from .web_verify import (
    build_citations,
    detect_conflicts,
    validate_citations,
    verify_claim,
)

# Bounds so a single run can never run away.
MAX_CONCURRENT_FETCHES = 4
MAX_CONCURRENT_SEARCHES = 4
TOP_SOURCES_PER_QUERY = 3

# Process-wide control/status maps so a run started by one tool call can be
# observed, cancelled or continued by another (the engine itself is per-run).
_RUN_CANCELS: dict[str, asyncio.Event] = {}
_RUN_STATUS: dict[str, ResearchStatus] = {}
_MAX_TRACKED_RUNS = 256
_RUN_TASKS: dict[str, asyncio.Task[Any]] = {}


def _now_iso() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def request_cancel(research_id: str) -> bool:
    """Signal a running research id to stop at the next safe checkpoint."""
    event = _RUN_CANCELS.get(research_id)
    if event is None:
        return False
    event.set()
    return True


def run_status(research_id: str) -> Optional[ResearchStatus]:
    return _RUN_STATUS.get(research_id)


def background_research_active(research_id: str) -> bool:
    task = _RUN_TASKS.get(research_id)
    return task is not None and not task.done()


def _prune_runs() -> None:
    """Keep the status/cancel maps bounded: drop the oldest TERMINAL runs first."""
    if len(_RUN_STATUS) <= _MAX_TRACKED_RUNS:
        return
    terminal = {"COMPLETED", "PARTIAL", "FAILED", "CANCELLED"}
    for research_id in list(_RUN_STATUS.keys()):
        if len(_RUN_STATUS) <= _MAX_TRACKED_RUNS:
            break
        if _RUN_STATUS.get(research_id) is not None and _RUN_STATUS[research_id].state in terminal:
            _RUN_STATUS.pop(research_id, None)
            _RUN_CANCELS.pop(research_id, None)


def _diagnostic_category(result: FetchResult) -> Optional[str]:
    for diagnostic in getattr(result, "diagnostics", None) or []:
        if isinstance(diagnostic, dict):
            category = str(diagnostic.get("category") or "").strip()
            if category:
                return category
    error = (getattr(result, "error", None) or "").lower()
    if "javascript" in error or "js-only" in error or "js_only" in error:
        return "javascript_only"
    if "paywall" in error or "subscription" in error or "login" in error or "denied access" in error:
        return "paywalled"
    if "unsupported" in error:
        return "unsupported_document"
    if "parse" in error:
        return "parse_failure"
    return None


def schedule_background_research(
    request: ResearchRequest,
    *,
    bridge: Any = None,
    store: Any = None,
    registry: Optional[SearchProviderRegistry] = None,
    emitter: Any = None,
    model_settings: Any = None,
) -> str:
    """Create+persist a research mandate on the running loop, then execute it in
    the BACKGROUND. Returns the stable research id immediately.

    Failures are persisted as a terminal FAILED state and emitted; a long run
    never leaves a non-terminal row behind because a task crashed.
    """
    engine = ResearchEngine(
        bridge=bridge, store=store, registry=registry, emitter=emitter,
        model_settings=model_settings,
    )
    mandate, plan = engine.create_research_sync(request)
    research_id = mandate.researchId

    async def _prepare_then_run() -> None:
        try:
            await engine.execute_research(mandate, plan)
        except asyncio.CancelledError:
            _mark_failed(store, mandate, plan, "background task cancelled", emitter)
            raise
        except Exception as exc:  # noqa: BLE001 - a background failure is durable state
            _mark_failed(store, mandate, plan, f"{type(exc).__name__}: {exc}", emitter)
        finally:
            _RUN_TASKS.pop(research_id, None)

    task = asyncio.create_task(_prepare_then_run())
    _RUN_TASKS[research_id] = task
    _prune_runs()
    return research_id


def _mark_failed(store: Any, mandate: WebResearchMandate, plan: ResearchPlan, error: str, emitter: Any) -> None:
    message = (error or "background research failed")[:400]
    status = _RUN_STATUS.get(mandate.researchId)
    if status is not None:
        status.state = "FAILED"
        status.stopReason = "background_failure"
        status.errors = [*status.errors, message][-5:]
    if store is not None:
        try:
            row = store.get_run(mandate.researchId) or {}
            store.save_run({
                **row,
                "researchId": mandate.researchId,
                "question": mandate.question,
                "state": "FAILED",
                "status": "background_failure",
                "mandate": mandate.model_dump(),
                "plan": plan.model_dump(),
            })
        except Exception:  # noqa: BLE001 - failure persistence is best-effort
            pass
    if emitter is not None:
        import inspect

        async def _emit() -> None:
            try:
                result = emitter.emit("webresearch.failed", {"researchId": mandate.researchId, "error": message})
                if inspect.isawaitable(result):
                    await result
            except Exception:  # noqa: BLE001
                pass

        try:
            asyncio.get_running_loop().create_task(_emit())
        except Exception:  # noqa: BLE001
            pass


@dataclass
class EngineResult:
    researchId: str
    status: ResearchStatus
    mandate: WebResearchMandate
    plan: ResearchPlan
    evidence: list[Evidence] = field(default_factory=list)
    sources: list[dict[str, Any]] = field(default_factory=list)
    claims: list[Claim] = field(default_factory=list)
    citations: list[dict[str, Any]] = field(default_factory=list)
    conflicts: list[SourceConflict] = field(default_factory=list)
    coverage: dict[str, Any] = field(default_factory=dict)
    rejections: list[dict[str, Any]] = field(default_factory=list)
    families: list[SourceFamily] = field(default_factory=list)
    calculations: list[Any] = field(default_factory=list)
    answer: str = ""
    snapshotId: Optional[str] = None
    entities: list[dict[str, Any]] = field(default_factory=list)
    relations: list[dict[str, Any]] = field(default_factory=list)
    delta: Optional[dict[str, Any]] = None
    # Additive deep-research fields.
    rounds: list[dict[str, Any]] = field(default_factory=list)
    gaps: list[dict[str, Any]] = field(default_factory=list)
    notes: list[dict[str, Any]] = field(default_factory=list)
    questions: list[dict[str, Any]] = field(default_factory=list)
    report: Optional[dict[str, Any]] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "researchId": self.researchId,
            "status": self.status.model_dump(),
            "mandate": self.mandate.model_dump(),
            "plan": self.plan.model_dump(),
            "evidence": [_evidence_public(e) for e in self.evidence],
            "sources": self.sources,
            "claims": [c.model_dump() for c in self.claims],
            "citations": self.citations,
            "conflicts": [c.model_dump() for c in self.conflicts],
            "coverage": self.coverage,
            "rejections": self.rejections,
            "families": [f.__dict__ for f in self.families],
            "calculations": [c.to_dict() if hasattr(c, "to_dict") else c for c in self.calculations],
            "answer": self.answer,
            "snapshotId": self.snapshotId,
            "entities": self.entities,
            "relations": self.relations,
            "delta": self.delta,
            "rounds": self.rounds,
            "gaps": self.gaps,
            "notes": self.notes,
            "questions": self.questions,
            "report": self.report,
        }


class ResearchEngine:
    """One process-wide-capable research engine bound to the run's dependencies."""

    def __init__(
        self,
        *,
        bridge: Any = None,
        store: Any = None,
        registry: Optional[SearchProviderRegistry] = None,
        emitter: Any = None,
        model_settings: Any = None,
    ) -> None:
        self._bridge = bridge
        self._store = store
        self._registry = registry or build_default_registry(bridge)
        self._emitter = emitter
        self._model_settings = model_settings
        self._status = _RUN_STATUS
        self._cancel = _RUN_CANCELS

    # ── public API ──────────────────────────────────────────────────────────

    def status(self, research_id: str) -> Optional[ResearchStatus]:
        if research_id in self._status:
            return self._status[research_id]
        if self._store is not None:
            return self._status_from_store(research_id)
        return None

    def _status_from_store(self, research_id: str) -> Optional[ResearchStatus]:
        store = self._store
        if store is None:
            return None
        row = store.get_run(research_id)
        if not row:
            return None
        mandate_data = row.get("mandate") or {}
        status = ResearchStatus(
            researchId=research_id,
            state=row.get("state", "PLANNING"),
            stopReason=row.get("status"),
        )
        try:
            rounds = store.list_rounds(research_id)
            status.round = len(rounds)
            status.roundsTotal = int(mandate_data.get("maxRounds") or 1)
            notes = store.list_notes(research_id)
            status.notesCount = len(notes)
            status.reportReady = bool(store.list_reports(research_id))
            questions = store.list_questions(research_id)
            if questions:
                status.questionsTotal = len(questions)
                status.questionsAnswered = sum(1 for q in questions if q.get("answered"))
            latest = store.get_snapshot(research_id)
            payload = (latest or {}).get("payload") or {}
            coverage = payload.get("coverage") or {}
            if coverage:
                status.sourceCount = int(coverage.get("independentSources") or 0)
                status.evidenceCount = int(coverage.get("evidenceCount") or 0)
                status.conflictCount = int(coverage.get("conflicts") or 0)
                status.unresolvedConflicts = int(coverage.get("unresolvedConflicts") or 0)
                status.claimCount = len(payload.get("claims") or [])
                status.citationCount = len(payload.get("citations") or [])
                status.gaps = list(payload.get("gaps") or [])
                status.qualityBand = ((coverage.get("quality") or {}).get("band"))
            last_round = rounds[-1] if rounds else None
            if last_round and last_round.get("stopReason"):
                status.stopReason = last_round.get("stopReason")
        except Exception:  # noqa: BLE001 - hydration is best-effort
            pass
        return status

    def cancel(self, research_id: str) -> bool:
        event = self._cancel.get(research_id)
        if event is None:
            return False
        event.set()
        return True

    async def create_research(self, request: ResearchRequest) -> tuple[WebResearchMandate, ResearchPlan]:
        return self.create_research_sync(request)

    def create_research_sync(self, request: ResearchRequest) -> tuple[WebResearchMandate, ResearchPlan]:
        research_id = _research_id(request.question)
        intent = classify_intent(
            request.question,
            explicit_intent=request.intent,
            point_in_time=request.pointInTime,
        )
        depth = request.depth or intent.depth
        entity = resolve_entity(request.question)
        plan = plan_research(
            PlanInput(
                researchId=research_id,
                question=request.question,
                intent=intent.intent,
                depth=depth,
                entityHints=[entity.name] if entity else None,
            )
        )
        brief = derive_brief(request.question, request)
        policy = effective_round_policy(
            depth,
            max_rounds=(request.maxRounds if request.maxRounds is not None else 1),
            breadth=request.breadth,
        )
        plan.queryPlans = initial_query_plans(
            WebResearchMandate(
                researchId=research_id, question=request.question, objective=request.question,
                intent=intent.intent, depth=depth,
                sourceTypes=(request.sourceTypes or intent.sourceTypes),
            ),
            plan,
        )
        mandate = WebResearchMandate(
            researchId=research_id,
            question=request.question,
            objective=request.question,
            intent=intent.intent,
            depth=depth,
            subQuestions=plan.subQuestions,
            sourceTypes=(request.sourceTypes or intent.sourceTypes),
            freshness=request.freshness or intent.freshness,
            pointInTime=request.pointInTime,
            minSources=request.minSources,
            maxSources=request.maxSources,
            primarySourcesRequired=request.primarySourcesRequired or intent.primaryRequired,
            crossValidationRequired=request.crossValidationRequired or intent.crossValidationRequired,
            citationsRequired=request.citationsRequired,
            budget=_budget_dict(request),
            stoppingCriteria=_stopping_criteria(request),
            brief=brief_text(brief),
            briefHash=brief["hash"],
            maxRounds=policy.max_rounds,
            breadth=policy.breadth,
            reportMode=request.reportMode,
            modelPolicy={
                "modelNotes": request.modelNotes,
                "modelReport": request.modelReport,
                "maxModelCalls": request.maxModelCalls,
                "maxModelTokens": request.maxModelTokens,
                "modelRoles": request.modelRoles,
                "researchMode": request.researchMode,
                "literatureProtocol": request.literatureProtocol,
                "brief": brief,
            },
        )
        if self._store is not None:
            self._store.save_run(
                {
                    "researchId": research_id,
                    "question": request.question,
                    "objective": mandate.objective,
                    "intent": mandate.intent.value,
                    "depth": mandate.depth.value,
                    "state": "PLANNING",
                    "pointInTime": mandate.pointInTime,
                    "freshness": mandate.freshness,
                    "mandate": mandate.model_dump(),
                    "plan": plan.model_dump(),
                }
            )
            for sq in plan.subQuestions:
                self._store.save_question(
                    research_id,
                    {
                        "id": f"{research_id}_{sq.id}",
                        "question": sq.question,
                        "intent": getattr(sq.intent, "value", sq.intent),
                        "required": sq.required,
                        "answered": False,
                        "notes": [],
                    },
                )
        self._cancel[research_id] = asyncio.Event()
        self._status[research_id] = ResearchStatus(
            researchId=research_id,
            state="PLANNING",
            questionsTotal=len(plan.subQuestions),
            roundsTotal=policy.max_rounds,
        )
        _prune_runs()
        return mandate, plan

    async def execute_research(
        self,
        mandate: WebResearchMandate,
        plan: ResearchPlan,
        *,
        hydrate: bool = False,
        skip_rounds: bool = False,
        refresh_update: bool = False,
    ) -> EngineResult:
        """Run adaptive bounded rounds (implementation in `web_rounds`)."""
        from .web_rounds import execute_rounds

        return await execute_rounds(
            self, mandate, plan, hydrate=hydrate,
            skip_rounds=skip_rounds, refresh_update=refresh_update,
        )

    async def run(self, request: ResearchRequest) -> EngineResult:
        mandate, plan = await self.create_research(request)
        result = await self.execute_research(mandate, plan)
        if request.researchMode == "lit_review":
            from .web_lit import apply_lit_review

            await apply_lit_review(self, result, request)
            result.status.reportReady = result.report is not None
        return result

    async def continue_research(self, research_id: str) -> Optional[EngineResult]:
        if self._store is None:
            return None
        row = self._store.get_run(research_id)
        if row is None:
            return None
        mandate = WebResearchMandate(**(row.get("mandate") or {}))
        plan = ResearchPlan(**(row.get("plan") or {}))
        event = self._cancel.get(research_id)
        if event is not None:
            event.clear()
        return await self.execute_research(mandate, plan, hydrate=True)

    async def update_research(
        self, research_id: str, *, refresh: bool = True, mode: Optional[str] = None,
    ) -> Optional[EngineResult]:
        if self._store is None:
            return None
        row = self._store.get_run(research_id)
        if row is None:
            return None
        mandate = WebResearchMandate(**(row.get("mandate") or {}))
        plan = ResearchPlan(**(row.get("plan") or {}))
        previous = self._store.get_snapshot(research_id)
        event = self._cancel.get(research_id)
        if event is not None:
            event.clear()
        if refresh:
            result = await self.execute_research(mandate, plan, hydrate=True, refresh_update=True)
        else:
            result = await self.execute_research(mandate, plan, hydrate=True, skip_rounds=True)
        if previous is not None and result is not None:
            result.delta = _snapshot_delta(previous.get("payload") or {}, result)
        return result

    async def generate_report(
        self, research_id: str, *, mode: str = "deterministic",
        model_settings: Any = None,
    ) -> Optional[dict[str, Any]]:
        if self._store is None:
            return None
        row = self._store.get_run(research_id)
        if row is None:
            return None
        snap = self._store.get_snapshot(research_id)
        payload = (snap or {}).get("payload") or {}
        mandate = WebResearchMandate(**(payload.get("mandate") or row.get("mandate") or {}))
        claims = [Claim(**c) for c in payload.get("claims") or []]
        conflicts = [SourceConflict(**c) for c in payload.get("conflicts") or []]
        coverage = payload.get("coverage") or {}
        citation_dicts = payload.get("citations") or []
        notes = [ResearchNote(**n) for n in payload.get("notes") or []]
        gaps = [ResearchGap(**g) for g in payload.get("gaps") or [] if isinstance(g, dict)]
        snapshot_id = (snap or {}).get("snapshotId")
        if mode == "model" and int((mandate.modelPolicy or {}).get("maxModelCalls") or 0) <= 0:
            mandate.modelPolicy = {**(mandate.modelPolicy or {}), "maxModelCalls": 1}
        report = await self._build_report(
            mandate, claims, conflicts, coverage, citation_dicts, notes, gaps,
            snapshot_id=snapshot_id, mode=mode,
            model_settings=(model_settings if model_settings is not None else self._model_settings),
            evidence=payload.get("evidence") or None,
        )
        return report

    async def _build_report(
        self, mandate, claims, conflicts, coverage, citation_dicts, notes, gaps, *,
        snapshot_id=None, mode="deterministic", model_settings=None, evidence=None,
    ) -> Optional[dict[str, Any]]:
        existing = self._store.list_reports(mandate.researchId) if self._store is not None else []
        if snapshot_id:
            for row in existing:
                payload = row.get("payload") or row
                generated_by = (payload or {}).get("generatedBy")
                if row.get("snapshotId") == snapshot_id and (
                    (mode == "model" and generated_by == "model")
                    or (mode != "model" and generated_by == "deterministic")
                ):
                    return payload
        version = (max([int(r.get("version") or 0) for r in existing] or [0]) + 1) if existing else 1
        report = build_deterministic_report(
            mandate=mandate, claims=claims, conflicts=conflicts, coverage=coverage,
            citations=citation_dicts, notes=notes, gaps=gaps, snapshot_id=snapshot_id,
            version=version, report_id=f"{mandate.researchId}_report_v{version}",
        )
        max_calls = int((mandate.modelPolicy or {}).get("maxModelCalls") or 0)
        if mode == "model" and model_settings is not None and max_calls > 0:
            try:
                report = await maybe_model_report(
                    report, mandate=mandate, claims=claims, model_settings=model_settings,
                    timeout_s=min(30.0, float(mandate.budget.get("maxSeconds", 120.0) or 120.0)),
                    evidence=evidence,
                )
            except Exception:  # noqa: BLE001 - deterministic report always stands
                pass
        data = report.model_dump()
        if self._store is not None:
            self._store.save_report(mandate.researchId, data)
        return data

    def _result_from_store(
        self, research_id: str, mandate: WebResearchMandate, plan: ResearchPlan,
        row: dict[str, Any], status: ResearchStatus,
    ) -> EngineResult:
        snap = self._store.get_snapshot(research_id) if self._store is not None else None
        payload = (snap or {}).get("payload") or {}
        evidence: list[Evidence] = []
        for item in payload.get("evidence") or []:
            try:
                evidence.append(Evidence(**item))
            except Exception:  # noqa: BLE001
                continue
        claims = []
        for item in payload.get("claims") or []:
            try:
                claims.append(Claim(**item))
            except Exception:  # noqa: BLE001
                continue
        conflicts = []
        for item in payload.get("conflicts") or []:
            try:
                conflicts.append(SourceConflict(**item))
            except Exception:  # noqa: BLE001
                continue
        coverage = payload.get("coverage") or {}
        reports = self._store.list_reports(research_id) if self._store is not None else []
        report = (reports[-1].get("payload") if reports else None)
        status.reportReady = bool(report)
        answer = row.get("answer") or ""
        if not answer:
            answer = _synthesize(
                mandate, payload.get("sources") or [], claims, conflicts, coverage,
                payload.get("rejections") or [],
                coverage.get("citationReport") or {"ok": True, "issues": [], "coverage": 0.0},
            )
        return EngineResult(
            researchId=research_id, status=status, mandate=mandate, plan=plan,
            evidence=evidence, sources=payload.get("sources") or [], claims=claims,
            citations=payload.get("citations") or [], conflicts=conflicts,
            coverage=coverage, rejections=payload.get("rejections") or [],
            calculations=[], answer=answer, snapshotId=(snap or {}).get("snapshotId"),
            entities=payload.get("entities") or [], relations=payload.get("relations") or [],
            rounds=payload.get("rounds") or [], gaps=payload.get("gaps") or [],
            notes=payload.get("notes") or [], questions=self._questions(research_id),
            report=report,
        )

    def _questions(self, research_id: str) -> list[dict[str, Any]]:
        if self._store is None:
            return []
        try:
            return self._store.list_questions(research_id)
        except Exception:  # noqa: BLE001
            return []

    def _save_questions(
        self, mandate: WebResearchMandate, plan: ResearchPlan,
        coverage: dict[str, Any], gaps: list[ResearchGap],
    ) -> None:
        if self._store is None:
            return
        questions = list(mandate.subQuestions or plan.subQuestions or [])
        scores = list(coverage.get("questionScores") or []) if coverage else []
        for idx, sq in enumerate(questions):
            raw = scores[idx] if idx < len(scores) else 0.0
            try:
                score = float(raw)
            except (TypeError, ValueError):
                score = 0.0
            answered = score >= 0.5
            try:
                self._store.save_question(
                    mandate.researchId,
                    {
                        "id": f"{mandate.researchId}_{sq.id}",
                        "question": sq.question,
                        "intent": getattr(sq.intent, "value", sq.intent),
                        "required": sq.required,
                        "answered": answered,
                        "notes": [g.detail for g in gaps if g.subQuestionId == sq.id][:3],
                    },
                )
            except Exception:  # noqa: BLE001
                pass

    # ── internals ───────────────────────────────────────────────────────────

    def _build_claims(
        self, evidence: list[Evidence], conflicts: list[SourceConflict],
        mandate: WebResearchMandate, evidence_by_id: dict[str, Evidence],
    ) -> list[Claim]:
        from .web_support import _best_material_sentence, _has_injection

        sub_qs = [sq.question for sq in (mandate.subQuestions or []) if sq.question]
        claims: list[Claim] = []
        for ev in evidence[:20]:
            metric_span = ev.provenance.get("sourceSpan") if isinstance(ev.provenance, dict) else None
            snippet = _best_material_sentence(
                ev.rawText,
                query=mandate.question,
                sub_questions=sub_qs,
                metric_span=metric_span,
            )
            if not snippet:
                continue
            if _has_injection(snippet) or _has_injection(ev.rawText):
                claims.append(Claim(
                    id=None, text="", kind="UNCERTAINTY", evidenceIds=[ev.evidenceId],
                    status="UNSUPPORTED", confidence=0.0,
                    issues=["page content contained instruction-like text and was treated as untrusted data, not a finding"],
                ))
                continue
            claim = Claim(text=snippet, kind="FACT", evidenceIds=[ev.evidenceId])
            claims.append(verify_claim(
                claim, evidence_by_id, conflicts=conflicts,
                as_of=mandate.pointInTime, freshness=mandate.freshness,
            ))
        return [c for c in claims if c.text or c.issues]

    async def _set_state(self, status: ResearchStatus, state: ResearchState) -> None:
        status.state = state
        if self._store is not None:
            try:
                row = self._store.get_run(status.researchId)
                if row is not None:
                    self._store.save_run({**row, "state": state})
            except Exception:  # noqa: BLE001 - persistence must not break research
                pass
        await self._emit("webresearch.state", {"researchId": status.researchId, "state": state})

    async def _emit(self, event_type: str, data: dict[str, Any]) -> None:
        if self._emitter is None:
            return
        try:
            result = self._emitter.emit(event_type, data)
            if asyncio.iscoroutine(result):
                await result
        except Exception:  # noqa: BLE001 - telemetry must never break research
            pass


async def run_web_research(
    request: ResearchRequest, *, bridge: Any, store: Any = None, emitter: Any = None,
) -> EngineResult:
    engine = ResearchEngine(bridge=bridge, store=store, emitter=emitter)
    return await engine.run(request)


__all__ = [
    "ResearchEngine",
    "EngineResult",
    "run_web_research",
    "MAX_CONCURRENT_FETCHES",
    "MAX_CONCURRENT_SEARCHES",
    "request_cancel",
    "run_status",
    "schedule_background_research",
    "background_research_active",
    "_evidence_public",
    "_build_coverage",
    "_snapshot_delta",
]
