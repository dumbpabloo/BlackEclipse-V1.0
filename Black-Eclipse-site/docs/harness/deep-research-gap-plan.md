---
title: Deep Research Gap Analysis and Implementation Plan
status: Implemented
last-verified: 2026-12-21
---

# Deep Research Gap Analysis and Implementation Plan

**Who this is for:** the owner and the engineer who will implement the next
deep-research improvements in Eclipse.

**Status:** implemented (2026-12-21) — F1–F9 are in the working tree and covered
by `python/tests/test_web_deep_research.py` plus the existing web-research,
artifact and job-template suites. Multi-round defaults remain `maxRounds=1`
until the evaluation gate raises them; `/deep-research` and the tools opt in
explicitly. See `docs/harness/web-research-engine.md` for the current contract.
(`deep-research` in this document is the iterative,
multiple-source research capability; the earlier shorthand "gap research" is
treated as this same capability plus its gap/coverage analysis.)

**Inputs:**
- Offline REA of `dzhng/deep-research` (`1f8f3e2`, ~800 TS LOC) and
  `langchain-ai/open_deep_research` (`1b7d2e8`, ~2,360 Python LOC); full notes
  in `C:\Users\demo\Desktop\Deep Research REA.md`.
- Eclipse source: `python/harness/research/web_*.py`,
  `python/harness/routers/research.py`, `python/harness/jobs/templates.py`,
  `src/lib/research/*`, `src/components/screens/research/*`,
  `src/lib/harness/commands/*`, plus the existing tests and docs.

The governing rule is unchanged: **Eclipse's model reasons over evidence; the
model is never the source of truth.** Deep research makes planning and writing
more capable, not less evidence-bound.

---

## 1. What the reference implementations establish

| Capability | `dzhng/deep-research` | `langchain-ai/open_deep_research` | Why it matters for Eclipse |
|---|---|---|---|
| Explicit depth/breadth control | `depth` rounds, `breadth` queries, breadth halves each layer | `max_researcher_iterations`, `max_concurrent_research_units`, `max_react_tool_calls` | Makes cost and coverage deliberate instead of accidental |
| Adaptive loop | Follow-up questions + prior learnings drive the next search | Supervisor re-plans after each delegation; researcher reflects with `think_tool` | Stops one static query set from being called "deep research" |
| Clarify + brief | Follow-up questions before search | Structured `ClarifyWithUser` + persisted `research_brief` | Reduces wasted rounds and scope drift |
| Page compression | Trim/split pages to model context | Per-webpage summary + per-researcher citation-preserving compression | Keeps raw pages out of the reasoning context while preserving facts/sources |
| Model role separation | One model | Summarization / research / compression / writer models | Lets cheap models do cheap work and the strongest writer write the report |
| Final deliverable | Markdown report + source URL list | Structured cited report with token-limit retry/truncation | A deep run needs a report, not just a status summary |
| Failure tolerance | Empty branch returned | Retries, context trimming, error tool messages | Long runs must degrade honestly and continue where possible |

**What not to copy from them:** free-form model "learnings" without provenance,
model-written citations without validation, silent dropped branches, no
point-in-time/freshness/conflict model, or a second agent loop. Eclipse already
has stronger integrity machinery; deep research should add adaptive behavior on
top of it.

---

## 2. Eclipse baseline (what exists and why it is a strong base)

The current engine in `python/harness/research/` already provides:

- `web_contracts.py`: `Evidence` (five timestamps, `contentTrust=UNTRUSTED`),
  `Claim` statuses, `SourceConflict`, `Citation`, `ResearchRequest`,
  `WebResearchMandate`, `ResearchPlan`, `ResearchStatus`.
- `web_intent.py` / `web_planner.py`: deterministic intent and static template
  plan.
- `web_providers.py`: ordered search provider registry with bridge-backed
  web/news/academic/image/video connectors and fallback.
- `web_extract.py`: bridge fetch, browser escalation, untrusted boundary,
  markdown segmentation helpers, structured enrichment.
- `web_sources.py` / `web_freshness.py`: source typing, authority ranking,
  entity resolution, news-family dedup, point-in-time admissibility.
- `web_verify.py`: deterministic source comparison, conflict detection, claim
  verification, citation build/validation.
- `web_security.py`: untrusted-content boundary + URL/SSRF validation.
- `web_store.py`: `EvidenceStore` on `agent-memory.db` with runs, evidence,
  claims, citations, conflicts, validations, immutable snapshots, cross-run
  source/evidence links, knowledge graph.
- `web_engine.py`: bounded search/fetch pipeline, quality score, cancellation,
  background start, continue/update, snapshots, artifact report registration.
- `web_tools.py`, `routers/research.py`, Research screen, `/deep-research`
  command, scheduler templates.

These are the properties to preserve; the gaps below are about depth, not about
replacing the evidence layer.

---

## 3. Detailed gap register

Severity: **P0** = wrong behavior / blocks credible deep research; **P1** =
major capability gap; **P2** = important polish or scale gap.

### G-01 (P0) — The engine is single-pass, not iterative

**Evidence:** `web_engine.py:341` `execute_research` runs one
search → fetch → normalize → validate → coverage → synthesize pass. There is no
round loop, no second search batch, and no next query set derived from results.
`continue_research` (`:696`) and `update_research` (`:711`) re-run the same
persisted `ResearchPlan` from the beginning.

**Impact:** `/deep-research` only changes flags (`depth=deep`,
`crossValidationRequired=true`, `minSources=4`); it does not actually go deeper
than a standard run. Conflicts and unanswered subquestions cannot trigger more
research. The repository has strong evidence *validation* but only one evidence
*collection* pass.

**Feature:** F1 adaptive rounds.

### G-02 (P0) — Background `research_start` is accidentally budget-clamped by its 20 s tool timeout

**Evidence:** `web_tools.py:548` `research_start` calls `_request_from_args`
(`:708`) and `_budget_under_tool` (`:733`). `research_start` is declared with a
20,000 ms timeout and is not in `_LONG_RUNNING` (`:1229`). The registry sets
`ctx.tool_timeout_ms` to the effective call timeout (`tools.py:755`), so in real
dispatch `safe_seconds = max(5, 20 - 10) = 10` and `maxSources` is clamped to
`int(10 // 6) = 1`. Existing tests pass only because they call the handler with
`ctx.tool_timeout_ms` unset.

**Impact:** a background deep research run from the real tool path gets a ~10 s
budget and at most 1 fetched source, regardless of requested `maxTimeSeconds` or
`maxSources`. The tool's own timeout is not the background job's timeout.

**Feature:** F6 background correctness (fix before F1).

### G-03 (P0) — Background failures and cancellation are not durable/terminal

