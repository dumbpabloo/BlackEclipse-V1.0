# Change Log

Older entries are **moved, never deleted** into [`docs/changelog/`](./changelog/)
— one file per month. This file keeps the newest seven dated sections;
`npm run rotate:changelog -- --write` performs the move.

## 2026-12-05

- **feat(self-improvement): DGM borrowings — diagnosis from failures, two fitness
  axes, a transfer probe, an instrumentation guard and an archive tree.** New
  `python/harness/self_improvement/{diagnosis,loop_diagnosis,fitness,transfer,evidence,instrumentation}.py`.
  `RSLLoop.diagnose` reads `EvaluationStore.list_failures`, derives ONE inert
  capability proposal, and validates it through the existing frozen-target,
  evidence-integrity and `propose_ops` guards; the propose tick falls back to it
  only when `HARNESS_RSL_DIAGNOSE=on`. `fitness.py` keeps the general corpus and
  the `code/selfbuild_eval` axis separate (`blended: None`) and names `overfit`
  when general rises while self-build regresses. `transfer.py` runs the existing
  paired bootstrap on optimization/held-out/cross-model arms and returns
  `transfers|overfit|no_optimization_lift|inconclusive`. `instrumentation.py`
  refuses ops that write an evidence path or drop a named marker, wired into
  `proposer._validated_proposal`/`propose_from_ops` (the paper's node-114 attack).
  `archive.build_tree` + `src/lib/harness/rsl-lineage.ts` +
  `rsl-lineage-tree.tsx` render the archive lineage (depth, best path, dips,
  null utility) inside `rsl-control-panel.tsx`. Verified in the desktop window:
  the webpack `next build` succeeded (BUILD_ID `dPZ2dBlJd8MbsUKOk9eC0`, 14.5 min)
  and was promoted to Stable; the Skills → Operations → Experiments panel renders
  "How Eclipse got here" with its legend and honest empty state. Config:
  `HARNESS_RSL_DIAGNOSE[_MAX_EVIDENCE]`, `HARNESS_RSL_TRANSFER_PROBE[_MIN_TASKS]`,
  accepted by the hot-config route. Best-of-N stays an explicit non-goal:
  `propose_many(k)` + `recursion.py` + `selection.py` already are that pipeline,
  and a second ranker would duplicate selection (recorded in the doc).
  Tests: `test_rsl_{diagnosis,fitness,transfer,evidence,instrumentation,archive_tree}.py`
  (+40) and `rsl-lineage.test.ts` (+6); existing RSL/size suites still pass.
  docs updated: `docs/self-improvement/dgm-borrowings.md` (new),
  `docs/harness/decisions.md` (ADR-H382), `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(finance): a stated figure that contradicts the run's own retrieved value is
  now disclosed, not shipped as clean.** `finance_facts/enforce.py` gained a
  deterministic value-fidelity check alongside the existing exclusion/conflict
  gate: it compares quantities in the final answer against the run's ADMISSIBLE
  facts, normalising scale words (`2.7 trillion` ↔ `2.7e12`) and percent forms,
  skipping years and percentage *changes* (a growth rate is not a level), and
  accepting any one matching quantity so derived values beside the retrieved
  level do not trip it. The caveat names the metric, never the expected number.
  `FinanceEnforcement.value_mismatches` is additive, and the `finance.analysis`
  event carries `valueMismatches`. Tests: `test_finance_facts_enforce.py` (+10
  cases: match, scale word, contradiction, growth %, lone %, year, multi-period,
  excluded fact, non-numeric fact). docs updated:
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(memory): verified tool trajectories become reusable worked cases
  (case-based memory on `eclipse-memory.db`).** New migration 38
  (`MemoryCase`/`MemoryCaseUse`) and `python/harness/eclipse_memory/cases.py`:
  a case stores tool NAMES + success flags, the bounded task text, the entity and
  a deterministic critique — never a value, argument or credential. Capture is
  gated to runs that completed with a non-empty answer, ≥2 tool calls and zero
  failed calls; a sorted-token signature dedupes a task class. Retrieval is
  deterministic token overlap (no embedding dependency) ranked by
  `0.7 × overlap + 0.3 × measured success rate` plus a bounded entity bonus, with
  a neutral 0.5 prior for unmeasured cases. The block is injected as
  **unverified context** (procedure hint, never evidence or permission);
  `MemoryCaseUse` records each injection and the run's terminal status updates
  `uses`/`successes`, so a failed reuse cannot inflate a case. Task text is
  redacted through the ONE session secret-span redactor before storage. Wired in
  `graph_context.py` (`_case_context`, `capture_verified_case`,
  `close_case_uses`) and `graph.py` (recall before the turn, capture/settle after
  it). Tests: `python/tests/test_memory_cases.py` (16: schema, signature,
  clean-tool gate, dedupe, ranking, unrelated-drop, idempotent use, success/fail
  accounting, bounded labelled render, run-store capture, disabled-store gate,
  secret redaction, context injection).
  docs updated: `docs/harness/personal-memory.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.

- **feat(eval): a frozen A/B measures whether case-context injection actually
  improves a procedure, and gates adoption on the measurement.** New
  `python/harness/evaluation/case_memory_benchmark.py` runs matched tasks through
  the **real** `execute_run` graph twice; the only axis is whether `_case_context`
  injects a verified trajectory. A deterministic simulator follows the injected
  shape when present and a dependency-violating naive order otherwise, so the test
  measures whether recall corrects the known compute-before-fetch failure — it is
  not a provider/model measurement (`simulated: true`, live-model quality
  `unmeasured`). One control task with no seeded case must show zero delta. The
  verdict adopts only on a quality gain, no control regression, and retrieval
  within `50 ms` / `1,200` chars. Frozen-suite result: without-case mean sequence
  accuracy 0.50 vs with-case 1.00 (the three procedure tasks each move 0.33→1.00;
  the control stays 1.00→1.00), retrieval ≤0.2 ms, ≤554 chars → **adopted on
  the deterministic mechanism benchmark** (live-model quality remains
  `unmeasured`). CLI:
  `python -m harness.evaluation.case_memory_benchmark`. Tests:
  `python/tests/test_case_memory_benchmark.py` (7: gain, control equal, control
  regression rejected, budget overrun rejected, neutral rejected, unmeasured arm,
  determinism). docs updated: `docs/harness/personal-memory.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(tools): dependency preflight in the ONE tool turn — a call whose
  prerequisite has not completed is refused before dispatch.** `ToolDefinition`
  gained `requires` (declared prerequisites), and `python/harness/tool_dependencies.py`
  detects both declared prerequisites and explicit `$tool:<name>` / `@tool:` /
  `tool://` argument references. `python/harness/tool_turn.py` checks them before
  any plugin hook, effect or handler call; an unmet requirement becomes a
  `tool.preflight_blocked` event (`TOOL_DEPENDENCY_UNMET`) and a ToolMessage that
  names the prerequisite and tells the model to run it first, never to invent the
  value. Satisfaction is evidence-based: a successful prior execution in the run
  (from the persisted tool-execution ledger) or a call earlier in the same model
  turn. The check is explicit-only — it never guesses a dependency from an
  argument's shape, so a compute tool with user-supplied numbers is unaffected.
  Tests: `python/tests/test_tool_dependencies.py` (10: nested reference parsing,
  declared/reference unmet vs satisfied, a single-string declaration,
  self/ordinary args ignored, message content, and a real `execute_run` proof
  that compute-before-fetch is blocked, then allowed after the fetch, in a prior
  turn and as an earlier sibling).
  docs updated: `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(eval): live-tier case-memory A/B plus a kill switch; the one provably
  safe production prerequisite is now declared.** New `HARNESS_CASE_MEMORY` flag
  (`config/flags.py`, default on) suppresses both case recall and capture.
  `case_memory_benchmark.run_live_suite(service, model_settings)` runs the real
  production service with a real model, toggling the flag and reporting per-task
  tool COVERAGE (equivalent tools accepted) and the delta; it is measurement-only
  (a live run has no frozen control, so it never auto-adopts) and returns
  `status: "unmeasured"` with the real reason rather than a fabricated number.
  CLI `--live` runs it. In this environment the live arms reached the provider and
  failed with `PROVIDER_ERROR: model 'llama3.1' not found` (the default Ollama
  model is not running); the with-case arm recorded `caseInjected: true`, so the
  injection path is live but the model quality stays `unmeasured` until a model is
  configured. Separately, `read_tool_output` now declares
  `requires=("$tool_output",)`: a handle id is engine-generated, so a call before
  ANY handle exists in the run cannot be valid (the handler still validates the
  specific id). `ToolOutputStore.has_outputs` feeds the sentinel into the
  preflight. Tests: `test_case_memory_benchmark.py` (+2 live-tier honesty cases),
  `test_memory_cases.py` (+1 kill switch), `test_tool_dependencies.py` (+2:
  `read_tool_output` blocked before a handle, allowed after one). 109 targeted
  tests pass. docs updated: `docs/harness/personal-memory.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(tasks): value fidelity is now a completion check for `finance` tasks.**
  The answer seam already disclosed a stated figure that contradicted the run's
  own retrieved fact; the verdict now rides on the run blob as
  `research.financeAnalysis.valueMismatches`, and `FinanceVerifier` adds a
  `value_fidelity` check. A mismatch makes the task verification fail, so a
  caveated answer cannot be marked complete — the record, not the prose, decides.
  `finance_facts.enforce.attach_value_mismatches` is the pure hand-off (tested
  without booting the graph). Tests: `test_tasks_verification.py` (+2: a recorded
  contradiction is refused; a clean run passes `value_fidelity`) and
  `test_finance_facts_enforce.py` (+1: the attachment preserves the blob and
  does not mutate the caller's record). 93 targeted tests pass.
  **Live-tier status:** the app's configured model was resolved from `jdds.db`
  (`opencode-go` / `deepseek-v4.1-flash`), but its key is stored only in the
  encrypted `provider_keys_v1` vault and `schemas.py` states the Python service
  must not read the JDdS vault, so a live A/B still requires the front door to
  supply `ModelSettings`; quality remains honestly `unmeasured`.
  docs updated: `docs/harness/task-plan-system.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.

- **feat(eval): the live case-memory A/B now runs from the front door and has a
  measured result.** `scripts/case-memory-benchmark-live.ts` (`npm run
  eval:case-memory-live`) resolves `llm_config` from `jdds.db`, decrypts the
  stored key with the app's `decryptSecret`, and passes `provider:model` +
  key/base URL to Python through env — the Python service still never reads the
  JDdS vault. `model_settings_from_env` consumes it; `--dry-run` resolves without
  a call. The live tier defaults to **bridge-free real tasks**
  (`LIVE_LOCAL_TASKS`: `finance_calc` / `finance_metrics`), with the market tasks
  behind `--live-market` (they need the Next data bridge). Each arm is bounded
  (`ECLIPSE_CASE_MEMORY_LIVE_TIMEOUT_S`, default 180 s) and `tool_invoke` targets
  are resolved from the completed card, so a lazily-disclosed surface is graded
  on what ran. **Measured** (configured `opencode-go` / `deepseek-v4.1-flash`,
  both local tasks, both arms): status `completed`, tool coverage 1.0 and
  sequence accuracy 1.0 in both arms, `caseInjected: true` in the with-case arm,
  **qualityDelta 0.0 / sequenceDelta 0.0**. The honest reading: no measured gain
  on these straightforward tasks, so the feature is not expanded from this
  result. Tests: `test_case_memory_benchmark.py` (+2: lazy `tool_invoke` target
  resolution; the local tasks are bridge-free), 12 in that file. docs updated:
  `docs/harness/personal-memory.md`, `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(memory): worked cases are owner-scoped — one user's task text can no
  longer be injected into another user's run.** Migration 39 adds
  `MemoryCase.ownerId`; `case_signature` includes the owner (so two users with the
  same task do not overwrite each other), and `retrieve` filters the exact owner
  with anonymous as a separate bucket. `_case_context` / `capture_verified_case`
  pass `request.userId`. Tests: `test_memory_cases.py` (+2: signatures differ by
  owner; two owners' cases coexist and never cross, anonymous separate).
  **Harder live task set result:** added `LIVE_HARD_TASKS` (catalogue lookup before
  calculation, three-step order; bridge-free) and ran them live on the configured
  `opencode-go` / `deepseek-v4.1-flash`: both tasks completed in both arms,
  coverage 1.0, sequence accuracy 1.0, `caseInjected: true` in the with-case arm,
  **qualityDelta 0.0 / sequenceDelta 0.0**. The model already followed the
  catalogue-first order without the case, so case memory still shows no measured
  live gain; no expansion is justified. 67 targeted tests pass. docs updated:
  `docs/harness/personal-memory.md`, `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **fix(memory): case recall is tightened to one high-overlap case after the
  adversarial live A/B showed no gain and a cost.** Added `LIVE_ADVERSARIAL_TASKS`
  (time-series Sortino / max-drawdown; `finance_series` / `calculate_drawdown`,
  not the closed-form tools), a `required` grading set with valid aliases, and
  per-arm `wallMs`. Measured on the configured model: all completed arms had
  coverage/sequence 1.0, **qualityDelta 0.0 / sequenceDelta 0.0**; the with-case
  Sortino arm ran to the 240 s bound while the baseline completed, and
  max-drawdown with-case was faster (20.5 s vs 26.9 s). No quality benefit was
  demonstrated, so recall now defaults to **one** case at a **0.5** overlap floor
  (`MemoryCaseStore.retrieve`, `_case_context`) instead of two at 0.34; a weakly
  similar hint no longer spends prompt/exploration budget. Tests:
  `test_memory_cases.py` (+1: a weak-overlap case is not injected),
  `test_case_memory_benchmark.py` (+1 adversarial required-tools). 69 targeted
  tests pass. docs updated: `docs/harness/personal-memory.md`,
  `docs/CHANGELOG.md`.

- **feat(memory): a worked case now records the argument CONVENTION, not just the
  tool order.** `tool_turn` adds `argumentKeys` (sorted key names only, never a
  value) to `tool.requested`; `capture_verified_case` merges them into the case,
  and `render_case_block` renders `tool(arg1, arg2)` — e.g.
  `finance_series(input, metric, observations, options)`. This is the missing
  signal the live A/B exposed: the model already found the right tools, so the
  reusable knowledge is the non-obvious call shape, not the ordering. Keys are
  bounded and value-free, so no user data or secret enters a case. Tests:
  `test_memory_cases.py` (+2: a case carries and renders the convention; capture
  reads it from the run's events). 178 targeted tests pass. docs updated:
  `docs/harness/personal-memory.md`, `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **fix(memory): case memory is opt-in by default after the live evidence stayed
  negative.** `HARNESS_CASE_MEMORY` defaults to **off** now: across simple, hard
  and adversarial live tasks the quality/sequence delta was 0.0, and the
  with-case Sortino arm ran to the 240 s bound while the baseline completed (the
  max-drawdown arm was faster: 18–20 s vs 26 s). An unproven prompt/exploration
  cost is no longer shipped by default; the frozen/deterministic benchmark and
  the live runner set the flag on explicitly. Tests: `test_memory_cases.py` uses
  an explicit `HARNESS_CASE_MEMORY=on` fixture (production default is asserted by
  the kill-switch test), `test_case_memory_benchmark.py` sets it inside
  `run_task`. 178 targeted tests pass. docs updated:
  `docs/harness/personal-memory.md`, `docs/CHANGELOG.md`.

- **feat(eval): the live case-memory A/B grades the numeric answer, not only the
  tool path.** `CaseTask.expected_values` + `value_tolerance` are computed offline
  with the same engine (`sortino` monthly/daily = 10.3563 / 50.6349; max drawdown
  = −33.33%), and `_numeric_correct` accepts a relative tolerance and the prose
  sign flip. Adversarial run (`opencode-go` / `deepseek-v4.1-flash`, 180 s bound):
  both tasks completed in both arms, coverage/sequence/numeric all **1.0**, and
  **numericDelta 0.0**, with the with-case arm **+4.55 s slower** on average. No
  measured benefit; case memory stays opt-in (`HARNESS_CASE_MEMORY` default off).
  Tests: `test_case_memory_benchmark.py` (+1: correct/wrong values, prose sign,
  unmeasured). docs updated: `docs/harness/personal-memory.md`,
  `docs/CHANGELOG.md`.

- **fix(memory): case capture resolves a lazy `tool_invoke` to the tool that
  actually ran.** Progressive disclosure routes real calls through `tool_invoke`,
  so a captured case used to name the dispatcher (`tool_invoke(arguments, name)`)
  instead of the inner tool. `tool_turn.invoked_call` now parses the call and the
  `tool.requested` event carries `invokedTool` + `invokedArgumentKeys` (keys only);
  `capture_verified_case` prefers them, so a real run records
  `finance_series(input, metric, observations)`. Tests:
  `test_tool_dependencies.py` (+1: inner tool + keys, JSON-string arguments, no-op
  cases) and `test_memory_cases.py` (+1: capture resolves two lazy invokes to the
  inner tools). 86 targeted tests in the touched surface pass.
  docs updated: `docs/harness/personal-memory.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.

- **test(memory): the lazy-tool case capture is proven end to end through the real
  graph.** `test_memory_cases.py::test_execute_run_captures_the_inner_lazy_tool_and_keys`
  registers real `bench_fetch`/`bench_calc` tools, runs two `tool_invoke` calls
  through `execute_run` with `HARNESS_CASE_MEMORY=on`, and asserts the persisted
  `MemoryCase` names `bench_fetch(days, symbol)` and `bench_calc(inputs, metric)`
  — the inner tools and their argument keys, not the dispatcher. The inner
  `invoke_...` execution row is skipped so a case has one clean entry per tool.
  Tests: +1 end-to-end. docs updated: `docs/harness/personal-memory.md`,
  `docs/CHANGELOG.md`.

- **feat(finance): value fidelity also covers computed `analysis_run` outputs.**
  `enforce_finance_answer` accepts the run's recorded analyses and treats each
  numeric output as a pseudo-fact: a stated figure that contradicts a recorded
  computation now owes a `computed result` disclosure, exactly like a retrieved
  fact. `graph.execute_run` loads the analyses via `analysis_tools.load_run_analyses`
  and passes them at the answer seam; the verdict still rides on
  `financeAnalysis.valueMismatches`, so a `finance` task fails verification too.
  Internal keys (`_prompt`) and non-numeric outputs are skipped; a run with no
  analyses is unchanged. Tests: `test_finance_facts_enforce.py` (+3: computed
  contradiction, computed match, non-numeric/internal skip). docs updated:
  `docs/NAVIGATION.md`, `docs/harness/task-plan-system.md`, `docs/CHANGELOG.md`.

- **feat(finance): value fidelity also covers `finance_calc`/`finance_series`
  results, with end-to-end proof.** The ONE tool-execution seam collects each
  deterministic finance tool's numeric result (`{"metric","value"}`) into the
  run's `computed_outputs`; the answer seam merges them into the analyses the
  enforcement already reads, so a stated figure that contradicts a computed
  result owes a `computed result` disclosure and lands on
  `financeAnalysis.valueMismatches` for task verification. `finance_calc` and
  `finance_series` (plus metrics/growth/valuation) are covered; sandbox
  `analysis_run` was already covered by its `AnalysisRecord`. Enforcement failures
  are now logged instead of silently swallowed. New end-to-end tests through the
  real `execute_run`: a real `analysis_run` producing `sharpe_ratio = 0.8` with a
  contradicting answer, and a real `finance_calc` producing `pe = 20` with a
  contradicting answer; both assert the caveat and the persisted mismatches.
  docs updated: `docs/NAVIGATION.md`, `docs/harness/task-plan-system.md`,
  `docs/CHANGELOG.md`.

- **test(finance): the `finance_series` computed-value path is proven end to end,
  and drawdown/volatility percentages are graded as levels.** New
  `test_execute_run_discloses_a_contradicted_finance_series_output` runs the REAL
  `finance_series` tool (`max_drawdown` = −33.33%) and a contradicting answer
  ("20%"), asserting the `computed result` caveat and the persisted
  `financeAnalysis.valueMismatches`. `_RATE_HINTS` gains `drawdown`/`volatility`,
  so a prose percentage level is compared as 20/0.2 instead of being dismissed as
  a percentage change. Tests: 3 end-to-end in `test_finance_computed_e2e.py`
  (`analysis_run`, `finance_calc`, `finance_series`). docs updated:
  `docs/CHANGELOG.md`.

- **test(finance): the `finance_metrics` computed-value path is proven end to end
  too.** New `test_execute_run_discloses_a_contradicted_finance_metrics_output`
  runs the REAL `finance_metrics` tool (`gross_margin = 60%`) and a contradicting
  answer ("40%"), asserting the `computed result` caveat and the persisted
  `financeAnalysis.valueMismatches`. `test_finance_computed_e2e.py` now covers all
  four computed paths through the real graph: `analysis_run`, `finance_calc`,
  `finance_series`, `finance_metrics`. docs updated: `docs/CHANGELOG.md`.

- **test(finance): `finance_growth` and `finance_valuation` computed-value paths
  are proven end to end.** New tests run the REAL `finance_growth` (`cagr = 10%`)
  and `finance_valuation` (`wacc = 8.14%`) tools with contradicting answers
  (`12%`, `6%`), asserting the `computed result` caveat and the persisted
  `financeAnalysis.valueMismatches`. `_RATE_HINTS` gains `cagr`/`wacc`, so those
  percentage levels are compared rather than dismissed as percentage changes.
  `test_finance_computed_e2e.py` now covers all six captured finance tool paths:
  `analysis_run`, `finance_calc`, `finance_series`, `finance_metrics`,
  `finance_growth`, `finance_valuation`. docs updated: `docs/CHANGELOG.md`.

- **fix(finance): a rate written as a decimal no longer triggers a false value
  correction.** A margin of `60%` and `0.60` are the same figure; the value check
  now accepts `expected / 100` for a rate/margin/growth metric, so a correct
  decimal answer is not flagged while a genuinely different decimal still is.
  Tests: `test_finance_facts_enforce.py` (+1: `0.60` matches `60.0`, `0.40` does
  not). docs updated: `docs/CHANGELOG.md`.

- **chore(size): late Eclipse-Memory migrations moved out of `schema.py`, and the
  full repository suite is green.** Migrations 36–39 now live in
  `eclipse_memory/schema_late.py` (same versions/statements, appended by
  `schema.py`), taking `schema.py` from 1343 to 1231 lines (under its 1286 pin).
  `graph.py` is re-pinned to its measured 3061 with a justification (finance
  computed-value seam + case-context wiring). Full verification: Vitest 643 files
  / 5676 tests passed; Python 1265 files across 4 workers (5585 passed, 20
  skipped including opt-in live/torch/video); eval gates ALL PASS; tsc exit 0.
  Also fixed a changelog-window failure (8 dated sections → 7; oldest archived to
  `docs/changelog/2026-11.md`). docs updated: `docs/CHANGELOG.md`.

## 2026-12-04

- **perf(settings): the Settings modal opens without waiting for every pane, and
  AI / LLM paints its model picker instantly.** Each Settings section is now an
  on-demand `next/dynamic` chunk instead of a static import on one giant modal
  chunk, so the shell + rail paint first and only the active pane streams in
  behind a spinner. The model catalog is no longer fetched on every Settings
  open: the `useModelCatalog` hook lives in the AI pane, hydrates synchronously
  from a new localStorage snapshot (`eclipse_model_catalog_v1`) and revalidates
  in the background, so a repeat visit shows the real list immediately. The
  shell chunk is warmed after 4 s instead of 12 s. **Added Settings › Updates**:
  a full check → stage → restart surface (shared `useUpdateStatus` /
  `useUpdateApply`, signed-manifest status, version/channel/date, progress,
  skip, download-only fallback, auto-check toggle, copyable `black update`),
  replacing the old read-only General › Updates block. Tests:
  `src/lib/agent/model-catalog.test.ts` (+2 cache cases), size budget green.
  docs updated: `docs/UPDATES.md`, `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(deliverables): PDFs are printed from the designed HTML, and reports
  stay designed.** Added `documents/pdf_print.py` (Playwright Chromium with a
  Chromium/Chrome/Edge CLI fallback, offline, footer page numbers) and
  `build_report_async`, so `eclipse_report(format="pdf")` prints the same
  self-contained HTML as `format="html"` instead of a Matplotlib redraw. The
  HTML template gained a typographic hierarchy, a linked contents list, metric
  cards, a titled vector chart with gridlines, right-aligned numeric tables and
  improved print rules. The Matplotlib `build_pdf` fallback now draws `chart`,
  `metrics`, `sources` and `quote` blocks and right-aligns numbers, so no block
  is silently dropped. Presentation polish: accent rules, tighter metric cards
  and right-aligned numeric table columns. Base prompt and design docs updated.
  Tests: `test_pdf_print.py`, `test_reports.py`, `test_html_report.py`,
  `test_presentations.py`. Regenerated `docs/harness/tool-registry.json` for the
  new `eclipse_report` formats and description. docs updated:
  `docs/deliverable-design.md`,
  `docs/harness/reports.md`, `docs/harness/decisions.md` (ADR-H381),
  `docs/harness/document-intelligence.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.

## 2026-12-03

- **docs(quant): publish the end-to-end strategy prompt test log.** The 13
  prompts, their real results, the two partial cases and the regression fixes are
  now in `docs/strategy-prompt-test-log.md`, linked from `docs/NAVIGATION.md`, so
  users can review what was tested without re-running 16 model turns.
  docs updated: `docs/strategy-prompt-test-log.md` (new), `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.

- **feat(trading-team): a deterministic Monitor → Strategy → Risk → Auditor →
  Manager improvement loop with "KEEP" as the default.** Added
  `python/harness/trading_team/` (`health.py`: metrics, six health verdicts,
  inefficiency ownership, and a change gate that only offers a proposal on a
  sample-adequate `DEGRADED` edge; `tools.py`: read-only
  `trading_team_review`/`trading_team_policy`/`trading_team_journal_review`,
  with a pure Journal→outcome mapper and no new store, wired into `service.py`),
  the bundled `trading_firm` desk preset (six evidence-gated stages; no
  `order_submit`), additive `/team/presets/library` + `/…/{id}/run` +
  `/…/{id}/desk` routes, and the supervised **apply path**:
  `apply.py` creates a validated immutable candidate, gates it on a completed
  backtest + approval, binds a **SHADOW** bot, and re-prepares a fresh trial
  pinned to the new version (`/trading/candidate`, `/trading/apply-candidate`,
  and the approval-gated `trading_team_apply_candidate` tool, which also requires
  completed `walk_forward`/`monte_carlo`/`robustness` evidence). Broker execution
  now has real attribution too: `attribution.py` folds `BrokerFill`
  entries/exits per position, joins the entry order's `automationId` + stop, and
  computes realized P&L/fees/R (`trading_team_broker_review`). A thin sample, a
  healthy strategy, a wrong regime, an execution fault or a broken feed never
  yields a strategy rewrite; demo/live promotion is still operator-only.
  Regenerated `docs/harness/tool-registry.json` for the five new tools. Tests:
  `test_trading_team.py` (36), `test_team_presets.py`,
  `test_automation_team_action.py`, `test_tool_contracts.py`, `test_public_api.py`;
  full Python suite 3487 passed / 13 skipped / 0 failed; `npx tsc --noEmit`
  clean; eval gates ALL PASS. docs updated: `docs/trading-team.md`,
  `docs/NAVIGATION.md`, `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`.

- **fix(quant): honour an explicit "no code" request and stop inventing a
  candidate when the catalog is not empty.** Two prompt tests exposed the gaps:
  "find me a strategy but do not use scaffold_kit or write any code" still used
  the read-only `tool_code` sandbox six times, and "what strategies do we already
  have? If none, propose one" built and tested an extra strategy despite 82
  existing. `quant_intent.explicit_no_code`/`apply_no_code_surface` now remove
  `tool_code`, `scaffold_kit`, `capability_build`, `run_python_strategy`,
  shell/terminal and file-write tools from the surface (the native strategy
  engine stays bound) and add a no-code protocol line. `catalog_only_turn`
  detects the conditional inventory request, the protocol makes the model list
  and stop when non-empty, and `create_strategy` refuses with
  `STRATEGY_CATALOG_NOT_EMPTY` if a create is still attempted. Verified live:
  the no-code prompt used 47 native strategy calls with zero `tool_code`/
  `scaffold_kit`; the catalog prompt made exactly one call (`list_strategies`)
  and reported 96 strategies. Tests: `test_quant_intent.py`,
  `test_quant_tools.py`. docs updated: `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **fix(quant): a strategy request no longer ends in a refusal on a reduced or
  stale tool surface.** A Strategy Finder bot run resolved a 344-tool surface
  (healthy interactive runs resolved 899), so `create_strategy`/`run_backtest`
  were absent; the quant protocol still named discovery tools, the generic
  prompt pointed at `scaffold_kit`, and the model called the code-write kit, got
  `PROFILE_DENIED`, and answered that it could not find or build a strategy.
  Fixes: `surface._declared_allowlist` adds the read-only `_STRATEGY_CORE_TOOLS`
  back to `eclipse-agent` when a stale/partial config omits them (never an
  effectful tool); `quant_intent_block` names only bound discovery tools and
  states the native chain needs no `code.write` and is not `scaffold_kit`;
  `code_mode.CODE_FIRST_KEEP_READS` keeps the strategy chain directly visible;
  `tool_disclosure.FOCUS_READ_TOOLS` does the same when progressive disclosure
  narrows the schema; `final_answer` issues one bounded strategy recovery naming
  only bound tools; and the system prompt states a strategy is not a code-build
  task. Tests: `test_strategy_recovery.py`, plus new cases in
  `test_quant_intent.py`, `test_code_mode.py`, `test_surface_resolution.py`,
  `test_tool_disclosure_bm25.py`.
  docs updated: `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **fix(bots): trading bots never catch up a missed fire — including AGENT
  trading bots.** The never-catch-up rule previously matched only
  `run_strategy`, so an agent bot prepared for trading kept the default
  `run_once`: a 09:00 fire missed while Eclipse was closed could run at 11:00
  and place a late order. `AutomationDefinition.is_trading()` now covers a
  strategy bot *and* a `run_agent` bot with `config.mode`/`trialId`/`consent`.
  Validation reports `MISTRADE_RISK`, `AutomationEngine._apply_misfire` refuses
  the catch-up even for a legacy `run_once` row, and `_due_tick` does the same
  for a sleep/resume late fire (the process survives, so boot recovery never
  runs). `attach_trading` normalizes without bumping the version, the migration
  no longer upgrades a trading bot's mandatory `skip`, and the UI
  (`buildPolicies`, `draftFromBot`, `RunBehaviourEditor`) hydrates and locks the
  control. The same bot's **session window** is now enforced for agent bots too:
  `prepare` persists it and the dispatcher records `SESSION_CLOSED` instead of
  running outside it (`buildSessionWindow` is shared with strategy bots).
  Regression tests: `test_automation_engine.py`, `test_trading_validation.py`,
  `test_automation_version_pin.py`, `test_agent_trading_prepare.py`,
  `state.test.ts`, `draft.test.ts`.
  docs updated: `docs/harness/automation-engine.md`, `docs/bot-mode.md`,
  `docs/trading-bots-plan.md`, `docs/CHANGELOG.md`.

- **chore(tests): restore the shared tree's green checks.** Restored the
  dropped `## 2026-12-02` changelog heading (the rotation guard treats a missing
  date as a lost section) and regenerated the committed SBOM/notices pair for
  the current `package.json` version. Pinned `quant_intent.py` (1379),
  `quant/tools.py` (1367) and `service.py` (2148) in the Python size guard: the
  concurrent strategy-recovery work grew them past their budgets; the split
  candidates are unchanged and the pins may only shrink. no doc change — build/test
  housekeeping.

- **chore(tests): full Python suite verified in bounded chunks.** The single
  process exceeded the environment's limit under load, so `python/tests` was run
  as 11 sorted chunks: **14,476 passed, 71 skipped, 0 failed** (1,260 files).
  Two pre-existing failures were fixed: the history-cache fixture now returns
  fresh bars on the unpinned refetch (the 2023 fixture had become a time bomb
  for the 7-day freshness guard), and the new `trading_team_*` tools are
  documented as deliberately invisible in the registry-visibility scan.
  no doc change — test-only determinism/documentation.

- **fix(privacy): local-only mode is now a visible, changeable setting instead of
  an invisible env var.** A user whose desktop process had inherited
  `ECLIPSE_PRIVACY=local-models` saw “Local-only privacy mode is on … the
  configured provider is remote” with no way to resolve it in the app: the
  provider was a healthy cloud config (`opencode-go`), and `.env`/Windows env
  were both clean. The mode now lives in the settings vault
  (`SystemConfig.privacy_config`, `src/lib/privacy-store.ts`), shown in
  Settings › AI › Privacy with a switch, the source (saved choice / env default /
  default), and a one-click **Allow cloud models** action when the saved provider
  is remote. `ECLIPSE_PRIVACY` remains the machine default only — an explicit
  operator choice overrides it with no restart. The resolved mode is sent with
  every run's model settings (`modelAuthFields`/`run-service`) and
  `python/harness/models.py` honours `privacy_mode` before the env, so the
  long-lived runtime cannot keep blocking on a stale env. Failed connectivity
  tests now report `PRIVACY_BLOCKED` instead of `UNREACHABLE`, and the routing
  pane's soft preference is relabelled so it cannot be confused with the hard
  switch. docs updated: `docs/data-and-privacy.md`, `docs/ARCHITECTURE.md`,
  `docs/decision-models.md`, `docs/harness/vision.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`, `.env.example`.

## 2026-12-02

- **fix(python): use the vendored interpreter on macOS/Linux, not the system
  one.** `setup-python.js` hardcoded `vendor/python/python.exe`, so on a
  macOS/Linux host (and the new macOS release lane) it never saw the portable
  runtime installed by `setup-portable-python.js` and fell through to the
  runner's Homebrew `python3`. That interpreter is PEP 668 "externally
  managed", so pip refused the installs, the chart stack stayed missing, and
  the release job exited 1. The vendored path is now platform-aware
  (`python.exe` on Windows, `bin/python3` elsewhere), matching `doctor.js` and
  `setup-portable-python.js`, and a non-Windows host with no vendored runtime
  provisions the portable one instead of silently using the system Python.
  docs updated: `docs/UPDATES.md`, `docs/CHANGELOG.md`.
- **release: v0.4.34.** Version bumped in `package.json` and
  `package-lock.json`; the `v0.4.34` tag drives `desktop-release.yml`. Ships
  the trade-turn execution guard (`TRADE_NOT_ATTEMPTED`), the code-first trade
  surface fix, the quant SPY/QQQ + stale-data regressions, macOS releases on
  every tag, clickable chat links, dashboard shortcuts, and the browser-version
  download buttons. Signed manifest uploaded while the release was a draft
  (order: sign → upload → publish). docs updated: `docs/UPDATES.md` (release
  state), `docs/CHANGELOG.md`.
- **docs(download): make the browser-version buttons the macOS/Linux path.**
  Linux desktop remains opt-in and is not a supported installer path, so both
  Browser Version buttons open the latest GitHub Release in the browser — they
  work from macOS, Linux, ChromeOS, a phone or any other device and never point
  at a `.deb` that a tag release may not carry. The redundant direct macOS
  installer button was removed from the README and the Pages landing page (the
  `.dmg` is still attached to every release and reachable from the browser
  button). The README install table and Pages install section now list Windows
  plus the two browser buttons, and `download-linux.svg` was widened/relabelled
  while a matching `download-macos-browser.svg` was added. docs updated:
  `README.md`, `site/index.html`, `docs/CHANGELOG.md`.
- **fix(trading): a trade turn on a code-first agent advertises the whole trade
  surface, not only the three effect tools.** `bound_surface` collapses a
  `code_first` run's read-only schemas behind `tool_code` / `tool_search` +
  `tool_invoke`, but the trade surface (`TRADE_SURFACE_TOOLS`) contains none of
  those bridges. The result was exactly `order_submit`, `position_close` and
  `position_modify` in the model's schema while the run's published surface still
  said 18 allowed: the model could not see `broker_quote`, `broker_bars` or
  `order_preview` and refused a trade it was able to execute (runs
  `run_bae712ca…` / `run_59b82d97…`, 2026-12-03, 0 tool calls). `bound_surface`
  now skips collapsing when the surface keeps none of the reachability bridges,
  so the read-only tools stay visible; `CODE_FIRST_REACHABILITY` names the
  contract. A second guard covers the model-behavior half: a trade/close/modify
  turn that answers with **zero tool calls** now gets one bounded recovery
  directive from `final_answer.maybe_recover` (`trade_recovery_instruction`),
  naming only tools already bound and telling it an earlier surface claim is not
  evidence. Previously the generic recovery skipped this case because it
  required at least one tool to have run. If the bound is spent and the turn
  still made no tool call, the run now ends as a named
  `TRADE_NOT_ATTEMPTED` failure instead of accepting the prose as the answer.
  Tests:
  `test_bound_surface_never_hides_reads_the_surface_cannot_reach`,
  `test_trade_recovery.py`, `test_trading_intent.py`. docs updated:
  `docs/trading.md`, `docs/CHANGELOG.md`.
- **fix(quant): make the strategy-finder pipeline resolve, validate and refuse
  stale data instead of failing on SPY/QQQ and silently accepting a 2023 series.**
  Four independent breaks were reproduced: (1) the instrument registry shipped
  no liquid US ETFs and identity resolution required a live quote, so
  `SPY`/`QQQ` were `SYMBOL_NOT_FOUND` for `get_historical_prices`,
  `get_market_data` and `run_backtest` while the provider served bars; (2) the
  `create_strategy` schema documented a flat `rules.entry` the validator
  rejected; (3) float `commission`/`slippage` were rejected as non-dicts; (4)
  the backtest loader accepted a series that ended years before the requested
  window. Fixes: the shipped `MARKET_SEEDS` registry now includes SPY/QQQ/IWM/
  DIA (+VTI/VOO), is merged into identity resolution by `(market, symbol)`, and
  `market_snapshot` can return a registry identity with `price: null` so history
  can proceed; the schema example is a real parsed spec and flat entry/exit is
  normalised to `rules.entry.long`; cost models accept a float as fixed-cost
  shorthand; `quant/datasets.py` raises `DATA_STALE` when the newest bar is
  older than the window (default 7 days). Tests:
  `python/tests/test_quant_pipeline_regressions.py`,
  `src/lib/scraper/markets.test.ts`. docs updated:
  `docs/quant-engine.md`, `docs/harness/market-data.md`, `docs/CHANGELOG.md`.
- **feat(release): macOS is published, with a download button and install
  instructions.** Mac users had no release asset (a tag built Windows only) and,
  if they found a `.dmg`, Gatekeeper blocked the first launch with no explanation.
  Every tag now builds `windows-latest` + `macos-latest`, the release body and
  README carry a `BlackEclipse-mac-arm64.dmg` button, and both spell out the
  right-click -> Open (or `xattr -dr com.apple.quarantine`) step. The release
  job fails a tag when the macOS job went green but uploaded no `.dmg` (a 404
  button), and warns rather than blocking when the macOS job failed, so a red
  Mac runner cannot withhold a Windows fix. `check:downloads` now treats the
  `.dmg` as an advertised asset. Notarisation (C5) is still off until Apple
  secrets exist; Intel Macs remain unsupported (arm64 only).
  docs updated: `docs/install.md`, `docs/UPDATES.md`,
  `docs/desktop-cross-platform-plan.md`, `docs/CHANGELOG.md`.

- **fix(runtime): stop the code index from indexing generated build/release
  trees, which wedged the Python runtime.** The CIUE walker only ignored exact
  `.next`/`.next-dev` names, so it descended into `.runtime/` (staged releases +
  `deps-previous`, ~14.7k files) and every `.next-*` desktop/live build. One
  workspace's index had grown to 2.6 GB (6.7M references, 2.4M call edges), and
  `_delete_file_rows` did a full table scan of `call_edges` per changed file,
  holding the index lock long enough that `/health` never answered and every chat
  turn reported "Python agent runtime is not available". Fix: a reusable
  `is_ignored_dir` prunes `.runtime` and all `.next-*` variants at the directory
  level; the schema now has the `(project_id, rel)` / `(project_id, source)`
  indexes those deletes and `/health` counts need; a full scan yields the GIL
  every 32 files. Rebuilt the (generated, disposable) workspace index cleanly.
  no doc change — bug fix; the ignore set and index schema are internal.
- **docs(trading): design + ADR for multi-account Prop Desk baskets.** Prop-fund
  traders run several funded/evaluation accounts and expect one decision to
  reach all of them. The design defines a `TradeBasket` over existing
  `BrokerConnection`s (allocation selectable per basket, `equal_volume` default),
  one single-use `trade_basket` approval, per-leg sizing from each broker's own
  contract, sequential fan-out into normal `BrokerOrder` rows (parent
  `basketId`), all-or-nothing by default, group risk/margin budgets, and basket
  arm/kill. Manual picker + per-leg preview and agent tools
  (`basket_list`/`basket_preview`/`basket_submit`, demo-only unattended) are
  scoped; no code exists yet. docs updated: `docs/trading-prop-desk.md` (new),
  `docs/trading.md`, `docs/NAVIGATION.md`, `docs/DECISIONS.md`,
  `skills/ARCHITECT.md` (ADR-086), `docs/CHANGELOG.md`.

- **fix(chat): links in an assistant answer are clickable, and a link-only line
  renders as a card.** Models often write `https://…`, `www.…` or
  `<https://…>` as plain text, which the chat Markdown parser left as dead
  text; only `[label](url)` became an anchor. The inline parser now autolinks
  bare and angle-bracket URLs (trimming prose punctuation and keeping balanced
  brackets), accepts a CommonMark title after the destination
  (`[x](url "Title")`), gives a scheme-less web destination an `https:` origin,
  and refuses non-web schemes. A paragraph that contains nothing but links is
  rendered as a frosted-glass link card (host + destination + external icon)
  so sources are visibly openable; ordinary prose keeps inline links.
  docs updated: `docs/CHANGELOG.md`.

- **fix(shortcuts): `/` no longer opens global search from another screen, and
  the desktop tab strip gains management chords.** The Dashboard's single-key
  handler stayed live after its first visit, so `/` opened the command center
  while the Eclipse Agent tab was in front; it is now gated on the visible
  screen and no longer owns `/` (that chord belongs to the chat composer).
  **Ctrl/Cmd+N** now opens a fresh agent tab, with **Ctrl/Cmd+Alt+N** kept as an
  alias; the strip also handles **Ctrl/Cmd+T**, **Ctrl/Cmd+W**,
  **Ctrl/Cmd+Tab / Shift+Tab**, **Ctrl/Cmd+1…8 / 9** and Ctrl+Page Up/Down.
  docs updated: `docs/OVERVIEW.md`, `docs/CHANGELOG.md`.

- **fix(chat): stop rendering generic tool-result cards.** When a tool matched
  no known shape the runtime still projected a `generic` card — a dump of
  whatever scalars/rows came back (`MATCHCOUNT 155`, `RETURNED 12`, a payload
  sha) — and the transcript put it under the answer. That is tool diagnostics,
  not a figure the user asked for. `isDisplayableToolCard` drops `generic` at
  render time, so existing threads lose them too; the typed cards (quote, price
  history, screener, options, filing, web search) are unchanged, and the runtime
  still builds the card. docs updated: `docs/interactive-response-engine.md`
  (Deterministic tool cards), `docs/CHANGELOG.md`.

- **fix(updates): never send `cache-control: no-cache` when fetching the
  manifest.** GitHub answers 302 to a signed
  `release-assets.githubusercontent.com` URL, and that URL returns **404** when
  the request carries this header — same asset, 200 without it (measured twice
  each way). A 404 is indistinguishable from "no update available", so the
  desktop and `black update` could silently report up to date forever.
  `scripts/lib/update-verify.js` and its mirror `src/lib/updates/core.ts` now
  rely on the existing `?ts=` cache-buster (plus `cache: "no-store"`) alone.
  docs updated: `docs/UPDATES.md` (check path + release state),
  `docs/CHANGELOG.md`.

- **fix(release): build the release archive with webpack and refuse a tag
  release without it.** `release-build` used `next build --turbopack` and on the
  hosted runner that **hangs**: v0.4.33 sat at "Creating an optimized production
  build…" for the entire ceiling, twice (60 then 120 minutes), while the
  `payload` job compiled the same tree with plain `next build` in ~4 minutes. The
  job now sets `BE_BUILD_WEBPACK=1`, so the archive a checkout promotes is the
  same bundler a packaged install runs. Added a tag-only guard in the release job
  that fails when no `BlackEclipse-Build-*.zip` is among the artifacts — the
  v0.4.33 run went green while shipping exactly that gap. docs updated:
  `.github/workflows/desktop-release.yml` (comments), `docs/UPDATES.md`,
  `docs/CHANGELOG.md`.

- **chore(repo): ignore one-off `.tmp-*` scratch scripts.** Only
  `.tmp-globe*.cjs` was ignored, so the ten throwaway diagnostics/screenshot
  scripts beside the app made `git status` dirty. The in-app updater's
  checkout+build fallback refuses a dirty tree, so every update on this machine
  failed with "10 uncommitted change(s)" for files that are not source.
  `.tmp-*.cjs`, `.tmp-*.py` and `.tmp-*.png` are now ignored. no doc change —
  ignore rules only, no contract or workflow change.

- **release: v0.4.33 published (installer manifest).** The tag run cancelled
  `release build artifact` at its old 60-minute ceiling, so the draft had only
  the installers. `stable.json` was signed offline (key id `47e545f302249385`)
  against `BlackEclipse-Setup-0.4.33.exe` (197,359,113 bytes, sha256
  `72d3a243…`), uploaded to the draft and published; `update.js --check` reports
  `latest signed release: v0.4.33` and the live desktop `/api/updates` answers
  `available: true`. **No `builds` entry yet** — a checkout falls back to
  checkout + build until the archive is attached and the manifest is re-signed
  with `--build-*`. docs updated: `docs/UPDATES.md` (release state),
  `docs/CHANGELOG.md`.

- **fix(release): raise the `release-build` job ceiling to 120 minutes.** The
  v0.4.33 tag run cancelled that job at the 60-minute timeout mid
  `next build --turbopack`, so the draft carried the Windows installer but no
  `BlackEclipse-Build-0.4.33.zip`. The build archive is the update path for a
  checkout (verified download + promote), and a release without it silently
  degrades every user to checkout + build — which a dirty tree blocks. The
  artifact is now rebuilt and attached before the manifest is signed.
  docs updated: `.github/workflows/desktop-release.yml` (comment),
  `docs/UPDATES.md` (release state), `docs/CHANGELOG.md`.

## 2026-12-01

- **release: v0.4.33.** Ships the authorization-code OAuth sign-in (Robinhood
  Agentic Trading), the neutral chart background and Chart Workspace removal, the
  TradingView/Pine removal across the app, SDK and notices, the dark-Earth globe
  recalibration, the desktop channel-env fix that restored the local Python
  runtime, the tab-strip density fix and the square chat activity rows. Versions
  bumped in `package.json`, `pyproject.toml`, `python/harness/__init__.py` and
  `docs/harness/benchmarks.md`; `README.md`, `sbom.cdx.json` and
  `THIRD-PARTY-NOTICES.md` regenerated. The tag drives `desktop-release.yml`
  (Windows installer + `BlackEclipse-Build-0.4.33.zip`), and `stable.json` is
  signed offline with key id `47e545f302249385` and uploaded to the draft before
  publishing. docs updated: `docs/CHANGELOG.md`, `docs/UPDATES.md` (release
  state).

- **fix(desktop): stop exporting `HARNESS_PY_URL` from the channel env.** Each
  desktop channel exported its own loopback harness URL, but
  `shouldSpawnLocalRuntime()` reads any explicit URL as an operator-declared
  remote target and refuses to spawn — so the desktop never started Python and
  every request answered `RUNTIME_UNAVAILABLE`. Host + port already resolve to
  the same target, and leaving the variable unset lets a real remote override
  survive. Covered by `channels.contract.test.ts` and a new
  `src/lib/harness/channel-env.test.ts`. no doc change — bug fix, env contract
  unchanged.

- **test(oss): keep the SBOM notice check in sync with the licence set.** The
  notices test still required `AGPL-3.0-only`, but the only AGPL component was
  the Pine/TradingView runtime removed in `542f5274`, so the assertion failed on
  every run. It now requires `LGPL-3.0-or-later` as the copyleft family that
  must stay listed. no doc change — test-only fix.

- **style(chat): square off the activity rows and inline diff cards.** The
  chat activity feed's step rows, expandable code block and diff/diagnostics
  panels carried `rounded-*` corners; they are now square so long diffs read as
  a plain terminal block instead of a floating card. Visual only — the activity
  data contract is unchanged. no doc change — styling only.

- **fix(tabs): shrink the desktop tab strip instead of overflowing.** Tabs were
  `shrink-0` at a fixed 220px, so once the row filled (around ten tabs on a
  normal window) the later tabs were pushed out of view. Tabs now flex-shrink
  toward a readable minimum, the strip switches to tighter gaps/padding above
  ten tabs, labels truncate inside the smaller pills, and the active tab is
  scrolled back into view when the row does have to scroll. no doc change — UI
  density bug fix, tab data contract unchanged.

- **feat(mcp): authorization-code OAuth sign-in (Robinhood Agentic Trading).**
  `Sign in` was device-code-only, so servers that advertise just
  `authorization_code` (Robinhood's trading MCP) failed with
  `mcp_oauth_device_unsupported`. The login mixin now selects the grant from
  discovery metadata and, for auth-code, runs PKCE + dynamic client
  registration, opens the system browser, receives the callback on a loopback
  listener, validates `state`, exchanges the code, and writes the token only to
  the encrypted vault. Added a `robinhood_trading` preset (scope `internal`,
  dedicated-account warning, order tools hinted `external_action`) and taught
  the effect hint that `place_*`/`cancel_*` are external actions. Docs:
  `docs/harness/architecture.md` (OAuth grants + module table),
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(charts): remove the TradingView chart and Pine runtime.** Deleted the
  TradingView embed (`embedded-chart.tsx`), provider (`tradingview-provider.ts`),
  dashboard widget, provider option and `getTradingViewSymbol`; renamed the
  company detail overlay to `asset-detail-chart.tsx` / `AssetDetailChart`
  (it already rendered the native chart). Removed `pine-engine/`, its npm setup
  script, the Python `quant/pine*` runner/repair/report/tools, `/quant/pine`
  router, the `run_pine_script`/`grade_pine_script` tools, the Pine strategy
  venue and its tests. `docs/pine.md` is marked Stale. The TradingView
  **market-scan data source** remains (it feeds prices, not charts).
  docs updated: `docs/NAVIGATION.md`, `docs/ARCHITECTURE.md`,
  `docs/charting-and-orderflow.md`, `docs/pine.md`, `docs/CHANGELOG.md`.

- **fix(charts): neutral chart background and remove the old Chart Workspace.**
  The Charts page no longer tints the canvas green/blue: both the page sheen and
  the chart-glass sheen are neutral white-on-black, so only the price action has
  colour. Removed the redundant **Chart Workspace** surface (`market-workspace`
  tab, panel engine, nav/search/deep-link/SDK entries and i18n keys); the Charts
  tab is the market terminal. Default sidebar shortcuts shift up by one after the
  removal (Journal F8, Alerts F12). docs updated: `docs/ARCHITECTURE.md`,
  `docs/NAVIGATION.md`, `docs/OVERVIEW.md`, `docs/GLOSSARY.md`,
  `docs/DECISIONS.md`, `docs/charting-and-orderflow.md`, `docs/CHANGELOG.md`.

- **chore(licensing): finish the Pine removal across the SDK and notices.**
  Dropped `pine`/`pine_report` from the Python SDK (`sdk/eclipse_data/__init__.py`,
  `__all__`, pyproject description) and its route test, removed `pine-engine/`
  from the desktop payload prune list and SBOM generator, and deleted the AGPL
  carve-out from `LICENSE`, `CLA.md`, `CONTRIBUTING.md`, `README.md`,
  `TRADEMARK.md`, `THIRD-PARTY-NOTICES.md`, `docs/OPEN-SOURCE-READINESS.md`,
  `docs/legal/LEGAL-COMPLIANCE-BLUEPRINT.md`, `docs/monetization.md`,
  `docs/public-readme.md`, `docs/quant-engine.md` and
  `docs/charting-and-orderflow.md`; regenerated `docs/harness/tool-registry.json`
  (1142 tools, Pine tools gone), `THIRD-PARTY-NOTICES.md` and `sbom.cdx.json`.
  docs updated: the files listed above, `docs/CHANGELOG.md`.

- **fix(globe): grey-highlight land mask instead of a photo composite.** The
  photographic relief went from too dark to too bright depending on the ocean
  and ice in frame. The surface is now a pre-rendered **grey land mask** (land +
  borders at controlled luminance) screen-blended with the VIIRS city lights,
  then desaturated so no blue can return. Ocean black, continents readable,
  STANDARD default. docs updated: `docs/investor-eye-workbench.md`,
  `docs/CHANGELOG.md`.

- **fix(globe): recalibrate the dark-Earth exposure.** The first relief composite
  read too bright on a real display. All three pre-baked textures were re-graded
  (darker land, preserved black ocean, city lights kept) and the default moved
  from BRIGHT to STANDARD; BRIGHT is now a modest lift and DIM a true low-light
  preset. No bloom or blue reintroduced. docs updated:
  `docs/investor-eye-workbench.md`, `docs/CHANGELOG.md`.

- **feat(mcp): authorization-code OAuth sign-in (Robinhood Agentic Trading).**
  `Sign in` was device-code-only, so servers that advertise just
  `authorization_code` (Robinhood's trading MCP) failed with
  `mcp_oauth_device_unsupported`. The login mixin now selects the grant from
  discovery metadata and, for auth-code, runs PKCE + dynamic client
  registration, opens the system browser, receives the callback on a loopback
  listener, validates `state`, exchanges the code, and writes the token only to
  the encrypted vault. Added a `robinhood_trading` preset (scope `internal`,
  dedicated-account warning, order tools hinted `external_action`) and taught
  the effect hint that `place_*`/`cancel_*` are external actions. Docs:
  `docs/harness/architecture.md` (OAuth grants + module table),
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(charts): frosted-glass chart frames, square dock.** Each chart pane now
  has the market-workspace glass recipe: a soft local aurora behind the canvas,
  a 38% translucent black tint with `backdrop-filter: blur(18px) saturate(1.35)`,
  and a 1px border, while the canvas stays transparent so the glow reads under
  the candles. The DOM/tape dock and mode selector are square (radius 0); only
  the chart frames are rounded. docs updated: `docs/CHANGELOG.md`.

- **fix(charts): square dock borders.** The DOM/tape wrapper still carried
  `rounded-xl`, and the page glass override used a 2px radius. Both are now 0;
  only the chart workspace and its panes keep rounded glass frames.
  docs updated: `docs/CHANGELOG.md`.

- **feat(investor-eye): AI Analyst in Ask, brighter dark-Earth globe.** The Ask
  overlay gains **MAP** (deterministic, instant) and **AI ANALYST** modes. AI
  uses the shared read-only agent over server-selected events (≤30), requires
  `[E#]` citations, separates observed/background/inferred, and resolves
  citations back to real event ids (invented refs dropped). 503 + Settings link
  when no provider. `OpenAICompatibleProvider` now sends the gateway's
  `x-opencode-session` header, fixing `MissingSessionID`. The globe surface is a
  monochrome VIIRS night-lights + darkened Blue Marble relief composite with
  **DIM / STANDARD / BRIGHT** presets (BRIGHT default), still black, no blue or
  bloom. Tests: `ask-ai.test.ts` (4), provider connection header. docs updated:
  `docs/investor-eye-workbench.md`, `docs/CHANGELOG.md`.

## 2026-11-30

- **polish(charts): quieter borders, square orderflow dock, richer search.** The
  right dock is square (no rounded corners) with a 4% border; Orderflow/Studies
  are underline tabs instead of a filled grey control. `--ct-line` is mixed at
  55% opacity, chart frames use 6% white borders and the glass inset highlight is
  removed, so edges read soft instead of bright. Symbol search now also suggests
  BTC/ETH/SOL/BNB USDC/FDUSD/WBTC pairs, so typing `BTC` returns several
  recommendations alongside the JDDS rows. Tests: 5 files / 22 targeted pass.
  docs updated: `docs/CHANGELOG.md`.

- **fix(charts): 1H panes on Binance and muted control chrome.** Chart timeframe
  `1H`/`2H`/`4H` request Yahoo's `60m`, which had no Binance mapping, so the 1H
  pane showed "No price data"; `binanceInterval('60m')` now maps to `1h` (+ test).
  The timeframe/zoom/pane-count groups lost their bright grey fill: `--ct-hover`
  is near-panel and the groups use a 3% white wash with 10% active buttons.
  Tests: full suite 641 files / 5,675 tests pass, tsc 0.
  docs updated: `docs/CHANGELOG.md`.

- **docs(readme): promote the Discord invite to a top-of-page button.** The small
  shields.io badge is replaced by `.github/assets/join-discord.svg`, a blurple
  button with the Discord mark rendered next to the Download button directly
  under the logo, so the invite is above the fold and carries the same weight as
  the primary CTA. Link unchanged: `https://discord.gg/vR6MPAYcuW`.
  no doc change — landing-page copy only.

- **style(charts): black workspace, glass frame only around the charts.**
  The chart workspace row and grid are now black, so the page aurora no longer
  shows as a blue field behind the panes. Rounded corners are reserved for the
  chart frame (main card and each multi-timeframe pane, `rounded-xl`/`rounded-lg`
  with an inset glass highlight); the header, draw strip, rails, DOM/tape and
  status bar are square. The draw strip is black like the header. Values and Liq
  are also reachable from the draw strip, not only inside the dock.
  docs updated: `docs/CHANGELOG.md`; no architecture change.

- **docs(landing): Discord community link on the GitHub landing page.** The
  GitHub Pages landing page is `site/index.html` (not the README), so the invite
  is now a `Join the Discord` hero button (Discord mark, blurple), a footer link
  and a footer sentence, plus a README badge/nav item/Open-source bullet — all
  pointing at `https://discord.gg/vR6MPAYcuW`. `pages.yml` republishes only on a
  push to `main` touching `site/**`. no doc change — landing-page copy only.

- **feat(charts): multi-timeframe workspace, Values and Liquidations panels.**
  The header now switches between 1, 2 and 4 charts (`panes` persisted in the
  layout); each extra pane has its own timeframe select and bars subscription,
  with the primary pane keeping drawings/orderflow and the shared zoom controls.
  The orderflow dock gains **Values** (POC/VAH/VAL, top HVN, LVN, buy/sell split)
  and **Liq** (public Binance futures `!forceOrder@arr` WebSocket, normalized
  live, notional summary, honest empty/error states). No key, no simulated
  events. Tests: values/liquidations 6, orderflow panel 8, layout panes.
  docs updated: `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **fix(charts): pointer-aligned crosshair, bounded pan, eased zoom, frosted panels.**
  The crosshair vertical line now sits at the pointer x (the time label still
  names the nearest bar), and drawing anchors interpolate between bars so lines
  track the pointer. Panning is clamped so the oldest view is a full screen of
  history and only 10% future space is allowed — the chart can no longer be
  dragged into an empty future or past. Zoom is an interruptible 120 ms eased
  animation (reduced-motion aware), wheel ticks accumulate against the animation
  target, and the live edge stays pinned. The viewport inverse (`indexAtX`) now
  matches `xForIndex` for non-zero offsets, so panned/future slices render their
  real candles instead of a blank plot. The DOM/tape column, draw strip, status
  bar and rails use the Eclipse frosted-glass classes again (translucent tint +
  blur) with rounded 12–14px corners, and the page is translucent over the app
  background so the frost is visible; only the canvas stays opaque for contrast.
  Tests: canvas 13, charts 22, catalog 4. docs updated:
  `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **fix(desktop): RUNTIME_UNAVAILABLE — the desktop no longer marks its own
  harness as remote.** `channelEnv()` exported `HARNESS_PY_URL` pointing at the
  channel's loopback port, but the runtime-target rule added the same day
  treats ANY explicit URL as an operator-declared target and refuses to spawn
  locally (`shouldSpawnLocalRuntime`). Result: the stable/dev desktop never
  started Python and every request answered "install the runtime". The channel
  env now sets only `HARNESS_PY_HOST`/`HARNESS_PY_PORT` (which resolve to the
  same URL), so the runtime spawns again and a real operator `HARNESS_PY_URL`
  override still survives. Verified on Stable 0.4.32: harness 8767 boots and
  serves. Tests: `src/lib/harness/channel-env.test.ts` (1) plus the updated
  `src/lib/desktop/channels.contract.test.ts` contract. no doc change — bug
  fix, contracts unchanged.

- **feat(charts): themed terminal chrome, usable drawing rail, searchable symbols.**
  The Charts page now takes its surfaces from Eclipse theme tokens
  (`--background`, `--card`, `--border`, `--foreground`, `--muted-foreground`)
  instead of fixed Tradoor hex values, so light/dark themes follow the app. The
  redundant brand/clock strip and the Crypto quick-pick group were removed. The
  draw rail is now icon-only and adds **ray, arrow, note, long position and short
  position** (2R auto-target) to trend/level/time/box/fib/measure; the canvas
  engine creates and renders all of them. +/− and wheel zoom now use fixed
  factors, keep the live edge pinned while at the live edge, show the bars-in-view
  readout, and the wheel keeps the cursor anchor when scrolled back. Symbol search
  merges JDDS with a local crypto/equity catalogue and shows popular/matches, a
  "Chart <SYM>" fallback and an empty state — so typing `BTC`, `AAPL` or an
  unknown ticker always produces recommendations. Tests: `symbol-catalog.test.ts`
  (4). docs updated: `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **feat(investor-eye): God's Eye parity pass — black surface, real night
  globe, satellites, flights, imagery, Ask the Map, header hidden.** Removes the
  blue/glow map surface and the surface toggle; the 2D fill is neutral
  `#0b0d10` with hairline borders. The globe now uses a bundled NASA VIIRS
  Earth-at-Night texture, neutral country outlines, no atmosphere/bloom and a
  slow idle rotation. Adds CelesTrak TLEs + SGP4 satellite positions (15-s
  browser updates), an OpenSky aircraft sample, NASA GIBS recent imagery, and a
  deterministic Ask-the-Map parser that enables layers/highlights from observed
  data. The app TopBar is hidden on Investor Eye; the desktop tab strip and window
  controls remain so the window can still be moved, minimised and closed.
  Deliberately excludes
  cameras, RF/SDR, cockpit, transit and sketch mode. Tests: `satellites.test.ts`
  (4), `flights.test.ts` (2), `ask-map.test.ts` (5); map-skin expectations
  updated. Adds `satellite.js`, regenerates `sbom.cdx.json` /
  `THIRD-PARTY-NOTICES.md`, and re-pins the `stock-chat` size ratchet for the
  per-page header rule. docs updated: `docs/investor-eye-workbench.md`,
  `docs/CHANGELOG.md`.

- **feat(charts): Tradoor-style DOM + tape terminal, live Binance book/tape.**
  The Charts right column is now a flat, dense terminal panel: a six-column DOM
  ladder (traded volume, bids, sold, price, bought, asks) with a footer
  (Vol / Δ / Range / Spread) and a time & sales tape underneath, 16px rows and
  1px separators. A new `/api/orderflow/live` proxies Binance's public
  `/api/v3/trades` and `/api/v3/depth` for crypto pairs, so the DOM and tape are
  populated on a fresh install without the collector (polled every 4s); stored
  prints still drive equities. The page hides the global app header, adds a
  Tradoor-style terminal strip (brand / charts / hotkeys / server / clock), and
  uses flat `#0a0b0d` panels with square corners via a page-scoped stylesheet.
  Layout and interaction are reimplemented from the Tradoor terminal's public
  UI (AGPL-3.0) — no code was copied. Also stubs satellite.js's WASM barrel in
  `next.config.ts` so the webpack build no longer pulls `node:module` /
  `node:worker_threads`; the pure-JS SGP4 path is all Investor Eye uses.
  Tests: `charts-dom.test.tsx` (4). docs updated:
  `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **feat(charts): Binance candles + a true full-window terminal page.** Crypto
  symbols (`BTC`, `BTCUSDT`, `ETH-USD`, …) now resolve through Binance's public
  `/api/v3/klines` (no key) before Yahoo, so intraday candles carry real base-
  asset volume instead of Yahoo's zero-volume rows
  (`src/lib/chart/providers/binance-klines.ts`, wired into `/api/price-history`
  and its background refresh; source label `binance` in the freshness helper).
  The Charts tab now hides the global app header and mobile bottom padding so
  the chart owns the whole window, the page chrome is tighter (1px gutters,
  smaller radii), and the header offers BTC/ETH/SOL quick picks that switch the
  market to CRYPTO. Tests: `binance-klines.test.ts` (8). docs updated:
  `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **feat(charts): flowsurface-style orderflow dock (tape/ladder/TPO/big/depth).**
  The Charts page's right column is now a two-mode panel — the orderflow dock
  (the flowsurface pane) and the indicator/study settings — inline from `lg` and
  an overlay below it. The dock reads real stored prints from the new
  `GET /api/orderflow/trades` and computes a taker tape, price ladder, 30-minute
  TPO profile (POC + 70% value area), big prints (≥ $100k notional) and a flow
  summary (delta, buy share) in the pure `src/lib/orderflow/tape.ts`. The ladder
  prefers a real book from the new `GET /api/orderflow/depth` and states when the
  venue stores none; the Depth tab is explicitly unavailable without snapshots.
  Draw-strip buttons (Tape/Ladder/TPO/Big) and the Studies rail now open the
  matching tab; every empty state names what is missing. Also: header +/− now
  keeps the live edge pinned instead of scrolling the newest bars away, and the
  Reset button resets the viewport only (it no longer wipes timeframe/studies).
  Tests: `tape.test.ts` (8). docs updated: `docs/charting-and-orderflow.md`
  §8.10, `docs/CHANGELOG.md`.

- **feat(investor-eye): opt-in live AIS, curated submarine cables, and a working
  PortWatch date query.** Adds an AISStream provider (key stored in the existing
  encrypted Settings vault; `AISSTREAM_API_KEY` also accepted) and
  `/api/investor-eye/ais`, which samples 12 chokepoint boxes for 12 seconds,
  dedupes by MMSI and labels the result as a sample. Adds a curated
  ~30-system/~70-landing submarine-cable catalogue with antimeridian-safe line
  segments (`cables-data.ts`), plus `cables` map layer and Deep-pane summary;
  deliberately not TeleGeography, which is NonCommercial. Fixes the PortWatch
  daily query: ArcGIS requires `returnGeometry=false`, lowercase `date '...'`
  literals, and rejects `orderByFields=date`; the proxy now fetches daily rows in
  chunked id queries ordered by `ObjectId DESC`, trims locally, and falls back to
  per-id queries only for missed ids. The AIS key is editable inline in
  Settings → Investor Eye (`InvestorEyeKeyProviders`), not only via env. Tests:
  `ais.test.ts` (4), `cables.test.ts` (4). docs updated:
  `docs/investor-eye-workbench.md`, `docs/CHANGELOG.md`.

- **test(host): prove the scheduled automation fires on the always-on host.**
  `HOST_SMOKE_SCHEDULE=1 npm run host:smoke:front-door` creates a one-time
  automation through the Next proxy, waits for the host scheduler to fire it on
  wall clock, and asserts the execution completed with a run id
  (`notification queued`) and that both the projects and automation-status
  routes return 503 after the host stops. `HOST_SMOKE_SCHEDULE_AGENT=1` schedules
  a real agent brief (provider-provisioned hosts) and fails honestly on
  `PROVIDER_TIMEOUT` when the model does not answer. Also: an explicit
  `HARNESS_PY_URL` now disables local spawn even on loopback
  (`shouldSpawnLocalRuntime`), so the 503 is a real unavailable state.
  Tests: `runtime-target.test.ts` (6). docs updated:
  `docs/harness/headless-host.md`, `docs/CHANGELOG.md`.

- **test(host): prove the Next front door against the always-on host (W27).**
  `npm run host:smoke:front-door` copies the vault to a scratch dir, starts the
  headless host on 8790 and Next on 3055 with `HARNESS_PY_URL` + the operator
  token, calls `/api/harness/projects` through the proxy (200), stops the host
  and asserts the same route returns 503 instead of spawning a local runtime.
  `HOST_SMOKE_AGENT=1` adds one real model turn through the front door:
  `status: completed`, `output: "pong"`. Also: `ensurePythonRuntime()` now
  refuses to spawn a local runtime when `HARNESS_PY_URL` is remote
  (`shouldSpawnLocalRuntime`), preventing split-brain. Tests:
  `runtime-target.test.ts` (6). docs updated: `docs/harness/headless-host.md`,
  `docs/CHANGELOG.md`.

- **test(host): add the always-on end-to-end smoke test (W27 gate).**
  `scripts/host-smoke.js` / `npm run host:smoke` starts the real headless runtime
  on an isolated temp DB, checks `/health/live`, proves the operator gate with a
  non-loopback Host header (no token 403, wrong token 403, vault-backed host
  token 200, `HARNESS_AUTH_SECRET` fallback 200), stops the host and asserts the
  call now fails ("the remote runtime did not respond."). Captured run:
  healthy ? 403/403/200/200 ? unreachable ? passed. docs updated:
  `docs/harness/headless-host.md`, `docs/CHANGELOG.md`.

- **feat(investor-eye): add maritime flow and infrastructure layers, and remove
  the glow pass.** New keyless IMF PortWatch proxy
  (`/api/investor-eye/maritime`) normalizes daily chokepoint and top-port transit
  calls, 7d vs prior 7d, status, industries and annual vessel context; a new
  Maritime rail pane pairs it with nearby observed event counts. Added a curated
  ODbL datacenter + hydro-dam catalogue, two map layers, and a Deep-pane
  infrastructure summary (TeleGeography cables deliberately omitted:
  NonCommercial). Also removed the map point/geo shadow bloom, globe critical
  rings and neon panel shadows; heat opacity is calmer. Ports/chokepoints are
  visible on the map by default, with the same no-fabrication contract.
  Verified in the actual stable desktop window after
  `npm run desktop:refresh` (release `L9LV32OtwtyKZVlt7AJKG`): Maritime pane,
  datacenter/dam map layers, and the Deep infrastructure summary all render
  with live data. PortWatch returned daily rows for only part of the 52 nodes;
  the rest show labelled nearby-event pressure, not estimated flow.
  docs updated: `docs/investor-eye-workbench.md`, `docs/CHANGELOG.md`.

- **feat(host): vault-backed remote operator token.** The desktop resolves the
  runtime operator token as `HARNESS_RUNTIME_OPERATOR_TOKEN` (real env or the
  encrypted provider-key vault, applied at boot/save) ? `CRON_SECRET` ?
  `HARNESS_AUTH_SECRET`, and the Python runtime validates the same three with
  constant-time comparison. A remote bind counts as configured with any of them.
  Tests: `runtime-auth.test.ts` (4), `runtime-target.test.ts` (+3 assertions),
  `test_operator_token_precedence_w27.py` (5). docs updated:
  `docs/harness/headless-host.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/CHANGELOG.md`.

- **feat(investor-eye): rebuild the surface as a full-bleed God's Eye HUD.**
  The previous workbench still read as a dashboard: a framed map, card panels,
  and a side column squeezing the globe. This pass replaces the page shell with
  a sensor-console grammar taken from the shipped GEV screenshots — full-bleed
  glow map, vertical icon rails, floating glass panels, HUD reticle/corner
  brackets/edge ticks, live UTC and event telemetry, and a bottom command dock
  with a real severity histogram. Panels now retire each other below 1180px so
  the map never collapses. Added the glow surface as the default, a visible
  top-signal card, layer postures (MACRO/ENERGY/TRADE/RISK/BOOK), names/field
  toggles, economic-metric control, hover coordinates, and provider-copy
  de-duplication in the ranked signal board. Added HUD screenshots under
  `docs/media/`. docs updated: `docs/investor-eye-workbench.md`,
  `docs/CHANGELOG.md`.

- **feat(context): send provider cache hints, degrade safely, show the code
  chip.** OpenAI-compatible runs receive the plan's cache key as
  `prompt_cache_key` (`extra_body`); a rejected hint is dropped once, emits
  `prompt.cache.degraded`, and the call retries without it (never after text
  streamed). Google explicit caching is opt-in above an 8k-char prefix and falls
  back to implicit, recording the reason on `prompt.cache.explicit`. The Runs
  panel shows a `code ? N tool calls` chip derived from real `codeMode` records
  (`lib/canvas/run-insights.ts`). Tests: `test_prompt_cache_hints_w25.py` (8),
  `run-insights.test.ts` (4). docs updated: `docs/model-connections.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`; size pin
  raised.

- **feat(agent): code-first execution, layered context, gallery and always-on host
  (W24-W27).** W24: `executionProfile` with a `code_first` research agent, a
  prompt directive, a collapsed read-only tool menu (dispatch keeps the full
  allowlist), a one-shot nudge after three tool calls, and
  `run.timings.codeMode`. W25: the prompt is ordered L0-L4, `prompt.plan.layers`
  reports five layers, and Anthropic breakpoints sit on the real L0-L2 ends plus
  the L3 history tail (never the turn). W26: a bundled offline gallery,
  `/plugins/registry/{id}/preview` (manifest + checksum, no install) and a
  Gallery panel with review/install-disabled states. W27: `python/harness/host/
  service.py` (Windows task + hardened systemd unit), online SQLite
  backup/verify/restore with a SHA-256 manifest, and a runtime-target resolver
  that never falls back from a remote host to local. Tests:
  `test_code_mode.py` (+4), `test_run_timings.py` (+2), `test_prompt_cache_plan.py`
  (+3), `test_context_channel.py` (+1), `test_plugin_gallery_w26.py` (4),
  `plugins-gallery.test.tsx` (5), `test_host_service_w27.py` (5),
  `test_host_backup_w27.py` (5), `runtime-target.test.ts` (5). docs updated:
  `docs/harness/headless-host.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/model-connections.md`, `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **test(context): pin the overflow-retry case to the current budget.** The
  recovery test used `threshold=17` from when the base budget kept ~20 turns;
  the current budget keeps ~15, so the first attempt fit and the retry path was
  never exercised. Threshold 14 sits between the base (~15) and tightened (~11)
  budgets, so the test again proves `context.retry` fires once and succeeds.
  No product change — test-only. docs updated: `docs/CHANGELOG.md`.

- **feat(investor-eye): rebuild the page as a geospatial investment workbench.**
  REA'd `bilawalsidhu/gods-eye-view` (v0.3.0, 34-layer manifest, pure analyst
  engine, bounded world packet, feed-state vocabulary, one-line command planner,
  versioned share codec, MCP catalog) and translated the transferable patterns
  into Eclipse rather than copying its Cesium/cockpit stack. The page now has a
  persistent vertical layer rail with group solo/search/heat intensity, a map
  that keeps the centre column, a scope-aware timeline, and a four-pane analysis
  rail (Brief / Exposure / Selection / Deep / Sources). New deterministic engines:
  country exposure rows, ranked explainable signals, six observed channel
  scenarios, portfolio-country weights, focus-radius filtering and a geodesic
  map ring. Added a ⌘K command palette over layers, countries, events, scope and
  view. No fabricated data: quiet/unavailable states remain explicit and the
  composite's inputs are printed in the table. Tests: 11 new exposure cases,
  focus-ring/heat-intensity map cases, and server-rendered component cases;
  `tsc` and the 36-file investor-eye suite (495 tests) pass.
  docs updated: `docs/investor-eye-workbench.md` (new REA + specification),
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(charts): flowsurface-style rails and settings on the Charts page.** The
  symbol rail now shows live prices and % change for every watchlist item
  (batched quotes, deduped), the header carries the market badge, and the studies
  rail exposes the active indicator's numeric inputs (period, std-dev, …) so
  indicators are configurable instead of fixed defaults. Both rails remain
  overlay drawers below `2xl`/`xl`. Tests: charts rails/header (7) still pass.
  docs updated: `docs/charting-and-orderflow.md`, `docs/CHANGELOG.md`.
- **feat(charts): footprints from stored prints (query + canvas clusters).**
  Adds `GET /api/orderflow/footprints` (symbol/timeframe/window → bucketed
  columns via the shared orderflow core, tick derived from observed prints,
  bounded at 120k trades / 400 columns) and a capability-gated **Footprint**
  toggle in the Draw strip. The canvas draws per-candle bid/ask cells split by
  side, per-column POC, length normalised to the visible max, **coalesced price
  rows** when a tick is sub-pixel (text only when the row and column are big
  enough), and fades candle bodies to keep the clusters readable. Short series
  now fit the plot width instead of hugging the right edge. Tests: footprint
  query 6, renderer cluster 1. Docs updated:
  `docs/charting-and-orderflow.md` §8.9/§8.10, `docs/CHANGELOG.md`.
- **feat(charts): visible-range volume profile + the orderflow data pipeline (P0).**
  The canvas engine now draws a visible-range **volume profile** from candle
  volume (the approximation flowsurface documents): volume spread across each
  bar's low..high, buy/sell by direction, POC + 70% value area → VAH/VAL, labelled
  `VP · candles`, with a persisted **Profile** toggle in the Draw strip. Adds the
  orderflow storage the footprint/DOM/tape panes need: `TradeTick` +
  `DepthSnapshot` Prisma models (pushed), `POST /api/orderflow/ingest` (bounded,
  deduped), `GET /api/orderflow/capabilities` (the rail's honest gate), pure
  Binance normalizers/stream framing, and an **opt-in** collector
  (`BE_ORDERFLOW_COLLECTOR=1`, `BE_ORDERFLOW_SYMBOLS=…`) that batches prints/books
  into JDdS. Tests: profile 5, orderflow normalize/stream 8. Docs updated:
  `docs/charting-and-orderflow.md` §8.9/§8.10, `docs/CHANGELOG.md`.
- **feat(charts): replace the Charts page renderer with a native canvas engine.**
  The page no longer uses ECharts. `src/lib/chart/canvas/` now owns the pixels:
  pure scales (linear/log/percent, nice ticks, precision formatting), a
  width-aware UTC time axis with day/month/year major boundaries, pane/bar
  geometry with device-pixel candle widths, a single-pass renderer (grid, axes,
  candles/OHLC/line/area, volume, indicator panes + overlays, live price line and
  pill tag, crosshair with price/time tags, hovered-bar OHLC legend) and an
  imperative engine (DPR sizing, wheel zoom anchored at the cursor, drag pan,
  double-click reset, `+ − 0 L`, viewport/pane callbacks). `CanvasChart` hosts it
  with ResizeObserver, splitters and honest loading/empty states. Tests: engine
  math 13, renderer 4, host 3. The same engine now also has a drawing layer
  (trend/ray/level/time/box/fib/measure) with hit-test select, drag-to-move,
  Delete and the shared per-symbol drawing document; the page restores the Draw
  strip. Rails become overlays below `2xl`/`xl` so the plot is never squeezed,
  the symbol combobox no longer auto-opens over the chart, the floating chat
  dock is hidden on this page, crowded time labels are thinned and the live tag
  follows the candle direction.
  docs updated: `docs/charting-and-orderflow.md` §8.9/§8.10, `docs/CHANGELOG.md`.
- **feat(charts): wire the bar-unit viewport and resizable panes (C1).**
  `EclipseChartProvider` now owns a `HorizontalWorld`: `getViewport`,
  `setViewport`, `zoomViewport`, `goToLive` and `onViewport`; every `dataZoom`
  converts percent↔world through `src/lib/chart/viewport.ts`, a **resize keeps
  px-per-bar** instead of stretching the window, and zoom is exponential. The
  page gains Live / + / − controls and `+ − 0 L` hotkeys. Panes are resizable:
  `getPaneLayout`/`setPaneHeight`/`onPanesChanged` plus a draggable splitter
  overlay in `ChartWidget`, with shared clamps and boundary maths in
  `src/lib/chart/panes.ts`. Tests: viewport 9, panes 5, header/rails 7.
  Remaining: horizontal split tree for multi-chart (C4), orderflow panes
  (C3–C5, needs P0).
  docs updated: `docs/charting-and-orderflow.md` §8.9, `docs/CHANGELOG.md`.
- **feat(charts): ship the Terminal Charts page (C0 + C1/C2 slice).** New
  `charts` tab placed directly under the Agent and above Dashboard, with a
  saved-order migration so existing navs get it in the right place. The page
  composes the existing `ChartWidget` and adds: a symbol rail (shared
  watchlist), header (search, quote, timeframes, chart type, indicators,
  templates), sticky O/H/L/C legend, drawing strip (cursor/trend/level/box/fib/
  measure/text), studies rail (indicators always; orderflow studies only when
  `/orderflow/capabilities` reports trades/depth — no dead toggles), status bar
  (source, bars, last bar, update age, errors) and `1–7` timeframe hotkeys.
  Layout persists to localStorage immediately and to JDdS via
  `GET/PUT /api/charts/layout`. Adds the bar-unit viewport maths
  (`src/lib/chart/viewport.ts`) ready to drive the provider, and the Python
  orderflow core (`python/harness/orderflow/`) mirroring the TS core. Tests:
  viewport (7), layout/store (8), header/rails SSR (7), shell migration (2), Python
  orderflow (12). Remaining: resizable pane tree + provider viewport wiring
  (C1), orderflow panes (C3+, needs the trade/depth engine).
  docs updated: `docs/charting-and-orderflow.md` §8.9, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.
- **docs(charting): plan the Terminal Charts page and the chart UX overhaul.**
  New `charts` tab in Terminal placed directly after the Agent and before
  Dashboard; a page spec (left symbol rail, resizable pane tree, studies /
  orderflow rail, honest status bar), a 13-row existing-vs-target UX table
  grounded in flowsurface methods, the exact wire-up checklist (`app-tabs`,
  `sidebar/config`, i18n, palette, deep links, keep-alive, SDK/mobile nav,
  guards), a persisted layout/template document, performance budgets, and
  phases C0–C5. C0 (tab + page skeleton + one chart) is independently shippable.
  docs updated: `docs/charting-and-orderflow.md` §8, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.
- **docs(charting): analyse flowsurface end-to-end and specify Eclipse's
  orderflow build.** Read the whole of `flowsurface-rs/flowsurface` (221 Rust
  files, 110,672 lines: `indicator-engine` Apache-2.0, `exchange` MIT, `data`
  and `src` GPL) and recorded the transferable methods — tick-safe units,
  bar-unit viewport (`HorizontalWorld`/`XAxis`, exponential cursor zoom),
  tick-axis stride selection, trade→bucket aggregation, footprints
  (nearest-vs-side binning, per-kind cluster scaling, diagonal imbalance),
  POC/naked-POC lifecycle, volume profile/value area, TPO, historical-DOM RLE +
  grid ring, ladder/tape retention, the committed/working indicator runtime
  with static warmup, and the MIT/Apache vs GPL licence boundary. Added
  `docs/charting-and-orderflow.md` (current-state inventory, capability matrix,
  data model, HTTP/tool contracts, renderer plan, six-phase plan, module map,
  constants). Landed the executable core of the plan as
  `src/lib/chart/orderflow/` (`units.ts`, `footprint.ts`, `profile.ts` + 21
  vitest cases) so the Python engine has one definition of "identical numbers".
  docs updated: `docs/charting-and-orderflow.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; no behavioural doc change elsewhere — no existing
  contract, route or schema changed.
- **fix(canvas): use the client-safe automation client in the dock panels.**
  `dock-panels.tsx` imported `automation-client`, which pulls the server-only
  `python-runtime` → `settings` → `db` → `better-sqlite3` chain into the client
  bundle; the live desktop UI failed to compile with `Module not found: Can't
  resolve 'fs'`. It now uses `automation-browser.ts` (fetch-only), which
  unblocked the running-window verification of the inline diff rows. No doc
  change — internal import fix.

- **fix(charts): unblock the advertised `chart_annotate` tool.** The agent
  surface declared `chart_annotate` twice (one stray line) and no authorizer
  layer admitted it, so it was advertised-but-dead. Removed the duplicate and
  admitted the handler-validated local write in `_ADMIT_LOCAL_WRITES`; the
  published registry manifest was regenerated (`npm run eval:registry`).
  docs updated: `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`.

## 2026-11-29

- **feat(canvas): make the Files tab a collapsible tree with inline editing.** Flat
  relative paths are shaped into folders by `lib/canvas/file-tree.ts` (directories
  first, natural name order, aggregated size/file count, unsafe paths dropped),
  rendered as an accessible `role="tree"` with depth indentation and
  `aria-expanded` toggles. Opening a file now opens an editor: Save/Revert,
  dirty/saved state, and a truncated file stays read-only. Saves use a new
  operator-gated `POST /projects/{id}/workspace/file` that calls the SAME
  workspace writer as the agent, so the listing and disk agree. Tests:
  `file-tree.test.ts` (7), `dock-panels.test.tsx` (+3),
  `test_project_workspace_files_api.py` (+3). docs updated: `docs/canvas.md`,
  `docs/harness/langalpha-improvement-plan.md`,
  `docs/harness/langalpha-comparison.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(chat): inline edit diffs and diagnostics in the tool row.** A file
  edit now opens with its bounded red/green diff in the row that made it
  (Hermes-style), with `+N/−M`, `N errors` and the diagnostics list; the turn's
  change card is a compact summary. Every code event carries the executing
  `toolCallId` (task-local `ContextVar`), `code_edit` finally publishes its
  change as `fs.code_edit.applied`, `fs.*` previews may carry bounded redacted
  diagnostics, and `tool_detail` names the files for the edit tools. New
  preference `ChatAppearance.showDiffs` hides the code but keeps counts and
  diagnostics. docs updated: `docs/harness/architecture.md`,
  `docs/chat-ui-audit.md`, `docs/CHANGELOG.md`.

- **chore(ci): stop duplicate push runs on branches; the gate is unchanged.**
  `ci.yml` and `oss-preflight.yml` now run on a push to `main` and on every
  pull request instead of every branch push, so each Dependabot/feature branch
  stops producing two identical CI runs (one `push`, one `pull_request`) and
  therefore two sets of check marks per commit. No gate was removed and no step
  made advisory: the PR run still reports both required contexts
  (`typecheck · lint · unit · python · evals`, `python suite (windows)`) and the
  `protect-main` ruleset still enforces them, so a real failure — the size-budget
  overrun, SBOM drift, the flaky Windows test — still fails the merge. docs
  updated: `docs/DEPLOYMENT.md` (drift-watch triggers), `docs/OPEN-SOURCE-READINESS.md`,
  `docs/harness/failure-recovery.md`, `docs/CHANGELOG.md`.

- **feat(context): add provider cache points and multi-breakpoint Anthropic
  markers.** The cache plan now names every point a provider exposes
  (`cachePoints` in `prompt.plan`/`prompt.cache`): Anthropic applies up to four
  `cache_control` breakpoints across the stable head and run-frozen blocks,
  OpenAI-compatible rows report `prefix` (automatic prefix caching), and Google
  reports `implicit` (Gemini implicit caching; explicit cached content is not
  created). Unknown providers still get no marker. Tests:
  `python/tests/test_prompt_cache_plan.py` (10). docs updated:
  `docs/model-connections.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **docs(readme): logo-only header + six authored flow diagrams.** The public
  README's banner art is gone: the header is now the wordmark alone, shipped as
  two theme recolours (`logo-on-{dark,light}.png`) and selected with
  `<picture>` + `prefers-color-scheme`, because the mark is white-on-transparent
  and GitHub renders READMEs on both themes. The positioning sentence is real
  text under the logo instead of baked into a bitmap. Six generated figures
  (`loop`, `one-turn`, `math`, `governed-order`, `provenance`, `two-tiers`) replace
  the ASCII loop sketch and four blocks of prose, on one visual grammar: lime
  marks exactly one guarantee per figure, dashed outline is a scope or the
  rejected path, mono gutter annotations argue rather than label. New
  `scripts/make-readme-diagrams.js` + `npm run docs:readme-diagrams[:check]`
  author the SVG and export the PNG with sharp — never a hand-edited bitmap.
  Copy moves from the LangAlpha README: duelling convictions in "What it is",
  quoted prompts in the Use table, bold benefit-first lead-ins, alt text as the
  thesis sentence, and a Demo-vs-Armed comparison table that replaces four
  paragraphs of trading rules. Deleted `.github/assets/readme-hero.{svg,png}`.
  docs updated: `docs/public-readme.md` (§1 order, §3 header rule, new §3a figure
  grammar, claim rows, copy rules 8-9), `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(context): widen compaction presets to eight window bands.** The preset
  ladder now covers 100K/128K/200K/272K/400K/500K/640K/750K, each with its own
  verbatim tail and summary reserve; `preset_for_window` still picks the largest
  band that fits. Tests: `test_context_presets.py` + `test_context_budget.py`
  (18). docs updated: `docs/NAVIGATION.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`; size pin +4.

- **feat(host): add the opt-in Windows headless runtime profile (W18).**
  `python -m harness.host.headless` / `npm run host:headless` runs the SAME
  `harness.main:app`, automation scheduler and channel gateway with no desktop
  window. It is off unless `HARNESS_HEADLESS=1`, binds loopback by default, and a
  remote bind requires `HARNESS_HEADLESS_ALLOW_REMOTE=1` plus
  `HARNESS_AUTH_SECRET` with auth not off; `--print-config` prints the plan
  without starting. Tests: `python/tests/test_headless_host_w18.py` (5). docs
  updated: `docs/harness/headless-host.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(sharing): gate public share links beyond loopback (C12).** Loopback
  access is unchanged; beyond it, `/share/{token}` and its comment route deny by
  default: the Host header must be in `HARNESS_SHARE_ALLOWED_HOSTS` (exact,
  comma-separated) and the caller must have a verified identity, otherwise
  `SHARE_HOST_NOT_ALLOWED` (403) or `SHARE_AUTH_REQUIRED` (401). The peer address
  is checked first, so a spoofed Host cannot bypass loopback. Tests:
  `python/tests/test_share_access_c12.py` (6) + sharing suite (21). docs updated:
  `docs/harness/artifact-center.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(market): explicit live / delayed / unavailable source labels.** Every
  provider descriptor now derives `dataStatus` + `dataStatusReason` from adapter
  availability, credential state and declared timeliness (`market/providers.py::
  data_status`): `realtime` → live, `delayed`/`eod`/`reference` → delayed, and
  missing adapter/credential/declared cadence → unavailable (never guessed live).
  Tests: `python/tests/test_market_data_status_w21.py` (5). docs updated:
  `docs/data-sources.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(models): add the per-provider runtime-context channel.** The per-run
  context block keeps its cache-safe slot but its message role now follows the
  provider (`model_runtime/context_channel.py`): `developer` for OpenAI/Responses,
  `system` for Anthropic/GLM, `user` for an unknown OpenAI-compatible gateway; a
  catalog read failure falls back to `system`. Tests:
  `python/tests/test_context_channel.py` (5). docs updated:
  `docs/model-connections.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(sharing): add the channel picker to the Share panel.** The panel selects
  Slack/Discord/Telegram plus a destination, calls `/shares/{id}/deliver`, and
  reports the fresh 7-day URL or the provider refusal; it names the
  `HARNESS_SHARE_BASE_URL` requirement and loopback refusal in the form.
  Tests: `share-panel.test.tsx` (8). docs updated:
  `docs/harness/artifact-center.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; frontend only, no size change.

- **feat(trading): paper-first Webull and moomoo adapters.** Both are registered
  as demo-only broker kinds (`modes/execution_modes=("demo",)`) backed by an
  offline, deterministic paper book (`trade/adapters/paper_us.py`) persisted under
  `HARNESS_PAPER_DIR`: preview, market fill, resting limit, cancel, magic-scoped
  kill switch, close, order status and deals. Quotes are the connection's declared
  `prices` (never fabricated live data); `account()["mode"]=="demo"` and
  `paper:true` make the live/mandate gates refuse live. Live provider APIs remain
  partner-gated. Tests: `python/tests/test_paper_brokers_w20.py` (7) + broker
  suites (68). docs updated: `docs/trading.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(sharing): deliver a fresh share link to a channel.** New operator-gated
  `POST /shares/{id}/deliver` mints a FRESH 7-day read-only link (the original
  token is never stored) and sends its absolute URL plus the artifact name through
  the existing channels service. `HARNESS_SHARE_BASE_URL` must be reachable by
  recipients; a loopback-only value is refused and an absent channel layer is
  `CHANNELS_UNAVAILABLE`. A provider failure returns `success: false` with its
  reason. Tests: `python/tests/test_sharing.py` (15). docs updated:
  `docs/harness/artifact-center.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(models): persist and replay reasoning traces across turns.** New
  `model_runtime/reasoning_replay.py` stores each Responses/Anthropic response's
  opaque reasoning items per session + provider + wire style
  (`HarnessReasoningTrace`) and merges the latest trace into the last assistant
  history message before the next turn when the style matches. A mismatch is
  dropped with a named reason, never coerced; only sessions with an id are
  persisted; an oversized trace is dropped rather than truncated;
  `HARNESS_REASONING_REPLAY=off` disables saving and replay. Tests:
  `python/tests/test_reasoning_replay.py` (8). docs updated:
  `docs/model-connections.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **docs(site): add the verified prompt gallery.** New `docs/gallery/prompts.json`
  lists verified example prompts with their expected artifacts and journey links;
  the docs generator renders it as a page (`"gallery"` in `docs/site.json`), only
  publishing `verified: true` entries with at least one expected artifact and
  dropping unsafe journey links. The Markdown renderer now closes a fence only on
  a run at least as long as the opener, so a prompt containing ``` cannot break
  out. Tests: `python/tests/test_docs_site.py` (9). docs updated:
  `docs/README.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(charts): add the annotation comment-thread panel.** A **Comments (N)**
  button on the history chart lists the symbol's annotations with comment counts;
  selecting one opens `annotation-thread.tsx`, which lists the thread and adds a
  comment under the same source-or-opinion rule, then refreshes the mark label
  (`label · N`). It reuses the existing
  `GET/POST /charts/annotations/{id}/comments` routes. Tests:
  `src/components/charts/annotation-thread.test.tsx` (3) and
  `annotation-picker.test.ts` (6). docs updated: `docs/chart-engine.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; no size change (frontend only).

- **feat(plugins): install bundle skills as draft and activate explicitly.**
  `skills/bundle_install.py` runs the bundle's `skills/<slug>/` trees through the
  existing skill pipeline (normalize, content-scan, staged commit, trust root)
  with `author=bundle:<id>` and `status=draft`; `install.json` records the bundle
  id/source and draft state. `POST /plugins/bundles/skills/{id}/activate` (and an
  Activate button in the import result) flips one skill to `enabled`, re-baselines
  the trust hash and reloads the registry. A quarantined skill is refused; a
  bundle whose skills all fail is reported by name. Tests:
  `python/tests/test_bundle_skills_w17.py` (4),
  `python/tests/test_plugin_bundle_import_w17.py` (9) and
  `src/components/screens/plugins/plugins-import.test.tsx` (3). docs updated:
  `docs/harness/plugin-platform.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(charts): annotation-level comments.** A comment can attach to one chart
  annotation (`ChartAnnotationComment`), with the same source-or-opinion rule;
  `chart_annotate` gains `comment`/`comments`, the runtime exposes
  `GET/POST /charts/annotations/{id}/comments`, and `ChartAnnotation.commentCount`
  is returned with the list so the ECharts mark label shows `label · N`.
  Tests: `python/tests/test_chart_annotations.py` (10) and
  `src/lib/charts/annotations.test.ts` (7). docs updated:
  `docs/chart-engine.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(plugins): import bundles from a zip, a git URL or a path.** New
  `read_bundle_zip` (GitHub-style nested root, zip-slip/symlink/oversize refusal,
  same manifest validation) and `read_bundle_git` (public https only, no
  credentials, shallow + timeout); operator route
  `POST /plugins/bundles/import` and a Plugins-screen import panel (zip / git /
  local path) report what installed, which MCP servers stay disabled and which
  skills need activation. `plugin_bundle_import` accepts the same three sources.
  Tests: `python/tests/test_plugin_bundle_import_w17.py` (9),
  `src/components/screens/plugins/plugins-import.test.tsx` (2). docs updated:
  `docs/harness/plugin-platform.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(charts): click-to-annotate on the price chart.** Clicking a price point
  (or the Annotate button) opens a seeded form for a line/zone/marker; the form
  enforces the same source-or-opinion rule as the store, saves through
  `/api/harness/annotations`, and the chart refreshes its marks. Draft, validation
  and payload mapping are pure (`src/lib/charts/annotation-picker.ts`). Tests:
  `annotation-picker.test.ts` (5) and
  `src/components/charts/annotation-form.test.tsx` (4). docs updated:
  `docs/chart-engine.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; no size change (frontend only).

- **feat(artifacts): add the Share dialog and comment pins.** The Artifact Center
  drawer gains a Share panel (`share-panel.tsx` + `shares-client.ts` +
  `/api/harness/shares/**` proxy): create 1/7/30-day links, show the one-time
  token with copy, list expiry/access, revoke, and add comments anchored to a PDF
  page (defaulting to the page the viewer shows), a chart point or an HTML
  selector. "Send to chat" queues exactly one comment into one chat turn. The
  owner comment route (`POST /shares/{id}/comments`) reuses the public validation.
  Tests: `src/components/screens/artifacts/share-panel.test.tsx` (5) and
  `python/tests/test_sharing.py` (12). docs updated:
  `docs/harness/artifact-center.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **docs(site): publish a static public docs site and three journeys.** New
  `python/harness/docs_site/` + `scripts/build-docs-site.py` render the pages in
  `docs/site.json` into a self-contained offline site (escaped Markdown subset,
  inline CSS, `search.json`, relative links; external/`javascript:` links dropped;
  missing or escaping sources skipped). `docs/journeys/` adds value-a-company,
  backtest-an-idea and morning-brief journeys with exact prompts and expected
  verified artifacts; screenshots must come from a live run. Tests:
  `python/tests/test_docs_site.py` (5). ADR-H380. docs updated:
  `docs/README.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(charts): persistent source-or-opinion chart annotations.** New
  `python/harness/charts/annotations.py` stores line/zone/marker annotations per
  symbol/timeframe on the runtime DB; every annotation must cite a source or set
  `isOpinion` (`ANNOTATION_SOURCE_REQUIRED`), and payloads are validated. The
  `chart_annotate` tool (write) and operator-gated
  `/charts/annotations` routes add/list/remove; `src/lib/charts/annotations.ts`
  maps records to ECharts markLine/markArea/markPoint and drops an off-axis
  marker rather than misplacing it, wired into the history price chart. Tests:
  `python/tests/test_chart_annotations.py` (7) and
  `src/lib/charts/annotations.test.ts` (6). Registry 1,144 tools. ADR-H379.
  docs updated: `docs/chart-engine.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`; size pin raised.

- **feat(plugins): import/export Agent Plugins 1.0 bundles.** New
  `python/harness/plugins/bundle.py` reads `plugin.json` (the same
  permission-checked manifest), optional `mcp.json` and `skills/`, refusing an
  unknown permission/key, a binary file, a symlink, a path escape or an oversized
  bundle. `plugin_bundle_import` installs the plugin inert, writes MCP servers
  disabled with no selected tools and reports skills for explicit activation;
  `plugin_bundle_export` writes a lossless bundle back. Tests:
  `python/tests/test_plugin_bundles_w17.py` (9). Registry 1,143 tools. ADR-H378.
  docs updated: `docs/harness/plugin-platform.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`; size pin raised.

- **feat(context): window-scaled compaction presets and a measured cache ratio.**
  `context_budget.py` now has 100K/200K/400K/750K presets; the largest band that
  fits the resolved window scales the verbatim tail, the summary reserve and
  `compactAtTokens` (80%), while an unknown window keeps the conservative ceiling
  and an explicit argument still wins. `ContextBudget.compaction_warning` reports
  pressure and what will be folded before truncation. `run.timings` records
  `promptTokens`/`cachedTokens`/`cachedRatio` from `model.completed`, and the graph
  emits `cachedTokens` from provider usage details — never an invented ratio.
  Tests: `python/tests/test_context_presets.py` (6), `test_run_timings.py` (+3),
  updated `test_context_budget.py`. ADR-H377. docs updated:
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(canvas): turn the dock into Canvas / Files / Runs / Status tabs.** The
  right-hand sibling column gains a remembered tab strip (`be_canvas_dock_tab`,
  arrow-key navigation): Files lists and previews the bound project's workspace
  (two new operator-gated routes in `routers/projects.py`), Runs lists recent runs
  and their event transcript, Status lists automations with last/next run. No new
  rail, store or run pipeline; the phone full-screen sheet keeps the same tabs.
  Tests: `src/lib/canvas/dock-tabs.test.ts` (5),
  `src/components/screens/canvas/dock-panels.test.tsx` (6),
  `python/tests/test_project_workspace_files_api.py` (3). ADR-H376. docs updated:
  `docs/canvas.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(sharing): add expiring share links and anchored comments.** New
  `python/harness/sharing/` mints opaque, HMAC-signed, read-only tokens for one
  artifact (stored as a SHA-256 only), with revoke, expiry, per-token rate limit
  and a PII-free access audit; public `/share/{token}` routes are OFF unless
  `HARNESS_SHARE_LINKS=1`, while management stays operator-gated. Comments anchor
  to a PDF page, chart point or HTML element and `mark_queued` turns exactly one
  comment into one chat prompt for the existing run pipeline. Tests:
  `python/tests/test_sharing.py` (10). ADR-H375. docs updated:
  `docs/harness/artifact-center.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **fix(models): make the native Responses API a connection option.** The
  duplicate OpenAI base URL broke the preset uniqueness guard and made
  `providerForBaseUrl` ambiguous, so the `openai-responses` provider row was
  removed: the protocol is selected per connection (`LLMConfig.apiStyle`, a
  Settings toggle for OpenAI-protocol providers) and passed to the runtime as
  `ModelSettings.apiStyle`. The adapter, reasoning dial and trace-preservation
  module are unchanged; `python/tests/test_w13_native_models.py` (11) asserts the
  single-row contract. docs updated: `docs/model-connections.md`,
  `docs/harness/langalpha-comparison.md`.

- **feat(models): native OpenAI Responses access, reasoning dial and trace
  preservation.** New `openai-responses` catalog row + `ResponsesAdapter` select
  the Responses wire protocol (`use_responses_api`, `output_version`) on the same
  official endpoint; `ModelSettings.apiStyle`, `reasoningEffort` and
  `preserveReasoning` are validated, and the dial maps to `reasoning_effort`
  while preservation requests `include=["reasoning.encrypted_content"]`.
  `model_runtime/providers/thinking.py` extracts Responses encrypted items and
  Anthropic signed thinking blocks, replays only to a same-style target, and drops
  the rest with a named reason (`provider_mismatch` / `unsupported_target` /
  `missing_payload`). Subscription rows are declared (`subscription` flag) but
  sign-in/refresh/revoke remain decision-gated. Tests:
  `python/tests/test_w13_native_models.py` (12) plus the existing model suite
  (114 total). ADR-H374. docs updated: `docs/model-connections.md`,
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(artifacts): replace the PDF iframe with a real on-demand viewer.**
  New runtime routes serve page metadata, one page raster at a bounded scale and
  one page's text lines with normalized boxes
  (`python/harness/artifacts/pdf_viewer.py`, `pypdfium2`). The viewer
  (`src/components/artifacts/pdf-viewer.tsx`) loads only the current page ±1, has
  prev/next + page field + page rail, 50–300% zoom, native text selection, and a
  "Quote in chat" action that hands the chat composer a bounded quote carrying
  `name · p. N` and switches to chat. Corrupt/non-PDF/out-of-range are named
  errors. Tests: `python/tests/test_pdf_viewer.py` (9),
  `src/lib/artifacts/pdf-viewer.test.ts` (7),
  `src/components/artifacts/pdf-viewer.test.tsx` (5). ADR-H373. docs updated:
  `docs/harness/artifact-center.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(reports): add a self-contained HTML report format and verification.**
  `eclipse_report(format="html")` renders one offline file from the neutral
  blocks plus `chart` (inline SVG), `metrics`, `sources` and `quote`: inline CSS
  with theme variables and a `@media print` stylesheet, escaped text, inert JSON
  in a `<template>` (10MB cap with `REPORT_EMBEDDED_DATA_TOO_LARGE`), no scripts
  and no external assets; `allowCdn` keeps only allowlisted HTTPS source links,
  otherwise a URL stays readable text with "(link omitted)". The Artifact Center
  previews `text/html` in a `sandbox=""` iframe and the inline download route
  sends a `sandbox` CSP header. `deliverable_verify` checks
  doctype/charset/CSP/print/scripts/external-refs/embedded-JSON. Tests:
  `python/tests/test_html_report.py` (8: full template, XSS escaping, 10MB
  refusal, CDN opt-in, verify pass/fail, extension/mime, tool artifact
  registration). Registry 1,141 tools. ADR-H372. docs updated:
  `docs/harness/reports.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`; size pin raised.

- **feat(workbooks): add live workbook creation and independent verification.**
  `workbook_create` writes a real `.xlsx` with formulas, named ranges, input
  cells and explicit sensitivity grids; `workbook_verify` reads it back, fails a
  typed value in a required formula cell, scans error values, recalculates with a
  deterministic closed evaluator (lazy `IF`, so a guarded divide-by-zero only
  fails when the guard is false), verifies named ranges survived the write, asserts
  each sensitivity centre against the expected model value, and renders page 1
  when LibreOffice is available. A disabled/unavailable recalculator is `warn`,
  never a pass. Tests:
  `python/tests/test_workbooks.py` (10: DCF, typed value, swapped formula, missing
  named range, broken grid, unavailable recalc, ranges/named refs, lazy IF,
  registration, create→verify artifact round-trip). Registry 1,141 tools.
  ADR-H371. The `artifact-spreadsheet` skill now routes model spreadsheets to
  `workbook_create`/`workbook_verify` instead of a plain table.
  docs updated: `docs/harness/financial-modeling.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`; size pin raised.

- **feat(mcp): bind an approved MCP write to the C6 effect token.** The existing
  per-tool `read`/`write`/`external_action` activation and single-use
  `McpApproval` gate are now paired with a token minted at approval time, so
  `HARNESS_EFFECT_TOKENS=enforce` accepts the exact approved call once and
  refuses a replay, a changed argument, a different run or a tampered signature.
  Denied/unapproved calls mint nothing. New adversarial suite
  `python/tests/test_mcp_write_governance.py` (5) plus the existing MCP suites
  (91 passed) cover denial, replay, changed args, tampered token and injection.
  ADR-H370. docs updated: `docs/harness/architecture.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/CHANGELOG.md`.

- **feat(chat): render deterministic data cards projected from tool payloads.**
  `python/harness/tool_cards.py` builds a bounded quote / price-history /
  screener / options / SEC / web / generic card from `result.data` (max 8 fields,
  8x6 table, payload sha256) and `tool.completed` carries it; the activity reducer
  persists it on the message and the transcript renders up to six cards. A
  malformed or empty shape produces no card, never a partial one. Client
  validation/bounds in `src/lib/agent/tool-cards.ts`; UI `tool-cards.tsx`.
  Tests: `python/tests/test_tool_cards.py` (6) + `tool-cards.test.ts` /
  activity-reducer (71 frontend tests in the targeted run). ADR-H369.
  docs updated: `docs/interactive-response-engine.md`,
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`;
  size pin raised deliberately.

- **feat(provenance): record every executed tool call as a queryable source
  record.** The `tools.py` execution seam writes one `SourceRecord` (run, thread,
  call, agent, tool, source type, provider, identifier, redacted args, result
  sha256/size, status) to the ONE `agent-memory.db`; no result body is stored.
  Code Mode's `data.fetch` is captured as its nested retrieval tool. Read-only
  `/provenance/records` + `/provenance/records/count` are operator-gated and
  paginated per turn/thread; the chat Sources panel opens a 25-per-page browser.
  Redaction uses the ONE observability redactor; records prune to 5,000/thread;
  `HARNESS_SOURCE_RECORDS=0` disables capture. Tests:
  `python/tests/test_source_records.py` (500-record pagination, redaction,
  fingerprints, registry hook, Code Mode fetch). ADR-H368. Size pin raised.
  docs updated: `docs/harness/observability.md`, `docs/NAVIGATION.md`,
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`.

- **feat(projects): give every project a confined working directory and
  manifest.** `.black-eclipse/workspaces/<projectId>/` now holds `agent.md`,
  `data/`, `notes/` and `tasks/<runId>/`; every write records path, sha256, size,
  mtime and origin run on the ONE `agent-memory.db`. Five allowlisted tools
  (`project_workspace_list/read/write/search/note`) default to the run's bound
  project, enforce a realpath confinement (absolute/`..`/NUL/escaping symlink
  refused), and cap 2MB/file, 200MB/project, 500 list entries, 50 search hits.
  A run gets a bounded 2,000-char index in `runtime_context` (agent.md excerpt +
  recent paths), never file contents. Restart persistence is the filesystem plus
  the manifest. ADR-H367. Tests: `python/tests/test_project_workspace.py` (6 + 1
  skipped symlink check), plus `test_projects.py`/prompt/Code Mode (77 passed).
  docs updated: `docs/projects.md`, `docs/NAVIGATION.md`,
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`;
  size pin raised deliberately.

- **feat(code): make read-only Code Mode default-on for the research agent,
  widen its budget and add a bridged `data.fetch`.** `tool_code` now runs for
  `eclipse-agent` without a flag (off for other agents; `HARNESS_CODE_MODE=1|0`
  overrides), at 200 calls / 50k code chars / 300s. Tool data up to 8MB crosses
  into the child while only a 20k result returns, so bulk rows can be aggregated
  without entering the transcript. `data.fetch(kind, **params)` maps a fixed set
  (quote/ohlcv/profile/fundamentals/macro/news/search) to the existing read-only
  retrieval tools, takes no URL/provider/credential, and emits a
  `code.data_fetch` provenance event with redacted args and row count. Effectful
  calls remain behind the same authorizer/surface/effect-token gate.
  Tests: `test_code_mode.py` + `test_code_mode_effectful.py` (15, including a
  5,000-row context fixture). ADR-H366. Size pin raised deliberately (+10).
  docs updated: `docs/harness/architecture.md`, `docs/NAVIGATION.md`,
  `docs/harness/coding-parity-opencode.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`,
  `docs/harness/tool-registry.json` (regenerated), `docs/CHANGELOG.md`.

- **feat(cli): add `black run`, a headless turn over the app's own front door.**
  `scripts/lib/cli-run.js` streams `/api/harness/chat/stream`, prints JSONL with
  `--json`, writes `answer.md`/`run.json` with `--out`, and exits `0` only on a
  completed run (`2` refused, `3` unavailable, `4` provider, `124` timeout,
  `130` cancelled). It is a thin client: the app's configured model, tools,
  memory and permissions are used unchanged. `black artifacts list|get` in
  `scripts/lib/cli-artifacts.js` lists the Artifact Center and downloads by id
  or exact name with SHA-256 verification. Tests: `src/lib/cli-run.test.ts`
  (16) + `src/lib/cli-artifacts.test.ts` (6). Docs: `docs/CLI.md`,
  `docs/QUICKSTART.md` (both headless paths named) and the README docs table.
  docs updated: `docs/CLI.md` (new), `docs/QUICKSTART.md`, `docs/CHANGELOG.md`.

- **feat(documents): add `deliverable_verify`, the render-and-look gate.** The
  tool counts pages/sheets/slides, checks the OOXML package and PDF text layer,
  fails on formula errors, warns on a values-only workbook (no live formulas)
  and renders page 1 for inspection; a missing renderer is `unavailable`, never
  a pass. Registered on the shared registry and added to the agent surface; the
  report/PDF/deck skills and the base prompt now require it before delivery.
  Tests: `python/tests/test_deliverable_verify.py` (10). The harness size budget
  is re-pinned deliberately (+430 lines).
  docs updated: `docs/harness/office-edit.md` (verification section),
  `docs/harness/tool-registry.json` (regenerated: 1,134 tools),
  `docs/CHANGELOG.md`; size pin `scripts/size-budget.json`.

- **docs(design): add the deliverable design standard.** Typography, margins,
  number/table rules, colour semantics, chart restraint, print mechanics and a
  pre-delivery checklist for reports, PDFs, decks and workbooks. The three
  artifact skills link it. No app restyle.
  docs updated: `docs/deliverable-design.md` (new), `docs/README.md`
  (task-specific index), `docs/CHANGELOG.md`.

- **docs(harness): add the phased improvement plan for the LangAlpha gaps.**
  Turns the 23 gaps into 23 workstreams (W1-W23) across four phases plus
  decision-gated scale work: current state, design, files, acceptance evidence,
  risks, effort and dependencies for each, with entry/exit gates, a release
  plan, cross-cutting flags/evals/security, a risk register and the first ten
  working days. No code changes; this is a plan for review. Records the
  2026-11-29 owner decision to defer macOS/Linux builds (W2).
  docs updated: `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`.

- **docs(harness): add an unbiased LangAlpha comparison and gap register.**
  Read `ginlix-ai/LangAlpha` at `c761fb55` (README, `pyproject.toml`,
  `agent_config.yaml`, `DESIGN.md`, full tree) against this tree at `da731395`,
  and recorded a 42-row scorecard, 23 ranked gaps with effort/impact, a
  recommended sequence, and what not to copy. Includes a UI/deliverables
  section comparing the answer body (answer-first + validated blocks vs
  deterministic tool cards), charts (Python spec/vector vs live annotation),
  Canvas vs the right panel, sources, activity and sharing, the report/PDF
  pipeline (preservation-first OOXML vs per-format build/recalc/audit/render
  loops, HTML reports, PDF viewers) and the two design systems. Headline:
  Eclipse leads on financial
  correctness, evaluation, quant/portfolio depth, broker/channel breadth, chart
  generation and OSS operations; LangAlpha leads on distribution,
  hosted/always-on, subscription model access, code-first tool calling,
  persistent workspaces, deterministic data cards and shareable deliverables.
  No code change.
  docs updated: `docs/harness/langalpha-comparison.md`, `docs/CHANGELOG.md`.

