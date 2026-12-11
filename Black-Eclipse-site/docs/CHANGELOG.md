# Change Log

Older entries are **moved, never deleted** into [`docs/changelog/`](./changelog/)
— one file per month. This file keeps the newest seven dated sections;
`npm run rotate:changelog -- --write` performs the move.

## 2026-12-11

- **fix(build): remove `experimental.turbopackPersistentCaching`, which prevented
  the desktop from booting at all.** The 2026-12-10 change enabled that flag, but
  it only exists on Next.js canary; the desktop pins stable 15.5.x, so `next
  start` refused to boot with `The experimental feature
  "experimental.turbopackPersistentCaching" can only be enabled when using the
  latest canary version of Next.js`, exited code 1, and every launch showed
  "The server stopped before the app was ready". Reverted to a config comment
  warning against re-adding it without a canary bump; boot re-verified against
  the pinned build (`next start` ready in ~1.3s). No other build-perf flag
  changed.
  docs updated: `docs/environments.md`, `docs/CHANGELOG.md`.

- **perf(test): the Python gate now scales with free RAM instead of running
  serially, and reports progress while it runs.** `scripts/test-python.js`
  defaulted to one worker after a past measurement where four thrashed a loaded
  16 GB host; the practical result was a ~55 minute gate (1,294 files, 4 chunks
  run one after another, one core of twelve) that printed a single line and
  looked hung. It now derives workers from `os.freemem()` (~2 GB per worker,
  capped at 4) and `scripts/lib/pytest-parallel.js` prints each chunk's start
  and finish with its duration. `BE_TEST_WORKERS=N` still overrides (including
  1); `--serial` keeps the single-process path. `npx tsc --noEmit` and
  `npm run test:fast` pass; the full Python rerun is measuring the new wall
  clock.
  no doc change — test-runner operation only; `docs/environments.md` already
  documents the gate, and this changes no contract, setup or architecture.