**Evidence:** `schedule_background_research` (`web_engine.py:86-117`) catches
every `Exception` with `pass`; if `execute_research` raises unexpectedly, the
task disappears from `_RUN_TASKS` while the persisted run row stays in a
non-terminal state with no `run.failed`/`webresearch.failed` event. Cancel is
only checked before extraction and at the start of each fetch
(`web_engine.py:405,428`); after extraction, a cancel waits for the entire
pipeline. `_finish_cancelled` (`:806`) writes a cancelled run row but no snapshot
of evidence collected so far. `_RUN_STATUS`/`_RUN_CANCELS` are process-global
in-memory maps, so a restart loses counts/progress; persisted rows store only
`state` on transitions (`_set_state` `:785`).

**Impact:** long deep runs can leave users with a permanently "running" row,
lose partial evidence on cancel/crash, and cannot resume from a round boundary.
`continue_research` after any interruption redoes everything.

**Feature:** F6 durable round checkpoints, terminal failure, safe cancellation.

### G-04 (P1) — No clarification or persisted research brief

**Evidence:** `ResearchRequest` has `userContext` (`web_contracts.py:337`) but
the engine never reads it; `WebResearchMandate` has no brief/briefHash.
`web_planner.plan_research` (`web_planner.py:167`) plans directly from the raw
question. `/deep-research` has `flags: []` (`command-registry.ts:857-877`) and
`command-handlers.ts:645-656` sends only the raw question + flags. The generic
`clarify` tool exists in agent prompts, but deep research does not use it as a
scope gate.

**Impact:** ambiguous questions (time window, entity, comparison set, deliverable
format) waste rounds and produce shallow/broad reports; there is no durable
"north star" to guide later rounds or the report writer.

**Feature:** F2 brief + clarify.

### G-05 (P1) — Planning is static and ignores gaps/conflicts/learnings

**Evidence:** `_TEMPLATES` in `web_planner.py:28-110`; `plan_research` selects a
fixed template list up to `_max_queries`. `_build_coverage` returns `unmet`
strings and `questionScores` (`web_engine.py:1019-1070`) but no next-round
planner consumes them. `_build_claims` (`web_engine.py:743`) does not emit
follow-up questions or learning notes. `ResearchPlan` has no query history or
round origin.

**Impact:** after round 1 there is no way to say "we found an unresolved FY2025
vs FY2024 revenue conflict" or "this subquestion has no primary source" and
search specifically for it.

**Feature:** F1/F4 gap-driven frontier generation.

### G-06 (P1) — `sourceTypes` does not route searches to the right connectors

**Evidence:** `web_engine.py:377` always calls
`self._registry.search(query, kind="web", ...)`. `ResearchRequest.sourceTypes`
is copied into the mandate (`:306`) but never used to choose `kind`. Separate
tools call `kind="news"`, `"academic"`, `"video"` (`web_tools.py:152,208,365`),
but the orchestrated engine does not. `web_planner` also has no source-type
query strategy.

**Impact:** academic queries do not use OpenAlex/Crossref/arXiv connector paths;
news queries do not use the news connector; primary/regulatory research lacks
targeted source-type queries. The engine is weaker than the individual tools it
already owns.

**Feature:** F3 source-type strategy + query routing.

### G-07 (P1) — Fetch candidates are unranked and not source-diverse

**Evidence:** after search, `candidates = raw_results[:min(fetch_budget,
mandate.maxSources * 2)]` (`web_engine.py:421`). `raw_results` is assembled in
query order across batches (`:365-400`); there is no pre-fetch ranking by
authority/source type/query relevance, no domain/source-family cap, and no
provenance linking an evidence item to the query/round that found it.

**Impact:** the first query's results can consume the fetch budget; high-authority
sources from later queries can be skipped; one domain can dominate the evidence
set; fetch budget is spent before ranking (authority ranking currently happens
only after fetch).

**Feature:** F3 fetch planner, domain/quota diversity, query/round provenance.

### G-08 (P1) — No passage-level extraction, research notes, or citation-preserving compression

**Evidence:** `fetch_to_evidence` (`web_extract.py:164`) stores the entire page
as one `Evidence`, with no segment/passage references. `segment_markdown`
(`web_extract.py:216`) exists but the engine does not use it. `_build_claims`
(`web_engine.py:743`) takes at most 20 evidence items and only one first
material sentence per item (`_first_material_sentence`); there is no notes layer.
`_synthesize` (`web_engine.py:1086`) is a fixed deterministic bullet summary,
not a report.

**Impact:** multi-page deep runs produce thin claim sets, long pages are raw
blobs, and there is no citation-anchored intermediate representation that
survives rounds or feeds a report writer without re-reading everything.

**Feature:** F4 research notes + passage locators.

### G-09 (P1) — Citation locators are coarse and evidence lacks query/round context

**Evidence:** `build_citations` (`web_verify.py:265`) builds `locator` from
optional `page` and `section`; `fetch_to_evidence` does not set section/page for
normal pages, and no quote/character span is stored. `Evidence.provenance` has
title/domain/extraction/publisher but no `query`, `round`, `rankScore`, or
passage index.

**Impact:** reports can cite a URL but cannot point to the supporting passage;
research sessions cannot answer "which query found this source?"; revalidation
and auditing are harder.

**Feature:** F4 passage metadata and citation locator; F3 query provenance.

### G-10 (P1) — No deep-research report writer, report API, report storage, or export

**Evidence:** `_synthesize` returns a deterministic status-style bullet answer.
`artifacts/producers.py:108` `register_research_report` renders an evidence
appendix/claims reference, not a model-assisted deep report; there is no
`WebResearchReport` row/table, no report route, no `research_report` tool, and
no report widget. `web_store.py` has run/evidence/claim/citation/conflict/
snapshot tables only.

**Impact:** a deep research run ends with a short status summary, not a
deliverable a researcher can read/export. The existing citation validation is
not applied to a generated narrative because no narrative exists.

**Feature:** F5 report builder + writer + artifact/API/UI.

### G-11 (P2) — `research_update(refresh=...)` ignores `refresh`; no update frontier or change policy

**Evidence:** `web_engine.py:711` accepts `refresh` but never uses it; it calls
`execute_research(mandate, plan)` with the same plan. `web_tools.py:702` passes
`refresh` from the tool. No comparison of changed sources against prior
evidence except the returned delta.

**Impact:** users cannot distinguish "refresh/recheck sources" from "re-run the
same search plan"; incremental research is not a real round/update mode.

**Feature:** F6 update semantics.

### G-12 (P2) — Sub-question state is not persisted or updated

**Evidence:** `WebResearchQuestion` table and `EvidenceStore.save_question` /
`list_questions` exist (`web_store.py:43,356,369`), but the engine never calls
`save_question`; `WebResearchQuestion` rows are only created by tests/graph
nodes. `SubQuestion.answered` / `notes` are never updated. Coverage is recomputed
from `Evidence` at the end and only counts `answeredQuestions`.

