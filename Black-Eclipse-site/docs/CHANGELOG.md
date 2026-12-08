# Change Log

Older entries are **moved, never deleted** into [`docs/changelog/`](./changelog/)
— one file per month. This file keeps the newest seven dated sections;
`npm run rotate:changelog -- --write` performs the move.

## 2026-12-08

- **style(ui): unslop pass across the interface — type floor, no all-caps labels,
  quiet chrome.** Mechanical sweep over `src/` (323 files): no whole-pixel
  interface text below 10px (1,326 `text-[7-9px]` raised; fractional 8.5/9.5px
  holdouts remain), `uppercase` + wide tracking removed from every
  label (1,156 caps out, 706 wide-tracked labels to normal), `transition-all`
  replaced with named transition lists (287), and `hover:scale` dropped from
  non-press surfaces (18). Hand fixes in the shared layer: the phantom serif token
  (`--font-serif` resolved to the same system sans, so `font-serif` titles never
  rendered serif) is gone from 90 files; page-title icon tiles use the text role
  instead of the accent; section copy/actions on Market Discover quieted; BMO/AMC
  earnings chips are neutral instead of sky/violet; the Investor Eye scanline
  overlay removed and its graticule neutralised; the fabricated sparkline in the
  dashboard Universe card deleted; the Workflows grid gained a lead card and lost
  its glow hover and AI sparkle; search placeholders shortened.
  docs updated: `.opencode/skills/black-eclipse-ui/SKILL.md` (type floor + no-caps
  label invariant).

- **fix(runtime): pruning no longer duplicates tool results, and discovery
  results survive the prune.** `prune_tool_messages` replaced a `ToolMessage`
  without its `id`; `GraphState.messages` uses LangGraph `add_messages`, which
  merges by id, so every prune pass APPENDED another copy of every old tool
  result (a real run stored 302 tool messages for 40 calls, duplicated one
  `tool_search` result 22×). The pruned message now keeps its original id (with a
  stable fallback), and `tool_search`/`load_tool_schema`/`read_tool_output`
  results are never pruned, so the model no longer loses a schema and searches
  again. The tool guard now bounds repeated identical arguments even when live
  results differ, checks cycles before the repeatable exemption, and caps
  repeatable tools too; `tools_used` records a lazy `tool_invoke`'s inner target.
  The activity feed shows each group's own count and calls them actions, not
  model steps. docs updated: `docs/harness/architecture.md` (message-identity
  invariant).