- **fix(goals): a working, gate-less goal is no longer falsely `blocked` with
  "no progress".** `/goal` on a research/analysis objective (e.g. "find me a
  profitable BTC trading strategy") has no deterministic gates and produces no
  evidence handles, so `GoalRuntime._progress_digest` hashed the same
  `{verdict: continue, gates: [], evidence: []}` on every turn; the guard tripped
  at turn 4/20 while the agent was still producing new analysis. The digest now
  also hashes the turn's normalized `output` (whitespace-insensitive, so a
  reflow is not progress; the judge's free-form reason stays excluded). Explicit
  `/goal resume`, `/goal re-judge` (`reevaluate`) and `/goal extend` now clear
  `noProgressCount`, so an operator retry is not instantly re-blocked by the
  previous streak — the turn cap still bounds those retries. Regression tests
  cover distinct-output turns staying active, identical output still blocking,
  and resume clearing the counter.
  docs updated: `docs/harness/autonomy.md`, `docs/CHANGELOG.md`.

- **fix(goals): one goal, one card, one Pause — and it starts immediately.**
  The goal surface had four competing UIs and a guard that still killed working
  goals. (1) The repeat-digest "no progress" guard is now **diagnostic only**;
  the turn cap + task budget are the only hard stops, so a gate-less research
  goal can never be terminated for repeating its verdict shape. (2) A queued
  turn calls the new `TaskScheduler.wake()`, so turn 1 starts in <1 s instead of
  waiting up to the 15 s tick. (3) `/goal` returns ONE line and hands the chat a
  `goalId`; the transcript now has **one card per goal** (`goal-<goalId>`),
  rewritten each turn, instead of a "Goal started" report plus a bubble per
  turn. (4) The duplicate strips are gone: `GoalBar` is mounted once by the chat
  screen, scoped to that session, capped to one goal, with advanced actions
  behind a `⋯` menu; the chat dock no longer renders its own strip. (5) The
  composer's submit button becomes **Pause** while a goal is active
  (`useGoalRunning`), and pausing it pauses the goal.
  docs updated: `docs/harness/autonomy.md`, `docs/CHANGELOG.md`.

## 2026-12-10

- **perf(build): production refreshes reuse compiled modules, and test-only edits
  stop triggering a rebuild.** A cold `next build --turbopack` of this app
  measured ~13 minutes on a 16 GB host (19k modules, 500+ routes), and it ran
  again after every one-line edit because `.next/cache` held no compile cache.
  `next.config.ts` now sets `experimental.turbopackPersistentCaching: true`, so
  later builds reuse unchanged modules (first build still populates the cache;
  clear `.next/cache` if Turbopack ever serves stale output). Separately,
  `sourceHash()` in `scripts/lib/server.js` no longer hashes `*.test.*` /
  `*.spec.*` files or `__tests__` / `__mocks__` directories — tests never reach
  the build output, but 664 of them under `src` meant adding or editing a test
  invalidated the freshness hash and paid a full compile for a byte-identical
  build. Verified: a test-file change leaves the hash unchanged, a source change
  changes it. `npx tsc --noEmit` and `npm run test:fast` pass, and `vitest run`
  passed 5,828 tests. The full Python harness gate was stopped at the user's
  request: this diff touches no `python/` file, and the serial suite measured
  ~55 minutes on the loaded host (2 of 4 chunks took 28 min).
  docs updated: `docs/environments.md`, `docs/CHANGELOG.md`.

- **chore(disk): reclaimed 16.0 GB of regenerable local artifacts.** Deleted stale
  lane build dirs (`.next-dev`, `.next-desktop-dev`, `.next-live-stable`,
  `.next-iso`, `.next-live-drift-smoke`), release output (`dist/`, `release/`,
  `releases/`), all `.runtime/updates` stage+zip pairs except 0.4.40, `.runtime`
  publish staging except v0.4.40, four of five `backups/jdds-*.db` snapshots
  (newest kept), the `.black-eclipse/code-index` and `workspace-index` caches, and
  `.pytest_cache`. All are gitignored runtime/build output; nothing tracked was
  touched and no contract changed. `.next`, `.next-desktop`, `scripts/vendor`,
  `jdds.db`, `.black-eclipse/code-workspaces` and `computer` were deliberately
  kept.
  A second pass removed the stale `desktop/src-tauri/target/debug` cargo cache
  (3.0 GB, untouched since 2026-11-17); `target/release` was kept.
  no doc change — build artifacts only, no architecture or contract impact.

- **perf(terminal): the shell's typing/output path no longer pays avoidable
  latency.** The live stream no longer ships a duplicate per-chunk envelope
  (`chunks`) alongside `text` — the xterm UI only consumes `text`, so each poll's
  JSON/serialization work roughly halves. A since-cursor buffer read now walks
  from the tail, so a 10k-line scrollback no longer means a 10k-item scan on every
  echoed keystroke. The PTY reader uses a 2 ms → 50 ms idle backoff (instant
  after a burst, low CPU when quiet) and reads 16 KB per call instead of 4 KB,
  and terminal fetches are `no-store` so a poll can never replay a cached cursor.
  Regression test: `python/tests/test_terminal_buffer.py` (since-read + stream
  filter); targeted terminal suites pass.
  docs updated: `docs/harness/terminal-architecture.md`, `docs/CHANGELOG.md`.

- **fix(ai): provider keys can be removed reliably and more than one can be
  added.** The vault write path now serializes read-modify-write cycles, so two
  overlapping saves can no longer drop each other ("I add a second key and the
  first disappears"). Saving an empty value and deleting a key both clear the
  live `process.env` value — even across Next.js module instances or after an
  earlier partial clear — so a removed key stops working and stops showing as
  configured instead of lingering until restart. The AI pane mounts
  `ProviderConnect` under a fresh session key, so "Add another" / switching the
  edit target no longer reuses the previous form (which left a second custom
  gateway overwriting or duplicating the first), and "Remove key" resolves the
  active preset's real key slot (including an `auto` config) without deleting a
  keyless local provider's base URL. Regression tests:
  `src/lib/provider-keys-storage.test.ts`.
  no doc change — no architecture, contract or setup change; key storage layout
  is unchanged.

- **feat(chat): a running goal now looks alive and is pausable at a glance.**
  The autonomy strip shows Pause for every non-terminal active goal (including
  a queued first turn) instead of only after a run id exists — `isLiveGoal` no
  longer hides active goals behind the staleness heuristic. The row gained a
  working spinner, a per-turn elapsed clock, a soft `goal-live` sweep and a
  breathing queued dot (all silenced by the reduce-motion/animations-off
  switches), with the Pause control promoted to the accent treatment. Polling
  dropped from 30s to 10s idle, refreshes on focus/visibility, and a new
  `be:goals-changed` browser event (`src/lib/harness/goals-events.ts`) lets
  `/goal` mutations and fresh verdicts refresh the strip immediately. The row
  moved to `goal-row.tsx` for unit tests; autonomy strings moved to
  `dictionaries/autonomy.ts` to keep `en.ts` shrinking.
  docs updated: `docs/harness/autonomy.md`, `docs/CHANGELOG.md`.

- **feat(trading): CQG and Rithmic futures via the bridge contract.** New `cqg`
  and `rithmic` kinds (`adapters/futures_gateway.py`) reuse the documented
  MT4-bridge JSON contract (`/account`, `/positions`, `/orders`, `/quote`,
  `POST /orders`, cancel/close) because CQG (WebAPI/FIX) and Rithmic (R|API/FIX)
  have no public retail REST order API and require the operator's own session.
  Eclipse never stores a CQG/Rithmic password or FIX key: `bridgeUrl` points at
  an operator-run loopback gateway, and `bridgeSecretRef` is a secret NAME. The
  shared bridge adapter now carries overridable `venue`/`provider` labels so a
  futures gateway is not mislabelled as MT4. Tests:
  `python/tests/test_futures_gateway.py` (bridge declaration, missing-URL
  refusal, provider label, order submission, magic-scoped kill switch). docs
  updated: `docs/trading.md`, `docs/CHANGELOG.md`.

- **feat(trading): US OAuth brokers — Charles Schwab and tastytrade.** New
  `schwab` (`adapters/schwab.py`) and `tastytrade`
  (`adapters/tastytrade.py`) kinds. Schwab uses OAuth Bearer tokens and the
  account **hash**, places `POST /accounts/{hash}/orders` and reads the order id
  from the `Location` header; quotes use the market-data base. tastytrade uses
  OAuth Bearer + a required `User-Agent` (the legacy `POST /sessions` flow is
  gone), places on `/accounts/{n}/orders` with `external-identifier`, and reads
  balances/positions/live orders. Both map market/limit/stop, refuse attached
  stops (`STOP_UNSUPPORTED`), and scope the kill switch to `eclipse-<magic>`.
  `assetType`/`userAgent` joined the config allowlist. Tests:
  `python/tests/test_us_brokers_schwab_tasty.py`. docs updated:
  `docs/trading.md`, `docs/CHANGELOG.md`.

- **feat(trading): India brokers — Dhan, Upstox, FYERS.** New `dhan`
  (`adapters/dhan.py`), `upstox` (`adapters/upstox.py`) and `fyers`
  (`adapters/fyers.py`) kinds with reads + execution. Dhan uses the
  `access-token` header + `clientId` and trades by Security ID; Upstox uses an
  OAuth Bearer token and `instrument_token`; FYERS uses
  `Authorization: app_id:access_token` and `NSE:SBIN-EQ` symbols. Each maps
  market/limit/stop to the venue's order types, refuses attached stops
  (`STOP_UNSUPPORTED`), scopes the kill switch to `eclipse-<magic>` ownership,
  and closes with an opposite market order. `exchangeSegment`/`validity` joined
  the config allowlist. Tests: `python/tests/test_india_brokers.py`. docs
  updated: `docs/trading.md`, `docs/CHANGELOG.md`.

- **feat(trading): KuCoin and Crypto.com Exchange spot adapters.** New `kucoin`
  (`adapters/kucoin.py`) and `cryptocom` (`adapters/cryptocom.py`) kinds with
  reads + execution. KuCoin signs base64 HMAC-SHA256 over
  `timestamp+method+endpoint+body` with a `KEY:SECRET:PASSPHRASE` credential and
  a configurable `keyVersion`; Crypto.com signs hex HMAC-SHA256 over
  `method+id+api_key+params+nonce` and posts `{id,method,params,nonce}` to
  `/exchange/v1/{method}`. Both use non-zero balances as spot positions, refuse
  attached/stop entries locally (`STOP_UNSUPPORTED`), scope the kill switch to
  `eclipse-<magic>` ownership, and close with an opposite market order using the
  venue's instrument (`BTC-USDT` / `BTC_USDT`). Tests:
  `python/tests/test_kucoin_cryptocom.py` (signing vectors, credential parsing,
  stop refusal, magic-scoped cancel, close instrument/size). docs updated:
  `docs/trading.md`, `docs/CHANGELOG.md`.

- **feat(trading): MEXC spot via the Binance-compatible v3 API.** New `mexc`
  kind (`adapters/mexc.py`) subclasses `BinanceAdapter` because MEXC reuses the
  same `/api/v3/*` paths and query HMAC-SHA256 signing; only the base host
  (`api.mexc.com`) and key header (`X-MEXC-APIKEY`) change. The base adapter's
  header/codes/venue are now class attributes so a compatible venue is a thin
  subclass, not a copy. MEXC spot has no attached stop or stop-loss-limit entry,
  so a `stop` intent is refused locally (`STOP_UNSUPPORTED`). Tests:
  `python/tests/test_mexc_adapter.py`. docs updated: `docs/trading.md`,
  `docs/CHANGELOG.md`.

- **feat(trading): live moomoo trading via a local OpenD gateway.** New
  `moomoo_live` attach kind (`adapters/moomoo_opend.py`) backed by the Futu
  OpenAPI: `availability()` reports whether the `futu` SDK imports, reads map
  `accinfo_query` / `position_list_query` / `order_list_query` /
  `deal_list_query` / `get_market_snapshot` to Eclipse's contract, and execution
  maps `place_order` / `modify_order(CANCEL)` / an opposite-side market close.
  Demo uses the OpenD simulate account and live the real one; attached stops are
  refused (`STOP_UNSUPPORTED`) and ownership is the order remark
  `eclipse-<magic>`. The paper `moomoo` kind is unchanged. `BrokerService` now
  passes the connection mode to adapters (attach venues have no endpoint to
  infer it from); `securityFirm` joined the config allowlist. Tests:
  `python/tests/test_moomoo_opend.py` (fake `futu` SDK). docs updated:
  `docs/trading.md`, `docs/CHANGELOG.md`.

- **fix(trading): paper Webull/moomoo connections can now persist their declared
  marks.** `adapters/paper_us.py` reads `config.prices` / `config.price`, but
  neither key was in `ALLOWED_CONFIG_KEYS`, so `validate_config` raised
  "unknown connection setting" and the mark a paper fill uses could never be
  saved through the connection API. Both keys are allowlisted and validated
  (finite, positive; `prices` must be a symbol → price object). Added
  `test_paper_marks_survive_validation`. Regenerated the capability matrix
  (it was already missing the `webull`/`moomoo` rows).
  docs updated: `docs/trading.md`, `docs/CHANGELOG.md`.

- **copy(settings): the Broker connection module no longer describes itself as
  MetaTrader 5-only.** The settings nav subtitle ("MetaTrader 5 broker &
  execution" → "Broker connections & execution"), the panel description, and the
  sidebar broker dialog copy now name the registry generically (attached
  terminal, local bridge, paper book, REST venue). No behavior or contract
  changed.
  no doc change — UI copy only, no architecture/data/setup effect.

- **test(analysis): cover kernel preload and busy-kernel safety.** `arch`
  imported on a kernel that started without it must respawn (the regression that
  caused the `llvmlite.dll` failure); a preload is a hint, never an allowlist
  widening; and a busy kernel is never killed for a new preload (the caller falls
  back to the one-shot runner).
  no doc change — test-only.

- **fix(analysis): the persistent kernel now preloads curated native libraries,
  so `import arch`/`numba` no longer dies on `llvmlite.dll`.** `Kernel.start`
  used `sandbox.build_env()` while the one-shot runner used `analysis_env`, so
  `BE_ANALYSIS_PRELOAD` was never set for a chat kernel. `arch` → `numba` →
  `llvmlite` then loaded its DLL through `ctypes.CDLL` AFTER the guard installed,
  which the guard denies — the misleading "could not find/load llvmlite.dll"
  failure that sent a run into a 13-minute `python_env_install`/approval loop.
  The kernel now builds the same preload/cache env, records its preload set, and
  the pool respawns a kernel whose set does not cover a new program (a guard
  cannot be uninstalled). `preload_modules` remains a preload hint only — it
  never widens the import allowlist. docs updated: `docs/quant-libraries.md`,
  `docs/CHANGELOG.md`.

- **refactor(analysis): the quant import/preload block moved out of
  `code/execution.py` into `code/quant_imports.py`.** The curated compute
  allowlist, AST import scan, preload hint and child environment are now one
  shared module for the one-shot runner and the persistent kernel. No behavior
  change; `execution.py` re-exports the public names. The `code/execution.py`
  size budget is re-pinned 1281 → 1211 after the split.
  no doc change — behavior-preserving refactor that keeps contracts intact.

- **release: v0.4.40** is the launch-reliability fix release. Version aligned
  across `package.json`, `package-lock.json`, `pyproject.toml` and
  `harness.__version__`; release notes at `docs/releases/v0.4.40.md`. SBOM and
  third-party notices regenerated for the new version.
  docs updated: `docs/releases/v0.4.40.md`, `docs/CHANGELOG.md`,
  `docs/UPDATES.md`.

- **fix(desktop): a crashed or packaged install can no longer wedge the launch on
  "port in use — use Task Manager".** Ownership was tied to the bootstrap PID:
  Windows does not kill children when a parent dies, so a killed bootstrap left
  `next start` holding 3100 while the marker named a dead PID, and `readOwner()`
  rejected it. Packaged installs wrote no marker at all. The bootstrap now
  records the listener PID as well, accepts a marker when *either* recorded PID
  is alive, and reclaims a port held by a process whose command line verifiably
  belongs to this install (`desktop-server.js`, Next's `start-server.js`/CLI, or
  the packaged `server.js`) — foreign listeners are still never touched. A
  parent-death watchdog stops the server tree instead of orphaning it, and the
  CLI (`black stop`, channel restarts) uses the same shared, unit-tested policy
  (`scripts/lib/desktop-ownership.js`). Verified end-to-end: dead-bootstrap
  marker, no-marker install, and parent death all release the port.
  docs updated: `docs/environments.md`, `docs/desktop-app-plan.md`,
  `docs/UPDATES.md`, `docs/CHANGELOG.md`.

- **fix(updates): an update can only move forward, to the latest signed
  release.** `black update` refused an older manifest but with an "up to date"
  message; `desktop-promote.js` would happily promote an older `--version`. A
  stale signed manifest can no longer downgrade a window: promotion now compares
  against the current release version and fails unless `--rollback` is used
  deliberately. docs updated: `docs/UPDATES.md`, `docs/CHANGELOG.md`.

- **release: v0.4.39** ships the quant-library bridge, sandbox compute imports,
  dead-signal diagnostics, strategy short/exit guards, `/subagents`, true pixel
  bots and the tabbed Market Data settings. Version aligned across
  `package.json`, `package-lock.json`, `pyproject.toml` and
  `harness.__version__`; release notes at `docs/releases/v0.4.39.md`.
  docs updated: `docs/releases/v0.4.39.md`, `docs/CHANGELOG.md`,
  `docs/UPDATES.md`.

- **feat(quant): curated compute libraries are importable directly in the
  analysis sandbox.** `analysis_run` programs may now `import scipy,
  statsmodels(.api), arch, hmmlearn, ruptures, pywt, empyrical, vectorbt,
  backtesting, backtrader, QuantLib, sympy, pandas_ta_classic, talib, numba,
  bottleneck, pandera, mlfinpy, tulipy` and use their full API on in-memory data.
  A preloaded library is imported before the runtime guard installs (so
  init-time DLL/cache needs do not fight the sandbox) with caches redirected into
  staging; the guard then still denies network, processes, arbitrary native
  loading and file access outside the program's folder. File-centric
  (Polars/PyArrow/DuckDB) and native-model/ML runtimes stay behind the `ql_*` /
  SQL / ML Lab surface. Added `tests/test_quantlibs_sandbox.py` (per-library
  imports, real SciPy+statsmodels computation, refused file/network engines).
  docs updated: `docs/quant-libraries.md`, `docs/CHANGELOG.md`.

- **fix(quant): quantitative turns keep the `ql_*` tools on their surface, and
  five real prompts now QA the bridge end-to-end.** The quant-intent surface
  is a keep list whose prefixes lacked `ql_`, so prompts classified as
  standard/deep (e.g. option pricing, library inventory) could strip a
  quant-library tool while leaving the rest of the surface intact. Added `ql_`
  to `_QUANT_SURFACE_PREFIXES` and registered `QUANTLIB_TOOLS` in the intent
  engine list. The evaluation registry now also registers the bridge, and
  `tests/quantlibs_qa_v1.json` + `tests/test_quantlibs_qa_prompts.py` run five
  scripted user prompts (indicators, QuantLib pricing, stationarity,
  performance, capabilities) through the REAL graph, asserting the intended
  tool executes and completes with zero tool errors. docs updated:
  `docs/quant-libraries.md`, `docs/CHANGELOG.md`.

- **feat(quant): the optimizer cannot crown a one-trade winner, and the Studio
  shows why a strategy never fired.** `_MIN_TRADES = 1` meant a sweep could
  select the parameter set that traded twice and won — the selection analogue of
  a trade-existence reward hack. `OptimizationConfig.min_trades` (default 10)
  now gates selection; low-trade trials are still evaluated and reported, and
  `payload.selection` states `minTrades`/`eligible`/`evaluated`/
  `excludedBelowMinTrades`. When nothing clears the floor the winner is returned
  with a `BEST_BELOW_MIN_TRADES` warning saying it is not evidence. The Backtest
  screen gains `SignalDiagnosticsPanel` (glass card, dependency-free): for a
  zero-trade run it names the never-true conditions with `fired/evaluated` bars
  and separates "never fired" from "fired but did not fill"; it renders nothing
  when the strategy acted. `run_python_strategy`'s description now states that it
  is the escape hatch — no activation tracing, and the code-generation failure
  modes are back. Registry regenerated (1162 tools, digest
  `e356f957313d2b74`). Tests: `test_quant_optimize_floor.py` (2),
  `signal-diagnostics-panel.test.tsx` (4); 1243 passed / 3 skipped across the
  127-file quant slice; backtest vitest 9 passed; `tsc` clean. docs updated:
  `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **feat(quant): every strategy turn now answers "is it good?", "is it what I
  asked for?" and can be scored.** Three additions. (1) `run_backtest` carries
  the Edge Verdict grade — `_edge_grade` calls `verdict.grade_edge` on the run's
  own metrics/trades/equity, so the grade is no longer gated on the model
  remembering a separate tool; ungraded axes are named under `not graded on:`.
  (2) `quant/intent_judge.py` + the `review_strategy_intent` tool cover the
  behavioural requests a string check cannot settle ("pullback to a rising EMA"):
  deterministic when the request names indicators (`judgedBy: "deterministic"`),
  otherwise one bounded advisory model call judging **fidelity only**, degrading
  to `available: false` on no model/timeout/unparsable reply. It never changes a
  spec and never blocks a run. (3) `quant_chat_eval.py` gains `GENERATION_CASES`
  + `grade_generation`/`grade_generation_records` (`quant-generation-v1`), which
  grade a live run on the artifact — created, indicators as requested, and the
  last backtest placed trades — with a `score`. Registry regenerated for the new
  tool (1162 tools, digest `4582376d678a2240`). Tests:
  `test_quant_intent_review.py` (8) + quant/tool/public-api suites (106 passed).
  docs updated: `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **feat(quant): the requested indicator now survives the repair loop, and a
  strategy turn is only complete when it can trade.** The creation-time guard was
  bypassable: `update_strategy` re-validated the schema and wrote the spec, so a
  repair turn could delete the indicator the user named and ship a strategy that
  works but answers a different question — the failure mode that worsens the
  longer an agent iterates. `_indicator_guard` is now shared by `create_strategy`
  and `update_strategy`; an explicit instruction on the current turn replaces the
  contract (`source: "request"`), otherwise the stored `metadata.originRequest`
  still binds (`source: "origin"`). Separately, `evaluate_quant_outcome` gained
  `tool_outputs` (threaded from `finalize_quant_text`, `run_outcome._quant_block`)
  and grades the **last** `Trades N` a strategy run reported: zero adds "a
  strategy that can trade on the data" to `missing`, so a run is no longer
  "complete" merely because a backtest executed. Non-strategy backtests are not
  graded on trades. Tests:
  `test_quant_signal_diagnostics.py` (17) plus the quant/run-outcome suites (140
  passed). docs updated: `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **feat(quant): the quant-library bridge puts established research libraries on
  the existing agent registry.** Added `python/harness/quantlibs/` — a catalogue
  (48 libraries: installed state, version, license, optional group, limitation),
  bounded validation, adapters for indicators/derivatives/portfolio/backtesting/
  performance/timeseries/optimisation/factors/features/ad-hoc ML, and eleven
  `ql_*` tools registered on the ONE registry via `quantlibs/bootstrap.py` and
  included in the Eclipse Agent allowlist. The native quant/stats/factors/ML
  engines stay authoritative; library results are labelled research evidence and
  persist nothing. Added CatBoost to the ML Lab's optional families, optional
  dependency groups (`python/requirements-quant*.txt`), best-effort install in
  `scripts/setup-python.js`, and `python/tests/test_quantlibs.py` (19 tests:
  catalogue/validation, native fallback + pandas-ta parity, QuantLib vs
  Black-Scholes and implied-vol round trip, portfolio normalization/native
  agreement, deterministic and vectorbt backtests, quantstats/empyrical Sharpe
  agreement, SciPy/CVXPY, chronological ML, Alphalens IC, sktime forecast,
  registry error shape, end-to-end workflow). Agent system prompt now names the
  `ql_*` tools and the evidence-vs-verified rule. docs updated:
  `docs/quant-libraries.md`, `docs/quant-engine.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.

- **fix(quant): a qualified dataset series resolves to its canonical strategy
  symbol, and the tool registry is regenerated.** `normalize_symbol` canonicalises
  `AAPL.US`/`US:SPY` for the strategy while a dataset may still be keyed by the
  qualified form it arrived in, so `_prepare` raised `MissingData: no data for
  AAPL`. `BacktestEngine._resolve_series` now falls back to a canonical match
  **only when exactly one dataset series matches** (two venues for one ticker
  raises an honest ambiguity error naming the candidates instead of merging
  prices), and higher timeframes are looked up by the dataset's own key so MTF
  survives. Also regenerates `docs/harness/tool-registry.json`
  (`npm run eval:registry`, digest `328799e68999bfc6`) after the delegation
  surface change made it stale. Tests: `test_market_enforcement.py`,
  `test_public_api.py`, `test_quant_symbols.py`, `test_market_history_cache.py`
  and the quant suites (92 passed); QuantBench 55/55. docs updated:
  `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **feat(backtest): the web client types the signal diagnostics the engine already
  returns.** `BacktestResult.signalDiagnostics` mirrors the Python result
  (`sides`, `nodes`, `deadConditions`, optional `byStrategy`), so the research
  panel can tell "the entry rule never fired" apart from "signals fired but no
  order filled" instead of flattening both to "0 trades". Contract-only change.
  no doc change — the engine result is already documented in
  `docs/quant-engine.md`.

- **fix(chat): the slash-command popover is glass again, not a black box.** The
  composer palette read as flat black over the transcript because its recipe
  used a 0.14 neutral tint; it now uses the blue-slate frosted-glass recipe
  (blur + saturation + hairline), and the selected row is a translucent
  `bg-white/[0.08]` surface step with an inset hairline instead of the
  near-black `bg-accent/40`. Removed the redundant ⌘ glyph from every command
  row and from the ⌘K dialog header so names align on one column. Applied the
  same selection treatment to the `@` mention list and argument-hint list for
  consistency. no doc change — UI/style fix only; no contract, data shape or
  architecture changed.
- **feat(quant): a run that cannot trade now says why, and a named indicator can
  no longer be swapped.** A validated spec can still be inert — one unreachable
  condition, and the backtest ends with nothing, reported as a flat "0 trades"
  indistinguishable from a strategy that traded and lost. `rules.trace` +
  `summarize_activation` record per-node `evaluated`/`fired` counts during the
  engine's existing rule walk (no second pass), surfaced as
  `BacktestResult.signalDiagnostics` (`sides`, `nodes`, `deadConditions`,
  `entryBars`/`entryFired`) plus a `SIGNAL_NEVER_FIRED` warning; `_render_result`
  prints the never-true conditions with a repair instruction. Zero-trade
  qualification now distinguishes "the entry rule never fired" (and names the
  condition) from "signals fired but no order was filled". `create_strategy`
  persists `metadata.originRequest` and refuses a spec that omits an explicitly
  named indicator (`STRATEGY_INDICATOR_MISMATCH`, via
  `quant_intent.requested_indicators`/`indicator_mismatch`) instead of accepting
  an unrelated strategy that runs and trades. QuantBench gains a `generation`
  category (4 cases: fires-and-fills, dead entry detected, substitution refused,
  legitimate match accepted). Tests:
  `test_quant_signal_diagnostics.py` (11), QuantBench 55/55. docs updated:
  `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **fix(delegation): `/subagents` now runs on quant goals instead of silently
  serialising.** A real run (`run_7061c7d2…`, "find me trading strategy to
  trade btc") classified the rewritten directive as a quant turn, and
  `apply_quant_surface` removed `delegate` from the dispatch surface; the model's
  `tool_invoke` came back `REFUSED: outside the surface`, no `delegation.*`
  event fired, and the parallel-agents card never rendered. The delegation
  family is now in `_QUANT_SURFACE_EXTRA` (read-only orchestration, children
  inherit the parent's narrowed surface) and in the new `DELEGATION_TOOLS` set
  that disclosure always binds and never drops for the schema budget.
  `tool_search`'s outside-surface hint and `tool_invoke`'s
  refusal now name the real cause instead of promising
  `BLACK_ECLIPSE_CODING_EXTRA_TOOLS`, which cannot restore an intent-surface
  removal. Tests: `test_quant_intent.py`, `test_tool_disclosure_bm25.py`,
  `test_tool_surface.py`. docs updated: `docs/harness/slash-commands.md`,
  `docs/CHANGELOG.md`.

- **fix(quant): backtests no longer fail just because the provider is down, and
  a short-only strategy can no longer flip long.** QA through the real runtime
  showed `history_catalog` holding 10,531 SPY bars while `run_backtest` failed
  with `ConnectError`. `HistoryCache.lookup` now accepts a series ending at the
  last completed session (interval-aware weekend/holiday tolerance, on both
  start and end), and `quant/datasets.py` normalises exchange-qualified symbols
  (`US:SPY`, `SPY.US`, `NASDAQ:QQQ`) to the engine key with a venue hint, with
  one explicit `US` retry for a bare multi-listed ticker. Verified offline:
  `spy_ema20_100_trend_v2` backtests from cache with the bridge down. A second
  bug surfaced in the same QA: a time-stop exit and an exit signal both filled
  on 2010-09-03 and flipped a short-only SPY position long. `_submit_exit` now
  cancels protective legs and refuses a second exit while one is pending; the
  same spec now produces 67 trades, all short. Tests: cache/symbol/engine/quant
  suites (`93 + 60 + 56`), plus the 13-case registry suite. docs updated:
  `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **fix(quant): "create me a short strategy" now actually builds the short
  side.** QA through the real runtime showed the model creating a long-only SPY
  trend spec for that request. `requested_trade_side` now detects an explicit
  short/long instruction (while treating "short-term"/"short timeframe" as a
  horizon), the quant protocol directs the model to populate
  `rules.entry.short`/`exit.short` and `risk.allow_short`, and `create_strategy`
  returns typed `REQUEST_MISMATCH` / `STRATEGY_SIDE_MISMATCH` instead of
  persisting the wrong side. Re-run of the exact prompt created and validated
  `spy_bear_break_short` v1.0.0 (short-only). Tests:
  `test_quant_strategy_registry.py` (12 cases) + `test_quant_intent.py` — 70
  passed. docs updated: `docs/quant-engine.md`, `docs/CHANGELOG.md`.

- **feat(bots): groups render as a group identity, not one invented person.**
  Wherever `group.image` was empty, the sidebar, room header, empty state and
  room-level message bubble fell back to `pixelSpecFromId(group.id)` — a single
  random character. Added `GroupAvatar` (`components/bots/group-avatar.tsx` +
  pure `lib/bots/group-avatar.ts`): uploaded photo wins; otherwise a compact
  overlapping stack of the members' real portraits (saved characters/uploaded
  photos) with a `+N` badge — three faces on large tiles, two on medium, one on
  the narrow sidebar rail — and a deterministic tinted `UsersThree` glyph for
  empty rooms or sub-20px surfaces. The room header stack keeps each member's
  live mood; the previous single "busiest member" room face was removed. Layout
  maths are unit-tested (`group-avatar.test.ts`). docs updated:
  `docs/bot-mode.md`, `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

## 2026-12-09

- **fix(bots): feminine bot-mode characters no longer get improper hair.** A
  random or id-derived character used to draw its hairstyle from all 31 styles
  independently of presentation, so women could come out bald or barbered
  (buzz/fade/combover/undercut/pompadour/slick-swept). `randomPixelSpec` now
  draws feminine characters from `PIXEL_FEMININE_HAIR_STYLES` (18 bob/pixie/
  long/wavy/bun/braid/twin-tail/curl/lock styles), still with one RNG draw so
  every other part keeps its deterministic sequence; masculine and neutral
  characters are unchanged. Added `withPixelPresentation` so choosing Feminine in
  the wizard swaps a masculine-only cut for a bob and clears facial hair, while
  later hair choices remain explicit overrides. Tests cover 400 random seeds,
  every feminine role preset, and the presentation switch. docs updated:
  `docs/bot-mode.md`, `docs/CHANGELOG.md`.

- **fix(bots): bot mode avatars are true pixel characters again, and the
  customizer shows real differences.** The 128×128 vector portrait was replaced
  by the 64×64 grid renderer (`pixel-avatar.tsx` compiles each layer to one SVG
  path per colour, `shapeRendering="crispEdges"`; `pixel-art.ts` is again the
  source of truth). Added pixel-art support for all **31 hairstyles** (crown,
  fringe, side locks, bun/ponytail/twin/braid/dreads/curls/puffs/spikes) and all
  **30 outfits** (ten `PIXEL_OUTFIT_PRESETS` silhouettes plus their palette and
  fabric). Hair primitives were rebuilt so the Afro Puff is one filled dome (not
  full-width stripes), dreadlocks are continuous strands (not dots), curls have
  no every-other-row gaps, the fringe tapers instead of alternating wide/narrow,
  and side locks bridge into the fringe instead of floating as sideburns. Bob,
  ponytail, wavy lob, French braid, long waves, dreadlocks and twin-tail styles
  gained a flared side/back hair mass (with a rounded end) instead of a thin
  cheek strand, and Curly Afro has a full ring of curl clusters. Hair now renders
  as two layers — a solid silhouette behind the head (`hairBack`, so the face is
  punched out of one mass) plus the crown/fringe on top. The thin `curtain` side
  strips and the light crown-shine band were removed: they read as dangling side
  curls and as a bald patch, especially on the feminine presets.
  `randomPixelSpec` now picks the suit first and adopts its jacket/
  shirt/accent/pattern, so a generated bot is never mismatched. Below 44px the
  avatar crops to a head-only viewBox so 16/28px list and chat avatars stay
  legible; the wizard tiles grew to 46px, preview heads for face/hair parts and
  the full bust for outfits, and outfit tiles apply the preset palette before
  selection. The role-preset table moved to `pixel-templates.ts` (barrel
  re-exports it) so `pixel-model.ts` stays under the size budget. Grids and
  compiled paths are cached by spec key so the ~60 wizard tiles stay responsive.
  Added coverage tests (every hairstyle non-empty and unique, every outfit maps
  to a silhouette, random palette coherence). Docs updated: `docs/bot-mode.md`,
  `docs/CHANGELOG.md`.

- **fix(quant): the strategy registry is bound on every strategy turn, and
  `create_strategy` refuses duplicates.** `list_strategies`/`model_catalog` are
  now added to any surface that can reach a strategy/backtest tool
  (`tool_disclosure.bind_registry_tools`) and protected from query ranking and
  the schema budget, so a build request sees the registry without a
  `tool_search` round-trip. `create_strategy` scores a spec against the stored
  latest versions (normalised name/id tokens with suffix noise stripped,
  description, indicator/param multiset, universe, timeframe) and returns typed
  `DUPLICATE_CANDIDATES` with named overlapping fields; `force=true` overrides.
  Added deterministic `resolve_strategy(intent, kind?)` and
  `archive_strategies(ids)`; version lookup accepts `v2.0.1` and `2.0.1`
  identically. Walk-forward windows + OOS coverage now persist on
  `QuantExperiment` and are returned by `get_experiment_status` (missing OOS is
  `null` + `OOS_UNAVAILABLE`, never `0.00`). Backtests with >2% `DATA_GAP` or
  <30 trades carry `metrics_qualified: false` and withhold the headline while
  keeping the computed values. Added archive-only registry hygiene
  (`quant/registry_hygiene.py`, `scripts/quant_registry_hygiene.py`). No change
  to evaluation maths, fills, costs or accounting.
  Tests: `python/tests/test_quant_strategy_registry.py` (11 cases); full Python
  suite and `tsc --noEmit` pass. docs updated: `docs/quant-engine.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(chat): `/subagents` runs a bounded agent swarm for one goal.** The new
  agent-turn command (alias `/swarm`) rewrites the turn into a directive and
  makes ONE `delegate` call: `split` for independent parts (2–4) or `best_of` for
  competing approaches, with optional specialist ids, worktree isolation and
  conditional `delegate_async`. It reuses the existing delegation engine and
  parallel-agents panel — no new agent loop, no raised caps, no privilege
  inheritance — and with no goal it returns usage and spawns nothing. The
  delegation prompt guide now explains `split` vs `best_of` and specialist
  routing. Tests: `command-agent.test.ts` (5 new cases) plus the full Vitest
  suite; `tsc --noEmit` and 145 Python prompt/delegation tests pass.
  docs updated: `docs/harness/slash-commands.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **ui(settings): Market Data is organized into tabs instead of one long
  scroll.** The page had grown to five unrelated blocks — market/exchange
  toggles, provider keys, the Financial Data Gateway, the price-source fallback
  notice plus web-search providers, and custom connectors. It now has four
  shared `TabBar` tabs (Coverage, Providers, Routing, Custom sources), and only
  the active tab mounts, so the heavy `DataSourcesPanel` and provider registry no
  longer load just because the section was opened. Sub-section content and the
  saved settings are unchanged. docs updated: `docs/ARCHITECTURE.md`,
  `docs/quant-engine.md`, `docs/tables.md`.

- **chore(updates): publish v0.4.38 through the release train.** The train built
  the release commit in **16.1 min** (Windows 11.4, macOS 5.5, including the
  macOS queue) and `release:publish` created the tag + draft from that run,
  uploaded the prebuilt assets, signed `win32-x64` + `darwin-arm64` locally,
  uploaded `stable.json`, published and verified. The manifest carries
  `builds.any` (24,435,321 bytes, buildId `SSJ7piH0-DKHDU8OEY7yj`),
  `BlackEclipse-Setup-0.4.38.exe` (198,095,951) and
  `BlackEclipse-mac-arm64.dmg` (251,244,383). The retry path also proved itself:
  uploads are deduped by asset name (both platform artifacts carry
  `packs/manifest.json`) and already-downloaded train artifacts are cached, so a
  re-run finishes in minutes. docs updated: `docs/UPDATES.md`,
  `docs/releases/v0.4.38.md`, `docs/CHANGELOG.md`.

- **release: v0.4.38.** Version bumped in `package.json`, `package-lock.json`,
  `pyproject.toml` and `harness.__version__`. Maintenance release for the
  prebuilt release pipeline (train builds every `main` commit; publish creates
  the release from those artifacts and signs locally). No product-behaviour or
  database change from v0.4.37. docs updated: `docs/releases/v0.4.38.md`,
  `docs/CHANGELOG.md`.

- **feat(release): build on every `main` commit, publish from prebuilt artifacts.**
  New `.github/workflows/release-train.yml` calls the reusable
  `desktop-release.yml` to build Windows and macOS for every push to `main`
  (superseded runs are cancelled so only HEAD builds), uploading the artifacts
  to the run. Publishing is then `npm run release:publish -- <version>`: it finds
  the successful train for HEAD, creates the tag + draft at that commit, uploads
  the prebuilt assets, signs `stable.json` locally, publishes, and verifies.
  Nothing compiles on the publish path, so a release goes from merge to live in
  minutes. The offline `-full` installer is now opt-in (it was 17 of the Windows
  job's 25 minutes and is not advertised in `stable.json`), and tag pushes no
  longer trigger a build. A manual `workflow_dispatch` +
  `--from-release` remains the backfill/emergency path.
  docs updated: `docs/UPDATES.md`, `docs/CHANGELOG.md`.

- **chore(updates): publish v0.4.37 for Windows and macOS.** Signed manifest
  uploaded while the release was a draft, then published; it carries
  `builds.any` (`BlackEclipse-Build-0.4.37.zip`, 24,434,880 bytes, buildId
  `sheuAEsSKrPyYzEJvbM7i`) and installers for `win32-x64`
  (`BlackEclipse-Setup-0.4.37.exe`, 198,042,234 bytes) and `darwin-arm64`
  (`BlackEclipse-mac-arm64.dmg`, 114,389,807 bytes). The macOS job got a runner
  this time and both platforms passed the packaged-Python gate; the live check
  and the advertised download buttons were verified after publish.
  `release:publish` also reuses already-downloaded assets and reads
  `.next/BUILD_ID` from the archive, so a retry is seconds, not a re-download.
  docs updated: `docs/UPDATES.md`, `docs/install.md`,
  `docs/releases/v0.4.37.md`, `docs/CHANGELOG.md`.

- **fix(release): the packaged-Python gate resolves its app path before spawning.**
  `desktop-python-test.js --app dist/BlackEclipse/app` spawned the interpreter
  with `cwd` set to that same relative path, so the executable resolved to
  `dist/BlackEclipse/app/dist/...` and failed `ENOENT` — the v0.4.37 Windows job
  died at the new gate for this reason, not because the payload was broken.
  `APP` is now absolute, and a failed probe prints exit/signal/spawn error so a
  future failure names the cause instead of "no result". The gate now passes
  against the assembled payload (harness imports, 9 finance tools, 59-table
  seeded database). no doc change — release-gate correctness.

- **feat(release): one command publishes a release in the safe order.** New
  `scripts/release-publish.js` (`npm run release:publish -- <version>`) waits
  for the tag workflow's draft assets, downloads the exact attached files,
  signs `stable.json` locally for Windows and macOS (merging both into one
  manifest), uploads it while the release is a draft, warms the URL, publishes,
  and verifies `update.js --check` reports the version. The private key never
  leaves the machine, and the sign → upload → publish order is enforced by the
  tool instead of by memory. docs updated: `docs/UPDATES.md`, `docs/CHANGELOG.md`.

- **test(size): re-pin the `graph.py` ratchet to the measured tree.** The
  actionable-request routing and zero-tool refusal recovery added five lines to
  `python/harness/graph.py`; the pinned budget moves 3061 → 3066 so the size
  gate measures the released tree instead of failing on it. no doc change —
  budget re-pin only.

- **fix(updates): a published release surfaces in ~2 minutes, not ~15.** The
  verified-manifest cache in `src/lib/updates/core.ts` drops from 5 minutes to
  60 seconds, and `useUpdateStatus` rechecks every ~2 minutes while the window
  is visible instead of every 10, with ±20% jitter so a release does not wake
  every install at once; hidden windows skip the request and focus/online still
  revalidate immediately. Users now see the update banner and toast within a
  couple of minutes of `stable.json` being published, without more upstream
  traffic than four anonymous GETs per hour. docs updated: `docs/UPDATES.md`,
  `docs/releases/v0.4.37.md`, `docs/CHANGELOG.md`.

- **release: v0.4.37.** Version bumped in `package.json`, `package-lock.json`,
  `pyproject.toml` and `harness.__version__`; the `v0.4.37` tag drives
  `desktop-release.yml`. Ships the installable provider presets (London
  Strategic Edge OHLCV), the pixel-character bot creator, the packaged-Python
  and per-platform installer update gate, the removal of the browser-version
  download buttons, and the app-wide unslop pass. The signed manifest is
  uploaded while the release is a draft (order: sign → upload → publish), with
  `--merge-existing` when the macOS asset is present. docs updated:
  `docs/UPDATES.md` (release state), `docs/releases/v0.4.37.md`,
  `docs/CHANGELOG.md`.

- **docs(download): remove the misleading "Browser Version" buttons.** There is
  no browser build — the macOS button merely opened the GitHub Releases page —
  and the label led a Mac user (and the assistant helping them) to install the
  only `.dmg` there, the broken-Python v0.4.34 build. The README now shows
  **Download for Windows** and **Download for macOS** (Apple silicon, native
  desktop), drops the Linux button because no installer is published, and
  states the current macOS build's Python status. `site/index.html` uses the
  same wording, the two "browser version" SVG assets are deleted, and
  `docs/public-readme.md` records that no browser label/button may return.
  docs updated: `docs/public-readme.md`, `docs/CHANGELOG.md`.

- **fix(harness): a model can no longer dead-end an actionable request with "I
  can't".** A user on an OpenAI/ChatGPT (GPT-5) provider asked Eclipse for a
  backtest and for a "London Strategic Edge" API integration; both turns ended in
  a refusal. Root cause was system-level: the deterministic chat classifier read
  casual phrasing ("do a backtest", "backtest my strategy", "make changes in
  eclipse") as `not_code`, so the turn never received the quant/code surface, and
  `answer_guard.recovery_reason` deliberately ignored refusals with zero tool
  calls — exactly the shape a literal model produces. Fixes: `do`/`perform`/
  `produce`/`develop`/`assemble` are now directives, a leading quant verb is a
  `data_task`, and a change verb + Eclipse/codebase target is `code_change`
  (`code/request_intent.py`). New model-agnostic `capability_no_tool_call`
  recovery (`answer_guard.py` + `final_answer.py`) sends a zero-tool capability
  refusal back once with only bound routes (`tool_search` → `load_tool_schema` →
  `analysis_run` → `capability_request` → `capability_build` → `delegate` →
  `clarify`); advice refusals and source restrictions stay final, and a
  capability refusal after one exploratory tool now counts as a blocked route.
  The classifier and the guard contain no provider/model branch, refusals are
  matched through typographic-apostrophe normalisation, and a
  provider-parametrized test runs the same recovery on OpenAI, Anthropic,
  Google, DeepSeek, Groq, Ollama and a custom gateway.
  The Eclipse prompt says never decline before trying a bound tool. Tests:
  `python/tests/test_answer_guard.py`, `python/tests/test_code_request_intent.py`
  (+ the zero-tool capability graph integration). docs updated:
  `docs/harness/architecture.md`, `docs/harness/no-dead-ends.md`,
  `docs/harness/failure-recovery.md`.

- **feat(connectors): a reviewed provider preset can actually be installed and
  read as OHLCV — the London Strategic Edge `lse-data` draft is no longer a dead
  end.** The draft existed only on disk (`POST /api/data-sources` creates
  connectors, but nothing exposed the draft and re-creating it was refused), the
  registry was empty, and `capability_status("lse-data")` answered NOT_FOUND.
  The contract was re-derived from LSE's own repo (`docs/api.md` + README) and
  recorded in `src/lib/connectors/fixtures/lse-api-contract.json`: host
  `https://download.londonstrategicedge.com`, `GET /v3/preview` for JSON candle
  rows, key in `X-API-Key` (the earlier `Authorization: Bearer` guess was wrong),
  and `/v3/candles` is an export FILE alias, not a JSON route. New
  `presets.ts` (LSE limited to `OHLCV` + `CUSTOM_DATASET`), `install.ts`
  (re-running UPDATES, blank key keeps the stored one), `ohlcv.ts` (canonical
  `{timestamp,open,high,low,close,volume}`; refuses tick/quote payloads),
  routes `GET /api/data-sources/presets`, `POST /api/data-sources/install`,
  `GET /api/data-sources/candles`, and the onboarding card
  `data-source-presets.tsx` wired into the Data Sources panel. Connector error
  messages now scrub the resolved secret. `capability_status` resolves an
  adapter draft/installed plugin id and names the next step. Tests:
  `presets.test.ts`, `install.test.ts`, `ohlcv.test.ts`,
  `secrets-in-errors.test.ts`, `presets/route.test.ts`, live
  `lse.live.test.ts` (skipped without `LSE_API_KEY`) + python
  `test_capabilities_tools.py` and `test_lse_adapter_install.py`. The on-disk
  draft under
  `.black-eclipse/adapters/lse-data` was corrected to `X-API-Key` and the
  preview-only limits. docs updated: `docs/ARCHITECTURE.md`,
  `docs/NAVIGATION.md`.

## 2026-12-08

- **fix(release): a packaged Python without dependencies can no longer ship, and
  macOS is no longer offered an update it cannot install.** The published
  v0.4.34 `BlackEclipse-mac-arm64.dmg` contains
  `scripts/vendor/python/bin/python3` but its site-packages holds only pip, so a
  fresh macOS install opens, serves HTTP and then reports the agent runtime
  unavailable (the screenshot's `npm run setup:python` message). No release step
  verified the payload's interpreter. `desktop-package.js` now probes the
  vendored interpreter for fastapi/uvicorn/langgraph/providers and refuses to
  package on failure, uses the macOS/Linux `lib/python3.12/site-packages` path
  for junk pruning and packs (it was hardcoded to Windows' `Lib/site-packages`),
  and the release workflow runs `desktop-python-test.js` against the assembled
  payload. `setup-portable-python.js` forces `PIP_USER=0` and imports the stack
  before writing its `.ready` marker, so a cache-restored interpreter that pip
  silently installed past (the likely cause of the empty site-packages) fails
  provisioning instead of shipping. Separately, v0.4.35/v0.4.36 shipped no macOS asset and their manifest
  has only `installers["win32-x64"]`; the UI treated the presence of a Tauri
  shell as "can update in place", so a mac install retried forever and got
  "v0.4.36 has no signed darwin-arm64 installer". In-app updating now requires
  a signed installer for this platform (or a checkout); otherwise the panel
  shows the download link. `update-apply.js` can download and open a signed
  `.dmg`/`.deb` (macOS mounts it; nothing auto-replaces the app), and
  `update-sign.js --merge-existing` lets one manifest carry Windows and macOS
  installers instead of the second signature replacing the first. docs updated:
  `docs/UPDATES.md`, `docs/install.md`.
- **feat(bots): 30 reference suits.** `PIXEL_OUTFIT_LABELS` + `PIXEL_OUTFIT_PRESETS`
  now carry the sheet's 30 outfits: 10 silhouettes (suit, blazer, shirt+tie,
  vest+tie, vest, three-piece, tuxedo, double-breasted, cardigan, shirt+vest)
  with jacket/shirt/accent defaults and a fabric (solid, pinstripe, tweed,
  chevron) rendered through a clipped pattern layer. Picking a suit in the
  wizard applies its colours/pattern, then the colour rows can override them.
  Template outfit ids are remapped in `OUTFIT_INDEX_REMAP`. docs updated:
  `docs/bot-mode.md`.

- **feat(bots): 30 reference hairstyles.** `PIXEL_HAIR_LABELS` is Bald + the 30
  sheet styles (Short Crop … Eclipse Spikes); the renderer composes each from a
  crown shape, fringe, side-lock length and extras (bun, double buns, ponytail,
  twin tails, braid, dreads, curls, puff, waves, fade). Template indices are
  remapped in `HAIR_INDEX_REMAP` so saved bots keep their look. docs updated:
  `docs/bot-mode.md`.

- **feat(bots): portraits move to a 128×128 bust with 30 skin tones.** Replaced
  the 64×64 role-grid compiler in `pixel-avatar.tsx` with a 128 vector portrait:
  21px eyes at y58 with iris/pupil/two catch-lights, 1.6px derived outlines,
  three-tone skin/hair shading, jaw and neck shadows, blush, and suit variants
  (suit, shirt+tie, blazer, waistcoat, turtleneck, cardigan, quarter-zip, blouse)
  with lapels/pocket square. `PIXEL_SKIN_TONES` is now 30 tones (porcelain →
  onyx). Same `PixelSpec`, so saved bots keep working. docs updated:
  `docs/bot-mode.md`.

- **feat(bots): pixel portraits moved to a 64×64 bust crop.** The head is now
  32×36 (was 22×32) with 10px eyes, a 4px iris and a lid shadow, brows at y19–20,
  nose y31–33 and mouth y35–36; shoulders start at y48. Hair rebuilt as a crown
  + tapered curtains with an inner shadow, a crown shine and a rounded bun;
  feminine brows are a single thin arc, and blush/cheek light/under-jaw shadow
  give the face volume. Verified on a contact sheet at 128/48/24 before building.
  docs updated: `docs/bot-mode.md`.

- **fix(bots): portraits are pixels again, with a face/hair redesign.** Reverted
  the vector renderer; `pixel-avatar.tsx` is the 64×64 grid compiler again. The
  face is 1px narrower per side (22px head) with a real jaw taper, cheek contour,
  forehead/cheek light and feminine blush; the mouth has visible ink. Hair gained
  a rounded crown, an inset shadow, a crown highlight and wider tapered curtains;
  eyes got a lid shadow, a 4px iris and an outer-corner lash instead of an
  inward wing. docs updated: `docs/bot-mode.md`.

- **feat(bots): bot portraits are vector illustrations, not pixel grids.**
  `pixel-avatar.tsx` now draws a 128×128 vector portrait from the same `PixelSpec`
  (face, hair, eyes, brows, nose, mouth, facial hair, outfits + clipped fabric
  patterns, glasses, headsets, chest details, jewellery, age, presentation,
  build). Smooth hair with rim/highlight, almond eyes with iris, pupil and two
  catch-lights, and shaded suits replace the 64×64 role grids; the live
  blink/talk/mood animations keep targeting the same groups. Pixel grids remain
  as the model's determinism-test surface. docs updated: `docs/bot-mode.md`.

- **fix(bots): portrait art pass — one head, real eyes, no floating hair.** The
  hair cap no longer stops above the hairline (it drew as a hat with a skin gap);
  it is one dome whose last row is the hairline, with tapered side curtains and
  rounded tips. Eyes were rebuilt as a 9px lash + sclera + 3px iris with pupil
  and catch-light, using a dedicated near-white instead of the shirt colour, and
  brows are 1-2px arcs above the lash. Mouths are one line plus one lower-lip
  row rather than a three-row block. docs updated: `docs/bot-mode.md`.

- **feat(bots): character roster gets women, teens and readable feminine cues.**
  Age gains a third tier (Adult / Young adult / Teen) and the 31 presets are
  ordered women → men → young women → young men → teen girls → teen boys
  (18 feminine) without visible group tags. Feminine presets now get thinner brows, longer outer
  lashes, a lip tint mixed from the skin tone, and wider bob/long/ponytail hair
  silhouettes; teens get a rounder jaw, narrower shoulders and larger eyes.
  Feminine eye shapes are no longer rotated onto the "tired"/bead styles, the
  "black" hair swatch is lifted off pure black so dark hair keeps a visible
  silhouette, and six teen presets were added. docs updated: `docs/bot-mode.md`.

- **fix(bots): New bot dialog scrolls its body, not the whole card.** The dialog
  is now a fixed header + scrollable body + pinned footer, so the scrollbar can no
  longer paint over the rounded top/bottom corners; the new
  `.bots-dialog-scroll` class gives it an inset neutral thumb, a stable gutter,
  contained overscroll and no native arrow buttons (Chromium switches to the OS
  scrollbar when `scrollbar-width` is set, so the class opts back into the
  `::-webkit-scrollbar` treatment). no doc change — visual/scroll behaviour only.

- **fix(bots): remove the “Start from a template” block from the New bot dialog.**
  The finance pack / EUR-USD / institution / desk shortcut buttons are gone, so
  the Character wizard is the single creation surface. Removed the now-unused
  template-seeding wiring from `bots-screen.tsx` and the nine dead
  `bots.templates.*` strings. docs updated: `docs/bot-mode.md` (starter/dialog
  entry points are now library-only; desk builder entry corrected).

- **style(ui): fix pass on the audit findings + one button system.** Every
  button now shares the same radius (`rounded-lg`) across all sizes in
  `ui/button.tsx`, and the duplicated accent CTA copy-pasted through 13 Journal
  files lost its `font-bold`/`text-xl` variants. Fixes from the audit: Artifacts
  caps its tag cloud at 18 chips with "More (N)" and drops the pill shape;
  Skills collapses the repeated registry warnings into one summary line with a
  `<details>` list; Journal's Calendar no longer shows two "Net P&L" cards (the
  R-less month shows "Best trade" instead); pagination prints "Showing 0 of N"
  and hides the pager when a page is empty; the Portfolio performance legend
  dedupes funds that share a name; Strategy Studio's header keeps a readable
  width when a strategy is bound; Settings no longer paints the active market row
  or the selected persona with accent tint + border + dot + icon; AI/LLM drops
  the coloured state pill for a dot + text; the violet pagination glow and both
  blurred colour blobs are gone; and the floating chat dock narrows to 480px and
  auto-collapses to its pill on scroll so it stops covering primary actions.
  docs updated: `docs/reviews/2026-12-08-ui-slop-audit.md` (G21 now marks the
  fixed items).

- **docs(charts): reference teardown of OpenMarket "Titan Charts" + Eclipse-native
  copy plan.** Recorded the observed layout (44/53/36/30 px chrome, 12-canvas
  stack + WebGL2 surface, independent price/time axes), the bar-span viewport
  maths (right-anchored wheel zoom, 2..10 000 bar clamp, direct-to-eased
  demotion, fling pan), and the orderflow contract (six-number buckets, seven
  footprint display modes, 15px legibility gate, shading/imbalance/profile
  rules) with the client-derived data endpoints. Adds a P0-P6 Eclipse plan on
  the existing canvas/orderflow primitives and marks the WebSocket frame schema
  as unknown. docs updated: `docs/charting-and-orderflow.md` (section 9).

- **feat(bots): replace ghost faces with a 64×64 professional pixel portrait
  creator.** Bot mode now uses a transparent, layered corporate portrait with a
  step-by-step Character wizard (Base, Skin, Face, Hair, Outfit, Accessories):
  presentation/build/face shape, porcelain-to-ebony skin tones, separate
  eyes/brows/nose/mouth/facial hair, natural hair colours, professional
  suits/blazers/shirts/blouses/waistcoats/cardigans, fabric patterns, glasses,
  headsets, lanyards and badges. Twenty-five professional role templates include
  fifteen female roles and six young-professional roles; each role gets a
  distinct face/eye/brow combination and iris colour. The default eyes are
  larger anime-style eyes with a separate eye-colour picker, six face shapes,
  a subtler hairline, stronger feminine jaw/cheek/lash styling, jewellery
  (studs/hoops/necklace) and a rich-brown skin palette that no longer crushes
  deep tones to black. The old ghost model is migrated into the pixel
  model on first hydrate; playful star eyes/neon hair/hoodies/background plates
  are removed from this creator. Files: `src/lib/bots/pixel.ts`,
  `src/components/bots/pixel-avatar.tsx`, `live-pixel-avatar.tsx`,
  `pixel-customizer.tsx`, `bot-avatar.tsx`, `avatar-store.ts`,
  `create-bot-dialog.tsx`, `bot-detail.tsx`, bot/group/chat avatar call sites,
  `docs/bot-mode.md`, `docs/NAVIGATION.md`, mobile architecture/reuse docs.
  docs updated: `docs/bot-mode.md`, `docs/NAVIGATION.md`,
  `docs/mobile/architecture.md`, `docs/mobile/repository-reuse-audit.md`,
  `docs/mobile/implementation-roadmap.md`.

- **style(ui): unslop pass across the interface — type floor, no all-caps labels,
  quiet chrome.** Mechanical sweep over `src/` (323 files): no whole-pixel
  interface text below 10px (1,326 `text-[7-9px]` plus 190 fractional
  7.5/8.5/9.5px holdouts raised), `uppercase` + wide tracking removed from every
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

- **docs(ui): full slop audit of every user-facing surface.** `docs/reviews/2026-12-08-ui-slop-audit.md`
  inventories all 10 routes, 18 primary tabs, 264 screen modules, 23 settings
  sections, the Skills/Memory tabs and the standalone consoles, with a verdict
  and `file:line` evidence per surface, plus a per-page appendix: each of the 23
  settings sections, the Journal views, the 10 visible Skills tabs, the 7 Memory
  tabs and their sub-views, the Strategy Studio and Graph Studio panels, the five
  standalone consoles, and Pages/Tasks/Jobs, each with its own verdict and at
  least one citation; Appendix D adds a per-module row for the remaining
  workspaces (Portfolio, Charts, Backtest, ML Lab, Canvas, Code, Model Runtime,
  MCP, Capability Studio, Artifacts, Fundamentals/Company, Factors, Plugins, UI
  Builder) and Appendix E splits the Dashboard (10), Economics (6), Market News
  sub-panels (6) and Market Discover sub-components (10), and Appendix F the
  transcript stack (stock detail 3, chat 16, response blocks 22, bots 20, agent
  workspace 10, pickers/palette 7) — 314 page rows in total. Appendix G is the
  visual pass on the pinned build: Dashboard, Charts, Portfolio, Journal, Strategy
  Studio, Skills, Eclipse Memory, Backtest and the Settings body rendered and
  reviewed from pixels (greeting headline, duplicated chart legend, clipped fund
  tabs, repeated registry warnings, equal-weight metric grids), and the chat dock
  is confirmed as a blocking defect — it covers "Run backtest", the tenth Journal
  card and "Memory by type". Also records the release defect where Market Discover
  crashes on a missing lazy chunk. The sub-tab walk now covers all six Journal
  views, all five Skills groups, all seven Memory tabs, Strategy stage 2, the
  Command Center body and Artifacts: pills scale into walls (90 tag chips, 14
  filter chips, six buttons per session row), Journal duplicates a Net P&L card,
  Analytics is the only blue chart, and Memory prints "Showing 0.0 of 108".
  The final sweep captures all 23 Settings sections and six General sub-tabs, all
  four remaining Command Center layouts (identical toolbars, symbol-only changes)
  and the Price Alerts body after an 85s warm-up; only Strategy stages 3-5 (needs a
  saved spec that writes to user data) and the Investor Eye map body (never paints
  in the web view) remain code-only.
  Headline: the coarse tells are gone, but
  three patterns remain — tinted `rounded-full` status pills (707 uses, one hue
  per chip), accent tint on every active surface (385 `bg-primary/10|15`, so the
  accent leads nowhere), and weight inflation on 10px labels (948 bold/extrabold).
  Also fixes the last sub-10px text (190 fractional 7.5/8.5/9.5px → 10px, 50 files).
  docs updated: `docs/reviews/2026-12-08-ui-slop-audit.md`.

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