**Impact:** per-question progress cannot be shown or resumed; a later round
cannot know which subquestion is still open and why; UI cannot show a gap card
per subquestion.

**Feature:** F1/F6 round/question ledger; F8 UI gaps.

### G-13 (P2) — Deep UI/commands/scheduler are thin wrappers over the single pass

**Evidence:**
- Research screen `StartFormWidget` (`research-widgets.tsx:104-169`) exposes
  only Quick/Standard/Deep depth, primary checkbox, cross-validate checkbox; no
  FINANCIAL/FORENSIC, max sources/queries/rounds/breadth, brief/preview, report
  mode.
- `RESEARCH_WIDGETS` (`research-widgets.tsx:450-458`) has runs, form, status,
  evidence, claims, conflicts, schedule, graph — no sources table, citations
  table, rounds/gaps timeline, notes, report, or continue/update/report actions.
  `research-client.ts` has start/list/detail/status/cancel/continue but no
  update/report/brief endpoints; `use-research-screen.ts` only polls status.
- `/deep-research` `flags: []` and handler only maps depth/cross-validation;
  `/research` has `--depth` only in handler.
- Job templates `deep-research-brief`, `competitor-watch`,
  `research-topic-digest` (`jobs/templates.py:208-269`) are generic objective
  prompts, not calls to a multi-round research contract; a model may answer
  without invoking research tools.

**Impact:** users cannot configure, observe, resume, or export deep research;
scheduled "deep research briefs" are not guaranteed to run deep research.

**Feature:** F8 UI/commands/scheduler; F1/F5 APIs.

### G-14 (P2) — Model roles and model cost are absent from research budgets

**Evidence:** `ResearchRequest` has no model role/policy fields; engine makes no
model calls today. `web_pricing.CostLedger` (`web_pricing.py`) accounts only
search/fetch provider estimates. `WebResearchMandate.budget` has
`maxQueries/maxFetches/maxSources/maxSeconds/maxCost` but no model-call/token
budget. `ToolContext.model_settings` exists (`tools.py:244`), and
`one_shot_text` exists (`coding_runtimes/native.py:248`), so the plumbing for
existing-model use is present but not wired into research.

**Impact:** future query/notes/report model roles have no bounded budget,
provenance, or honest cost disclosure; background runs need careful credential
resolution without persisting secrets.

**Feature:** F7 model policy/budget.

### G-15 (P2) — No deep-research evaluation corpus or round-level observability

**Evidence:** tests are single-pass happy-path/edge tests
(`test_web_research_unit.py`, `test_web_research_integration.py`,
`test_web_research_tools.py`, `test_web_research_api.py`,
`test_web_research_hardcore.py`). Engine events are mostly state/search/
extracted/completed; no round, gap, note, or report events. `ResearchStatus` has
no round/quality/gap fields. There is no benchmark for coverage gain per round,
citation validity, or cost.

**Impact:** changes to depth defaults/writer models cannot be measured or
regressed; "deep" would be judged by prompt impression rather than evidence.

**Feature:** F9 evaluation + telemetry.

### G-16 (P2) — Existing `ResearchEngine`/store docs under-describe these gaps

**Evidence:** `docs/harness/web-research-engine.md` documents one-pass behavior
and says "no second loop"; it does not define a round/brief/notes/report
contract. The plan adds a new owner doc (`docs/harness/deep-research-gap-plan.md`)
and later updates `web-research-engine.md` when code lands.

---

## 4. New features to add (feature list)

| ID | Feature | Priority | Primary value |
|---|---|---|---|
| F1 | Adaptive deep-research rounds (+ gap/conflict-driven frontier, breadth decay, round ledger) | P0 | Turns one pass into genuine deep research |
| F2 | Research brief + clarifying questions (+ optional model extraction) | P1 | Scope correctness, fewer wasted rounds |
| F3 | Source-type strategy + ranked/diverse fetch planner | P1 | Better sources per fetch dollar/time |
| F4 | Passage extraction + citation-anchored research notes/digests | P1 | Dense reasoning without losing evidence/citations |
| F5 | Structured cited report builder/writer + report artifact/API/UI | P1 | Deliverable report rather than bullet status |
| F6 | Durable background round checkpoints, failure/cancel/update correctness | P0 | Reliable long-running deep jobs |
| F7 | Research model roles + token/cost budget policy | P2 | Cost control and role separation |
| F8 | Deep Research UI/commands/scheduler upgrades | P2 | Users can configure/resume/read/export |
| F9 | Deep-research evaluation corpus + round telemetry | P1 | Prove quality and prevent regressions |
| F10 | Optional isolated sub-question passes (only if eval requires) | P2 | Isolated contexts without adding a second agent loop |

---

## 5. Detailed feature designs

### F1 — Adaptive deep-research rounds

**Goal:** one deep run performs N bounded rounds inside the existing
`ResearchEngine`, reusing the ONE `EvidenceStore`, ONE provider registry, ONE
emitter and ONE deployment budget. No second graph/agent loop.

**New pure module `python/harness/research/web_deep.py`:**

- `RoundPolicy` (from depth/intent):
  - `QUICK`: 1 round, breadth 2
  - `STANDARD`: 1–2 rounds, breadth 3–4
  - `DEEP`: 3 rounds, breadth 4
  - `FINANCIAL`: 2 rounds, breadth 4
  - `FORENSIC`: 4 rounds, breadth 5
  - hard caps (`maxRounds <= 8`, `breadth <= 12`) regardless of request.
- `ResearchGap` structured gap:
  `{kind: "unanswered_subquestion" | "unresolved_conflict" | "missing_primary" | "missing_source_type" | "freshness", subQuestionId?, metric?, period?, detail, priority}`.
- `next_round_queries(mandate, plan, coverage, conflicts, evidence, priorRounds)`:
  - start from structured gaps + remaining `subQuestions`;
  - for conflicts: query distinguishing terms e.g. `"{entity} {metric} {period} primary filing"` (bounded, sanitized);
  - for missing primary/source type: choose source-type-appropriate query template (SEC/IR/Gov/Academic);
  - for unanswered subquestion: use question terms or original subquestion with `sourceType` kind;
  - dedupe normalized query strings (hash set across all rounds);
  - enforce breadth and per-round max new queries;
  - deterministic; optional later model refinement returns only candidate query
    strings, validated/deduped by the same function (fail-closed to deterministic).
- `should_stop(coverage, quality, rounds_done, policy, budget_remaining, new_queries)`:
  stop on COMPLETE / quality threshold / `maxRounds` / time/cost/query budgets /
  no new queries / no new evidence; return a `stopReason` from a closed set.

**Contracts (`web_contracts.py`, additive):**

