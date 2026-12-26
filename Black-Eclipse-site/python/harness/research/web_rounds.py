"""Adaptive multi-round execution for the web research engine.

Extracted from `web_engine.py` (module size ceiling). `execute_rounds` runs one
bounded multi-round research loop over the engine's ONE store/registry/emitter:
search by query kind, pre-fetch rank/dedupe, fetch/extract, cumulative
validation, durable round checkpoints, notes/gaps, status and optional reports.
"""

from __future__ import annotations

import asyncio
import hashlib
import time
from typing import Any, Optional

from .web_contracts import (
    Claim,
    Evidence,
    QueryPlan,
    ResearchGap,
    ResearchNote,
    ResearchPlan,
    ResearchRound,
    ResearchStatus,
    SourceConflict,
    WebResearchMandate,
)
from .web_engine import EngineResult, _diagnostic_category
from .web_sources import SourceFamily

MAX_CONCURRENT_FETCHES = 4
MAX_CONCURRENT_SEARCHES = 4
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
from .web_notes import build_notes
from .web_quality import compute_quality
from .web_pricing import CostLedger
from .web_graph import build_graph
from .web_sources import dedupe_news, make_source, rank_source, resolve_entity
from .web_support import (
    _build_coverage,
    _calculations_for,
    _calculation_claims,
    _research_type,
    _stop_reason,
    _synthesize,
)
from .web_verify import (
    build_citations,
    detect_conflicts,
    validate_citations,
)


def _now_iso() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def _round_from_row(row: dict[str, Any]) -> ResearchRound:
    payload = row.get("payload") if isinstance(row.get("payload"), dict) else {}
    data = {
        **payload,
        "roundIndex": row.get("roundIndex", payload.get("roundIndex", 0)),
        "state": row.get("state") or payload.get("state") or "PLANNED",
        "stopReason": row.get("stopReason") or payload.get("stopReason"),
        "startedAt": row.get("startedAt") or payload.get("startedAt"),
        "finishedAt": row.get("finishedAt") or payload.get("finishedAt"),
    }
    try:
        return ResearchRound(**data)
    except Exception:  # noqa: BLE001 - a malformed legacy row never breaks resume
        return ResearchRound(roundIndex=int(data.get("roundIndex") or 0), state="FAILED")


def _passages_for(text: str, *, max_passages: int = 8) -> list[dict[str, Any]]:
    passages: list[dict[str, Any]] = []
    raw = text or ""
    cursor = 0
    for idx, seg in enumerate(segment_markdown(raw, max_segments=max_passages * 2)):
        if len(passages) >= max_passages:
            break
        chunk = (seg.text or "").strip()
        if not chunk:
            continue
        start = raw.find(chunk[:120], cursor)
        if start < 0:
            start = raw.find(chunk[:120])
        if start < 0:
            start = cursor
        end = start + len(chunk)
        cursor = max(cursor, end)
        passages.append({
            "passageIndex": idx,
            "section": seg.section,
            "kind": seg.kind,
            "charStart": start,
            "charEnd": end,
            "text": chunk[:260],
        })
    return passages


def _conflict_id(research_id: str, conflict: SourceConflict) -> str:
    raw = f"{conflict.metric}|{conflict.period or ''}"
    return f"{research_id}_conf_{hashlib.sha256(raw.encode('utf-8')).hexdigest()[:12]}"


def _update_query_plans(
    mandate: WebResearchMandate, plan: ResearchPlan, round_index: int, policy: Any,
) -> list[QueryPlan]:
    base = list(plan.queryPlans) if plan.queryPlans else initial_query_plans(mandate, plan)
    out: list[QueryPlan] = []
    for idx, qp in enumerate(base[: max(1, int(policy.breadth))]):
        out.append(QueryPlan(
            id=f"u{round_index}q{idx}",
            query=qp.query,
            kind=qp.kind,
            subQuestionId=qp.subQuestionId,
            origin="update",
            priority=qp.priority,
            roundIndex=round_index,
        ))
    if not out and mandate.question:
        out.append(QueryPlan(
            id=f"u{round_index}q0", query=mandate.question[:300], kind="web",
            origin="update", priority=50, roundIndex=round_index,
        ))
    return out




