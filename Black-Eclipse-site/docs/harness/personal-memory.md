---
title: Harness — Personal Memory (facts, transcript search, learned preferences, worked cases)
status: Current
last-verified: 2026-12-05
---

# Personal Memory

Eclipse exposes one personal-memory product with four distinct pillars:

| Pillar | What it is | Owning module |
|---|---|---|
| **Durable facts** | Small, scoped, provenance-labelled declarative facts injected every turn. | `python/harness/eclipse_memory/{service,decision,retrieval,profile}.py` |
| **Transcript search** | On-demand search over prior sessions. Never injected; cited when used. | `python/harness/session_index.py` + `SessionMessage`/`SessionMessageFts` |
| **Learned preferences** | Style/format preferences inferred only from repeated, consistent behaviour; confirmed by the user before recall. | `python/harness/eclipse_memory/preferences.py` |
| **Worked cases** | A clean completed run's tool trajectory, injected as a similar-task procedure hint. Never evidence. | `python/harness/eclipse_memory/cases.py` |

All four share one database (`eclipse-memory.db`) and one write gate
(`eclipse_memory/decision.py`). There is no second memory engine, no second
database and no new agent runtime.

## Worked cases

`MemoryCase` stores the *procedure* a run used, never its values: tool names,
success flags, **argument key names** (no values), the task text, the entity, and
a deterministic critique. The keys are read from the run's `tool.requested`
events and rendered as `tool(arg1, arg2)`, so a case teaches the call shape (for
example `finance_series(input, metric, observations, options)`) instead of only
the tool order. When progressive disclosure routes the call through `tool_invoke`,
the event records the **inner** tool and its keys, so the captured case names what
actually ran rather than the dispatcher. `test_memory_cases.py` proves this end to
end through a real `execute_run`: two lazy `tool_invoke` calls persist a
`MemoryCase` naming `bench_fetch(days, symbol)` and `bench_calc(inputs, metric)`,
not `tool_invoke(arguments, name)`. A case is
captured only when the run **completed with a non-empty answer, at least two tool
calls, and no failed call** — a trajectory with a failure is not a worked shape.
The signature (sorted query tokens + the owner) dedupes one task class per user,
so a repeat updates the existing row instead of creating a duplicate and two
users with the same task never overwrite each other. Cases are **owner-scoped**
(migration 39 adds `ownerId`): retrieval filters the exact owner, and anonymous
cases are a separate bucket, so one user's task text can never be injected into
another's run. The bounded task text is redacted through the session secret-span
redactor before storage.