```python
class QueryPlan(BaseModel):
    id: str
    query: str
    kind: Literal["web", "news", "academic", "video"]
    subQuestionId: Optional[str] = None
    origin: Literal["initial", "gap", "conflict", "follow_up", "update"] = "initial"
    priority: int = 50
    roundIndex: int = 0

class ResearchRound(BaseModel):
    roundIndex: int
    queries: list[QueryPlan] = []
    state: Literal["PLANNED", "SEARCHING", "EXTRACTING", "VALIDATING", "COMPLETE", "CANCELLED", "FAILED"] = "PLANNED"
    newSourceIds: list[str] = []
    newEvidenceIds: list[str] = []
    coverage: dict[str, Any] = {}
    stopReason: Optional[str] = None
    startedAt/FinishedAt: Optional[str] = None

class ResearchGap(BaseModel): ...
```

Add to `ResearchRequest`:
`maxRounds: int = 1` (bounds 1..8), `breadth: int = 4` (bounds 1..12),
`reportMode: Literal["none", "deterministic", "model"] = "none"`,
`brief: Optional[ResearchBrief] = None` (F2), `maxModelCalls: int = 0`,
`modelRoles: dict[str, str] = {}` (F7).

Add to `WebResearchMandate`: `brief`, `briefHash`, `roundPolicy`,
`maxRounds`, `breadth`, `modelPolicy` (no credentials), `reportMode`.

Add to `ResearchStatus`:
`round`, `roundsTotal`, `queriesPlanned`, `queriesCompleted`, `newSourcesThisRound`,
`notesCount`, `reportReady`, `qualityBand`, `gaps: list[ResearchGap]` (bounded).

Add to `EngineResult`: `rounds: list[ResearchRound]`,
`gaps: list[ResearchGap]`, `notes: list[ResearchNote]`, `reportId: Optional[str]`.

**Engine flow (`web_engine.execute_research`):**

1. Hydrate cumulative state from persisted rounds/evidence when resuming:
   `seen_urls`, `seen_queries`, `evidence` by id, prior `rounds`.
2. For `roundIndex = resume_round .. maxRounds`:
   - emit `webresearch.round_started`;
   - derive queries for round 0 from `plan.queries` (converted to `QueryPlan`);
     later rounds from `next_round_queries(...)`; if empty, stop
     `no_new_queries`;
   - search by query `kind` concurrently (`asyncio.Semaphore`), collect results
     with query/round/kind metadata;
   - fetch-plan + fetch only unseen URLs; extract evidence; freshness/point-in-time
     filter; merge by `evidenceId` (idempotent `EvidenceStore.save_evidence`);
   - recompute sources, families, graph, conflicts, calculations, claims,
     citations, coverage, quality over cumulative admissible evidence;
   - persist round row (`WebResearchRound` table) + run progress state before any
     next round;
   - emit `webresearch.round_completed` with `{roundIndex, queries, newSources,
     newEvidence, coverage, qualityBand, stopReason?}`;
   - stop if `should_stop(...)`.
3. Synthesize deterministic answer; build report if `reportMode != "none"` (F5);
   create final immutable snapshot containing `rounds`, `gaps`, `notes`, report
   reference; mark COMPLETED/PARTIAL/FAILED honestly; emit completed/failed.

**Backward compatibility:** `maxRounds` defaults to 1, so every existing
`ResearchRequest` and test follows the old one-pass path; depth-derived
multi-round defaults are enabled only after F9 eval gate (or by explicit
`maxRounds` / `/deep-research` flag).

**Events (closed additive vocabulary):**
`webresearch.round_started`, `webresearch.round_completed`,
`webresearch.round_failed`, `webresearch.gap_identified`,
`webresearch.notes_built`, `webresearch.report_ready`.

**Tests:** new `python/tests/test_web_deep_research.py` with deterministic fake
bridge/search provider:
- round 1 gap → round 2 query contains missing metric/period/subquestion;
- breadth decay from depth policy;
- duplicate query/URL filtered;
- stop on coverage COMPLETE, maxRounds, time, cost, no new queries, cancel;
- crash/continue resumes at round boundary without refetching completed URLs;
- all evidence/claims/citations remain valid across rounds; point-in-time
  excludes late sources every round;
- `maxRounds=1` preserves existing snapshots/tests (additive fields only).

**Acceptance gate:** `/deep-research` with fixture results performs round 2
only when gaps exist; no existing web-research test regresses; round events and
status fields observable via `/research/web/{id}/status`.

---

### F2 — Research brief + clarification

**Module `python/harness/research/web_brief.py`:**

- `ResearchBrief`:
  `question`, `scope`, `entities: list[str]`, `timeWindow`, `pointInTime`,
  `deliverable: Literal["answer", "brief", "report"]`, `sourceRequirements`,
  `constraints`, `openQuestions`, `version`, `hash`.
- `derive_brief(question, request, prior_context=None, model_text=None)`:
  deterministic extraction from question + `userContext` + explicit request
  fields; only set values actually supplied; unset = `None` / `"unspecified"`.
  Optional model extraction uses existing `one_shot_text` (tool-less, bounded
  JSON) but result is sanitized/validated and can only add non-authoritative
  scope hints; `briefHash` covers canonical JSON.
- `clarity_questions(brief, question)`: deterministic ambiguity rules:
  missing time window for time-sensitive questions, ambiguous entity/company,
  comparison targets, deliverable format; return at most 3 questions.
- `apply_brief_answers(brief, answers)`: creates updated immutable brief version.

**API / tools / commands:**
- `POST /research/web/plan` (and `research_plan` tool) returns `brief`,
  `briefHash`, `questions` (empty if clear) and plan; no retrieval yet.
- `ResearchRunBody` accepts optional `brief` / `briefAnswers`; server derives/
  merges and persists it in mandate.
- Agent prompt (`prompts.py`) and `deep-research` skill updated: for ambiguous
  deep questions, call `clarify` with the plan's questions before
  `research_start`; for clear questions proceed.
- UI: New Research widget can show "Check scope" card with questions and
  Brief summary; a checkbox "Start now without clarification" for explicit
  bypass. `/deep-research` can receive `--brief` JSON or interactive answers;
  do not hard-block scripted/automation use.

**Tests:** deterministic brief/hash; ambiguous vs clear; unstated fields not
invented; answers update scope; planner/report consume brief; model failure
falls back to deterministic brief.

---

### F3 — Source-type strategy + fetch planner

**Planner changes (`web_planner.py`):**
- Query templates gain `kind` and optional `sourceTypes` target. Financial
  queries target official filing/IR/financial data; academic target academic;
  current/news target news; learning target video/course/docs. For each planned
  query, assign `QueryPlan.kind` (`web` default; `academic` when academic
  connector relevant; `news` for news/current event; fallback `web` if connector
  unavailable). Include primary-source targeted queries for financial/legal
  intents when `primarySourcesRequired` or intent requires.