- **fix(ui): restore prose the unslop sweep clipped.** The `uppercase` class
  removal also stripped the word from eight code comments and two test names,
  leaving broken sentences ("rejects an `DATE` literal", "normalize the input
  to."); restored the wording. The type-floor rule now states the fractional
  8.5/9.5px holdouts instead of claiming every text is ≥10px.
  docs updated: `.opencode/skills/black-eclipse-ui/SKILL.md`.

## 2026-12-07

- **chore(git): `main` takes merge commits only, enforced by a required
  `merge-base guard`.** The squash merge behind the invisible-work incident can
  no longer happen: the `protect-main` ruleset allows `merge` only, the
  repository's squash/rebase merge buttons are off, and a required CI job runs
  `scripts/check-branch-sync.js`, which fails a reused branch that carries the
  squash signature (the base tip's tree already exists in its history) or the
  rebase signature (`git cherry` all patch-equivalent) and prints the
  `git merge origin/main -X ours` repair. The same check is
  `npm run check:branch-sync` and a `check:all` step.
  docs updated: `docs/repository-guards.md`, `docs/DECISIONS.md` (ADR-088),
  `skills/ARCHITECT.md`, `Black-Eclipse-site/CONTRIBUTING.md`, `AGENTS.md`.

- **fix(git): reconcile `main` with this branch after the squash merge.** PR #34
  was squash-merged (`c0c81de6` → `b41932e8`) while the branch kept the original
  commits, so `origin/main` was not an ancestor and PR #37 reported
  `CONFLICTING` — the branch's work was invisible on `main`. `origin/main` is
  merged back (its tree is identical to the already-contained `c0c81de6`, so the
  branch's content is kept verbatim and the tree is unchanged) and `main` moves
  forward to this commit. no doc change — repository history only.

- **feat(chat): Plan / Quant / Choices are now `/plan`, `/quant`, `/choices`.**
  The three per-chat mode preferences moved out of the composer's "+" menu and
  became slash commands (`/plan on|off|auto`, `/quant …`, `/choices …`; a bare
  command turns the mode on). A new `client` handler type keeps them out of the
  server router — the composer applies them through
  `src/lib/agent/mode-commands.ts` and shows a transient confirmation. Specs live
  in `command-specs-modes.ts`; the three `*-mode-control.tsx` components were
  deleted. docs updated: `docs/harness/architecture.md`.

- **fix(test): the trading-session test used an import-time clock.** The
  dispatcher evaluates the session against `datetime.now(timezone.utc)`, but the
  test computed its "closed day" from the module's `NOW` timestamp. A suite that
  ran across midnight therefore saw an open session. The test now derives the
  closed day from the real UTC clock; the file is 18/18. Full Python run before
  this one-line fix: **14,717 passed, 38 skipped, 1 failed** (this test).
  docs updated: `docs/CHANGELOG.md` only (test-only).

- **fix(tests): isolate the API/skill tests from the real stores and close the
  remaining ratchets.** The full Python suite exposed three real defects: (1)
  `iter_run_events` now asks for `since`, but several test doubles only accepted
  `run_id` — the doubles were updated to the real signature; (2)
  `persistence.py` grew past its 1604-line ratchet, so the run-event reader
  moved to `persistence_events.py` (SQL `seq > ?` filter unchanged); (3) the
  skills API tests read the real `agent-memory.db`/`eclipse-memory.db` because a
  test module imported `harness.main` before the per-module `setdefault` ran, so
  project-skill drift from the user's store leaked into `loadErrors`.
  `tests/conftest.py` now pins both DB paths before any harness import. Also
  return the prior `evaluationId` when an unchanged passed skill evaluation is
  reused (`skills/evaluation.py`), so the evaluate endpoint is consistent.
  Targeted: skills/size/openbb/run-stream **36 passed**. docs updated:
  `docs/CHANGELOG.md` only (test isolation + internal extraction, no contract
  change beyond the additive skipped-evaluation id).

- **perf+fix: bound tool schema, fix verify-loop bytecode, green the gates.**
  Added a hard bound-schema budget (`tool_disclosure.py`,
  `HARNESS_BOUND_SCHEMA_BUDGET_TOKENS`, default 20k): discretionary read-only
  tools are removed until the bound schema fits; effectful/interactive/CORE
  tools are never removed. Live probe after a runtime restart:
  `boundSchemaTokens` **29,319 → 19,987**, advertised tools **202 → 111**,
  `budgetRemoved: 41` (the run also recorded `modelMs`/`setupMs`). Fixed the
  execution verify loop reusing stale `.pyc` after a same-size/same-second edit
  by disabling bytecode writes in build/test and forcing `compileall -f`
  (`execution/runtimes/python_rt.py`); this was the real cause of
  `test_verify_loop_fixes_a_broken_test` never passing. Installed the
  `-I`-visible runtime deps (pytest, PyYAML, pydantic, jsonschema, httpx) into
  the vendored interpreter's own site-packages for the sandboxed strategy
  worker. Regenerated `docs/harness/benchmarks.md` and the SBOM/third-party
  notices. Verified: full Vitest **5,719 passed, 1 skipped, 0 failed**;
  `test_execution_e2e` + `test_quant_sdk_runtime` + `test_published_benchmarks`
  **15 passed**; `tsc` clean. docs updated:
  `docs/harness/architecture.md`, `docs/harness/connection-latency-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **perf(latency): shared HTTP pool, bounded retrieval, SQL replay, resilient
  recovery.** Implemented the measured wins from the latency audit. The data
  bridge and `post_json` now reuse one process-owned `httpx.AsyncClient`
  (loop-aware, closed from the lifespan) instead of constructing one per fetch
  — measured 114 ms construction / 255 ms per-request vs 4.9 ms shared on this
  host, with up to 55 fetches in a run. Retrieval now has a 10 s per-source
  ceiling, a 20 s per-plan budget, one retry (was up to two), and a 30 s
  per-run negative memo that skips a source that just timed out
  (`HARNESS_RETRIEVAL_{SOURCE_TIMEOUT,PLAN_BUDGET,NEGATIVE_TTL}_S` overrides).
  `list_events(run_id, since=…)` filters in SQL (`seq > ?`) instead of loading
  and JSON-parsing the whole trace (17–21 ms → 0.1 ms on a 1 293-event run).
  The chat client arms recovery from the run id it already minted, so a stream
  that dies before the first frame recovers instead of throwing, retries a
  transient recovery GET once, and the terminal run fetch is bounded to 5 s
  instead of the 180 s default.
  `run.timings` now records `modelMs`, `retrievalMs`, `retrievalAttempts`.
  Tests: targeted pytest (bridge/retrieval/events/timings/graph) + the agent
  Vitest suite pass; `npx tsc --noEmit` clean. The hedged fallback and the
  prompt/tool-surface diet remain open. docs updated:
  `docs/harness/connection-latency-plan.md`, `docs/harness/architecture.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **docs(harness): measure the latency path and re-plan around the data.**
  Read-only audit of the live app (40 `run.timings` records + full trace
  decomposition of the 8 longest recent runs) found the transport is already
  fast (delta gap p50 31 ms, Python SSE TTFB 9.7 ms, no gzip) while 65 % of run
  time is sequential model calls, 34 % is between-step tool/retrieval wait, and
  a simple chat sends ~35 k input tokens with 96–151 advertised tools
  (`system_policy` 53–56 k chars, tool schemas 49 k–116 k tokens). Also
  measured: sequential retrieval fallback burns 15–20 s per dead source (132 s
  in one run), a per-request `httpx.AsyncClient` costs ~258 ms on this host
  (up to 55 fetches/run), and replay loads every event (17–21 ms) instead of
  `seq > ?` (0.1 ms). Rewrote `docs/harness/connection-latency-plan.md` with
  the measurements, a re-ranked plan (prompt/surface diet → tool wait → call
  count → setup → transport), projections, gates, and 15 citations. No code
  changed. docs updated: `docs/harness/connection-latency-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **docs(harness): plan the connection/latency work.** Added
  `docs/harness/connection-latency-plan.md`: a measured SLO table, a hop-by-hop
  picture of one chat turn, a failure taxonomy for "broken connection", and
  six phases (measure → end-of-run/reconnect bugs → per-token transport tax →
  socket-budget/event spine → cold start/setup → provider TTFT → honest state +
  chaos tests). No code changed. docs updated:
  `docs/harness/connection-latency-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.

- **chore(updates): publish v0.4.36 and prove the fixed update path.** Signed
  `stable.json` for commit `212d9228` (build `55HyvGo3Wu-UCzd1NkzCB`, installer
  `211a9612…`) and published it; `--running-version 0.4.35` offers it and
  `--running-version 0.4.34` still offers the newest release. The tag push for
  this tag produced **no workflow run** even though the tag was on the remote at
  the right commit and the workflow was `active`, so the release was built with a
  `workflow_dispatch` (Windows only) — recorded here because a silently dropped
  tag event is indistinguishable from a broken workflow. Then updated the local
  desktop through `update.js --yes --running-version 0.4.35` (download →
  checksum → promote → reopen) to confirm the real path, not just the unit test.
  docs updated: `docs/UPDATES.md`, `docs/CHANGELOG.md`.

- **fix(updates): a stale build lock can no longer wedge every update.**
  `.next-build.lock` was honoured on liveness alone, so a build killed on
  2026-12-06 left a lock whose pid Windows later gave to the app's own
  `next start` server; every in-app update downloaded and verified 0.4.35 and
  then refused to promote ("a production build is already running (pid 384)"). By
  the time this was found, 0.4.35 had already shipped with the old check. The
  lock now records the owner's process start time and is honoured only when the
  live process started then (6h cap for legacy locks); `pid 0` is no longer
  "alive"; and promotion of an already-verified build (`--from`) never consults
  the lock, because it cannot race a compile. Tests:
  `src/lib/updates/build-lock.test.ts`. Released as v0.4.36 so checkout installs
  get the fix; documented recovery for 0.4.34/0.4.35 in `docs/UPDATES.md`.
  docs updated: `docs/UPDATES.md`, `docs/releases/v0.4.36.md`, `docs/CHANGELOG.md`.

- **chore(size): re-pin the harness total to 596,112 and regenerate the SBOM.**
  The ML figure-name commit (`e763296a`) grew `python/harness/ml/figures.py` by
  39 lines after the 2026-12-06 pin, so `check:size` failed on a clean HEAD; no
  per-directory ceiling moved. `sbom.cdx.json` / `THIRD-PARTY-NOTICES.md`
  regenerated for 0.4.36. docs updated: `docs/CHANGELOG.md`.

- **chore(updates): publish v0.4.35 and record the macOS runner gap.** The signed
  manifest now describes v0.4.35 (commit `2c833cab`, build
  `0nErBF4yjXPCelEiIB2oF`, `win32-x64` installer `1b20ef94…`), so a 0.4.34
  install is offered the release; `update.js --check --running-version 0.4.34`
  confirms it. **No macOS asset exists for this release:** the tag's
  `build (macos-latest)` job and two backfill dispatches each sat queued with
  zero steps and were cancelled at 15 minutes, so `desktop-release.yml` published
  the Windows platforms only and the release page marks macOS as pending. The
  doc says to retry the backfill rather than re-tag. docs updated:
  `docs/UPDATES.md`, `docs/CHANGELOG.md`.

- **release: v0.4.35.** Version metadata had drifted (package.json 0.4.34,
  pyproject/harness 0.4.33), which fails `npm run release:check`; all three now
  say 0.4.35 and the tag builds from them. Release notes record the self-
  improvement (RSL), Prompt Lab, computed ML figure, chart, deliverable, privacy
  and trading-team work that landed since v0.4.34. docs updated:
  `docs/releases/v0.4.35.md`, `docs/CHANGELOG.md`.

- **fix(chat): a server refresh no longer drops the transcript's message bodies.**
  `use-conversation-persistence` merged the server's metadata-only conversation
  list with the local one by writing a `Map` that kept whichever copy had the
  newer `timestamp` — and on a tie the server row won, replacing a conversation
  that already held its turns with a summary row (`messageCount`, no `messages`).
  The active transcript then looked empty until a hydration round-trip. The merge
  now uses `mergeConversations`, the same body-preserving rule the cross-tab
  path already used: the newer copy wins metadata while message bodies merge by
  id and the larger `messageCount` survives. docs updated: `docs/CHANGELOG.md`.

- **fix(investor-eye): true full-page map, one loader, and drag-release selection.**
  The "Full map" view only hid Investor Eye's own rails; the shell stayed on top
  (desktop tab strip, sidebar, mobile bottom nav, assistant dock, terminal and
  the glass-card frame). Full map now hides all of those shell surfaces and
  exits automatically when the tab changes, so the map owns the whole window.
  Also: keep-alive screens no longer stack a second full-window `TopLoader`
  portal (loaders take an `active` flag and the dynamic-chunk skeleton is scoped
  instead of portalled), and a pan/orbit drag release no longer counts as a
  country click on the 2D map or globe.
  no doc change — UI-only behaviour with no contract, data-shape or setup change.

## 2026-12-06

- **chore(size): pin the ceiling to 596,073 / routers 26,708.** Deliberate
  measurement after the ML null-default and experiment-id fix. docs updated:
  `docs/CHANGELOG.md`.

- **fix(ml): explicit nulls are defaults, and an experiment id resolves to its
  run.** Live QA of the chart prompts exposed the real `ml_build_dataset`
  `float() … NoneType`: the model writes every optional target field as `null`,
  and `dict.get(key, default)` returns that null, so `float(None)`/`int(None)`
  crashed a valid build. `_dataset_spec` now treats an explicit null as the
  default. `calculate_regression`/`calculate_beta` do the same for `confidence`.
  `ml_get_run` and `ml_experiment_figures` accept an EXPERIMENT id (resolving to
  its newest run), and the dataset route body no longer drops the `provider`
  pin. Figure names a model reaches for are canonicalised (`roc_curve` → `roc`,
  `calibration_curve` → `calibration`, …), and an unknown figure is returned as
  UNAVAILABLE with the valid list, never silently dropped. Tests:
  `test_ml_dataset_resolution.py` (null target, provider field,
  experiment→run), `test_ml_figures.py` (aliases, unknown name),
  `test_stats_relationships.py` (null optionals). docs updated:
  `docs/ml-lab/ARCHITECTURE.md`, `docs/CHANGELOG.md`.

- **test(prompt): re-pin the base-prompt ceiling to 21k after the ML-figure
  guidance.** The added `ml_experiment_figures` sentence took the brief to
  20,297 chars / 3,209 words, so both QA gates now allow 21k / 3,300. The
  docstring says a raise needs a recorded reason; this is it. docs updated:
  `docs/CHANGELOG.md`.

- **chore(size): pin the ceiling to the measured tree (596,033 / root 46,185).**
  Deliberate measurement after the chart-regression and ML dataset work landed.
  docs updated: `docs/CHANGELOG.md`.

- **fix(graph-runtime): wait for a cancelled run's worker before closing the store.**
  `cancel()` marks the run cancelled immediately so the UI can react, but the
  worker keeps emitting audit events while it unwinds. A caller that then closed
  the shared SQLite store from another thread mid-write hit a native
  use-after-free - `Windows fatal exception: access violation` in
  `execution_log.append` - which aborted the whole Python suite (not a test
  failure). New `GraphService.wait_for_run()` joins the live worker; the
  cancellation test now calls it before `store.close()`. docs updated:
  `docs/CHANGELOG.md`.

- **fix(ml): a market dataset is date-major, gaps are NaN, and a route refusal
  names every provider tried.** `stats.datasets.resolve_frame` returns one row
  per SYMBOL; the ML builder treated that as `(dates, symbols)`, so one symbol
  became one "date" and years of data failed with "not enough rows for the
  requested horizon". `_panel_resolve` now transposes to `(T, N)`, converts a
  `None` reading to NaN instead of crashing with `float() argument must be …
  not 'NoneType'`, and `resolve_frame` de-duplicates repeated dates keeping the
  real reading. The old `except MarketError` was invalid (`MarketError` is a
  data object, not an exception) and is gone; a refusal now appends the WHOLE
  provider trail, so a missing Polygon key no longer hides why Yahoo was tried
  first. `ml_build_dataset` accepts an optional `provider` (`yahoo`, `stooq`)
  to pin the market route. Code-mode `Tools.call` is positional-only, so a tool
  argument called `name` (a dataset name) no longer collides. `python_chart`
  gains `kind: "regression"` with `{x, y}` points — the one-call six-point fit.
  Tests: `test_ml_dataset_resolution.py`, `test_code_mode.py` (name collision),
  `test_chart_regression_door.py` (regression points). docs updated:
  `docs/ml-lab/ARCHITECTURE.md`, `docs/chart-engine.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`.

- **fix(chat): a new app session starts blank instead of reopening the last
  chat.** Boot hydration used `mostRecentConversation` in two places, so every
  launch/window showed the previous transcript; the desktop tab strip also let a
  tab that was on its own fresh chat (`conversationId: null`) adopt that
  most-recent chat. A launch is now blank unless a session is explicitly selected:
  the tab strip restores only a bound conversation (`launchSessionFor`), and the
  persistence hook exposes `startNewConversation`, never auto-picking a chat.
  Added an epoch guard so a slow server transcript load can no longer overwrite a
  New Chat click or a tab restore, and a tab restore that lands before the
  transcript list fetches its own conversation body. `handleNewChat` now clears
  the PREVIOUS conversation's prompt queue (it cleared the new `null` slot).
  Tests: `src/lib/desktop/tabs.test.ts` (launch-session rule). docs updated:
  `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`.

- **feat(charts): ML figures, a drawable regression, and a scene that the agent
  tool can name.** Added the ML Figure Kit (`python/harness/ml/figures.py`):
  `predicted_vs_actual` (the engine's OLS fit + identity line), `residuals`,
  `residual_distribution`, `fold_metrics`, `feature_importance`,
  `target_distribution`, `confusion_matrix`, `roc` and `calibration`, all built
  from a stored run's own out-of-fold result and honest about being unavailable.
  Exposed as `GET /ml/v1/runs/{id}/figures[/{figure}]`, a gallery in the ML Lab
  run result, the `ml_experiment_figures` agent tool, and a new computed `ml`
  chart-block source (`fetchMlFigure` -> the same `ResponseChart` surface).
  Fixed the door that made "draw a linear regression" fail through
  `python_chart`: a spec with `panels` is now a scene whatever `kind` says, the
  tool offers `scene`/`treemap`, marks accept `[x, y]` pairs and named point
  objects, and the chat fits one mark per series. Plotly hover now follows the
  figure (`closest` for a point cloud, `x unified` across a category) with a
  dotted crosshair. Tests added: `test_ml_figures.py`,
  `test_chart_regression_door.py`, `chart-ml.test.ts`,
  `chart-regression-multi.test.ts`. docs updated: `docs/chart-engine.md`,
  `docs/ml-lab/ARCHITECTURE.md`, `skills/ARCHITECT.md` + `docs/DECISIONS.md`
  (ADR-087), `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`.

- **fix(tables): market screens align a column's cells with its header.** The
  symbol and change-% cells carried `py-1/2 px-2 border` while every sibling was
  `py-3 px-4`, so their left/right edges (and row heights) drifted from the
  header and the other numeric columns, and a stray border box appeared. Removed
  the overrides in `market-tables.tsx`, `market-stock-tables.tsx` and
  `market-fund-etf-tables.tsx`; the crypto Market Cap cell is now right-aligned
  like its header. docs updated: `docs/CHANGELOG.md`.

- **fix(tables): deterministic column alignment across every table surface.**
  Alignment was decided in four places with different rules, so the same data
  rendered left, right or centre depending on the surface and the model. One
  shared rule now lives in `table-presentation.ts` (`resolveColumnAlignFromCells`):
  an explicit `align` wins, otherwise a column right-aligns when numeric cells
  are at least half of its **meaningful** cells. Unavailable markers (`—`, `N/A`,
  `UNAVAILABLE`) are missing data and no longer vote, and the numeric matcher now
  accepts a leading `+` (so a gains column no longer flips left). The plain
  Markdown path ignores model-emitted GFM alignment markers and infers from the
  data. Workspace widgets and tool-card tables now honour `center` (it used to
  silently render left; their column types were widened accordingly). The market
  screens' per-cell `py-1/2 px-2 border` overrides were removed so a column's
  header and values share padding and right edge; the crypto Market Cap cell is
  right-aligned like its header. Tests updated/added in
  `markdown-table.test.tsx`, `table-presentation.test.ts`, `markdown.test.ts`.
  docs updated: `docs/interactive-response-engine.md`.

- **chore(size): re-measure after the bound-chat-model fix.** The prompt-cache
  unwrap added 55 lines under `python/harness/`, so the total is now 595,075 and
  `.` is 46,181. Deliberate measurement, not padding. docs updated:
  `docs/CHANGELOG.md`.

- **fix(model): a rejected prompt-cache hint no longer crashes the run.** Tool
  binding returns a langchain-core 1.x `_ChatModelBinding` (`RunnableBinding`);
  attribute reads forward to the underlying chat model, but pydantic refuses the
  write, so the W25 degrade path raised `"_ChatModelBinding" object has no field
  "extra_body"` as `PROVIDER_ERROR` instead of retrying without the hint (seen on
  strict OpenAI-compatible providers such as DeepSeek). `step._drop_prompt_cache_key`
  now unwraps the binding chain and mutates `extra_body` on the model that owns
  it; if that write is ever refused too, the hint is treated as "not dropped"
  and the provider's original rejection is re-raised instead of a Python error.
  Regression tests: `test_a_tool_bound_model_drops_the_key_on_the_bound_model`,
  `test_an_unsettable_hint_does_not_mask_the_provider_error`.
  no doc change — bug fix, contract unchanged.

- **fix(ci): make the two remaining red checks honest, and repair the drift smoke.**
  The Windows Python suite failed two environment-dependent tests: the
  computed-output e2e now skips (like the other sandbox tests) when
  `select_backend()`/`interpreter_path()` find no analysis runner, and the PDF
  page-number footer test now requires Playwright's Chromium, since the
  Chromium-CLI fallback has no footer template. `renderer_available()` and
  `renderer_description()` now check that Playwright's browser **binary** is
  installed rather than only that the package imports, so a missing download is
  reported as the CLI engine it will actually use. The Windows CI job installs
  Playwright Chromium (Python CLI, matching the pinned package) so the real
  footer path is tested. The drift app smoke broke when the first-run gate moved
  server-side: a fresh checkout had no setup row, so `/` rendered the
  placeholder. It now sets the explicit `BE_ONBOARDING=complete` override (a new,
  opt-in escape hatch in `onboardingGateState`), probes `/api/setup` for
  readiness probe on `/api/setup`, a production `next build --turbopack` with
  the release path's 12 GB heap (Node's 4 GB default made the compile thrash for
  tens of minutes), a bounded build timeout, and the dev server's output in the
  failure. docs updated: `docs/CHANGELOG.md`, `docs/QUICKSTART.md`.

- **feat(self-improvement): Prompt Lab — OPRO-style prompt optimisation, measured
  through the existing evaluator and applied only where evidence says it pays.**
  New `python/harness/self_improvement/prompt_lab/`: bounded `PromptTarget`
  contracts (`system_block`, `tool_guidance`, `subagent_prompt`,
  `task_instruction`, `skill_instruction`), the ascending/integer-bucket
  meta-prompt, N independent optimizer samples, deterministic
  injection/authority validation, a `PromptScorer` over `EvaluationRunner` +
  `CandidateAgentInvoker`, a resumable session loop, markdown reports,
  `PromptLabSession/Opportunity/Binding` tables on `agent-memory.db`, Phase-8
  opportunity eligibility/tiers/cooldowns, scoped prompt resolution with base
  fallback, and inert surface-candidate staging. Phase 7 adds the skill-evaluator
  hook, `run_prompt_matrix` optimizer/scorer arms and `evaluate_transfer`.
  The operator surface is `PromptLabCard` on the RSL control panel plus the
  `/api/evolution/prompt-lab/*` Next.js proxies: it inspects sessions, stages the
  measured winner, queues it for verification, and exposes explicit
  Activate/Roll back controls for verified `prompt-lab:<target>` states. Normal
  answers perform no optimizer call. A bounded live session on
  `opencode-go`/`deepseek-v4.1-flash` improved an intentionally overconfident
  honesty prompt from **0.667 to 1.000** (+0.333) on three deterministic tasks
  (5 measured candidates, 17,445 tokens, cost UNKNOWN); two saturated runs were
  flat and are reported as such. Tests:
  `python/tests/test_prompt_lab.py`, `test_prompt_lab_selective.py`,
  `test_prompt_lab_routes.py`, `test_prompt_lab_phase7.py` (33 total) +
  `prompt-lab/routes.test.ts` (5) + `prompt-lab-card.test.tsx` (1); docs updated: `docs/harness/prompt-lab.md` (new),
  `docs/harness/decisions.md` (ADR-H383), `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.

- **fix(prompt-lab): close the runtime, budget, skill and operator gaps.** Scoped
  `PromptVariantBinding` now carries its bounded `target` + `variantText` and
  `graph` applies the most specific active binding through
  `apply_runtime_prompt_binding` (opt out with `HARNESS_PROMPT_BINDINGS=off`);
  skill candidates get a concrete `build_skill_evaluator` adapter over
  `skills.execution_eval`; failure-ledger triggers create opportunities
  automatically; optimizer usage is folded into session tokens/cost; and the
  operator card can start a bounded live session using the server-side stored
  OpenCode Go key. `scripts/test-evals.js` now imports the evaluation gate
  before the other gates so the scripted-model seam keeps the real builder.
  Dependency overrides moved `dompurify` to 3.5.1 and `minimatch` to 11.0.10;
  `npm audit` now reports **0 vulnerabilities**, and the SBOM/notices were
  regenerated. Tests: Prompt Lab 33 passed; route/card/size tests 11 passed.
  docs updated: `docs/harness/prompt-lab.md`, `docs/CHANGELOG.md`.

- **chore(size): re-pin the harness size budget for the landed Prompt Lab tree.**
  Deliberate measurement of the current tree (595,020 lines), not padding.
  docs updated: `docs/CHANGELOG.md`.

- **fix(orderflow): use a type alias for `TradePrint`.** The refreshed
  TypeScript-ESLint rules reject an empty interface extending `StoredTrade`;
  the alias preserves the public type. docs updated: `docs/CHANGELOG.md`.

- **fix(docs): keep the generated data-source status section.** The generator now
  emits the W21 live/delayed/unavailable documentation instead of dropping it on
  regeneration. docs updated: `docs/data-sources.md`, `docs/CHANGELOG.md`.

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