async def execute_rounds(
    engine,
    mandate: WebResearchMandate,
    plan: ResearchPlan,
    *,
    hydrate: bool = False,
    skip_rounds: bool = False,
    refresh_update: bool = False,
) -> EngineResult:
    """Run adaptive bounded rounds for a mandate, reusing one evidence store."""
    research_id = mandate.researchId
    cancel = engine._cancel.setdefault(research_id, asyncio.Event())
    status = engine._status.setdefault(research_id, ResearchStatus(researchId=research_id))
    status.state = "SEARCHING"
    status.errors = []
    started = time.monotonic()
    errors: list[str] = []
    cost = CostLedger()
    search_diagnostics: list[dict[str, Any]] = []

    policy = effective_round_policy(
        mandate.depth,
        max_rounds=(mandate.maxRounds if mandate.maxRounds is not None else 1),
        breadth=mandate.breadth,
    )
    max_rounds = policy.max_rounds
    max_seconds = float(mandate.budget.get("maxSeconds", 120.0) or 120.0)
    deadline = started + max(1.0, max_seconds)
    max_cost = float(mandate.budget.get("maxCost", 1.0) or 0.0)

    row = engine._store.get_run(research_id) if engine._store is not None else None
    prior_rounds: list[ResearchRound] = []
    cumulative: list[Evidence] = []
    seen_urls: set[str] = set()
    notes_all: list[ResearchNote] = []
    note_ids: set[str] = set()
    if hydrate and engine._store is not None:
        prior_rounds = [_round_from_row(r) for r in engine._store.list_rounds(research_id)]
        for item in engine._store.list_evidence(research_id):
            try:
                ev = Evidence(**item)
            except Exception:  # noqa: BLE001 - skip malformed legacy rows
                continue
            cumulative.append(ev)
            if ev.sourceUrl:
                seen_urls.add(ev.sourceUrl)
        for nrow in engine._store.list_notes(research_id):
            try:
                note = ResearchNote(**{k: v for k, v in nrow.items() if k in ResearchNote.model_fields})
            except Exception:  # noqa: BLE001
                continue
            if note.noteId not in note_ids:
                note_ids.add(note.noteId)
                notes_all.append(note)
    rounds_out: list[ResearchRound] = list(prior_rounds)
    completed = {r.roundIndex for r in prior_rounds if r.state == "COMPLETE"}
    start_round = 0
    while start_round in completed:
        start_round += 1
    if refresh_update:
        last_index = max([r.roundIndex for r in prior_rounds] or [-1])
        start_round = last_index + 1
        max_rounds = max(max_rounds, last_index + 2)
    if skip_rounds:
        start_round = max_rounds
    if (
        hydrate and not skip_rounds and not refresh_update
        and start_round >= max_rounds and row is not None
        and row.get("state") in ("COMPLETED", "PARTIAL")
    ):
        status.state = row.get("state")
        return engine._result_from_store(research_id, mandate, plan, row, status)

    await engine._set_state(status, "SEARCHING")
    status.roundsTotal = max_rounds
    status.round = max([r.roundIndex for r in rounds_out] + [-1]) + 1 if rounds_out else 0
    admissible: list[Evidence] = []
    sources: list[dict[str, Any]] = []
    claims: list[Claim] = []
    citations: list[Any] = []
    citation_dicts: list[dict[str, Any]] = []
    conflicts: list[SourceConflict] = []
    coverage: dict[str, Any] = {}
    rejections: list[dict[str, Any]] = []
    families: list[SourceFamily] = []
    calculations: list[Any] = []
    entities: list[dict[str, Any]] = []
    relations: list[dict[str, Any]] = []
    gaps: list[ResearchGap] = []
    report: Optional[dict[str, Any]] = None

    def _evaluate(pool: list[Evidence]) -> dict[str, Any]:
        for ev in pool:
            enrichment = enrich_structured(ev.rawText or "")
            if enrichment:
                ev.structuredValue = enrichment["value"]
                ev.unit = enrichment.get("unit")
                ev.period = enrichment.get("period")
                if not isinstance(ev.provenance, dict):
                    ev.provenance = {}
                ev.provenance["metric"] = enrichment["metric"]
                ev.provenance["sourceSpan"] = enrichment.get("span")
                ev.claimText = enrichment["metric"]
        adm, rej = filter_admissible(pool, as_of=mandate.pointInTime, freshness=mandate.freshness)
        news_rows = [
            {
                "url": e.sourceUrl,
                "title": e.provenance.get("title") if isinstance(e.provenance, dict) else None,
                "text": e.rawText,
            }
            for e in adm
        ]
        deduped_rows, fams = dedupe_news(news_rows)
        syndicated_urls = {r["url"] for r in deduped_rows if r.get("syndicated")}
        src_rows: list[dict[str, Any]] = []
        entity = resolve_entity(mandate.question)
        entity_id = entity.entityId if entity else None
        for ev in adm:
            if entity_id and not ev.entityId:
                ev.entityId = entity_id
            source = make_source(
                ev.sourceUrl,
                title=(ev.provenance.get("title") if isinstance(ev.provenance, dict) else None),
                published_at=ev.publishedAt,
                content_hash_value=ev.contentHash,
            )
            ranking = rank_source(
                source,
                research_type=_research_type(mandate),
                relevance=1.0,
                published_at=ev.publishedAt,
                as_of=mandate.pointInTime,
            )
            src_row = {
                **source.model_dump(),
                "ranking": ranking["score"],
                "components": ranking["components"],
                "syndicated": ev.sourceUrl in syndicated_urls,
            }
            src_rows.append(src_row)
            if engine._store is not None:
                engine._store.save_source(src_row, research_id=research_id, ranking=ranking["score"])
                engine._store.save_evidence(ev.model_dump(), research_id=research_id)
        independent_count = sum(1 for s in src_rows if not s["syndicated"])
        confs = detect_conflicts(adm, research_id=research_id)
        for c in confs:
            if engine._store is not None:
                engine._store.save_conflict(
                    research_id, {**c.model_dump(), "id": _conflict_id(research_id, c)}
                )
        calcs = _calculations_for(adm)
        evidence_by_id = {e.evidenceId: e for e in adm}
        clms = engine._build_claims(adm, confs, mandate, evidence_by_id)
        clms.extend(_calculation_claims(calcs))
        for idx, claim in enumerate(clms):
            claim.id = claim.id or f"{research_id}_claim_{idx}"
            if engine._store is not None:
                engine._store.save_claim(research_id, {
                    "id": claim.id, "text": claim.text, "kind": claim.kind,
                    "status": claim.status, "confidence": claim.confidence,
                    "issues": claim.issues,
                })
                for eid in claim.evidenceIds:
                    engine._store.link_claim_evidence(claim.id, eid)
                engine._store.save_validation(research_id, claim.id, claim.status, claim.issues)
        cits = build_citations(clms, evidence_by_id, research_id=research_id)
        cit_dicts = [c.model_dump() for c in cits]
        if engine._store is not None:
            for c in cits:
                engine._store.save_citation(research_id, c.model_dump())
        cit_report = validate_citations(
            clms, cits, evidence_by_id,
            as_of=mandate.pointInTime, freshness=mandate.freshness,
            require_citations=mandate.citationsRequired,
        )
        cov = _build_coverage(mandate, adm, confs, independent_count, cit_report)
        quality = compute_quality(
            coverage=cov, sources=src_rows, evidence=adm, claims=clms,
            conflicts=confs, citation_report=cit_report, freshness=mandate.freshness,
        )
        cov["quality"] = quality
        cov["cost"] = cost.snapshot()
        ents, rels = build_graph(adm) if adm else ([], [])
        ent_dicts = [e.to_dict() for e in ents]
        rel_dicts = [r.to_dict() for r in rels]
        if engine._store is not None:
            for ent in ent_dicts:
                engine._store.save_entity(ent, research_id=research_id)
            for rel in rel_dicts:
                engine._store.save_relation(rel, research_id=research_id)
        return {
            "admissible": adm, "rejections": rej, "sources": src_rows, "families": fams,
            "conflicts": confs, "calculations": calcs, "claims": clms,
            "citations": cits, "citationDicts": cit_dicts, "citationReport": cit_report,
            "coverage": cov, "quality": quality, "entities": ent_dicts, "relations": rel_dicts,
            "independentCount": independent_count,
        }

    async def _finish_cancel() -> EngineResult:
        nonlocal admissible, sources, claims, citations, citation_dicts
        nonlocal conflicts, coverage, rejections, families, calculations, entities, relations, gaps
        status.state = "CANCELLED"
        status.stopReason = "cancelled_by_operator"
        snapshot_id = None
        if cumulative:
            try:
                state = _evaluate(cumulative)
                admissible = state["admissible"]
                sources = state["sources"]
                claims = state["claims"]
                citations = state["citations"]
                citation_dicts = state["citationDicts"]
                conflicts = state["conflicts"]
                coverage = state["coverage"]
                rejections = state["rejections"]
                families = state["families"]
                calculations = state["calculations"]
                entities = state["entities"]
                relations = state["relations"]
            except Exception:  # noqa: BLE001 - partial persistence never breaks cancel
                pass
        if engine._store is not None:
            engine._store.save_run({
                "researchId": research_id, "question": mandate.question,
                "state": "CANCELLED", "status": "cancelled_by_operator",
                "mandate": mandate.model_dump(), "plan": plan.model_dump(),
            })
            if cumulative:
                snapshot_id = engine._store.create_snapshot(research_id, {
                    "mandate": mandate.model_dump(), "plan": plan.model_dump(),
                    "sources": sources, "evidence": [e.model_dump() for e in admissible],
                    "claims": [c.model_dump() for c in claims], "citations": citation_dicts,
                    "conflicts": [c.model_dump() for c in conflicts], "coverage": coverage,
                    "rejections": rejections, "entities": entities, "relations": relations,
                    "rounds": [r.model_dump() for r in rounds_out],
                    "notes": [n.model_dump() for n in notes_all],
                    "gaps": [g.model_dump() for g in gaps],
                })
        await engine._emit("webresearch.cancelled", {"researchId": research_id})
        return EngineResult(
            researchId=research_id, status=status, mandate=mandate, plan=plan,
            evidence=admissible, sources=sources, claims=claims, citations=citation_dicts,
            conflicts=conflicts, coverage=coverage, rejections=rejections, families=families,
            calculations=calculations, snapshotId=snapshot_id, entities=entities,
            relations=relations, rounds=[r.model_dump() for r in rounds_out],
            gaps=[g.model_dump() for g in gaps], notes=[n.model_dump() for n in notes_all],
            questions=engine._questions(research_id),
        )

    # Hydrate coverage/conflicts for gap-driven planning before the first new round
    # when resuming or updating over already-stored evidence.
    if hydrate and cumulative:
        try:
            pre = _evaluate(cumulative)
            coverage, conflicts = pre["coverage"], pre["conflicts"]
            admissible = pre["admissible"]
            sources = pre["sources"]
        except Exception:  # noqa: BLE001
            pass

    for round_index in range(start_round, max_rounds):
        if cancel.is_set():
            return await _finish_cancel()
        await engine._set_state(status, "SEARCHING")
        if round_index == 0 and not refresh_update:
            round_queries = initial_query_plans(mandate, plan)
        elif refresh_update and round_index == start_round:
            round_queries = _update_query_plans(mandate, plan, round_index, policy)
        else:
            round_queries = next_round_queries(
                mandate, plan, coverage=coverage, conflicts=conflicts,
                rounds=rounds_out, round_index=round_index, policy=policy,
            )
            if refresh_update and round_index == start_round and not round_queries:
                round_queries = _update_query_plans(mandate, plan, round_index, policy)
        if not round_queries:
            status.stopReason = "no_new_queries"
            break

        rnd = ResearchRound(
            roundIndex=round_index, queries=round_queries, state="SEARCHING",
            startedAt=_now_iso(),
        )
        status.round = round_index + 1
        status.queriesPlanned += len(round_queries)
        if engine._store is not None:
            engine._store.save_round(research_id, {**rnd.model_dump(), "fetchedUrls": []})
        await engine._emit("webresearch.round_started", {
            "researchId": research_id, "round": round_index,
            "queries": [q.query for q in round_queries],
        })

        search_sem = asyncio.Semaphore(MAX_CONCURRENT_SEARCHES)

        async def _search_plan(qp: QueryPlan) -> list[dict[str, Any]]:
            if cancel.is_set() or time.monotonic() > deadline:
                return []
            async with search_sem:
                kind = qp.kind
                try:
                    response = await engine._registry.search(
                        qp.query, kind=kind, limit=8,
                        preference=mandate.budget.get("preferredProvider"),
                    )
                except Exception as exc:  # noqa: BLE001 - provider failure is data
                    errors.append(f"search {qp.query!r} failed: {exc}")
                    return []
                if response.status != "OK" and kind != "web":
                    try:
                        response = await engine._registry.search(
                            qp.query, kind="web", limit=8,
                            preference=mandate.budget.get("preferredProvider"),
                        )
                    except Exception as exc:  # noqa: BLE001
                        errors.append(f"search fallback {qp.query!r} failed: {exc}")
                        return []
                cost.record(response.provider or "", kind="query")
                search_diagnostics.extend(response.diagnostics or [])
                await engine._emit("webresearch.web_search", {
                    "query": qp.query, "results": len(response.results),
                    "provider": response.provider, "status": response.status,
                    "kind": kind, "round": round_index,
                })
                if response.status != "OK":
                    return []
                rows: list[dict[str, Any]] = []
                for r in response.results:
                    d = r.model_dump()
                    d.update({
                        "query": qp.query, "roundIndex": round_index, "kind": kind,
                        "queryId": qp.id, "origin": qp.origin,
                    })
                    rows.append(d)
                return rows

        batches = await asyncio.gather(
            *[_search_plan(qp) for qp in round_queries], return_exceptions=True,
        )
        raw_results: list[dict[str, Any]] = []
        seen_in_round: set[str] = set()
        for batch in batches:
            if isinstance(batch, Exception):
                errors.append(f"search batch failed: {batch}")
                continue
            for item in batch:
                url = item.get("url")
                if not url or url in seen_urls or url in seen_in_round:
                    continue
                seen_in_round.add(url)
                raw_results.append(item)
        status.queriesCompleted += len(round_queries)
        if cancel.is_set():
            rnd.state = "CANCELLED"
            rnd.stopReason = "cancelled_by_operator"
            rnd.finishedAt = _now_iso()
            rounds_out.append(rnd)
            if engine._store is not None:
                engine._store.save_round(research_id, {**rnd.model_dump(), "fetchedUrls": []})
            return await _finish_cancel()

        await engine._set_state(status, "EXTRACTING")
        budget_exhausted = False
        per_round_cap = max(2, policy.breadth * 2) if max_rounds > 1 else 10**9
        remaining_sources = max(0, mandate.maxSources - len(cumulative))
        if max_cost > 0 and cost.exact and cost.total >= max_cost:
            budget_exhausted = True
            candidates: list[dict[str, Any]] = []
            skipped: list[dict[str, Any]] = []
            await engine._emit("webresearch.budget_stop", {"reason": "maxCost", "estimatedCost": cost.total})
            errors.append(f"stopped: estimated cost {cost.total:.4f} reached budget {max_cost:.4f}")
        else:
            fetch_budget = min(
                int(mandate.budget.get("maxFetches", mandate.maxSources * 2)),
                remaining_sources,
                per_round_cap,
            )
            candidates, skipped = plan_fetches(
                raw_results,
                fetch_budget=max(0, fetch_budget),
                research_type=_research_type(mandate),
                requested_types=list(mandate.sourceTypes or []),
                existing_urls=set() if (refresh_update and round_index == start_round) else seen_urls,
                as_of=mandate.pointInTime,
            )
        fetched_urls_round: list[str] = []
        sem = asyncio.Semaphore(MAX_CONCURRENT_FETCHES)

        async def _one(item: dict[str, Any]) -> Optional[Evidence]:
            async with sem:
                if cancel.is_set():
                    return None
                fetched_urls_round.append(item["url"])
                result = await fetch(item["url"], bridge=engine._bridge)
                category = _diagnostic_category(result)
                if not result.ok and category in {
                    "javascript_only", "parse_failure", "unsupported_document", "paywalled",
                }:
                    outcome = await browser_extract(item["url"])
                    await engine._emit("webresearch.escalation", {
                        "url": item["url"], "category": category,
                        "ok": outcome.ok, "reason": outcome.reason,
                    })
                    if outcome.ok and outcome.text.strip():
                        result = FetchResult(
                            ok=True, url=outcome.url or item["url"], text=outcome.text,
                            title=outcome.title, status="OK", extraction="browser",
                        )
                if not result.ok:
                    await engine._emit("webresearch.page_fetch_failed", {
                        "url": item["url"], "error": result.error,
                    })
                    return None
                ev = fetch_to_evidence(
                    result, entity_hint=mandate.question,
                    published_at=item.get("publishedAt"),
                )
                if ev is not None:
                    if not isinstance(ev.provenance, dict):
                        ev.provenance = {}
                    ev.provenance.update({
                        "metric": None,
                        "query": str(item.get("query") or "")[:300],
                        "queryId": item.get("queryId"),
                        "roundIndex": round_index,
                        "kind": item.get("kind") or "web",
                        "origin": item.get("origin") or "initial",
                        "fetchScore": item.get("_fetchScore"),
                        "fetchRank": item.get("_fetchRank"),
                    })
                    passages = _passages_for(ev.rawText or "")
                    if passages:
                        ev.provenance["passages"] = passages
                return ev

        fetched = await asyncio.gather(*[_one(item) for item in candidates], return_exceptions=True)
        new_evidence: list[Evidence] = []
        existing_ids = {e.evidenceId for e in cumulative}
        for item in fetched:
            if isinstance(item, Evidence) and item.evidenceId not in existing_ids:
                existing_ids.add(item.evidenceId)
                cumulative.append(item)
                new_evidence.append(item)
            elif isinstance(item, Exception):
                errors.append(f"fetch/extract failed: {type(item).__name__}: {item}")
        seen_urls.update(fetched_urls_round)
        status.evidenceCount = len(cumulative)
        await engine._emit("webresearch.extracted", {
            "round": round_index, "count": len(new_evidence), "attempted": len(candidates),
        })
        if cancel.is_set():
            rnd.state = "CANCELLED"
            rnd.stopReason = "cancelled_by_operator"
            rnd.finishedAt = _now_iso()
            rounds_out.append(rnd)
            if engine._store is not None:
                engine._store.save_round(research_id, {
                    **rnd.model_dump(), "fetchedUrls": fetched_urls_round, "skipped": skipped[:10],
                })
            return await _finish_cancel()

        await engine._set_state(status, "VALIDATING")
        state = _evaluate(cumulative)
        admissible = state["admissible"]
        sources = state["sources"]
        families = state["families"]
        conflicts = state["conflicts"]
        calculations = state["calculations"]
        claims = state["claims"]
        citations = state["citations"]
        citation_dicts = state["citationDicts"]
        citation_report = state["citationReport"]
        coverage = state["coverage"]
        rejections = state["rejections"]
        quality = state["quality"]
        entities = state["entities"]
        relations = state["relations"]
        admissible_ids = {e.evidenceId for e in admissible}
        new_admissible_ids = [
            e.evidenceId for e in new_evidence if e.evidenceId in admissible_ids
        ]
        new_source_ids = sorted({
            e.sourceId for e in new_evidence if e.evidenceId in admissible_ids and e.sourceId
        })
        if new_admissible_ids:
            new_objs = [e for e in admissible if e.evidenceId in set(new_admissible_ids)]
            for note in build_notes(new_objs, mandate, round_index=round_index):
                if note.noteId not in note_ids:
                    note_ids.add(note.noteId)
                    notes_all.append(note)
                    if engine._store is not None:
                        engine._store.save_note(research_id, note.model_dump())
            await engine._emit("webresearch.notes_built", {
                "round": round_index, "count": len(new_admissible_ids),
            })
        if not notes_all and admissible:
            for note in build_notes(admissible, mandate, round_index=round_index):
                if note.noteId not in note_ids:
                    note_ids.add(note.noteId)
                    notes_all.append(note)
                    if engine._store is not None:
                        engine._store.save_note(research_id, note.model_dump())
        gaps = build_gaps(mandate, coverage, conflicts, plan)
        status.gaps = [g.model_dump() for g in gaps]
        if gaps:
            await engine._emit("webresearch.gap_identified", {
                "round": round_index, "count": len(gaps),
                "kinds": sorted({g.kind for g in gaps}),
            })
        engine._save_questions(mandate, plan, coverage, gaps)
        next_queries: list[QueryPlan] = []
        if round_index + 1 < max_rounds:
            next_queries = next_round_queries(
                mandate, plan, coverage=coverage, conflicts=conflicts,
                rounds=[*rounds_out, rnd], round_index=round_index + 1, policy=policy,
            )
        stop = stop_reason_for_round(
            coverage=coverage, round_index=round_index, policy=policy,
            elapsed_seconds=time.monotonic() - started, max_seconds=max_seconds,
            budget_exhausted=budget_exhausted,
            next_queries=(next_queries if round_index + 1 < max_rounds else []),
            new_evidence_count=len(new_admissible_ids),
        )
        if not stop and round_index == 0 and not admissible:
            stop = "provider_routes_unavailable"
        rnd.newEvidenceIds = new_admissible_ids
        rnd.newSourceIds = new_source_ids
        rnd.coverage = coverage
        rnd.stopReason = stop
        rnd.state = "COMPLETE"
        rnd.finishedAt = _now_iso()
        rounds_out.append(rnd)
        if engine._store is not None:
            engine._store.save_round(research_id, {
                **rnd.model_dump(), "fetchedUrls": fetched_urls_round, "skipped": skipped[:10],
                "nextQueries": [q.model_dump() for q in next_queries],
            })
        status.round = round_index + 1
        status.sourceCount = int(coverage.get("independentSources") or 0)
        status.evidenceCount = int(coverage.get("evidenceCount") or 0)
        status.claimCount = len(claims)
        status.citationCount = len(citations)
        status.conflictCount = len(conflicts)
        status.unresolvedConflicts = int(coverage.get("unresolvedConflicts") or 0)
        status.questionsAnswered = int(coverage.get("answeredQuestions") or 0)
        status.notesCount = len(notes_all)
        status.newSourcesThisRound = len(new_source_ids)
        status.qualityBand = quality.get("band")
        status.stopReason = stop
        status.progress = min(0.95, (round_index + 1) / max(1, max_rounds))
        await engine._emit("webresearch.round_completed", {
            "researchId": research_id, "round": round_index,
            "newSources": len(new_source_ids), "newEvidence": len(new_admissible_ids),
            "coverage": coverage.get("status"), "qualityBand": quality.get("band"),
            "stopReason": stop,
        })
        if cancel.is_set():
            return await _finish_cancel()
        if stop:
            status.stopReason = stop
            break

    # Final cumulative evaluation (also covers recompute-only updates).
    if cumulative or not coverage:
        await engine._set_state(status, "VALIDATING")
        final = _evaluate(cumulative)
        admissible = final["admissible"]
        sources = final["sources"]
        families = final["families"]
        conflicts = final["conflicts"]
        calculations = final["calculations"]
        claims = final["claims"]
        citations = final["citations"]
        citation_dicts = final["citationDicts"]
        citation_report = final["citationReport"]
        coverage = final["coverage"]
        rejections = final["rejections"]
        quality = final["quality"]
        entities = final["entities"]
        relations = final["relations"]
    else:
        quality = coverage.get("quality") or {}
        citation_report = {"ok": True, "issues": [], "coverage": 0.0}
    gaps = build_gaps(mandate, coverage, conflicts, plan) if coverage else gaps
    engine._save_questions(mandate, plan, coverage, gaps)

    await engine._set_state(status, "SYNTHESIZING")
    answer = _synthesize(mandate, sources, claims, conflicts, coverage, rejections, citation_report)
    final_state: ResearchState = (
        "COMPLETED" if coverage.get("status") == "COMPLETE"
        else ("PARTIAL" if admissible else "FAILED")
    )
    status.state = final_state
    status.progress = 1.0
    status.stopReason = status.stopReason or _stop_reason(coverage, mandate) if coverage else status.stopReason
    status.errors = errors
    status.sourceCount = int(coverage.get("independentSources") or 0)
    status.evidenceCount = int(coverage.get("evidenceCount") or 0)
    status.claimCount = len(claims)
    status.citationCount = len(citations)
    status.conflictCount = len(conflicts)
    status.unresolvedConflicts = int(coverage.get("unresolvedConflicts") or 0)
    status.questionsAnswered = int(coverage.get("answeredQuestions") or 0)
    status.notesCount = len(notes_all)
    status.qualityBand = (coverage.get("quality") or {}).get("band")
    status.gaps = [g.model_dump() for g in gaps]

    snapshot_id = None
    if engine._store is not None:
        engine._store.save_run({
            "researchId": research_id, "question": mandate.question,
            "state": final_state, "status": status.stopReason,
            "mandate": mandate.model_dump(), "plan": plan.model_dump(), "answer": answer,
        })
        snapshot_id = engine._store.create_snapshot(research_id, {
            "mandate": mandate.model_dump(), "plan": plan.model_dump(),
            "sources": sources, "evidence": [e.model_dump() for e in admissible],
            "claims": [c.model_dump() for c in claims], "citations": citation_dicts,
            "conflicts": [c.model_dump() for c in conflicts], "coverage": coverage,
            "rejections": rejections, "entities": entities, "relations": relations,
            "rounds": [r.model_dump() for r in rounds_out],
            "notes": [n.model_dump() for n in notes_all],
            "gaps": [g.model_dump() for g in gaps],
        })

    if mandate.reportMode in ("deterministic", "model"):
        report = await engine._build_report(
            mandate, claims, conflicts, coverage, citation_dicts,
            notes_all, gaps, snapshot_id=snapshot_id, mode=mandate.reportMode,
            model_settings=engine._model_settings,
            evidence=admissible,
        )
        status.reportReady = report is not None
        await engine._emit("webresearch.report_ready", {
            "researchId": research_id, "reportId": (report or {}).get("reportId"),
            "generatedBy": (report or {}).get("generatedBy"),
        })
    try:
        from ..artifacts.producers import register_research_report

        register_research_report(
            research_id=research_id, question=mandate.question, snapshot_id=snapshot_id,
            evidence=admissible, claims=claims, citations=citation_dicts,
            conflicts=conflicts, coverage=coverage, report=report,
        )
    except Exception:  # noqa: BLE001 - catalog registration is never fatal
        pass
    await engine._emit("webresearch.completed", {
        "researchId": research_id, "state": final_state,
        "coverage": coverage.get("status") if coverage else None,
    })
    return EngineResult(
        researchId=research_id, status=status, mandate=mandate, plan=plan,
        evidence=admissible, sources=sources, claims=claims, citations=citation_dicts,
        conflicts=conflicts, coverage=coverage, rejections=rejections, families=families,
        calculations=calculations, answer=answer, snapshotId=snapshot_id,
        entities=entities, relations=relations,
        rounds=[r.model_dump() for r in rounds_out],
        gaps=[g.model_dump() for g in gaps],
        notes=[n.model_dump() for n in notes_all],
        questions=engine._questions(research_id),
        report=report,
    )