- Add primary-source templates e.g. `"{entity} SEC 10-K annual report {year}"`,
  `"{entity} investor relations earnings transcript"` (bounded).
- Expose planned query list in `ResearchPlan.queries` (existing) and
  `ResearchPlan.queryPlans` (additive).

**Engine search routing (`web_engine.py`):**
- Search each query with `kind=query.kind`; on `UNAVAILABLE` for non-web kind,
  retry once as `kind="web"` with query suffix (matching existing tool
  fallback); record provider/diagnostics/query provenance.
- Preserve `query` / `roundIndex` / `origin` on raw results and on fetched
  `Evidence.provenance` (bounded strings); `fetch_to_evidence` accepts optional
  `query`, `round_index`, `kind`, `rank_score`.

**New `web_fetch_planner.py` (or pure functions in `web_sources.py`):**
- `score_candidate(result, mandate, query_plan, round)`:
  authority/source type match, query relevance (title/snippet overlap/rank),
  freshness, domain/URL quality; reuse `rank_source`/`classify_source_type`.
- `plan_fetches(results, mandate, *, fetch_budget, existing_urls, domain_cap=2)`:
  dedupe canonical URLs, rank, enforce per-domain cap and per-source-type quota
  (e.g., at least one primary when required; no single domain > cap), keep
  query/round provenance; return top `fetch_budget`.
- Record skipped reasons in diagnostics (`evidence` or event payload) so why a
  source was not fetched is inspectable.

**Tests:** query kind mapping; fallback when connector unavailable; pre-fetch
ranking chooses high-authority source; domain cap/diversity; no duplicate URL
across rounds; provenance includes query/round.

---

### F4 — Passage extraction + research notes/digests

**Contract (`web_contracts.py`):**

```python
class ResearchNote(BaseModel):
    noteId: str
    researchId: str
    roundIndex: int = 0
    kind: Literal["finding", "conflict", "gap", "question", "uncertainty"] = "finding"
    text: str                       # bounded derived text, never authority
    evidenceIds: list[str] = []
    confidence: float = 0.0
    provenance: dict[str, Any] = {} # {"method":"deterministic|model","model":...,"span":...}
    contentHash: str
    createdAt: str
```

**Passage extraction (`web_extract.py`):**
- Use existing `segment_markdown` in `fetch_to_evidence`/engine to produce
  bounded passages (`segmentIndex`, `section`, `charStart`, `charEnd`,
  `heading`, `text` preview) in `provenance["passages"]` (bounded count/size)
  and preserve `rawText` full. Do not replace raw evidence.
- `Evidence` remains one content-addressed row per page (stable IDs unchanged)
  or optionally add `passageId` provenance references; keep full rawText.

**`web_notes.py`:**
- `build_notes(evidence, mandate, round_index, model=None)`:
  - deterministic fallback: for each evidence (bounded max e.g. 40/round),
    extract material sentences + structured value/period/metric from segments;
    create `finding` notes with `evidenceIds=[ev.evidenceId]` and passage
    locator; create `uncertainty` note if injection-like content detected
    (`UntrustedContentBoundary`/`web_security`).
  - optional model pass: bounded prompt over evidence excerpts + query/gaps;
    require JSON items with `text` + `evidenceIds`; validate all ids exist;
    reject items without known evidence; scan for injection/unsafe content;
    keep max N notes/round/max chars; if model/provider unavailable or fails,
    deterministic notes remain and `provenance` says deterministic.
  - deterministic dedupe by `contentHash`; never promote note to `Claim`
    without `verify_claim`.
- Persist notes in `WebResearchNote` table (`researchId`, `noteId`, round, kind,
  text, evidenceIds, confidence, provenance, contentHash, createdAt) and include
  bounded notes in snapshot/result. Add `EvidenceStore.save_note/list_notes`.

**Citation locator upgrade (`web_verify.build_citations`):**
- Optional `quote` (≤240 chars excerpt verified to exist in rawText),
  `section`, `page`, `passageIndex`, `charStart/End` where available. Add
  optional fields to `Citation` (backward compatible). `validate_citations`
  checks quote exists in evidence rawText when present.

**Tests:** segmented passages; deterministic notes only reference real evidence;
model note with unknown evidence id dropped; injection text not laundered;
fallback on model failure; note hash stable; citation locator/quote validation.

---

### F5 — Structured cited report builder / writer + artifact/API/UI

**Module `python/harness/research/web_report.py`:**

```python
class ResearchReport(BaseModel):
    reportId: str
    researchId: str
    snapshotId: Optional[str] = None
    version: int = 1
    title: str
    objective: str
    executiveSummary: str
    sections: list[ReportSection]  # {heading, paragraphs, claimIds, evidenceIds, citationIds}
    conflicts: list[dict[str, Any]] = []
    gaps: list[dict[str, Any]] = []
    limitations: list[str] = []
    citations: list[dict[str, Any]] = []
    coverageStatus: str
    generatedBy: Literal["deterministic", "model"] = "deterministic"
    contentHash: str
    validation: dict[str, Any] = {}
    createdAt: str
```

- `build_deterministic_report(mandate, claims, conflicts, coverage, citations,
  notes, brief)`: always succeeds; sections: Objective/Scope, Verified findings
  grouped by subquestion, Calculations, Conflicts (status + explanation),
  Gaps & limitations (from coverage `unmet`/`ResearchGap`), Sources/citations
  with locators; only `SUPPORTED`/`CALCULATED` findings in main claims;
  partial/unsupported/contradicted clearly separated; no fabricated prose.
- `build_model_report(..., model_settings)`:
  - uses existing `one_shot_text`/`ModelRuntime` only (no new client); input is
    the verified claims + citations + notes (with evidence IDs) + brief; JSON
    structured output constrained to headings/paragraphs/citation IDs;
  - post-check: every material sentence/paragraph must reference known
    citation/claim/evidence IDs; unknown IDs cause drop/annotate or fallback to
    deterministic report; run `validate_citations` on generated claims; scan for
    prompt-injection text; cap sections/paragraphs/chars/tokens; on token limit
    truncate findings progressively and retry (bounded); on any failure return
    deterministic report with `generatedBy="deterministic"` and reason;
  - never writes a new fact not present in claims/evidence; if unsupported
    statement cannot map, omit or mark `UNCERTAINTY` (do not present as fact).
- Storage: additive `WebResearchReport` table (`reportId`, `researchId`,
  `snapshotId`, `version`, `contentHash`, `payload` JSON, `createdAt`);
  idempotent upsert by `(researchId, snapshotId, version)`.
- API/tools:
  - `POST /research/web/{id}/report` (operator-gated; generate/regenerate,
    body `{mode: "deterministic"|"model", regenerate?: bool}`); `GET
    /research/web/{id}/report` returns latest; include `report` in run detail
    only bounded/ref? Return report separately to keep run payload bounded.
  - `research_report` agent tool (registered in `WEB_RESEARCH_TOOLS`, read-only
    `permission="read"`, long_running if model mode; schema `{research_id,
    mode?}`).