Retrieval is deterministic token overlap (no embedding dependency). The floor is
high (`0.5` of the query's tokens) and the default is ONE case, because the live
A/B showed no quality gain and a weakly-similar hint can add exploration cost.
Ranking is `0.7 × overlap + 0.3 × measured success rate` plus a bounded entity
bonus. An unmeasured case carries a neutral 0.5 prior, never a fabricated 1.0.

The block is injected as **unverified context**: it may suggest a tool order, but
it can never supply a figure, a source or a permission. Every injection is
recorded in `MemoryCaseUse` against the run, and the run's terminal status is
written back to the case (`successes`/`uses`), so a case that is shown and then
followed by a failed run cannot inflate its rate. Cases are never auto-enabled as
skills; procedural promotion stays the existing operator-gated skill path.

Policy: `memory_enabled=false` or an agent `memoryPolicy` of `off`/`profile_only`
suppresses retrieval and capture entirely.

### Measurement

`python/harness/evaluation/case_memory_benchmark.py` is the frozen A/B for the
feature. Matched tasks run through the **real** `execute_run` graph twice; the
only axis that changes is whether `_case_context` injects a verified trajectory.
A deterministic simulator follows the injected shape when present and a naive
(dependency-violating) order otherwise, so the comparison measures whether recall
corrects a known procedure failure — it is **not** a provider/model measurement
(live-model quality is reported `unmeasured`). One control task has no seeded
case and must show zero delta. The adoption verdict requires a quality gain, no
control regression, and retrieval within `50 ms` / `1,200` injected chars; a
neutral or over-budget result is `adopted: false`. Run it with
`python -m harness.evaluation.case_memory_benchmark`.

`run_live_suite(service, model_settings)` is the live tier: the same matched
tasks through the production service with a real model, toggling
`HARNESS_CASE_MEMORY` and reporting tool COVERAGE (equivalent tools accepted) and
the per-task delta. It is **measurement only** — a live run has no frozen control,
so it never auto-adopts. It returns `status: "unmeasured"` with the real reason
(`PROVIDER_ERROR`, no service, an incomplete arm) rather than a fabricated
delta. The front door runs it with the app's configured model:
`npm run eval:case-memory-live`. `scripts/case-memory-benchmark-live.ts` resolves
`llm_config` from `jdds.db`, decrypts the stored key with the app's
`decryptSecret`, and passes `provider:model` + key/base URL to Python through
env — the Python service itself never reads the JDdS vault. `--dry-run` resolves
and reports the provider/model/key source without making a call. The default live
tasks are **bridge-free real tools** (`finance_calc` / `finance_metrics`); the
market tasks are behind `--live-market` because they need the Next data bridge.
Each arm is bounded (`ECLIPSE_CASE_MEMORY_LIVE_TIMEOUT_S`, default 180 s), and a
`tool_invoke` target is read from its completed card so progressive disclosure is
graded on what actually ran. The live tier also grades the **numeric answer** against the engine's own offline
value (`expected_values` + a relative tolerance; a prose sign flip is accepted).
Latest measured run (`opencode-go` / `deepseek-v4.1-flash`, adversarial set):
both tasks completed in both arms, coverage/sequence/numeric all **1.0**, and
**numericDelta 0.0**, with the with-case arm ~4.5 s slower on average. Simple and
harder catalogue-first sets earlier also showed 0.0. **No measured quality gain,
so recall stays at one high-overlap case and the feature is opt-in.** `HARNESS_CASE_MEMORY` now
defaults **off**: the live A/B shows no quality gain and the with-case Sortino arm
timed out while the baseline completed, so an unproven prompt/exploration cost is
not shipped by default. Set it `on` (or run the benchmark, which does so
explicitly) to enable recall and capture.

## Learned preferences

A single request is a task instruction, not a preference. `preferences.infer()`
matches a closed vocabulary of style/format requests and records one bounded
evidence excerpt (the trigger phrase, never the whole transcript).

Dimensions are deliberately narrow and non-sensitive:

- `answer_format` — tables, bullets, prose, charts
- `answer_length` — concise, detailed
- `tone` — direct, casual, formal
- `research_depth` — quick, deep

The learner (`preferences.learn`) proposes a preference only when the same value
has at least `preference_min_observations` observations across
`preference_min_distinct_runs` distinct runs, with `preference_min_consistency`
agreement. An ambiguous turn (two opposite values in one dimension) is ignored.
`MemorySuggestion` stores the evidence counts in `structuredData` so the UI and
the agent can explain *why* an inference exists.

A proposal is **inert**. It is never injected into a run. Accepting it uses the
existing suggestion route and the shared gate, writing a user-scoped
`MemoryRecord` of type `preference`; the compact profile then recalls it like any
other standing preference. Dismissing it suppresses the same inference for
`preference_suppression_days` (default 30). An explicit user preference always
wins over an inferred one, and while any preference for a dimension is active the
learner does not propose a competing value for that dimension.

### Policy

| Key | Default | Meaning |
|---|---|---|
| `preference_learning_mode` | `ask` | `off` / `ask` / `auto`. `auto` still respects the memory gate's own mode. |
| `preference_min_observations` | `3` | Observations required per dimension/value. |
| `preference_min_distinct_runs` | `3` | Distinct runs required (same-run re-indexing is idempotent). |
| `preference_min_consistency` | `0.6` | Share of the dimension's observations that must agree. |
| `preference_confidence_threshold` | `0.6` | Minimum confidence to propose. |
| `preference_suppression_days` | `30` | Cooling-off after a dismissal. |
| `preference_dimensions` | `{}` | Per-dimension switches (absent = enabled). |

When memory is disabled (`memory_enabled=false`) or preference learning is
`off`, no evidence is collected at all. `memory_mode=off` also blocks automatic
preference prompts (even inert suggestions); an explicit "remember this" still
works through the turn gate.

## Control Room layout

The Eclipse Memory screen renders **seven** top-level tabs. Each owns a related
cluster of views; daily browsing is separated from configuration and one-off
operations:

| Tab | Contains |
|---|---|
| **Overview** | Exact totals only (facts, active, skills, pending suggestions, learning candidates, corrections, providers, recent sessions). |
| **Facts** | Browse (filter/search/detail/save/archive) and Lifecycle (state counts + named views). |
| **Sessions** | Named sessions and full-text transcript search. |
| **Review** | Inert memory suggestions and the automatic-learning review queue. |
| **Preferences** | Learned preferences and the compact context snapshot injected into runs. |
| **Settings** | Policies, memory providers, and named profiles. |
| **Maintenance** | Retention/usage/contradiction/compaction diagnostics, activity (retrieval probe, corrections, mistakes), Markdown files, and database health/export/import/reset. |

Legacy deep links (`memory.lifecycle`, `memory.history`, `memory.health`, …) are
kept as tab aliases and resolve to the correct tab + internal section. The
screen previously exposed 16 top-level tabs, which duplicated the same records
across Facts/Lifecycle, Sessions/Session Search, Preferences/Suggestions and
Files/Health.

### Pagination contract

Every list route returns a page plus an exact total:

```
GET /eclipse-memory/memories?memoryType=&status=&q=&limit=&offset=
→ { memories, total, limit, offset, hasMore }

GET /eclipse-memory/lifecycle?view=&limit=&offset=
→ { counts, views, budget, memories, total, limit, offset, hasMore }

GET /session-search?q=&limit=&offset=
→ { engine, results, hasMore, offset }

GET /sessions?limit=&offset=
→ { sessions, total, limit, offset, hasMore }

GET /learning-review?limit=&offset=
→ { reviews, total, limit, offset, hasMore }

GET /eclipse-memory/suggestions?status=&scopeId=&limit=&offset=
→ { suggestions, total, limit, offset, hasMore }
GET /eclipse-memory/corrections?limit=&offset=
→ { corrections, total, limit, offset, hasMore }
GET /eclipse-memory/mistakes?runId=&limit=&offset=
→ { mistakes, total, limit, offset, hasMore }
```

`list` and `total` share one filter definition server-side, so a page can never
disagree with its count. The browser client exposes `listMemoriesPage()`,
`listChatSessionsPage()`, `listLearningReviewsPage()`, `listSuggestionsPage()`,
`listCorrectionsPage()` and `listMistakesPage()` for paged views, and keeps the
array-returning wrappers for callers (files, graph memory nodes) that need a
bounded batch. The shared `ServerPaginationFooter` renders "Showing X–Y of N" and
prev/next controls; the Session Search tab uses a **Load more** control because
its ranked result set has no cheap total.

## Surfaces

- Agent tool: `memory` with `action="preferences"` returns active preferences,
  pending inferences and evidence groups.
- REST: `GET /eclipse-memory/preferences?scopeId=` and
  `POST /eclipse-memory/preferences/learn` (operator-gated). Next.js proxies:
  `/api/eclipse-memory/preferences` and `/api/eclipse-memory/preferences/learn`.
- UI: Eclipse Memory → **Preferences** (`preferences-panel.tsx`): pending
  inferences, remembered preferences with Forget, evidence groups, thresholds, a
  "Scan evidence" action, the learning-mode switch (off / ask / auto) and
  per-dimension on/off switches. Generic policy controls for these keys are
  hidden from the Settings → Policies view because Preferences owns them.
- Durable facts and transcript search keep their existing surfaces
  (Facts / Sessions → Search history).

## Safety invariants

1. Every durable write goes through `eclipse_memory/decision.py`; the learner can
   only create inert suggestions.
2. Observations never copy secrets, raw dumps or full transcripts. Only the
   matched trigger phrase (≤160 chars) is retained, and it is secret-screened.
3. No sensitive traits, identity, health, politics or current financial facts are
   inferred. Dimensions are style/format only.
4. Preferences are user-scoped and never become universal rules.
5. Explicit preferences win; a dismissal suppresses the same inference; a
   forgotten preference is archived, not silently deleted.

## Tests

- `python/tests/test_preference_learning.py` — inference, thresholds, idempotency,
  accept/dismiss, explicit override, policy off, disabled dimension, auto mode.
- `python/tests/test_preference_api.py` — read model and operator-gated learner.
- `python/tests/test_memory_tools.py` — the `memory` tool's preferences surface.
- `src/lib/harness/eclipse-memory-browser.test.ts` — client contracts.

## Non-goals

No semantic/embedding inference, no hosted accounts, no autonomous preference
writes, no second memory store.