- Artifact Center: extend `register_research_report` to accept optional
  generated report content/id; write `research-report-{id}.md` with report
  sections + evidence appendix; idempotent key includes snapshot+report hash;
  no duplicate evidence copies. Keep existing appendix registration for callers
  without report.
- UI (F8): `research-report` widget renders summary/sections/citations/gaps,
  download/copy Markdown, regenerate deterministic/model when operator; report
  tab in run detail maybe reuse `Markdown` component/response renderer.

**Tests:** deterministic report claims/citations/conflicts/gaps; model writer
with scripted fake `one_shot_text` produces only known citation IDs; unknown
citation rejected/annotated; prompt-injection note not executed; token-limit/
failure fallback; report table idempotency; artifact registration idempotent;
report route operator gate.

---

### F6 — Durable background rotation, cancellation, recovery, update

**Fix P0 defects first:**
1. `research_start` budget: add `background: bool = False` to
   `_request_from_args`; for background skip `_budget_under_tool` (or use
   `background_budget` with hard ceiling from mandate, e.g., max 1800s) so the
   20s handler timeout never clamps the background task. Add regression test
   invoking via `ToolRegistry` with `ctx.tool_timeout_ms=20_000` and asserting
   requested maxTimeSeconds/maxSources survive.
2. `schedule_background_research`: on `Exception`, persist terminal
   `FAILED` with sanitized error (`webresearch.failed` event + run row), never
   leave non-terminal. Keep snapshot/cancel cleanup.
3. Check cancel after each await boundary (search batch, fetch/extract, round
   evaluation) and at round boundaries. `_finish_cancelled` persists partial
   evidence snapshot (and report? no; partial snapshot + canceled state).
4. Persist progress/counts on every state/round boundary, not only state.
   `ResearchEngine.status` hydrates from store (`WebResearchRun` + latest
   `WebResearchRound`) when in-memory map is absent.

**New durable storage (`web_store.py`, additive CREATE TABLE IF NOT EXISTS):**
- `WebResearchRound` (`researchId`, `roundIndex`, `state`, `stopReason`,
  `queries` JSON, `newSourceIds` JSON, `newEvidenceIds` JSON, `coverage` JSON,
  `quality` JSON, `startedAt`, `finishedAt`, primary key `(researchId,
  roundIndex)`).
- `WebResearchNote` and `WebResearchReport` per F4/F5.
- Existing `WebResearchQuestion` wired: `save_question` on mandate creation and
  after each round (answered based on coverage per-subquestion scores; update
  notes/evidence ids); `list_questions` feeds status/UI/UI gap cards.
- Ensure `EvidenceStore` schema init runs `_SCHEMA` each startup idempotently;
  add helper `_ensure_schema`/tables if not already; old DBs remain readable.

**Resume/update semantics:**
- `continue_research(research_id)`: load latest round row; if last round
  completed, resume at next round index; if incomplete, rerun that round with
  saved seen URL/query/evidence sets. If run is terminal completed and no new
  rounds requested, return existing result (or return `ALREADY_COMPLETE`) rather
  than silently redoing.
- `update_research(research_id, refresh=True)`: if `refresh` false, recompute
  from stored evidence/plan for a new snapshot/round; if `refresh` true, start a
  new round/update with fresh search frontier, compare delta against previous
  snapshot, preserve previous snapshot/evidence (non-destructive). `refresh`
  actually changes behavior (G-11).
- Add `research_resume`/`continue` state to `ResearchStatus`; `_RUN_TASKS`
  cleanup only after terminal persist.

**Tests:** background exception leaves failed row/event; cancel during
extraction persists partial snapshot; restart simulation (new engine with same
store, empty `_RUN_STATUS`) status/resume reads persisted round; continue after
round 1 starts round 2, does not refetch round-1 URLs; update refresh true vs
false behavior; question rows populated and answered updated.

---

### F7 — Model roles, cost, and budget policy

**Policy contract:**
- `ResearchRequest.maxModelCalls: int = 0` (0 = deterministic mode; or explicit
  per report/notes), `maxModelTokens: Optional[int]`; `modelRoles: dict[str,
  str]` mapping closed keys `"query" | "notes" | "report"` to existing task
  profile names (e.g. `"background_task"`, `"financial_research"` or model
  aliases — validate against existing `ModelRuntime` task/profile resolver,
  reject unknown keys/tasks).
- Never persist credentials/API keys in mandate, snapshots, or report; for
  synchronous tools use `ctx.model_settings` (already on `ToolContext`);
  background tasks receive a non-persisted resolver/callback (reuse
  `model_credentials.py` / service model-settings resolution or fail closed to
  deterministic mode if credentials unavailable). Record only provider/model
  name/digest (secret-free) in provenance/events.
- Extend `web_pricing`/budget ledger to record model calls/tokens/cost when the
  runtime reports usage; unknown pricing is `UNKNOWN`/disclosed, never zero.
  Enforce `maxModelCalls`/`maxTimeSeconds`/`maxCost` before each optional model
  call; a skipped model call leaves deterministic path and records reason.

**Tests:** unknown role rejected; model call capped; credential never serialized
in mandate/snapshot; fallback to deterministic on missing model settings;
cost ledger records usage/unknown; existing synchronous/bridge tests unaffected
(default maxModelCalls=0).

---

### F8 — UI, commands, scheduler

**`src/lib/research/research-client.ts` / `use-research-screen.ts`:**
- `StartResearchInput`: add `maxRounds`, `breadth`, `reportMode`, `brief?`,
  `primarySourcesRequired`, `citationsRequired`, `maxTimeSeconds`, `maxQueries`,
  `maxSources`, `crossValidationRequired`, `freshness`, `pointInTime`.
- Types: `ResearchStatusView` add rounds/queries/newSources/gaps/quality/report
  fields; `ResearchRunDetail` add `questions`, `rounds`, `notes`, `report?`;
  add `getResearchBrief/plan`, `updateResearch`, `getResearchReport`,
  `generateResearchReport`, `continueResearch`.
- polling hook handles all new status fields; no new polling path.

**Widgets (`research-widgets.tsx`):**
- `StartFormWidget`: depth select includes QUICK/STANDARD/DEEP/FINANCIAL/
  FORENSIC; inputs for max sources/queries/rounds/breadth/time budget; brief/
  clarification check and "preview plan" showing questions/brief/query list;
  report mode checkbox (`Deterministic`/`Model`/`None`); optional background
  start (existing).
- New `research-rounds` widget: round timeline with queries, new source count,
  new evidence count, gaps closed/remaining, state/stopReason.
- New `research-report` widget: report sections/summary, citations/conflicts/
  gaps, generate/regenerate button (operator-gated), copy/download Markdown.
- New `research-sources` widget (or extend Evidence table): domains, source
  types, authority/ranking, published/retrieved dates, query/round origin,
  citations.
- New `research-questions`/gaps widget: per-subquestion answered/evidence count,
  unresolved conflicts/gaps; "Research deeper" button calls `updateResearch`
  with explicit rounds.
- `AnswerWidget`: show round progress/quality/gaps/limitations, continue/
  update/report buttons; keep honest unavailable states.
- Add i18n keys if widgets use `t` (or keep existing hardcoded copy consistent;
  new copy should be plain-language, no mechanism jargon).

**Commands (`command-registry.ts`, `command-handlers.ts`):**
- `/deep-research` flags: `--depth`, `--rounds`, `--breadth`, `--max-sources`,
  `--report`/`--no-report`, `--no-clarify`; pass to `/api/research/run`/`start`.
  Default deep flags are gated by F9 eval; initially explicit flags can enable
  rounds while default deep remains 1 unless configured.
- `/research` remains normal depth; `/web` and `/read` unchanged.

**Scheduled research (`jobs/templates.py`):**
- Extend `deep-research-brief`, `competitor-watch`, `research-topic-digest`
  parameters with optional `depth`, `rounds`, `reportMode`, `maxSources`,
  and template objective explicitly names the research engine / deep run
  contract (using `research_start`/`research_query` with `max_rounds` and
  `report_mode`). If `run_agent` automation needs structured target, add a
  validated optional `research` config on the existing `objective` target
  (same scheduler, no new scheduler). Ensure template stays inert by default.
- Test template instantiate/guardrails includes new params; verify objective
  names rounds/report and no unsafe widening.

---

### F9 — Evaluation corpus and round telemetry

**Offline deterministic eval (`python/tests/test_web_deep_research_eval.py` +
fixtures):**
- Fixture corpus with scripted fake bridge/provider responses keyed by
  `(round, query)` covering:
  1. financial filing with conflicting FY2024/FY2025 values (round 2 targets
     primary filing and resolves/conflict status);
  2. academic question (academic connector used, 2 rounds);
  3. clear fact question (stops after round 1);
  4. ambiguous company question (brief/clarify questions);
  5. unsupported/gap-only answer (stops honestly `NEEDS_MORE_RESEARCH`,
     doesn't fabricate);
  6. injection page (note/claim/answer preserves untrusted boundary);
  7. point-in-time cutoff (late source excluded every round);
  8. budget/time limit (partial snapshot/status honest).
- Metrics computed and asserted: round count, new sources/round, gap closure,
  coverage, citation coverage/validity, unsupported claim count, conflicts
  disclosed, time/cost bounds.
- Add `research_eval` helper module or test helper (not production required);
  if a public eval panel is desired later, separate plan.
- Telemetry tests assert event sequence/fields and bounded payload sizes; no
  secret/content leaks in event data.

**Existing tests to keep green:** all `test_web_research_*.py`,
`test_web_research_hardening.py`, `test_memory_compaction.py` (if model narrative
untouched), `test_size_budget.py` (re-pin if code grows), TS research tests.

---

### F10 — Optional isolated sub-question passes

Trigger only if F1–F5 eval shows context pollution across subquestions or
quality below target:
- Split unresolved subquestions into bounded passes inside `ResearchEngine`
  (same store/registry/emitter, per-subquestion budgets/notes); no second
  LangGraph loop.
- For truly agentic sub-research, reuse existing `delegate`/Fabric agent job
  instead of adding a loop; child results come back as evidence ids/notes only
  and still pass `verify_claim`.
- Add per-subquestion status/notes to UI; keep one snapshot/run.

---

## 6. Contract and persistence change summary

| File | Additive change |
|---|---|
| `python/harness/research/web_contracts.py` | `QueryPlan`, `ResearchRound`, `ResearchGap`, `ResearchNote`, `ResearchBrief`, `ResearchReport`; optional fields on `ResearchRequest`/`WebResearchMandate`/`ResearchPlan`/`ResearchStatus`/`Citation`/`EngineResult`; closed stop reasons/vocab |
| `python/harness/research/web_store.py` | `WebResearchRound`, `WebResearchNote`, `WebResearchReport` tables (`CREATE TABLE IF NOT EXISTS`), save/list methods; wire existing `WebResearchQuestion` persistence; no changes to `Evidence`/`Source`/`Claim`/`Citation` keys |
| `python/harness/research/web_deep.py` (new) | round policy, gap builder, next-round queries, stop logic |
| `python/harness/research/web_brief.py` (new) | brief derivation/hash, clarity questions |
| `python/harness/research/web_fetch_planner.py` (new or `web_sources.py`) | candidate scoring/dedupe/domain caps/source-type quotas |
| `python/harness/research/web_notes.py` (new) | deterministic/model notes/digests, passage locators, injection scan |
| `python/harness/research/web_report.py` (new) | deterministic + model report builder, citation audit, report validation |
| `python/harness/research/web_engine.py` | round loop, cumulative state, durable checkpoints, cancel/failure/continue/update fixes, report/notes/events |
| `python/harness/research/web_planner.py` | query kinds/source-type templates/primary query strategies |
| `python/harness/research/web_tools.py` | new params (`max_rounds`, `breadth`, `brief`, `report_mode`, `model_roles`), fix `research_start` budget, new `research_report`, expose brief/report/status fields |
| `python/harness/research/web_verify.py` / `web_extract.py` | passage metadata, quote/section/page locators, optional provenance query/round; preserve validation rules |
| `python/harness/routers/research.py` | `ResearchRunBody` new fields; report/brief routes; status/result fields |
| `python/harness/artifacts/producers.py` | optional report content in `register_research_report`; idempotent report artifact |
| `python/harness/prompts.py` / `agents.py` | deep research guidance, `research_report` tool allowlist; `research_plan` brief questions |
| `src/lib/research/research-client.ts`, `use-research-screen.ts`, `src/lib/research/research-widgets.tsx`, `src/components/screens/research/research-screen.tsx` | new inputs/statuses/widgets/actions/report |
| `src/lib/harness/commands/command-registry.ts`, `command-handlers.ts` | `/deep-research` flags and forwarding |
| `python/harness/jobs/templates.py` | deep-research template params/objective contract |
| `docs/harness/web-research-engine.md` | update flow/diagram/contracts/semantics when code lands |
| `docs/NAVIGATION.md`, `docs/CHANGELOG.md` | plan + implementation entries |

**Backward compatibility rules:** all new pydantic fields optional with defaults;
existing snapshots remain readable; old callers with no `maxRounds` get 1
round; old URLs/tools unchanged; new endpoints additive; `EvidenceStore` DDL
idempotent on existing DBs; no new DB file or second event/approval store.

---

## 7. Implementation phases (ordered, each independently shippable)

### Phase 0 — Correctness + baseline (small, first)
Tasks:
1. Fix `research_start` budget bug (G-02) and add ToolRegistry-level regression
   test (`ctx.tool_timeout_ms=20_000`).
2. Fix background exception terminal handling, cancel checks, partial snapshot
   on cancel (G-03).
3. Implement `update_research(refresh=...)` semantics or explicitly validate/
   document behavior; fix `refresh` being ignored (G-11).
4. Add `WebResearchQuestion` persistence wiring and baseline status/round
   fields (G-12 prep).
5. Add fixture-based baseline eval test for current behavior (G-15).
Exit gate: existing web research suites + new regression tests pass; no API
shape break; `test_size_budget` green.

### Phase 1 — Adaptive rounds core (F1)
Tasks:
1. Contracts + store tables + schema helpers (`web_deep.py`, `web_contracts.py`,
   `web_store.py`).
2. Refactor `execute_research` into round stages with cumulative evidence,
   gap-driven next queries, breadth decay, stop policy, round events/status.
3. Durable round checkpoints + continue/update resume behavior.
4. Tool/API `max_rounds`/`breadth` parameters; command forwarding;
   default `maxRounds=1`.
5. Tests `test_web_deep_research.py` + update existing integration/API tests.
Exit gate: fixtures show round 2 only on gaps; resume/cancel/budget cases pass;
all existing tests still pass.

### Phase 2 — Brief + source-type routing + fetch planner (F2, F3)
Tasks:
1. `web_brief.py` + plan endpoint returning questions/brief + persistence in
   mandate/snapshot.
2. `web_planner` query kinds/source templates; engine search routing by kind
   with web fallback; provenance query/round.
3. `web_fetch_planner.py` rank/dedupe/domain cap/source-type quota.
4. Tests `test_web_research_brief.py`, `test_web_research_fetch_planner.py`,
   update planner/unit/integration tests.
Exit gate: academic/news connector routing tested; primary source query finds
filing; fetch selection skips low-authority/duplicate/domain-spam results;
brief/clarify tests pass.

### Phase 3 — Notes + report writer (F4, F5)
Tasks:
1. Passage extraction/locators + `web_notes.py` + `WebResearchNote` table;
   deterministic fallback + optional model notes via `one_shot_text`.
2. `web_report.py` deterministic builder + optional model writer + citation
   audit + `WebResearchReport` table; report route/tool/artifact integration.
3. Tests `test_web_research_notes.py`, `test_web_research_report.py`,
   update compaction/model-seam tests if needed.
Exit gate: report only cites existing evidence; conflicts/gaps always present;
deterministic fallback works with models off; artifact idempotent.

### Phase 4 — Model roles/cost budget (F7)
Tasks:
1. `ResearchModelPolicy` contract + resolver using existing `ModelRuntime` /
   `model_credentials` path; no credential persistence.
2. Model call/token/cost accounting + caps; deterministic fallback; record
   provenance.
3. Tests: caps/fallback/secret-free snapshots/usage ledger.
Exit gate: all model-assisted paths work with existing runtime; zero model
calls by default; budgets enforced/disclosed.

### Phase 5 — UI, commands, scheduler, eval hardening (F8, F9)
Tasks:
1. Research client/hook/widgets: rounds/gaps/questions/sources/report widgets,
   controls, continue/update/report actions; i18n/copy checks.
2. `/deep-research` flags + handler; prompts/skills; template params/objectives.
3. Full eval corpus/metrics + docs updates (`web-research-engine.md`,
   `NAVIGATION.md`, `CHANGELOG.md`); size budget re-pin.
Exit gate: TS typecheck/vitest, Python full suite, eval metrics baseline vs
enhanced documented; UI shows live rounds/report honestly.

### Phase 6 — Optional isolated sub-question passes (F10)
Only if Phase 1–5 eval shows a measurable quality gap requiring context
isolation. Prefer engine-level passes; reuse `delegate` for agentic children;
no second graph/store/scheduler.

---

## 8. Acceptance criteria / definition of done

1. **Rounds are real:** `/deep-research` (or explicit `max_rounds>1`) runs
   round 2+ only when gaps/conflicts remain, with visible round events/status;
   breadth decays and all budgets/stop reasons are enforced.
2. **Background reliability:** real ToolRegistry dispatch of `research_start`
   does not clamp budget to its 20s handler timeout; failures persist terminal
   FAILED + event; cancel persists partial snapshot; restart/continue resumes
   from round checkpoint without repeating completed URLs/queries.
3. **Scope:** ambiguous questions can produce/apply a persisted brief and at
   most 3 clarifying questions; clear questions proceed without blocking.
4. **Sources:** source types route to matching connectors with web fallback;
   fetch candidates ranked and domain/source-type diverse; origin query/round
   recorded.
5. **Evidence integrity:** every claim/citation still verifies against
   `EvidenceStore`; point-in-time/freshness/injection/SSRF rules hold every
   round; notes/model/report text never becomes a fact without `verify_claim`.
6. **Report:** deterministic report always available; optional model report
   only cites known evidence/citations, includes conflicts/gaps/limitations,
   fails closed, is stored/retrievable/registered as artifact/exportable.
7. **Costs:** model calls bounded/disclosed; no secrets in mandate/snapshots/
   reports/events; deterministic mode remains zero model calls.
8. **Tests/checks:** new unit/integration/eval tests + all existing tests green;
   `npx tsc --noEmit`, `npm run test`, `node scripts/size-budget.js` green.
9. **Docs:** `web-research-engine.md` updated with final contracts/flow;
   `NAVIGATION.md`/`CHANGELOG.md` updated; ADR for deep-research control loop
   if defaults/flags introduce a new product decision.

---

## 9. Risks / decisions to settle during implementation

- **Default multi-round behavior:** keep `maxRounds=1` until the offline eval
  and live budget numbers justify depth defaults; expose explicit CLI/UI
  controls first.
- **Cost of model-assisted notes/report:** default deterministic or explicit
  opt-in; never let a deep run silently spend many tokens.
- **Background credential resolution:** reuse existing model-credentials/vault
  callback seam; never store API keys in `WebResearchMandate`, snapshots or
  events; if unresolved at execution, fail closed to deterministic mode.
- **Token/context limits in report writer:** progressive truncation must keep
  verified claims and citations; do not let truncation drop conflicts/gaps.
- **Report/claims semantics:** model report paragraphs are not new `Claim`
  rows unless verified; treat report as a rendered deliverable whose citation
  IDs are audited against existing claims/evidence.
- **Sub-question isolation:** do not add a second LangGraph loop; only engine
  passes or existing delegation.
- **Existing docs status:** this plan is a Draft; when code lands update
  `docs/harness/web-research-engine.md` and mark this plan's implemented phases.
