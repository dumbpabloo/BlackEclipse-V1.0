---
title: Retiring Next.js and the Node runtime — detailed migration plan
status: Current
last-verified: 2026-12-21
---

# Retiring Next.js and the Node runtime

The shipped desktop app still runs **Node.js + Next.js** as its front door
(`scripts/desktop-server.js` → `next start` / standalone `server.js`), with
Python as the agent/domain sidecar and Rust as an opt-in backend
(`BE_USE_RUST_SERVER=1` → `be-server`).

The goal is **no Node.js runtime and no Next.js process in the shipped app**:
the Tauri shell owns a native Rust `be-server`, which serves the Vite React SPA
and the API, supervises Python, and owns `jdds.db` + OS secrets.

This is the execution plan. Each phase is independently shippable and ends with
a concrete gate; the hard product gate is **zero `fallback_hits`** and **no
Node.js process in the shipped app**.

## 0. Current baseline (measured 2026-12-21)

| Piece | State |
| --- | --- |
| Next.js API routes | **0** remaining `route.ts` files (`534 / 534` retired from the baseline; the transitional compatibility catch-all is deleted) |
| Next.js pages | **10** `page.tsx` files (root + 9 standalone routes) |
| Rust-native parity | **0 / 0 (100% coverage of remaining files; all routes retired)** (`npm run rust:parity`) - 234 native patterns, 85 Python proxy rules |
| Rust native API patterns | 98 route patterns in `be-db` / `be-secrets` / `be-server` (incl. thesis ledger, Bots state/messages/rooms, workflows, orderflow studies, user data tables, chart layout/templates, journal CRUD/export, agent status/activity, chat workspace, alerts, news, notifications, connector presets, voice config, legal risk-ack, graph-run credentials, directory, model-settings) |
| Python proxy rules | 84 rewrite/exclusion rules in `rust/route-parity.json` (SSOT consumed by `be-proxy` and the transitional Next catch-all) |
| Python runtime | 92 router modules in `python/harness/routers/`, ~1,412 handlers |
| `next/*` imports in `src/` | 251 `next/server`, **0** `next/dynamic` (18 replaced with local compat shim), 1 `next/headers` |
| Desktop default boot | **Rust front door by default now:** `desktop-server.js` launches `be-server` on the public channel port (serving Vite `dist-spa/` + native/Python routes) and runs Next on an internal free loopback port only as fallback for unported API routes; old Next-only path is retained when `be-server`/`dist-spa` are absent. Tauri shell still spawns `desktop-server.js` as the bootstrap and packaging still carries Next/Node. |
| Rust crates | `be-core`, `be-db`, `be-secrets`, `be-supervisor`, `be-proxy`, `be-server`, `be-cli` |
| Vite SPA | `src/spa/{main,app}.tsx` + `vite.config.ts`; `npm run vite:build` succeeds (5,876 modules) |
| Desktop default boot | `desktop/src-tauri/src/main.rs` → `find_node()` → `scripts/desktop-server.js` |
| Desktop Rust boot | opt-in only: `BE_USE_RUST_SERVER=1` launches `be-server` and `@@BE:READY@@` |
| Packaging | `scripts/desktop-payload.js` builds Next standalone `.next-desktop` with bundled Node |

### What is already done

- `rust/route-parity.json` replaces the old hardcoded proxy prefix list and
  records **verified** Next → Python passthroughs (conversations, tasks, events,
  eclipse-memory, memory-providers, artifacts, chart-tools, delegations,
  channels, automations, agent-presets, canvas, UI minus `/api/ui/stream`,
  harness plugins/notebook/projects/gallery, etc.).
- `be-server` is a loopback Axum server that serves `dist-spa/`, proxies `/api/*`
  to Python, and has native SQLite/secrets routes for `/api/db/*` and top-level
  aliases, `/api/provider-keys`, `/api/auth/me`, `/api/setup`, `/api/settings`,
  `/api/llm/active`, `/api/settings/privacy`, `/api/workspace/*`,
  `/api/git/status`, `/api/updates`, `/api/health`.
- `be-supervisor` can discover and spawn the Python sidecar with Windows Job
  Object cleanup; `be-proxy` tracks `fallback_hits` on `/health` so cutover can
  prove zero fallback.
- Vite SPA scaffold and `/api` dev proxy exist; all 18 `next/dynamic` imports
  now use the local `src/lib/compat/next-dynamic.tsx` shim (typed from each
  module's default export).

### Progress log (2026-12-21 implementation pass)

- **Rust front-door guard** (`be-proxy`): ported the Next middleware/mutation
  policy — `Sec-Fetch-Site: cross-site` refusal, same-origin/loopback
  `Origin`/`Host` check, `CRON_SECRET` bearer/`x-api-key`, 40 MB body limit,
  baseline security headers (nosniff, frame, referrer, permissions, HSTS),
  stripping caller-supplied `X-Harness-Operator`/`X-Harness-Identity`, and
  injecting `operator: true` on authorized JSON mutations so direct Python
  calls match the wrapper contracts. `route-parity.json` exclusions now support
  single-segment wildcards (`/api/skills/*/execute`).
- **Retired Next route files** (`227` deleted; every remaining API call reaches
  Rust/Python directly via `be-proxy` or via the transitional Next catch-all):
  - `evolution` (51), `automations` (4), `channels` (2), `learning-review` (4),
    `sessions` (5), `session-search` (4), `profiles` (2), `jobs` (9),
    `skill-bundles` (5)
  - `learning` (8), `skills` except `execute`/`evaluate` (29), `code` except
    `code/tasks` (30), `workspace` (13), `goals`/`loops` subroutes (3)
  - `harness` sub-surfaces: grants, shares, usage, agents, provenance,
    annotations, search, workflows, model-runtime, MCP (except secrets,
    diagnostics, meta moved to Python), projects/notebook/plugins/gallery,
    financial providers, market proxy, runs subroutes except root/receipt (43)
  - `fabric`, `runtime`, `terminal`, `video` catch-alls (4), `graph-runs`
    except `credentials` (6)
- **Python compatibility endpoints** added: prompt-lab stored-model resolution,
  skill-bundle unlock DELETE alias, code intel/preview/approval/plan aliases,
  graph-run alias paths, `/mcp/meta`.
- **Rust workspace routes**: native folder browse, browse/mkdir, and Windows
  native folder picker in `be-server/src/workspace.rs`; remaining workspace
  file/root routes proxy to the Python workspace service via `/api/workspace`.
- **Transitional Next catch-all** `src/app/api/[...path]/route.ts` replays
  `rust/route-parity.json` against Python so deleted route files still work
  while the Next server serves unported routes; delete it at final cutover.
- **Hundred-and-thirty-second pass - Fix intermittent offline screen / app stopping while working:** Found the WebView offline guard was treating the cancelled initial `about:blank` navigation as a local server failure and replacing the just-navigated app with the branded offline/splash screen on every launch (logs showed `navigation failed (local): about:blank -> branded offline screen` right after READY, requiring Retry). `recover_from_navigation` now ignores empty/`about:blank` sources. Rebuilt the Tauri release shell, copied it into the installed app, relaunched Stable: no `navigation failed` log, `/health` reports `rust:ok`, `python.state:healthy`, `fallback_hits:0`; `/` 200 SPA root; `Black Eclipse.exe` + `be-server.exe` + vendored Python uvicorn only. `cargo test` 285 passed; `npx tsc --noEmit` clean.

- **Hundred-and-thirty-first pass - Repair packaged server + Python sidecar discovery:** Fixed two causes of the Stable app showing a stopped/unavailable server after the Node removal: (1) `be-supervisor` Python discovery now checks the shipped `scripts/vendor/python` locations (`python.exe`, `bin/python3`, `bin/python`) before venv/PATH fallbacks so the packaged harness can actually spawn; (2) Tauri packaged launches now pass the installed data dir (`%LOCALAPPDATA%\BlackEclipse\data`), seed a missing `jdds.db` from bundled `seed/jdds.db`, and set single-user `HARNESS_AUTH=off` + a persisted operator secret (`operator-secret`) for `CRON_SECRET`/`HARNESS_RUNTIME_OPERATOR_TOKEN`. Also fixed `bin/black.js` stale references to deleted `desktop-dev.js`/host scripts and its Next build/doctor checks (now native `be-server` + `dist-spa`). Repaired the local installed app payload with the native build; launched via `black app` and verified `/health` -> `rust:ok`, `python.state:healthy`, `fallback_hits:0`, and `/` 200 SPA root. `cargo test` 285 passed; `npx tsc --noEmit` clean.

- **Hundred-and-thirtieth pass - Removed remaining Next imports from live source modules:** Deleted dead Next-server helpers (`src/lib/auth/handlers.ts`, `src/lib/harness/python-proxy.ts`, `src/lib/sdk/{app-server,dashboard-server,locks-server,theme-server,audit-server,theme-presets}.ts` + their tests) and stripped the `next/headers` cookie lookup from `src/lib/journal/owner.ts` (guest-only TS journal helpers; native Rust owns journal auth). **`src/` now has zero `next/*` imports.** Remaining Next mentions are historical docs/changelogs, build/release caches, and developer-only legacy scripts (`scripts/lib/server.js`, old smoke/update tooling) that are not in the desktop runtime or packaged payload. `npx tsc --noEmit` clean.

- **Hundred-and-twenty-ninth pass - Tauri/updater Node decoupling + legacy Next dev/host scripts removed + packaged zero-Node re-verified:** Removed Node update-script invocation from the Tauri `be-update` listener (it now logs/emits an honest `be-update-status` “in-app updates unavailable in this Node-free build” message instead of spawning `update-apply.js`/`desktop-promote.js`) and from `be-server` `updates.rs` (`spawn_updater` returns unavailable instead of calling `node`); packaged apps no longer copy `update-apply.js`/`update.js` into `app/scripts`. Deleted legacy Next-era dev/host scripts: `desktop-server.js`, `desktop-dev.js`, `desktop-dev-bridge.js`, `desktop-live.js`, `host-service.js`, `host-smoke.js`, `host-front-door-smoke.js`, `host-backup.js`; removed their package scripts. Rebuilt the debug `be-server`, repackaged end-to-end into `%TEMP%\be-pkg\BlackEclipse`, and re-verified the packaged zero-Node boot on port 3195: `/health` -> `rust:ok`, `fallback_configured:false`, **`fallback_hits:0`**; `/` -> 200 SPA root; only `conhost.exe` child. Verified `cargo test` 285 passed, Tauri `cargo check` clean, `npx tsc --noEmit` clean. Remaining source-checkout CLI update scripts (`update.js`/`update-apply.js`/`desktop-promote.js`) stay as non-shipped tooling; the desktop shell and packaged app no longer invoke Node for updates.

- **Hundred-and-twenty-eighth pass - Build/dev/update scripts off Next + payload/package end-to-end + packaged zero-Node boot:** Updated `package.json` `build`, `desktop:dev`, `desktop:live`, `desktop:build:dev`, `desktop:refresh` to the native `desktop-payload.js` flow and `desktop:server` to `cargo run ... be-server`; removed `postbuild`; replaced `build-prod.js`/`desktop-build.js`/`desktop-refresh.js` with native wrappers; refreshed `package-lock.json` (no `next`). Fixed desktop packaging for long vendored-Python paths (Windows `MAX_PATH`) and added a `BE_SERVER_BIN` override for local smoke builds; ran `desktop-payload.js` end-to-end (`dist-spa` + `be-server` -> `.desktop-payload`, 66 MB) and `desktop-package.js` end-to-end into `%TEMP%\be-pkg\BlackEclipse` (1.58 GB, contains `app/be-server.exe` + `app/dist-spa`, no Node runtime, vendored Python probe passed, seed DB + 3 optional packs built). Disabled duplicate legacy `/api/db` alias routes in `build_app` (they overlapped native routers and panicked with a real DB: `/api/alerts/{id}` etc.) and excluded `dist`/`dist-spa`/`.desktop-payload` from `tsconfig`. **Packaged zero-Node boot verified** from `%TEMP%\be-pkg\BlackEclipse\app` with the packaged `be-server.exe`, seed JDdS copy, `BE_SPA_DIR=dist-spa` on port 3196: `/health` -> `rust:ok`, `fallback_configured:false`, **`fallback_hits:0`**; `/` -> 200 SPA root; child processes only `conhost.exe`. `cargo test` 285 passed; `npx tsc --noEmit` clean. Remaining optional cleanup: Tauri updater still invokes Node update scripts (`update-apply.js`/`desktop-promote.js`), and legacy `desktop-server.js`/host scripts remain in the repo for older installs/dev.

- **Hundred-and-twenty-seventh pass - Desktop packaging off Next/Node + Next files/deps removed + live zero-Node boot verified:** Rewrote `scripts/desktop-payload.js` to build the Vite SPA (`dist-spa/`) and release `be-server`, assembling `.desktop-payload/` (`be-server(.exe)` + `dist-spa/`) instead of Next standalone. Migrated `scripts/desktop-package.js` to copy that native payload into `app/` (no bundled Node runtime, no Next standalone/Prisma/better-sqlite3/TypeScript Node modules); removed the Node bootstrap script from the shipped scripts. Deleted `next.config.ts`, `src/middleware.ts`, `next-env.d.ts`, `src/middleware.test.ts`, removed the `next` and `eslint-config-next` dependencies from `package.json`, cleaned `tsconfig.json` (no Next plugin/build includes), and replaced the Next-based ESLint config with a minimal flat ignore config. Fixed a real boot blocker: duplicate `GET /api/updates` (workspace + updates routers) panicked `be-server` on full app assembly; removed the workspace duplicate and its stale test. `scripts/rust-migration-status.js` now tolerates a missing `src/app/api`. **Live zero-Node boot verified** with `BE_SPA_DIR=dist-spa`, isolated `BE_DATA_DIR`/`BE_DB_PATH`, `BE_AUTO_SPAWN_PYTHON=0`, port 3198: `GET /health` returned `status:ok`, `rust:ok`, `fallback_configured:false`, **`fallback_hits:0`**, and `GET /` returned 200 with the SPA root; child processes contained only `conhost.exe` (no Node/net). `npx vite build` passed; `cargo test` 285 passed; `npx tsc --noEmit` clean. Remaining follow-ups: refresh `package-lock.json` for removed deps, retire remaining Next-era dev/update scripts (`desktop-build.js`, `desktop-refresh.js`, `build-prod.js`, legacy `desktop-server.js`) and verify a packaged install (release `desktop:payload` blocked in this session by an already-running release `be-server.exe` holding the binary).

- **Hundred-and-twenty-sixth pass - Harness command route, catch-all deletion, and Tauri Rust bootstrap cutover:** Added `harness_command.rs` porting `POST /api/harness/command` (tokenizer + registry arg/flag binding/validation, native handlers for help/status/skills/client modes, honest unavailable for unported handlers, agent-turn `/skill` + generic agent commands via Python `/runs`, result/audit envelopes; guard + validation) with tokenizer/binder/route tests; deleted the Next route. Deleted the final transitional `src/app/api/[...path]/route.ts` catch-all: **0 Next API route files remain**. Cut over `desktop/src-tauri/src/main.rs` so the shell always spawns `be-server` directly with `BE_DESKTOP_SHELL=1`, `BE_AUTO_SPAWN_PYTHON=1`, `BE_SPA_DIR=<root>/dist-spa` (with `BE_SERVER_BIN` override + repo/packaged binary discovery) instead of Node/`scripts/desktop-server.js`; root discovery now recognizes `dist-spa`/`be-server`/repo roots while keeping the legacy script marker only for upgrade detection. Verified Tauri `cargo check`. Remaining: migrate `scripts/desktop-payload.js` / `desktop-package.js` off Next standalone/Node runtime bundling, remove `next.config.ts`, `src/middleware.ts`, the `next` dependency, and verify a live zero-Node boot with `/health` `fallback_hits == 0`.

- **Hundred-and-twenty-fifth pass - Harness chat + streaming chat routes natively in Rust:** Added `harness_chat.rs` porting `POST /api/harness/chat` and `POST /api/harness/chat/stream`: mutation guard + 60-per-5-minute rate limits, query validation (required, max 100k), history sanitization, mode/reasoning context flags, model-settings resolution from the vault with honest 503 `PROVIDER_NOT_CONFIGURED` before any runtime call, run-id validation/minting, callback base URL + operator token in the Python `/runs` payload, synchronous answer extraction (`completed` -> content; `failed` -> 502; timeout -> 202 running handle), and streaming mode via background `/runs?background=true` + Python `/runs/{id}/stream` SSE relay. Added validation, history/mode, and mock-runtime proxy tests; deleted both Next routes. **1 route file remains** (harness/command, plus the transitional catch-all). Note: slash-command dispatch and session-document extraction/compaction persistence are not yet wired into the native chat front door; ordinary chat turns go straight to the runtime.

- **Hundred-and-twenty-fourth pass - Eclipse SDK catch-all route natively in Rust:** Added `sdk_api.rs` + generated `sdk_catalog.json` porting `/api/sdk/*`: design read/apply/reset with lock assertions + audit, theme CRUD + ThemeSpec validation/build (brand color mixing, presets, scheme), shipped + saved theme presets (`eclipse_theme_presets` in SystemConfig), app-shell nav state (`eclipse_app_shell_nav`) with normalize/patch/reset/navigate validation, dashboard persona template list + layout template/reset writes through the Python revision-guarded layout API (conflict re-read/retry), capabilities merge with Python `/sdk/capabilities` or honest unavailable manifest, and guarded proxy for all other `/sdk/*` paths. Added theme/design/presets, app-shell/nav, and dashboard-template route tests; deleted the Next catch-all route. **3 route files remain** (harness chat, chat/stream, command, plus the transitional catch-all). Note: app-shell `/stream` currently emits the initial nav SSE frame; live multi-tab navigate broadcast/SSE push is a follow-up.

- **Hundred-and-twenty-third pass - Harness data bridge route natively in Rust (core capabilities):** Added `harness_data.rs` + generated `response_contract_catalog.json` porting `POST /api/harness/data`: mutation/CSRF guard, exact capability allowlist with 400 error listing capabilities, params object handling, and dispatcher. Migrated capabilities: `response_contract` schema (generated live from TS response contract; validate/finalize return honest unavailable), `world_events` (id lookup + window/type/severity/ISO2/text filters on stored GeopoliticalEvent rows with exact bridge shape), `news` (JDDS NewsItem vault + web-search fallback), `source_health` (JDDS SourceHealth aggregate), `fundamentals` (JDDS Asset/Market/Price + cached snapshot merge), `financial_statements` (cached snapshot periods), `live_quote` (JDDS quote then Yahoo bridge), `market_snapshot` (JDDS profile/price), and `price_history` (Yahoo chart candidates). Every other allowlisted capability returns an explicit `status:"UNAVAILABLE"` envelope instead of fabricating data. Added allowlist/guard/schema/world-events/news/fundamentals/live-quote/source-health route tests; deleted the Next route. **4 route files remain** (3 harness routes + sdk catch-all, plus the transitional catch-all).

- **Hundred-and-twenty-second pass - Agent research orchestrator route natively in Rust:** Added `agent_research.rs` porting `POST /api/agent/research`: mutation guard + 6-per-5-minute rate limit, query validation (required, max 500), ticker/market query parsing (market hints + uppercase ticker tokens with stop words), `ResearchReport` creation, five parallel specialized agents (news, fundamentals, technical, risk, world) with persisted `AgentRun` rows and per-tool-call `ResearchFinding` rows, read-only tool loop (get_price DB/Yahoo bridge, get_news JDDS, get_fundamentals JDDS, get_source_health JDDS, search_web via native provider stack), orchestrator synthesis, verdict/confidence extraction, and report completion persistence. Added parse/verdict/route-validation tests; deleted the Next route. **5 route files remain** (4 harness routes + sdk catch-all, plus the transitional catch-all). Note: the research tool surface focuses on price/news/fundamentals/source-health/web-search; dataset + Investor Eye tool schemas can be layered onto the same loop.

- **Hundred-and-twenty-first pass - Investor Eye AI ask + explain routes natively in Rust:** Added `investor_ai.rs` porting `POST /api/investor-eye/explain` and `POST /api/investor-eye/ask`: auth/mutation guard + 12-per-5-minute rate limits, saved model-settings resolution with honest 503 when no LLM is configured, stored event lookup by id/dedupKey (404 when missing), factual event-record formatting (omitting absent fields, stating location precision/derived channels), grounded ask context selection (window/ISO2 scope, severity/source-count/recency ordering, [E#] context records), prompt builders, bracketed [E#] citation extraction resolved only to real context events, and an OpenAI-compatible tool loop with read-only `get_world_events` and `get_world_markets` tools plus normalized tool-call/tool-error counts. Extended `agent_api.rs` with shared config resolution and tool-calling completion helpers. Added event-record, context/citation and prompt tests; deleted both Next routes. **6 route files remain** (5 real + sdk catch-all, plus the transitional catch-all). Note: the AI tool surface currently covers world events + markets (the remaining Investor Eye tool set can be layered onto the same loop).

- **Hundred-and-twentieth pass - Investor Eye state + layers routes natively in Rust:** Added `investor_state.rs` porting `GET /api/investor-eye/state` and `GET|POST /api/investor-eye/layers/{layer}`. State assembly reads stored `GeopoliticalEvent` rows for the requested window, builds country summaries from the generated gazetteer (event counts, last event, joined markets), reuses native market observations (`investor_markets::build_market_observations`), joins latest `SourceRun` rows into source status, and emits honest provenance/labels (`eventsUnavailable` when nothing is available). Layers implement conflict (type or defense/energy channel), shipping, energy, commodities, weather (excludes fires), fires (category fire), trade co-mention lines (observed country pairs), and risk event-density country fills; unknown layer ids return 404 and `events/markets/economy/companies/portfolio` return the documented unavailable wrapper. POST rebuild is mutation-guarded, rate-limited (6/min) and returns generatedAt/provenance. Added country-summary, domain-layer filtering, honest-empty-state and unknown-layer route tests; deleted both Next routes. **8 route files remain** (7 real + sdk catch-all, plus the transitional catch-all). Note: live source ingestion (GDELT/USGS/EONET/FIRMS/RSS adapters) is still a follow-up; this pass serves the persisted event store.

- **Hundred-and-nineteenth pass - Fundamentals route natively in Rust:** Added `fundamentals.rs` porting `GET /api/fundamentals`: symbol/market normalization, 400 validation before the 40/min client rate limit, JDDS `FundamentalsCache` snapshot read/upsert, `refresh=1` cache bypass with cached fallback when providers fail, Yahoo yfinance bridge normalization (periods, derived per-period margins/returns/liquidity, company profile/officers, quote, valuation inputs, ownership, earnings history, fiscal timeline), growth series, the full metric list (profitability, cash flow, margins, returns, balance sheet, growth/CAGR, valuation, dividends), data-driven insights, and honest `available:false` reasons. Added CAGR/ratio tests, bridge snapshot + insight tests, and a DB-backed cached route test; deleted the Next route. Provider coverage in this pass is the JDDS cache + Yahoo bridge; SEC/FMP/Eclipse-filings merging remains a follow-up. **10 route files remain** (9 real + sdk catch-all, plus the transitional catch-all).

- **Hundred-and-eighteenth pass - Stock intelligence route natively in Rust:** Added `stock_intelligence.rs` porting `GET /api/stocks/{symbol}/intelligence`: JDDS listing-market resolution, home-market benchmark lookup from the index registry (`CRYPTO -> BTC-USD`, `GLOBAL -> ^GSPC`, first Yahoo index per market), daily closes via Yahoo chart candidates then keyless Stooq CSV fallback, fundamentals read from the JDDS `FundamentalsCache` snapshot with direct `scripts/yfinance_fundamentals.py` bridge fallback, all five chart builders (price trend, drawdown, relative performance on overlapping dates, historical P/E at fiscal-year-end closes excluding loss years, earnings surprise) with source/provenance refs and explicit `UNAVAILABLE` reasons, warnings for missing fundamentals/history/benchmark/market remap, 5-minute response cache with per-key request coalescing, 30/min client rate limit, and blank-symbol 400 validation. Added mapped pure chart tests from `charts.test.ts`, Stooq CSV/parse tests, assembly warning tests, and a route validation test; deleted the Next route. **11 route files remain** (10 real + sdk catch-all, plus the transitional catch-all).

- **Hundred-and-seventeenth pass - Stocks screener route natively in Rust:** Added `stocks.rs` + generated `stocks_catalog.json` porting `GET /api/stocks`: JDDS `Asset`/`Price`/`Market` join with dynamic SQL filters (market scope, active, type metadata predicate with multi-type LIKE, canonical sector/industry taxonomy variants + `Unclassified`, country alias variants, symbol/name search, market cap/PE/price/change/volume/dividend numeric ranges, nullable price existence), server-side sorting (nullable price fields nulls-last, asset columns, CRYPTO rank default), pagination, `StockItem` formatting/normalization, dynamic filter options scoped by active type with dedupe/sort, zero-price honest `priceMissing`, seed-universe fallback for empty markets with `simulated: true`/`source: "seed"`, and placeholder dashboard payloads matching `getSimulatedDashboard`. Added taxonomy/format unit tests plus DB-backed HTTP route tests covering filters, sorting, pagination, options, unclassified rows, seed fallback and error shape. Deleted the Next route. **12 route files remain** (11 real + sdk catch-all, plus the transitional catch-all).

- **Hundred-and-sixteenth pass - Journal broker sync route natively in Rust:** Added `journal_broker_sync.rs` implementing `POST /api/journal/broker/sync`: per-link lock, enabled/link/backfill-window resolution, Python harness mirror refresh (`/trading/connections/{id}/sync`) plus read, shared projection/sanitization from `journal_broker_preview.rs`, derived metrics (P&L, pnlPct, commission/fee, R multiple, risk/reward amounts, actual RR, duration), idempotent trade upsert keyed by `(profileId, externalId)`, day upsert, fill sync, tag attribution, `TradeExecution` audit rows for created/broker_reconciled, preservation of user-owned fields (notes, strategy/setup attribution, stop/take-profit overrides) and `ignoredAt` tombstones, link status/lastDealAt/lastSyncedAt updates, 6/min rate limit, and honest unavailable/error summaries. Added DB + mock-runtime tests covering import, update, unchanged, tombstone ignore, and invalid body. Deleted the Next route. **13 route files remain** (12 real + sdk catch-all, plus the transitional catch-all).

- **Hundred-and-fifteenth pass - Journal broker preview route natively in Rust:** Added `journal_broker_preview.rs` porting the read-only projection preview (`project.ts` + `source.ts` mirror reader + context/link/rules lookup): Python harness reconciliation/fills paged reads with operator token, deal/position mirror parsing, grouped round-trip projection (weighted entry/exit, scale-ins, partial closes, snapshot-only open positions, attribution glob/comment/magic rules, symbol map, contract multiplier calibration, tick-size estimate, warnings/skipped deals), strategy/setup sanitization, existing-trade import/update/ignored counts, preview samples, 12/min client rate limit, and zero-write guarantees. Added pure projection tests plus DB + mock-runtime route tests. Deleted the Next route. **14 real route files remain.**\n\n- **Hundred-and-fourteenth pass - Investor Eye live AIS route natively in Rust:** Added `investor_ais.rs` + `scripts/ais_sample.py` (vendored `websockets`), porting `GET /api/investor-eye/ais`: encrypted-vault/env key lookup, `key_required` honest payload, short live AISStream sample over the 12 tracked chokepoint boxes (PositionReport parsing/dedupe/range guards, max 800 nodes), unavailable/error payloads with attribution/disclaimer, 45-second success cache with request coalescing and `Cache-Control: private, max-age=15`. Added key-required route test. Deleted the Next route. **15 real route files remain.**\n\n- **Hundred-and-thirteenth pass - Stock filings + verification routes natively in Rust:** Added `stock_filings.rs` + `scripts/psx_announcements_parse.py` (`GET /api/stocks/{symbol}/filings`: validation, per-client rate limit, 30-min cache/inflight dedupe, PSX announcement fetch/parse/filter/normalization with 30-min symbol cache, SEC `company_tickers.json` CIK map cached in JDDS, SEC submissions index filing list with form/date filters, 1000-cap truncation note and typed unavailable results) and `stock_verification.rs` (`GET /api/stocks/{symbol}/verification`: official-domain rules, normalized company-name/symbol/price matching, identity/listing/filings/quote checks using the native web-search providers, warnings/overall state, rate limit/cache/inflight dedupe). Added route/rule tests. Deleted both Next route files. **16 real route files remain.**\n\n- **Hundred-and-twelfth pass - Search-provider status/probe route + shared web-search engine natively in Rust:** Added `web_search.rs` + generated `search_presets.json` + `scripts/search_html_parse.py` (vendored BeautifulSoup), porting `GET/POST /api/search-provider`: configured-provider detection (`SEARCH_API_CONFIG` JSON/preset or first named preset/env/vault key), preset listing, global probe rate limit, custom JSON search provider (URL placeholders, query/bearer/header auth, outbound URL validation, JSON path extraction, diagnostics), named presets (incl. SearXNG base URL), keyless HTML chain (DuckDuckGo HTML/Lite, Mojeek, Bing with block/zero-result/HTTP/transport diagnostics), result dedupe/fallback `search_web`, configured-provider labeling and probe response shape. Added config/preset/GET tests. Deleted the Next route. **18 real route files remain.**\n\n- **Hundred-and-eleventh pass - Economics + snapshot routes natively in Rust:** Added `economics.rs` with generated `econ_sources.json` (44 macro sources, fetch kinds/defaults/controls) and `econ_snapshot_specs.json` (71 rate/print metrics + ISO mappings), porting `GET /api/economics` (all source fetch kinds: World Bank, IMF, FRED API/CSV, OECD CSV, ECB/Eurostat SDMX, BCB, UN Comtrade; economic-series normalization incl. tuples/SDMX/CSV, date padding/sorting, source-preference enforcement, provider-key gating, SHA-256 cache keys with 10-min SWR + background rebuild + `MacroSeries` vault persistence) and `GET /api/economics/snapshot` (FRED CSV metrics with YoY transforms and overrides, grouped World Bank gap fill, last-known-good CACHED merge/persistence, 10-min SWR cache). Web-search gap enrichment for snapshot remains pending the web-search port. Added normalization/catalog/SWR-last-good tests. Deleted both Next routes. **19 real route files remain.**\n\n- **Hundred-and-tenth pass - Alert engine + watch CRUD routes natively in Rust:** Added `alert_engine.rs` (condition-tree evaluator with operators/level-touch/non-finite guard, candle warmup/SMA/EMA/RSI indicator windows, TradingView scan + yfinance snapshot and candle feeds, channel notifier with Telegram/Discord/ntfy/generic webhook HTTP and SMTP email via `scripts/smtp_send.py`, edge/cooldown/one-shot/durable-armed poll monitor, dispatch + news-alert dispatch) and `alert_routes.rs` (`GET/POST /api/alerts`, `GET/PUT/DELETE/POST /api/alerts/{id}`, `POST /api/news/alert` with test dispatch and CHANGE_PCT news watch creation). Added evaluator/helper unit tests and DB-backed CRUD/dispatch/news-alert route test. Deleted all three Next route files + their tests. **21 real route files remain.**\n\n- **Hundred-and-ninth pass - Full onboarding/setup route natively in Rust:** Added `setup_full.rs` + generated `setup_catalog.json` (sources/capabilities/bundles/LLM presets from the TS modules) implementing `GET/POST /api/setup`: fresh-install probe + upgrade migration, onboarding/source preferences, risk acknowledgement status/recording (version-gated), capability status derivation, source rows with key-configured state, bundle acknowledgements, hosted/auth flag, AI status from resolved LLM config, AI-choice application (skip/local/key/custom) with vault key save and merged `llm_config` writes, source-preference ack enforcement, completion persistence, warnings, and human-readable write error mapping; invalidates the settings cache. Mounted unconditionally and stopped mounting the legacy partial `/api/setup` router. Added DB-backed roundtrip test. Deleted the Next route + test. **24 real route files remain.**\n\n- **Hundred-and-eighth pass - News ingestion + cron trigger routes natively in Rust:** Added `news_ingest.rs` + generated `news_lexicons.rs` (ported sentiment lexicon/company map/stop words from TypeScript) plus `safe_http` outbound allowlist (`outbound_url_safe`, `safe_get_allow_http`): fetches enabled safe RSS/Atom feeds via bounded HTTP, parses RSS/RDF/Atom entries, dates (RFC822/ISO), strips HTML, extracts tickers from the JDDS universe, scores deterministic sentiment, upserts `NewsItem` by dedup key, prunes >14d items, backfills missing tickers, records per-feed health and updates the `news_refresh` CronJob. Mounted `POST /api/cron/refresh-news`; extended `scraper_ops.rs` with `GET/POST /api/cron/run` (scrape + optional universe sync + optional news cycle, `sync:null`/boolean `news` response shape). Deleted both Next routes. High-alert push scan (`alert-scan.ts`) is not yet ported with the notification notifier. **25 real route files remain.**\n\n- **Hundred-and-seventh pass - Market regime route natively in Rust:** Added `regime.rs`, porting `GET /api/regime` plus `src/lib/regime/scoring.ts`: pure deterministic scorers (price breadth with hedges excluded and sector breadth, VIX volatility, macro surprise scoring from the economic calendar, tier/recency-weighted news with dedup, news region mapping), weight renormalization/coverage/freshness/confidence assembly, stale exclusion, regime taxonomy, and JDDS component gathering (IndexQuote, Asset/Price sectors, MacroSeries VIX fallback, NewsItem, economics calendar). Added short-TTL component cache with background SWR rebuild, benchmark mapping, scope resolution and honest 500/failed-read UNAVAILABLE payload. Added pure-scoring and DB component tests. Deleted the Next route + its test. **27 real route files remain.**\n\n- **Hundred-and-sixth pass - Scraper status + trigger route natively in Rust:** Extended `scraper_ops.rs` with `GET/POST /api/scraper`: config/markets/cron status, SourceHealth grouped sums/max, expensive-mutation rate limit, config updates, explicit universe-sync trigger (`run_universe_sync` over TradingView markets with CronJob bookkeeping), and scrape trigger (`trigger_scrape` / `run_price_scraper` / `scrape_asset` with seed universe, crypto/TradingView-cached-scan/yfinance fallback chain, Price upserts, SourceHealth learning, price_refresh last/next-run markers, concurrency guards, round-robin open-market batches). Added status/config/sync/rate-limit DB tests. Deleted the Next route. **28 real route files remain.**\n\n- **Hundred-and-fifth pass - Scheduler config + price refresh routes natively in Rust:** Added `scraper_ops.rs`, porting `GET/POST /api/cron` and `POST /api/refresh`: cron interval/market config helpers (SystemConfig/CronJob upserts, news-refresh cadence sync, mode-guarded immediate market refresh), TradingView whole-market scanner fetch/parse (exchange filters, stock filtering, absolute-change → percent conversion, rich fundamentals), atomic universe sync with delist-miss tracking/threshold deactivation, and batched yfinance-bridge refresh for non-TradingView markets (TradingView scoped-symbol fast path with sync fallback, per-market in-flight skip, expensive-mutation rate limit/Retry-After). Added scanner-parser unit tests and DB-backed cron/refresh tests. Deleted both Next routes. **29 real route files remain.**\n\n- **Hundred-and-fourth pass - Custom dataset and scraper collection routes natively in Rust:** Added `datasets.rs`, porting `GET/POST/PUT/DELETE /api/datasets` and `POST /api/scraper/datasets` plus the mapping/router in `connector_runtime.rs` (`fetch_for_dataset`): JSON path mapping (`$`, `[*]`, nested paths), type coercion (string/number/boolean/datetime/json), deterministic record keys and dedup, schema validation, dataset upsert with refresh interval clamp, record upsert/list, connector pull with declared parameters, multi-value fan-out/cap/backoff, honest ingest counts, and the scraper sink (slug, bounded cells, FNV-1a content keys, `SCRAPER` provenance). Deleted the Next routes + scraper test. **31 real route files remain.**\n\n- **Hundred-and-third pass - Inbound webhook delivery route natively in Rust:** Added `webhook_delivery.rs` + `triggerContext` plumbing in `workflow_runs.rs`, porting `GET/POST /api/webhooks/{slug}`: per-endpoint rate limit, enabled/method/content-length/body-size checks, secret decryption, HMAC-SHA256 timestamped signature + token verification (`both` mode), challenge echo, replay receipts/duplicate returns, armed-version digest/grant verification (safe mode trigger-nodelink check), run-input validation, sanitized trigger context (never forwarding inbound identity), safe vs armed run dispatch, delivery status recording and wait-mode polling. Added pure crypto and DB-backed route tests. Deleted the Next route + route test. **33 real route files remain.**

- **Hundred-and-second pass - Data capability resolver route natively in Rust:** Added `GET /api/data/{capability}` to `connector_runtime.rs`: capability allowlist validation (400 unknown), query params forwarded (excluding `connector`), explicit connector lookup or primary resolution across builtin/custom connectors, honest UNAVAILABLE envelopes for unknown connectors/missing providers and the exact `{ok, capability, data, provenance, source, retrievedAt, error}` response shape. Added route validation tests. Deleted the Next wrapper. **34 real route files remain.**

- **Hundred-and-first pass - Settings route natively in Rust:** Added `settings_api.rs` porting `GET/POST /api/settings`: masked LLM config resolution (env auto/fallback vault/custom-connection auth), settings update merge/null-clear/clamp rules, fail-closed privacy mode (saved setting over env; `PRIVACY_LOCAL_MODELS_ONLY` 403), news feed URL SSRF validation + defaults merge (74 embedded feeds), preferences merge, integrations env flags, 60 s SWR cache with background rebuild, mutation guard, cache coherence and best-effort parked-credential reset. Removed the legacy `/api/settings` snapshot from `settings.rs` (leaving `/api/setup`), mounted the full router unconditionally and updated the legacy router test. Added settings/privacy/feed tests. Deleted the Next route + route test. **35 real route files remain.**

- **Hundredth pass - Quote route + live-quote read-through natively in Rust:** Added `live_quote.rs` (Yahoo v8 5d/5m live quote read-through with 15 s shared cache, negative-result caching, per-key in-flight dedup and bounded concurrency) and `quote.rs` porting `GET /api/quote`: JDDS symbol autocomplete across Asset+Price, IndexQuote and registry indices with exact/prefix/index/name ranking + symbol+market dedupe; pinned symbol resolution for asset winners (priced/US tiebreak), alias/canonical IndexQuote lookup, PSX EOD quote fallback, stale-row live read-through and honest freshness envelopes. Extended `index_registry.rs` with `search_indices` and `market_series.rs` with PSX EOD quotes (5 min cache). Added search/route/cache tests. Deleted the Next wrapper. **36 real route files remain.**

- **Ninety-ninth pass - Price-history + batch routes natively in Rust:** Added `price_freshness.rs` (interval-aware TTL/freshness rules, last-bar time, observation envelope), `market_series.rs` (Binance symbol/interval/limit + klines parsing, PSX index 6-month POST historical fetch + HTML parser) and `price_history.rs` porting `GET /api/price-history` and `POST /api/price-history/batch`: index/PSX routing, Binance/Yahoo candidate chains, JDDS-derived market discovery, persisted last-good SWR cache + background refresh, perf computation, freshness envelope, DB snapshot fallback with real observation dates, batch dedupe/bounded concurrency/12s per-symbol timeout. Extended `safe_http.rs` with `safe_post`. Added freshness, Binance/PSX parser, payload/snapshot/cache/batch tests. Deleted both Next wrappers. **37 real route files remain.**

- **Ninety-eighth pass - Asset-details route + Yahoo chart helper natively in Rust:** Added `yahoo_chart.rs` (v8 chart fetch with SSRF-safe HTTPS, window bounds, meta price staleness guard, canonical bar parsing, index/forex/PK market candidate chains and exchange-suffix stripping) and `index_registry.rs` from generated `index_defs.json` (33 index defs, alias/caret normalization, searchOnly collision preservation). Added `asset_details.rs` porting `GET /api/asset-details`: deterministic JDDS Asset+Price winner ranking and formatted financial/crypto fields, commodity/forex catalog fallback, IndexQuote resolution, on-demand Yahoo chart fallback, 400/500 contracts. Added chart/candidate/index-registry unit tests and a DB-backed route test. Deleted the Next wrapper. **39 real route files remain.**

- **Ninety-seventh pass - Connector runtime test + candles routes natively in Rust:** Added `connector_runtime.rs` porting `src/lib/connectors/custom-rest.ts`, `draft.ts`, `ohlcv.ts`, `health.ts`, `resolver.ts` and `runtime.ts` behavior: `GET/POST /api/data-sources/test` (saved connector or unsaved draft, outbound URL validation, mutation guard + 30/min rate limit, health persistence for saved connectors, masked sample/secret scrubbing) and `GET /api/data-sources/candles` (resolved primary or explicit connector, intraday UTC date window, canonical OHLCV bar normalisation with NOT_OHLCV/EMPTY/BAD_ROW refusals, 422/502/409 statuses). Includes custom REST URL template/query building, auth header schemes, AES secret decryption via `connector_secrets`, SSRF-safe fetch and the built-in crypto PRICE connector. Added URL/draft/OHLCV/route validation tests. Deleted both Next wrappers. Also fixed the `theme_api` test mock server to expose `/health/live` so the full Rust suite passes. **40 real route files remain.**

- **Ninety-sixth pass - Data-source preset install route natively in Rust:** Refactored `connectors.rs` insert/update into reusable helpers and added `POST /api/data-sources/install` mirroring `install.ts` + `presets.ts`: reviewed LSE preset contract (`lse-data`, params, `X-API-Key` auth), idempotent create-or-update by stable name, secret trimming/encryption with omitted-secret-preserves semantics, enabled default, length/type validation and 404 with available presets for unknown ids. Added idempotency/secret-preservation/validation tests. Deleted the Next wrapper. **42 real route files remain.**

- **Ninety-fifth pass - Data-source connector CRUD natively in Rust:** Extended `connectors.rs` with `GET/POST/PATCH/DELETE /api/data-sources` mirroring `src/lib/connectors/store.ts` + the former route: response shape with parsed capabilities/params/headers/auth and masked health snapshot, create validation (name, https URL, capability allowlist, auth scheme, path/enabled defaults), AES-256-GCM secret encryption at rest with omitted-secret-preserves / empty-secret-clears update semantics, mutation guard and error statuses. Added DB-backed CRUD/secret-masking and validation/guard tests. Deleted the Next wrapper. **43 real route files remain.**

- **Ninety-fourth pass - Economics calendar + news high-alert routes natively in Rust:** Extracted the SSRF-safe HTTP client into shared `safe_http.rs`. Added `econ_calendar.rs` + `scripts/econ_calendar_parse.py` (BeautifulSoup parsing of FOMC/BLS/BEA/ECB/BoE/BoJ/Census official schedules with 12 h adapter caches, mirror normalization/classification, official-over-mirror merge, 10-minute SWR cache, `days`/`past`/`refresh` filtering and `econ:last-good:calendar` persistence with CACHED fallback) porting `GET /api/economics/calendar`. Added `GET /api/news/alerts` to `news_feed.rs` (10-minute calendar cache, high-impact ≤6 h upcoming releases, clustered 600-row scan, importance filter/sort, response shape). Added parser-fixture, merge/filter, last-good and alert-shaping tests. Deleted both Next wrappers and their obsolete route test. **44 real route files remain.**

- **Ninety-third pass - News feed route natively in Rust:** Added `news_feed.rs` porting `GET /api/news`: JDDS `NewsItem` search operators (`ticker:`/`sentiment:`/`category:`), watchlist symbol+company-name OR filtering, category/region/tier/sentiment filters, stable story clustering (Jaccard >= 0.55, 36 h window, `sourceCount`/`clusterSources`), deterministic importance scoring with reasons/direction/confidence/horizon/invalidates/affected, newest and importance sort + pagination, tier-weighted 24h market pulse and news score, `news_refresh` last-ingest timestamp, and the `news-rss` data-source preference gate (explicit `false` -> 503). Added deterministic scorer/clustering unit tests and a DB-backed route test covering clustering, filters, importance mode and disable behavior. Deleted the Next wrapper. **46 real route files remain.**

- **Ninety-second pass - Crypto alt-data route natively in Rust:** Added `crypto_alt_data.rs` porting `GET /api/crypto/alt-data` and its adapter dispatch: DefiLlama TVL (protocol slug map/catalog lookup + chain ranking), CoinGlass liquidations and long/short history (vault key `COINGLASS_API_KEY`), Etherscan multichain on-chain balances/tx count/latest block (`ETHERSCAN_API_KEY`), Solscan Solana account detail (`SOLSCAN_API_KEY`), SSRF-hardened HTTPS GET (DNS/literal IP block, no redirects, size cap), provider fallback with honest UNAVAILABLE envelope + diagnostics, rate-limit header extraction, 30 s in-memory cache and `x-cache` header. Added helper/validation/route tests. Deleted the Next wrapper. **47 real route files remain.**

- **Ninety-first pass - Update status/apply routes natively in Rust:** Added `updates.rs` + `scripts/update_verify.py` porting `GET /api/updates` and `GET/POST /api/updates/apply`: allowlisted HTTPS manifest fetch with 60 s cache, Ed25519 signature verification over the signed envelope (Python `cryptography`; no Ed25519 Rust crate is vendored offline), payload/installer/build shape validation, semver comparison, source-checkout detection, job-file reading with stale-heartbeat downgrade and spent-receipt filtering, mutation guard + 3/60 s rate limit, and detached staging via the existing verified updater. Added version/URL/job/config tests; made `cron_time` fall back to the crate checkout when `BE_APP_ROOT` is overridden so the cron helper test is not racy under the full suite. Deleted both Next wrappers. **48 real route files remain.**

- **Ninetieth pass - Indices route natively in Rust:** Added `indices.rs` + generated `indices_seed.json` porting `GET /api/indices` (29-market index universes, Yahoo bridge quote refresh + IndexQuote upserts, per-market top-asset fallback, sector averages, gainers/losers, explicit zero-price simulated fallback, 2-minute SWR memory cache + persisted `api_cache:indices:*` payloads with background rebuild). Added seed/sparkline/cache-payload tests. Deleted the Next wrapper. **50 real route files remain.**

- **Eighty-ninth pass — Workflow schedule routes natively in Rust:** Added `cron_time.rs` + `scripts/cron_helper.py` (cron syntax validation in Rust, timezone-aware next-run via Python stdlib `zoneinfo`), and `workflow_schedules.rs` porting `GET/POST /api/workflows/{id}/schedules`, `PATCH/DELETE /api/workflow-schedules/{sid}`, `POST /api/workflow-schedules/{sid}/run` and `POST /api/workflow-schedules/tick` (CAS fire claiming, missed-fire coalesce/skip, trigger-node integrity pause, runtime outcome reconciliation, bounded run dispatch). Added cron/timezone and DB create/update/claim/delete tests. Deleted all 4 Next wrappers. **51 real route files remain.**

- **Eighty-eighth pass — Provider catalog route natively in Rust:** Added `providers.rs` + generated `providers_catalog.json` (5 categories, 78 providers, 29 env flags) porting `GET /api/providers` with live environment-derived status, per-category connected counts and totals. Added environment-status test. Deleted the Next wrapper. **55 real route files remain.**

- **Eighty-seventh pass — Workflow run/trigger routes natively in Rust:** Added `workflow_runs.rs` porting `GET/POST /api/workflows/{id}/runs` and `POST /api/workflows/{id}/trigger` (persisted-IR trust boundary, recursive pinned subworkflow collection/cycle/depth/bundle limits with identity alignment, run authorization grants + network/paper/live/write/scope refusals, model-node credential resolution, bounded run-input validation, Python `/graphs/runs` dispatch, legacy run-id merge). Added run-input/subworkflow/authorization tests including DB cycle/missing checks. Deleted the 2 Next wrappers. **56 real route files remain.**

- **Eighty-sixth pass — Setup readiness-check route natively in Rust:** Added `setup_check.rs` + generated `setup_sources.json` (32 sources + included probes) porting `POST /api/setup/check` (guard + 6/min rate limit, effective source preferences, AI config check using the real connection engine, included/keyed/advanced source probes, last-result persistence). Added catalog/preference/skip tests. Deleted the Next wrapper. **58 real route files remain.**

- **Eighty-fifth pass — LLM connect/disconnect route natively in Rust:** Added `connect_provider` (atomic probe → vault key save → custom connection save / active `llm_config` persistence → discovered-model snapshot) and `llm_connect.rs` porting `POST/DELETE /api/llm/connect` (rate limit, provider/base-URL validation, draft/edit connection reuse, disconnect deactivation). Added local-mock integration test for the full connect flow. Deleted the Next wrapper. **59 real route files remain.**

- **Eighty-fourth pass — LLM/agent connection test routes natively in Rust:** Added generated `provider_registry.rs` + `provider_registry.json` (17 providers) and `llm_connection.rs` porting provider auth-aware probes (`probeModels`, `probeChat`, friendly failures, model-list parsing, effective model, privacy gate, credential redaction, custom auth headers/extra headers). Added `llm_test.rs` porting `POST /api/llm/test` and `POST /api/agent/test` with rate limit, saved config + provider-vault key fallback, draft overrides and response shapes. Added protocol/failure/registry/route tests. Deleted both Next wrappers. **60 real route files remain.**

- **Eighty-third pass — Workflow webhook update/arm/delete route natively in Rust:** Added `graph_nodes.rs` + generated `node_registry.json` (178 node definitions with capabilities/sideEffects) porting `summarizeRunNeeds`, then extended `workflow_webhooks.rs` with `PATCH/DELETE /api/workflow-webhooks/{wid}` (safe settings updates, armed mode with network confirmation and write/trading/model-node refusal, grants digest, delete). Added arm/update/network-confirmation tests. Deleted the Next wrapper. **62 real route files remain.**

- **Eighty-second pass — Harness command manifest route natively in Rust:** Added `harness_commands.rs` + embedded `command_registry.json` (generated from the 55-command TS registry) porting `GET /api/harness/commands` (`agentPrompt` stripping, `source`/`available` flags, project command-pack validation from `.black-eclipse/commands.json`, stable SHA-256 ETag + 304 revalidation, no-store/cache headers). Added manifest/project-pack tests. Deleted the Next wrapper. **63 real route files remain.**

- **Eighty-first pass — Workflow inbound webhook list/create/rotate routes natively in Rust:** Added `workflow_webhooks.rs` porting `GET/POST /api/workflows/{id}/webhooks` and `POST /api/workflow-webhooks/{wid}/rotate` (Workflow IR trigger.webhook node validation, base64url random secret/slug, AES-256-GCM secret cipher + last-4 hint, list/create/rotate webhook records without ever exposing the secret on list). Added helper/DB tests. Deleted the 2 Next wrappers. **64 real route files remain.**

- **Eightieth pass — Named custom LLM connections route natively in Rust:** Added `llm_connections.rs` porting `GET/POST/DELETE /api/llm/connections` (SystemConfig store, slug/unique IDs, Base URL normalization, extra-header sanitization, per-connection encrypted vault keys, active-config sync + mock deactivation on delete). Wired custom-connection auth header/prefix/extra-header overrides into `model_settings.rs`. Added store/normalization/vault tests. Deleted the Next wrapper. **66 real route files remain.**

- **Seventy-ninth pass — Provider-keys vault route natively in Rust:** Added generated `provider_catalog.rs` (48 TS key definitions + test endpoints), `provider_vault.rs` (AES-256-GCM `provider_keys_v1` SystemConfig vault, env-first + vault resolution, masked status, dynamic custom-connection keys), and `provider_keys.rs` porting `GET/POST/DELETE /api/provider-keys` including real key tests + per-env rate limit. Wired AES-vault key resolution into `model_settings.rs` (including named custom connection keys) and switched the front door's `/api/provider-keys` mount to the encrypted-JDDS vault while keeping `/api/auth/me`. Added vault + route tests. Deleted the Next wrapper. **67 real route files remain.**

- **Seventy-eighth pass — MCP secrets routes natively in Rust with shared AES-256-GCM vault:** Added `connector_secrets.rs` implementing the TS-compatible `v1.iv.tag.ct` AES-256-GCM payload format, key resolution (`CONNECTOR_SECRET_KEY` / `.connector-key`), base64, and OS randomness (Windows CNG), pinned by NIST AES-GCM vectors. Added `harness_mcp_secrets.rs` porting `GET/POST/DELETE /api/harness/mcp/secrets` with encrypted `mcp_secrets_v1` SystemConfig vault, masked hints, validation/limit rules and tests. Deleted the Next wrapper. **68 real route files remain.**

- **Seventy-seventh pass — Scraper CSV import route natively in Rust:** Added `scraper_import.rs` porting `POST /api/scraper/import` (mutation guard + per-client rate limit, CSV parser with header aliases/quoted fields/tabs/headerless fallback/parseFloat semantics, market seeds for US/PK/IN/CRYPTO, Asset/Price upserts preserving omitted marketCap/volume on update, size/empty validation). Added parser and DB tests. Deleted the Next wrapper. **69 real route files remain.**

- **Seventy-sixth pass — Journal agent route natively in Rust:** Added `journal_agent.rs` porting `POST /api/journal/agent` (intent detection + 8 prompt variants, OpenAI-compatible chat-completions loop over the 8 journal tools using existing analytics/reviews/similarity helpers, privacy local-models enforcement, mutation guard + per-client rate limit, best-effort AI review persistence, and pure tests for intent, similarity, tool formatting, reply parsing and schemas). Deleted the Next wrapper. **70 real route files remain.**

- **Seventy-fifth pass — Retire portfolio Python proxy via front-door route parity:** Added the `/api/portfolio` parity rule and a method-aware bare-path rewrite in `be-proxy` (`GET /api/portfolio` → `/portfolio/list`, `POST` → `/portfolio/create`, other bare methods → 405; subpaths strip `/api` unchanged). Both routes still pass the shared mutation guard and forward the operator header. Added `be-proxy` unit assertions and deleted the Next `portfolio/[[...path]]` wrapper. **71 real route files remain.**

- **Seventy-fourth pass — Heatmap route natively in Rust:** Added `heatmap.rs` porting `GET /api/heatmap` (market normalization, `limit` clamping, equity/security-type filter, cap/volume ordering, compressed sector assembly, crypto Other bucketing, feed-backed FOREX/COMMODITIES treemaps from cached `SystemConfig` Yahoo payloads, and opt-in whole-market turnover summary with medians/HHI/tiers). Reused the shared heatmap metadata from `global_overview.rs`. Added DB and pure tests for ordering, sector/volume math, feed parsing and payload assembly. Deleted the Next wrapper. **72 real route files remain.**

- **Seventy-third pass — Global markets overview route natively in Rust:** Added `global_overview.rs` porting `GET /api/global-overview` (enabled markets ordered by country, cached headline `IndexQuote` selection with generic-index exclusion + heatmap metadata, per-market top-10 priced assets ordered by market cap or crypto rank with nulls last, market names/currencies, and 5-minute SWR cache). Added DB test covering ordering, filters, headline index fallback, crypto rank, disabled-market exclusion and empty-group skipping. Deleted the Next wrapper. **73 real route files remain.**

- **Seventy-second pass — Desktop feature-pack routes natively in Rust:** Added `desktop_packs.rs` porting `GET/POST /api/desktop/packs` (feature-pack manifest parsing + validation, pinned/override archive URL allowlisting, SHA-256 verification, streaming download with progress, tar extraction via system `tar`, private staging with manifest-named package moves, remove-pack, global job snapshot and route rate limit). Added `sha2` dependency to `be-server`. Added pure tests for manifest parsing/validation, archive URL rules and snapshot/install-state/removal behavior. Deleted the Next wrapper. **74 real route files remain.**

- **Seventy-first pass — Investor Eye maritime chokepoints/ports route natively in Rust:** Added `investor_maritime.rs` porting `GET /api/investor-eye/maritime` (IMF PortWatch ArcGIS feature-service queries with `%20` SQL serialization, 2-attempt retries/fallback daily queries, concurrent chunked bulk fetch + per-id missing fallback with deadline, 7-day vs prior-7-day baseline status classification, capacity/industry normalization, 30-minute cache and honest unavailable payload). Added unit tests for status thresholds, node baseline math and port capacity grouping. Deleted the Next wrapper. **75 real route files remain.**

- **Seventieth pass — Journal market-intel route natively in Rust:** Added `journal_market_intel.rs` porting `GET /api/journal/market-intel/{id}` (trade lookup, symbol→Yahoo ticker mapping, daily 3mo history through the Python bridge, MFE/MAE computation + Trade persistence for closed trades, market-context trend/VWAP/EMA/ADX/ATR/regime/volatility/session computation, MarketContext upsert, honest empty series). Added pure tests for MFE/MAE, market context, history parsing and ticker mapping. Deleted the Next wrapper. **76 real route files remain.**

- **Sixty-ninth pass — Journal broker-link CRUD routes natively in Rust:** Added `journal_broker_links.rs` porting `GET/POST /api/journal/broker/links` and `PATCH/DELETE /api/journal/broker/links/{id}` (Python broker-connection verification with 503/400 mapping, account ownership + one-connection-per-account conflict checks, backfill-day clamping, symbol-map cleanup, upsert/update persistence, account brokerConnectionId binding/clearing, guarded mutations). Added mock-runtime + DB route test. Deleted the 2 Next wrappers. **77 real route files remain.**

- **Sixty-eighth pass — Journal full analytics bundle route natively in Rust:** Added `journal_analytics.rs` porting `GET /api/journal/analytics` (full performance stats incl. Sharpe/Sortino/streaks/risk metrics, equity curve, all dimension breakdowns, calendar day aggregates, monthly returns, rolling performance, MFE/MAE + confidence scatters, duration buckets, currency equity, risk alerts, year reports, discipline breakdown with profile account size/risk settings). Added pure/risk-alert/DB route tests. Deleted the Next wrapper. **79 real route files remain.**

- **Sixty-seventh pass — Journal weekly reviews + monthly wrapped route natively in Rust:** Added `journal_reviews.rs` porting `GET /api/journal/reviews` (weekly 4-week review generation and monthly wrapped report over closed trades, including performance stats/profit factor/max drawdown, dimension breakdowns by symbol/setup/session/day/hour/confidence, worked/hurt dedupe, biggest emotion leak, confidence correlation, discipline scoring, R/money formatting, section building). Reused `journal_trades::list_trade_rows` / `guest_profile`. Added pure and DB route tests. Deleted the Next wrapper. **80 real route files remain.**

- **Sixty-sixth pass — Workflow generation route natively in Rust:** Added `workflow_generate.rs` porting guarded `POST /api/workflows/generate` (objective validation, resolved model settings passed in-memory to Python `/graphs/plan`, plan failure 422 with error/warning shapes, upstream error mapping, IR validation, Workflow + initial WorkflowVersion persistence with generated tag and content hash). Added DB/mock planner test. Deleted the Next wrapper (also removing the false-positive parity match against `/api/workflows/{id}`). **81 real route files remain.**

- **Sixty-fifth pass — Harness chat-model selector route natively in Rust:** Added `harness_chat_models.rs` porting `GET /api/harness/chat/models` (17 provider presets, resolved active config, Python `/models` catalog + runtime registry + durable discovered/served snapshot merge, newest-first model ordering, keyless/key-aware availability via vault/env resolution, active base-URL override). Reused `harness_models` helpers. Added env-key and DB/mock-runtime tests. Deleted the Next wrapper. **82 real route files remain.**

- **Sixty-fourth pass — Harness route-probe + MCP diagnostics routes natively in Rust:** Added `route_probe.rs` porting guarded `POST /api/harness/route-probe` (coverage market list, sample-symbol eligibility, live/fixture probes, canonical `SourceHealth` upsert with atomic counters) and `harness_mcp_diag.rs` porting `GET /api/harness/mcp/diagnostics` (secret names + OAuth server status names-only payload to Python `/mcp/diagnostics`, 30s timeout, 503 unavailable vs 500 upstream error mapping). Added DB/mock-runtime tests. Deleted the 2 Next wrappers. **83 real route files remain.**

- **Sixty-third pass — Investor Eye markets + risk routes natively in Rust:** Added `investor_markets.rs` porting `GET /api/investor-eye/markets` (28-market index catalog, Yahoo bridge quotes with cached `IndexQuote` fallback, LIVE/CACHED/UNAVAILABLE provenance, shared `build_market_observations`) and `investor_risk.rs` porting `GET /api/investor-eye/risk` (decomposable risk components with drivers/scores, region activity aggregation, channel→market transmissions with one representative asset per channel). Added pure unit tests. Deleted the 2 Next wrappers. **85 real route files remain.**

- **Sixty-second pass — Investor Eye analogues, reaction and portfolio routes natively in Rust:** Added `investor_analogues.rs` porting `GET /api/investor-eye/analogues` (event target lookup/fallback, prior same-type period counting, country→index symbol resolution, stored `Candles` series) and `GET /api/investor-eye/reaction` (event lookup, age-bounded candle window, close-to-close +1/+5/+20 session reaction measures with baseline/max move/availability). Added `investor_portfolio.rs` porting guarded `POST /api/investor-eye/portfolio` (holdings parsing, country/sector exposure aggregation, 168h event intersections sorted by exposed weight). Added pure and DB route tests. Deleted the 3 Next wrappers. **87 real route files remain.**

- **Sixty-first pass — Investor Eye query + alert-rules routes natively in Rust:** Added `investor_query.rs` porting `GET /api/investor-eye/query` (keyword/layer/type/commodity/country plan derivation mirroring `planQuery` + `classifyCommodities` + `extractCountries`, ranked event matches with severity tie-break) and `investor_alerts.rs` porting `GET/POST/DELETE /api/investor-eye/alerts` (stored rule validation/defaults, rule matching with explained reasons + near-fence distance, on-demand evaluation over the stored event window, max-50 cap, guarded mutations). Added unit and DB route tests. Deleted the 2 Next wrappers. **90 real route files remain.**

- **Sixtieth pass — Investor Eye relationship-graph route natively in Rust:** Added `investor_graph.rs` porting `GET /api/investor-eye/graph` (stored `Relationship` edge query, undirected link collapse with relation-class ranking, degree/weight node ranking, per-kind company/security caps, global max-node truncation, kind/weight filters, focus-neighbourhood mode, country iso2 resolution, honest empty/UNAVAILABLE envelope). Added pure builder and DB route tests. Deleted the Next wrapper. **92 real route files remain.**

- **Fifty-ninth pass — Investor Eye situations + article-metadata routes natively in Rust:** Added `investor_situations.rs` (`GET /api/investor-eye/situations` recurrence grouping by event type + primary country over `query_events`, chronological severity-trend/escalation math, event lookup mode, sort order) and `investor_article.rs` (`GET /api/investor-eye/article` event lookup, OG/Twitter/HTML meta extraction, title noise filtering, safe outbound fetch with 512 KB/7s cap, bucketed permanent SystemConfig cache, guarded 60/min rate limit). Added parser/DB/mock-runtime tests; made `row_to_event` crate-visible. Deleted the 2 Next wrappers. **93 real route files remain.**

- **Fifty-eighth pass — Forex, commodities and symbol-management routes natively in Rust:** Extracted shared Python yfinance bridge runner (`yahoo_bridge.rs`: root/interpreter discovery, 70s timeout, ticker resolution, quote extraction) and refactored `investor_history.rs` onto it. Added `market_feeds.rs` porting `GET /api/forex` and `GET /api/commodities` (catalog mapping, 2-minute SWR cache, persisted `SystemConfig` last-good payload, background rebuild) and `POST/DELETE /api/symbols` (Yahoo-verified asset/price upserts, market mapping, guarded removal with price cleanup). Added bridge/route tests. Deleted the 3 Next wrappers. **95 real route files remain.**

- **Fifty-seventh pass — Investor Eye market-history route natively in Rust:** Added `be-server/src/investor_history.rs` porting `GET /api/investor-eye/history` (Candles coverage over the 30-symbol Investor Eye index universe) and `POST` (guarded + rate-limited backfill through the Python `yfinance_bridge.py`, market-grouped batches, idempotent Candles upserts, busy flag). Added bar-parser and DB coverage tests. Deleted the Next wrapper. **98 real route files remain.**

- **Fifty-sixth pass — Twelve catch-all Python proxy groups retired from Next.js:** Added verified `rust/route-parity.json` rules for `backtest`→`/quant`, `capabilities`, `factors`→`/factors/v1`, `personas`, `plans`, `presentations`, `recovery`, `research`→`/research/web`, `research-data`, `sources`, `stats`→`/stats/v1`, and `team`; extended `be-proxy` rewrite assertions. Deleted the 12 Next catch-all wrappers. **99 real route files remain.**

- **Fifty-fifth pass — Investor Eye companies + country detail natively in Rust:** Added `investor_countries.rs` (84-country gazetteer mirroring `countries.ts`) and `investor_companies.rs` porting `GET /api/investor-eye/companies` (JDDS active assets positioned by HQ country/alias/market) and `GET /api/investor-eye/countries/{id}` (country profile, stored geopolitical events, FRED metrics with provenance). Extended `investor_events.rs` with shared `query_events`/`country_metrics` helpers; added DB integration test. Deleted the 2 Next wrappers. **111 real route files remain.**

- **Fifty-fourth pass — Global search + bot diagnostics routes natively in Rust:** Added `be-server/src/search_global.rs` porting `GET /api/search/global` (journal strategies/setups/tags/trades, news, research reports, Python `/sdk/pages` filtered for dashboard mirrors) and `be-server/src/bots_diag.rs` porting `GET /api/bots/diagnostics` (Python automation catalog/audit + BotRoom/chat-message/group-message counts). Added mock-runtime/DB tests. Deleted the 2 Next wrappers. **113 real route files remain.**\n\n- **Fifty-third pass — Git front-door route natively in Rust:** Added `be-server/src/git_api.rs` porting `GET/POST /api/git` (status mapping, diff, log, draft, guarded stage/unstage/commit/push over the Python `/git/*` engine, GitError status/code mapping). Added mock-runtime test. Deleted the Next wrapper. **115 real route files remain.**\n\n- **Fifty-second pass — Investor Eye economy + events feed natively in Rust:** Added `be-server/src/investor_economy.rs` porting `GET /api/investor-eye/economy` (country→FRED series table, CSV level/YoY parsing, metric fallback) and extended `investor_events.rs` with `GET /api/investor-eye/events` (time-window/type/severity/country filtering, relevance ordering, mapped event rows). Added tests; also fixed a wall-clock boundary flake in the orderflow depth-ingest test. Deleted the 2 Next wrappers. **116 real route files remain.**\n\n- **Fifty-first pass — Investor Eye event detail route natively in Rust:** Added `be-server/src/investor_events.rs` porting `GET /api/investor-eye/events/:id` (lookup by id or dedupKey, `rowToEvent` mapping with optional fields/JSON arrays/actors/providerCodes/sources, entity link rows). Added test. Deleted the Next wrapper. **118 real route files remain.**\n\n- **Fiftieth pass — Investor Eye health/source-catalog route natively in Rust:** Added `be-server/src/investor_health.rs` porting `GET /api/investor-eye/health` (SourceRun aggregation, source registry, governance catalog, attributions). Added test. Deleted the Next wrapper. **119 real route files remain.**\n\n- **Forty-ninth pass — Legacy agent chat + strategy-draft routes natively in Rust:** Added `be-server/src/agent_api.rs` porting `POST /api/agent/chat` and `POST /api/agent/strategy-draft` (saved model-settings resolution, configured/privacy checks, OpenAI-compatible chat completions, strategy prompt/context assembly, JSON extraction with one repair attempt). Added mock-LLM test. Deleted the 2 Next wrappers. **120 real route files remain.**\n\n- **Forty-eighth pass — Theme route natively in Rust:** Added `be-server/src/theme_api.rs` porting `GET/PUT/DELETE /api/theme` (theme normalization over the full default token set, `eclipse_theme` SystemConfig persistence, initialize/reset semantics, Python design-lock 423 checks and best-effort SDK audit). Added normalization and route/lock tests. Deleted the Next wrapper. **122 real route files remain.**\n\n- **Forty-seventh pass — Harness suggestion endpoint natively in Rust:** Added `be-server/src/harness_suggest.rs` porting `GET /api/harness/suggest` (skills/portfolios/workflows/models via Python, static instrument symbol catalog, 2.5s deadline, empty-on-failure degradation). Added mock-runtime test. Deleted the Next wrapper. **123 real route files remain.**\n\n- **Forty-sixth pass — Investor Eye flights + imagery routes natively in Rust:** Added `be-server/src/investor_media.rs` porting `GET /api/investor-eye/flights` (OpenSky states parser, altitude sort/sampling, 5-minute cache) and `GET /api/investor-eye/imagery` (NASA GIBS WMS JPEG proxy with fallback dates and 1-hour cache). Added flights parser test. Deleted the 2 Next wrappers. **124 real route files remain.**\n\n- **Forty-fifth pass — SEC filings feed + full-text search natively in Rust:** Added `be-server/src/econ_filings.rs` porting `GET /api/economics/filings` (EDGAR Atom feed parser, ticker enrichment via cached `company_tickers.json`, 3-minute cache + last-good fallback) and `GET /api/economics/filings/search` (EDGAR full-text search parser, validation, cache). Added parser tests. Deleted the 2 Next wrappers. **126 real route files remain.**\n\n- **Forty-fourth pass — Harness model catalog natively in Rust:** Added `be-server/src/harness_models.rs` porting `GET /api/harness/models` (Python `/models` catalog + durable discovered snapshot + runtime registry merge + model recency sorting). Added recency and mock-runtime merge tests. Deleted the Next wrapper. **128 real route files remain.**\n\n- **Forty-third pass — Live streams + desktop preview/refresh routes natively in Rust:** Added `live_streams.rs` (`GET /api/live-streams` with channel catalog, YouTube live page parser, 3-minute cache) and `desktop_control.rs` (`POST /api/harness/desktop/{preview,refresh}` spawning the desktop scripts with mutation guard). Added live page parser test. Deleted the 3 Next wrappers. **129 real route files remain.**\n\n- **Forty-second pass — Investor Eye satellites + earnings calendar natively in Rust:** Added `be-server/src/public_data.rs` porting `GET /api/investor-eye/satellites` (CelesTrak TLE groups, parser, 2h cache) and `GET /api/earnings` (Alpha Vantage CSV parser + keyless Nasdaq fallback, 6h cache/stale fallback). Added parser tests. Deleted the 2 Next wrappers. **132 real route files remain.**\n\n- **Forty-first pass — Loops + goals autonomy routes natively in Rust:** Added `be-server/src/autonomy_api.rs` porting `GET/POST /api/loops` and `GET/POST /api/goals` with validation, model-settings resolution through `ModelSettingsService`, operator-gated Python forwarding and error mapping (409 provider/loop refusals). Added mock-runtime test. Deleted the 2 Next wrappers. **134 real route files remain.**\n\n- **Fortieth pass — Setup ML-stack + reset routes natively in Rust:** Added `be-server/src/setup_api.rs` porting `GET/POST /api/setup/ml-stack` (package inspection, profile preference file, background pip install job) and `GET/POST/DELETE /api/setup/reset` (factory marker file, onboarding/config/vault/MCP reset). Added round-trip test. Deleted the 2 Next wrappers. **136 real route files remain.**\n\n- **Thirty-ninth pass — Journal demo seeding + CSV import natively in Rust:** Added `be-server/src/journal_extra.rs` porting `GET/POST /api/journal/demo` (status, deterministic mulberry32 demo seed with strategies/setups/trades/day marker, clear + marker) and `GET/POST /api/journal/import` (templates, CSV parser, generic/MT4/MT5/Binance/Coinbase normalization, bulk trade creation). Added CSV + seed/clear/import tests. Deleted the 2 Next wrappers. **138 real route files remain.**\n\n- **Thirty-eighth pass — Journal trades + days natively in Rust:** Added `be-server/src/journal_trades.rs` porting `GET/POST /api/journal/trades`, `PATCH/DELETE /api/journal/trades/{id}` and `GET/POST /api/journal/days/{date}`: trade math, record serialization, creates/updates (incl. broker-field ownership 409 and tombstones), tag connecting, execution log rows, day review/emotion upserts, and trade/day tests. Deleted the 3 Next wrappers. **140 real route files remain.**\n\n- **Thirty-seventh pass — Voice transcription, runtime restart and skill-draft actions natively in Rust:** Extended `voice.rs` with `POST /api/voice/transcribe` (bounded validation, provider/key resolution, Python runtime call, honest status mapping) and added `harness_api.rs` for `POST /api/harness/runtime/restart` (supervisor shutdown + ensure) and `POST /api/skill-drafts/{id}/{action}` (guard + operator flag + Python proxy). Added tests with mock runtime. Deleted the 3 Next wrappers. **143 real route files remain.**\n\n- **Thirty-sixth pass — Eclipse-Memory Markdown projection files natively in Rust (eclipse-memory files group retired):** Added `be-server/src/memory_files.rs` porting `/api/eclipse-memory/files`, `files/edit`, `files/history` (GET/POST rollback), `files/regenerate`, `files/restore`, and `import/markdown` (GET/POST). Ports Markdown rendering, bullet-marker parsing, external-drift guards, atomic writes/revisions/diffs/backups, operator guards (`guard.rs`), and Python memory/import client calls. Added unit tests for markers, drift, diff, edit + stale guard. Deleted all 6 Next wrappers. **146 real route files remain.**\n\n- **Thirty-fifth pass — Orderflow live SSE stream natively in Rust (orderflow group fully retired):** Added `GET /api/orderflow/stream` to `orderflow.rs`: SSE snapshot/depth/trades/error/status events, venue polling with per-connection trade dedupe, shared cross-connection dedupe and DB persistence into `TradeTick`/`DepthSnapshot`, keep-alive, and explicit unavailable event. Added SSE unavailable test. Deleted the last Next orderflow wrapper. **152 real route files remain.**

- **Thirty-fourth pass — Orderflow depth-map natively in Rust:** Added `be-server/src/orderflow_depth.rs` implementing persisted segment read/decode, lazy raw-snapshot ingestion into `DepthHistorySegment` segments (bounded, idempotent merge/normalize), time×price grid construction and `/api/orderflow/depth-map`. Added grid + lazy-ingest integration tests. Deleted the Next wrapper. **153 real route files remain.** Remaining orderflow: `stream`.

- **Thirty-third pass — Orderflow options chains natively in Rust:** Extended `orderflow.rs` with `GET /api/orderflow/options` (Deribit public crypto book/trades and CBOE delayed equity chains, OCC/Deribit instrument parsing, IV/delta/OI/flow normalization, explicit unavailable payloads). Added `options_helpers_match_binance_and_cboe_shapes` test. Deleted the Next wrapper. **154 real route files remain.** Remaining orderflow: `depth-map`, `stream`.

- **Thirty-second pass — Chat transcript store + reconciliation natively in Rust (chat group fully retired):** Added `/api/chat/transcript` GET/POST/DELETE to `chat.rs`: server-side transcript read/write/merge (by message id, terminal-message preference, newest-first listing, summary mode, delete), plus stuck-turn reconciliation against the Python `/runs` endpoints (rebuild from runs, apply completed output, error mapping, throttled self-heal). Extended chat tests. Deleted the last Next route under `src/app/api/chat/`. **155 real route files remain.**

- **Thirty-first pass — Chat project binding natively in Rust:** Added `GET/POST /api/chat/session/project` to `chat.rs`: reads/writes `project.json`, validates chat ids, queries Python `/workspace/roots` (with operator token), selects approved roots, persists/propagates `workspaceRootId`/`workspacePath`, and reports runtime availability. Extended chat integration test. Deleted the Next wrapper. **156 real route files remain.**

- **Thirtieth pass — Legal risk acknowledgement and graph-run credential re-resolution in Rust:** Added `be-server/src/legal.rs` for `/api/legal/risk-ack` GET/POST over SystemConfig `risk_ack_v1` with current-version acceptance and mode handling. Added `POST /api/graph-runs/{runId}/credentials` to `llm.rs`, resolving model credentials via `ModelSettingsService` into the restricted `modelSettings` payload with `Cache-Control: no-store`. Added tests for both. Deleted the two Next wrappers. **157 real route files remain.**

- **Twenty-ninth pass — Journal CSV export natively in Rust:** Added `GET /api/journal/export` to `journal.rs` producing the exact 28-column RFC-4180 CSV from live `Trade` rows (strategy/setup/account names, tags, mistakes, R-basis gating, timestamps, CRLF, download headers). Added `journal_export_csv_round_trip` test. Deleted the Next wrapper. **159 real route files remain.**

- **Twenty-eighth pass — Voice transcription config natively in Rust:** Added `be-server/src/voice.rs` for `GET/PUT /api/voice/config`: provider presets, auto key resolution (OpenAI/Groq/local), custom base-URL validation, stored `voice_input_config` normalization, and vault-backed readiness without exposing keys. Added integration test. Deleted the Next wrapper. **160 real route files remain.**

- **Twenty-seventh pass — Orderflow L3 book and live venue snapshot natively in Rust:** Extended `orderflow.rs` with `GET /api/orderflow/l3` (Coinbase public level-3 book normalization/unavailable payloads) and `GET /api/orderflow/live` (Binance/Bybit/OKX/MEXC/Hyperliquid public trades + depth adapters, symbol/venue target resolution). Added `reqwest` to `be-server` dependencies and pure helper test `l3_and_venue_target_helpers_match_contracts`. Deleted the two Next wrappers. **161 real route files remain.** Remaining orderflow: `depth-map`, `options`, `stream`.

- **Twenty-sixth pass — News ingestion status natively in Rust:** Added `GET /api/news/status` to `news.rs`: reads `CronJob` (`news_refresh`), persisted `news_feed_health`, default/stored feeds (74-entry default feed catalog embedded as `news_feeds.json`), and `NewsItem` counts/newest timestamp; reports `failing` feeds. Extended the news integration test. Deleted the Next wrapper. **163 real route files remain.**

- **Twenty-fifth pass — Desktop heartbeat beacon in Rust + browser-install Python passthrough:** Added `GET/POST /api/desktop/session` to `misc.rs` (serialized atomic heartbeat write, tab refcount pruning to 64, inert 204 without env). Added the `/api/search-provider/install` parity rule to Python `/browser/install` and made the Python install route accept an empty body (default `with_deps: true`). Added `desktop_heartbeat_tracks_tabs_and_prunes` test. Deleted the two Next wrappers. **164 real route files remain.**

- **Twenty-fourth pass — Search index and markets directory natively in Rust:** Added `be-server/src/directory.rs` for `GET /api/search/index` (versioned compact universe snapshot with asset-class derivation, 120k cap, real active assets ordered by market cap) and `GET /api/markets` (markets with asset and priced counts). Removed the old partial `/api/markets` be-db alias to avoid overlap. Added integration test. Deleted the two Next wrappers. **166 real route files remain.**

- **Twenty-third pass — `/api/llm/active` corrected and retired from Next:** Added `be-server/src/llm.rs` with `POST /api/llm/active` matching `setActiveModel` (provider registry validation, base-URL normalization, `provider` field instead of the old `providerId`, `apiKey: ""`, optional `connectionId`, `Using <model>` response) and always mount it. Removed the older partial handler from the settings router (leaving setup/settings gated) and updated the settings test to compose the new router. Deleted the Next wrapper. **168 real route files remain.**

- **Twenty-second pass — Auth endpoints ported to Python + front-door parity rule:** Added `python/harness/routers/auth.py` implementing `/auth/{me,setup,login,logout}` over `.black-eclipse/auth.db` (same `scrypt$N$salt$hash` format, HS256 JWT cookie, server-side session hash, 7-day TTL, auth-config resolution and first-run setup refusal). Mounted in `harness.main`; added `/api/auth` to `rust/route-parity.json`; added `python/tests/test_auth_api.py`. Deleted the four Next auth route wrappers. **169 real route files remain.**

- **Twenty-first pass — News alert policy, notification archive and connector presets natively in Rust:** Added `news.rs` (`GET/POST /api/news/alerts/policy` with defaults/clamping and quiet-hours merge), `notifications.rs` (`POST /api/notifications` batch normalisation + idempotent `INSERT OR IGNORE` archive), and `connectors.rs` (`GET /api/data-sources/presets` with the LSE preset and install state derived from `DataConnector` rows). Added one integration test per module. Deleted the three corresponding Next route wrappers. **173 real route files remain.**

- **Twentieth pass — Alert history/live/channels natively in Rust + health wrapper retired:** Added `be-server/src/alerts.rs` for `/api/alerts/history` (unified AppNotification/PriceAlertEvent archive query with filters/paging), `/api/alerts/live` (watches/events/in-app notices) and `/api/alerts/channels` GET/POST (SystemConfig `alert_channels`, merged channel config, honest configured status). Added integration test. Deleted those three Next wrappers plus the redundant `src/app/api/health` route + test (the native `be-server` health handler is equivalent). **176 real route files remain.**

- **Nineteenth pass — Chat session workspace natively in Rust:** Extended `be-server/src/chat.rs` with `/api/chat/session` GET/POST/DELETE: session listing with file metadata and provenance, base64 upload validation (8MB cap, 20 context-file limit, safe names), context-character measurement for text files, and file deletion with provenance cleanup. Added upload/list/delete assertions to the chat integration test. Deleted the corresponding Next route wrapper. **180 real route files remain.**

- **Eighteenth pass — Chat checkpoints, notebook, session file/clone natively in Rust:** Added `be-server/src/chat.rs` implementing `/api/chat/checkpoints` (GET/POST/DELETE with snapshot validation, 2MB cap and 50-checkpoint pruning), `/api/chat/notebook` (GET/POST with cell/artifact/figure normalization and size caps), `/api/chat/session/file` (safe-name download) and `/api/chat/session/clone` (context-only copy with provenance sidecar merge), preserving session-root validation. Added three tests. Deleted the four corresponding Next route wrappers. **181 real route files remain.**

- **Seventeenth pass — Broker attribution rules + agent status/activity natively in Rust:** Added `/api/journal/broker/rules` (GET/POST) and `/api/journal/broker/rules/{id}` (DELETE) to `be-server/src/journal.rs` over `BrokerAttributionRule`, matching matcher validation, tag-name parsing and ordering. Added `be-server/src/agent.rs` with `/api/agent/status` (resolved provider/model/local/configured from `ModelSettingsService`) and `/api/agent/activity` (ResearchReport/AgentRun/ResearchFinding from JDDS, counts and refusals). Added `agent_status_and_activity_contracts` test. Deleted the four corresponding Next route wrappers. **185 real route files remain.**

- **Sixteenth pass — Journal CRUD natively in Rust:** `be-server/src/journal.rs` ports 12 journal routes over `jdds.db`: profile GET/PATCH, account list/create/update/delete, strategy list/create (with rules), setup/tag list+upsert, free-form entry list/create/update/delete, trade screenshot list/create/delete, trade executions and broker fills listings. Matches Prisma JSON shapes, guest-profile resolution, ownership checks and refusals when auth is required. Added `journal_crud_round_trip` test. Deleted the 12 corresponding Next route wrappers. **189 real route files remain.**

- **Fifteenth pass — More Python-proxied wrappers retired + static routes in Rust:** Added verified Python parity rules `/api/onboarding`, `/api/autonomy`, `/api/evaluations` and `/api/skill-executions` (with a matching `DELETE /skill-executions/{run_id}` alias in Python returning the retired route's `{success, cancelled}` contract). Added `be-server/src/misc.rs` for the static `/api/markets/global` empty-overview and dev-only `/api/dev/cache-reset` Clear-Site-Data routes. Deleted the seven corresponding Next route wrappers. **201 real route files remain.**

- **Fourteenth pass — Charts layout/templates natively in Rust + complete-module mount isolation:** `be-server/src/charts.rs` ports `/api/charts/layout` and `/api/charts/templates` (GET/PUT) over `SystemConfig` with the strict layout/template normalizers (panes, studies, indicators, tools, pane tree, template migration). Added SQLite round-trip and malformed-payload tests. Split route mounting in `be-server`: fully ported modules (Bots, charts, orderflow, tables, theses, workflows, model-settings) always mount even with a Next fallback, while legacy partial `/api/*` aliases and the settings/secrets/workspace routes stay gated behind `BE_ENABLE_NATIVE_API_ALIASES` / no-fallback. Removed `BE_ENABLE_NATIVE_API_ALIASES=1` from `desktop-server.js` so partial aliases no longer shadow unported Next routes during the strangler-fig phase. Deleted the two Next chart wrapper files. **208 real route files remain.**

- **Thirteenth pass — User data tables natively in Rust + dead Python-proxied wrappers removed:** `be-server/src/tables.rs` ports `/api/tables` (list/create) and `/api/tables/{id}` (read/update_meta/update_columns/add_row/update_row/delete_row/delete) over `DataTable`/`DataTableRow` with column/value validation and the same JSON shapes. Added `tables_crud_and_rows_round_trip` and `parse_columns_assigns_ids_and_fallbacks` tests. Added Python parity rule `/api/market/history` (verified pure passthrough to Python `/market/history`). Deleted the now-redundant Next wrapper trees: all 31 `src/app/api/code/**` routes (already proxied by the `/api/code` rule), `src/app/api/market/history` (2), and `src/app/api/tables` (2). **210 real route files remain.**

- **Twelfth pass — Orderflow studies natively in Rust:** `be-server/src/orderflow.rs` ports `/api/orderflow/capabilities`, `depth`, `trades`, `ingest`, `footprints`, `tape`, `tpo` and `profile` directly over `TradeTick`/`DepthSnapshot` rows in `jdds.db`, mirroring the TS tick math (FNV-free fixed-point tick rounding, footprint bucketing, ladder/value-area, TPO periods, volume profile), JSON shapes, dedupe/ingest caps and unavailable reasons. Added `orderflow_ingest_and_studies_round_trip` plus ISO timestamp round-trip tests. Deleted those eight Next route files; remaining orderflow routes are external-venue/stream/depth-history (`depth-map`, `l3`, `live`, `options`, `stream`). **245 real route files remain.**

- **Eleventh pass — Graph Studio workflow documents natively in Rust:**
  `be-server/src/workflows.rs` implements `/api/workflows` (list/create with
  validated or freshly generated IR), `/api/workflows/{id}` (read any version /
  append-only save / delete) and `/api/workflows/{id}/versions` over
  `Workflow` + `WorkflowVersion`, matching the FNV-1a content hash and camelCase
  JSON contract. Added `workflow_crud_and_versions_round_trip` test. Deleted the
  three Next route files; subroutes (`generate`, `runs`, `schedules`,
  `trigger`, `webhooks`) remain until their execution/trigger logic lands.
  **253 real route files remain.**

- **Tenth pass — Rust front door is now the desktop default:**
  `scripts/desktop-server.js` defaults to launching `be-server` on the public
  channel port whenever a `be-server` binary and `dist-spa/index.html` exist
  (repo release/debug build or packaged root), with the legacy Next server on
  an internal free loopback port as `BE_FALLBACK_URL` and
  `BE_ENABLE_NATIVE_API_ALIASES=1` so native routes take precedence. Liveness
  checks accept the Vite SPA shell (`id="root"` / `/assets/`). Verified live on
  port 3199: Rust `/api/health` returned `ok`, `/api/harness/commands` served
  through the Next fallback (`fallback_hits: 4`), and `/` served the Vite SPA.
  Deleted the now-native `theses` (4) and `bots/state|messages|rooms` (3) Next
  route files. Packaging and the Tauri shell bootstrap still need cutover.
  **256 real route files remain.**

- **Ninth pass — model-settings endpoint natively in Rust:**
  `be-server` now serves `GET /api/harness/model-settings` through
  `ModelSettingsService::model_settings_payload` (active + provider-pinned
  credential resolution, vault/env lookup, privacy mode, auth/loopback gate,
  `no-store`), with provider defaults and an unknown-provider `404`. Deleted the
  Next route wrapper and mirrored the endpoint in the transitional catch-all so
  Next fallback stays identical. **+1 route retired; 263 real route files
  remain.**

- **Eighth pass — native Bots-mode JDDS routes:**
  `be-server/src/bots.rs` implements `/api/bots/state/{key}` (GET/PUT with
  stale-write `409` conflict authority and revision increment),
  `/api/bots/messages` (GET/POST/PUT/DELETE for chat/group durable transcript
  logs over `BotChatMessage`/`BotGroupMessage`), and `/api/bots/rooms`
  (GET/PUT/DELETE over `BotRoom` with member/mode/lead validation). Added an
  end-to-end SQLite integration test `bot_state_messages_rooms_round_trip`.
  These native routes are merged when the Rust front door owns the API; the
  Next wrapper files remain until the default cutover.

- **Seventh pass — eclipse-memory proxy wrappers retired:**
  excluded the six TS-only memory-file routes (`/api/eclipse-memory/files*`,
  `/api/eclipse-memory/import/markdown`) from the broad Python proxy rule and
  deleted the other 33 covered `src/app/api/eclipse-memory` route files (all
  served by Python `/eclipse-memory/*` through `be-proxy` or the catch-all).
  **301 / 534 routes retired (56.4%)**; 233 real route files remain.

- **Sixth pass — delete dead Python-covered Next route files:**
  removed every remaining `route.ts` under the Python-covered catch-all groups
  (`a2a`, `advisory`, `agent-presets`, `artifacts`, `canvas`, `chart-tools`,
  `conversations`, `delegations`, `events`, `finance-guardrails`, `ledger`,
  `ml`, `security`, `sod`, `tasks`, `trading`, `ui`, `memory-providers`) plus
  the re-tracked `code` tree. All are served by `rust/route-parity.json`
  directly in Rust or by the transitional catch-all in Next fallback.
  **268 / 534 routes retired (50.2%)**; 266 real route files remain.

- **Fifth pass — agent run entry/stream/receipt routes moved to Rust/Python:**
  `POST /api/harness/runs` now maps to Python `/runs` with a Rust request
  transform (`InjectionKind::RunsRoot`) that builds the `RunRequest` payload
  (`runId`, validated `input`, `agentId`, resolved `modelSettings`, callback
  base/token, and `?background=true` for background starts). Python gains
  `GET /runs/{id}/receipt`; `/api/harness/runs/*` stream/events/receipt paths
  proxy directly. Deleted the remaining `harness/runs` Next routes (root +
  receipt) — **247 total retired**. The transitional Next catch-all special-cases
  `POST /api/harness/runs` through the existing TS `startRun` so Next fallback
  stays identical.

- **Fourth pass — JDDS thesis ledger natively in Rust:**
  `be-server/src/theses.rs` implements `/api/theses` (list/create),
  `/api/theses/{id}` (get/patch/delete with immutable revision snapshots),
  `/api/theses/{id}/evidence` (deterministic health + assumption impact), and
  `/api/theses/{id}/revisions` directly over `jdds.db`, including an end-to-end
  CRUD/evidence/revision test. Native routes are merged when the Rust front
  door owns the API (`include_aliases`); the existing Next route files stay as
  the fallback until the desktop default cutover, at which point they can be
  deleted.

- **Third pass — Graph Studio assets and chart engine routes moved to Python:**
  `graph_assets.py` now accepts browser `multipart/form-data` uploads (field
  `file`) while preserving the raw-body contract, and `charts.py` serves
  `/charts/plotly`. Route rules map `/api/graph-studio/assets|images` to
  `/graph/assets|/graph/assets/images` and `/api/harness/charts`,
  `/charts/code`, `/charts/plotly` to the Python chart router; retired all 6
  `graph-studio` routes and the remaining 3 `harness/charts` routes (charts
  render, code, plotly). The Next catch-all now forwards non-JSON bodies as
  `ArrayBuffer` so multipart uploads stay byte-identical. **+9 routes, 245
  total retired.**

- **Second pass — model-settings resolution moved to Rust:**
  `be-server/src/model_settings.rs` resolves `llm_config` + vault provider keys
  (+ privacy mode, auth headers, coding-model role, context-window rules) into
  the `modelSettings` payload. `be-server` injects it (plus callback base/token
  and code-task defaults) for `POST /api/skills/{id}/execute|evaluate`,
  `POST /api/code/tasks`, and `POST /api/graphs/assist|assist/stream|plan`.
  Retired the last `skills` (`execute`/`evaluate`), `code` (`tasks`) and `graphs`
  route files — **+9 routes, 236 total retired**. The transitional Next
  catch-all mirrors the same injection so Next still serves those paths until
  cutover.

### Hard invariants (do not break during migration)

- **Ownership stays split.**
  - **Rust** owns `jdds.db`, the OS credential vault, desktop
    identity/session, static assets, and the front door.
  - **Python** owns `agent-memory.db` / `eclipse-memory.db`, agents, tools,
    runs, and domain services (ledger, trading, quant, research, etc.).
  - **Next.js** only shrinks; it owns nothing new.
- **No dual writers** of `jdds.db`. Keep SQLite single-owner during transition.
- **No fabricated data.** Missing symbols/data return the honest `UNAVAILABLE`
  contract, matching Next behavior exactly.
- **Secrets never enter SQLite or logs.** OS vault → Rust only; export to
  Python env only at sidecar startup.
- **Never commit `jdds.db` or `.next*` / build output.**
- **Contract parity before deletion.** A batch is not complete until JSON
  shapes, status codes, headers, timeouts, error envelopes, and SSE behavior
  match the Next implementation and are covered by tests.
- **Keep rollback gates until final cutover** (`BE_FALLBACK_URL`,
  `BE_USE_RUST_SERVER`; add a temporary `BE_USE_NEXT_SERVER` only during
  desktop phase, then delete it).
- **Method-level parity matters, not just route files.** One `route.ts` can
  export GET/POST/DELETE handlers; the burn-down must eventually count each
  `(method, URL pattern)` pair, not only files.

---

## 1. Target architecture

```
Tauri shell (Rust)
  └─ be-server (Rust, loopback :3100/:3101)
       ├─ dist-spa/ static Vite SPA (client-side routes, no SSR)
       ├─ Rust-native routes: jdds.db CRUD, secrets, settings, workspace,
       │   git status, updates, auth/session, health, model-config/secret resolution
       ├─ Python proxy: /api/* → sidecar FastAPI (agent runtime + domain APIs)
       └─ PythonSupervisor (auto-spawn, Job Object / process-group cleanup,
                            /health 250ms readiness probe)
```

The Python FastAPI runtime is the only agent loop/domain backend. Rust is the
only process the Tauri shell manages. Node.js remains **development tooling
only** (Vite, Vitest, npm scripts) until/unless the team replaces dev scripts
with Rust/Python equivalents; the *shipped product* must never need Node.

---

## 2. Phase 0 — Baseline, guardrails, and measurement (do first)

Goal: make every later batch measurable and reversible. No route deletion.

### 0.1 Method-level parity inventory
- Extend `scripts/rust-migration-status.js` (already reads
  `rust/route-parity.json` + native Rust `.route("...")` declarations) to:
  - parse exported HTTP methods from each `route.ts` (`GET`, `POST`, `PUT`,
    `PATCH`, `DELETE`, `HEAD`, `OPTIONS`) and report `(method, path)` coverage;
  - classify every route as one of:
    - `python-passthrough` (pure forward, no transformation),
    - `rust-native` (SQLite/secrets/settings/workspace/health/update),
    - `ts-logic` (needs ownership assignment: Python or Rust),
    - `unmapped`;
  - fail a new `npm run rust:parity:gate` when coverage drops or when an
    unverified prefix is added to `rust/route-parity.json`.
- Add a generated report file (or `--json` output in CI) listing every
  uncovered route grouped by owning area. Keep `--json` machine-readable.

### 0.2 Contract snapshot harness
- Add a test/tool that boots the current Next server against a temp/fixture DB
  and records for each route: method, status, content-type, JSON key shapes
  (never secret values), error envelope, and key headers.
- Store fixtures under a dedicated test directory (e.g. `rust/contracts/` or
  `tests/contracts/` — pick one and document it), then run the same cases
  against `be-server`. New Rust/Python routes must pass these before the Next
  `route.ts` is deleted.
- Include SSE cases: chat stream, UI stream, job/run event streams; assert first
  frame, terminal frame, `Last-Event-ID` resume, and abort behavior.

### 0.3 Zero-fallback smoke runner
- Add a script (e.g. `npm run smoke:rust`) that starts `be-server` with
  `BE_AUTO_SPAWN_PYTHON=1` and a deliberately dead `BE_FALLBACK_URL` (so a hit
  is visible and fails), then exercises the core desktop flows:
  - `/api/setup`, `/api/settings`, provider keys via vault, auth/me;
  - workspace files/git status, updates check;
  - chart quote/search, journal read/write, watchlist/alerts;
  - chat send + streaming run, run status, history;
  - skills/code/evolution read paths, workflow list/run stub, memory retrieval;
  - `/api/health` `fallback_hits == 0`.
- Assert the process tree contains no Node/Next process when running the
  packaged/Rust path.

### 0.4 CI/dev gates
- Make these required for every migration PR:
  - `cargo test --manifest-path rust/Cargo.toml --offline`
  - `cargo clippy --manifest-path rust/Cargo.toml --all-targets --offline`
  - `npm run rust:parity`
  - `npm run vite:build`
  - `npx tsc --noEmit`
  - `npm run test` (Vitest + Python + evals)
  - a timed zero-fallback smoke (once 0.3 exists)
- Add a snapshot of package/runtime payload contents to catch accidental
  `node.exe` / `.next` re-introduction in packaging.

### Phase 0 exit gate
- Method-level coverage report exists and matches file-level report for the
  baseline; contract harness can record and replay at least one route per
  ownership category; zero-fallback smoke fails loudly when a route falls back.

---

## 3. Phase 1 — Rust front-door parity (security and behavior first)

**Do this before moving mutating routes.** The Rust front door must enforce the
same policy Next.js enforces in `src/middleware.ts` and `src/lib/api-guard.ts`.
Today's Rust proxy is a skeleton compared to that surface.

### 1.1 Authentication and session gate (port `src/middleware.ts`)
- Recreate middleware behavior in `be-proxy`/`be-server` for every request:
  - cookie read/verify for session token;
  - coarse auth gate before route dispatch when `HARNESS_AUTH` is on;
  - authoritative session-row check (exists, user active) in the owning Rust
    or Python handler, not only in proxy;
  - public allowlist exactly matching current behavior:
    `/login`, `/api/auth/`, `/api/channels/webhook/`, `/api/webhooks/`,
    `/figure`, `/offline`;
  - `/api/**` returns the same 401 JSON when unauthenticated; pages redirect to
    `/login?next=...`;
  - canonical-host redirect behavior if retained (`BE_CANONICAL_HOST`); document
    whether desktop-only means it can be dropped. Current code comments say it
    is inert in desktop, so either port it or delete with a contract test.
- Webhook endpoints (`/api/channels/webhook/*`, `/api/webhooks/*`) must be
  exempt from the session gate but remain authenticated by raw-body HMAC in the
  handler; Rust must preserve the raw request bytes for signature verification.

### 1.2 Cross-site / mutation guard (port `src/lib/api-guard.ts`)
- Port into Rust once, before every `/api/*` handler:
  - reject `Sec-Fetch-Site: cross-site`;
  - body limit: reject declared/received body > 40 MB with `413` and matching
    error code;
  - for POST/PUT/PATCH/DELETE: same-origin / loopback rule, `CRON_SECRET`
    bearer / `x-api-key` exceptions, rate limits for expensive mutations
    (`guardExpensiveMutation` semantics), private/local host checks
    (`isLocalHost`, `deploymentExposure` warnings);
  - exemption order: public webhook prefixes are checked *before* generic
    mutation guard, exactly as today.
- Add Rust unit tests mirroring existing Vitest cases for `api-guard.ts` and
  `middleware.ts`; keep Next tests until middleware is deleted.

### 1.3 Identity JWT and forwarded context
- Implement `X-Harness-Identity` minting (HS256, `HARNESS_AUTH_SECRET`) in the
  Rust front door from local/session auth context. Match the current Next
  payload claims and omission behavior when auth is off.
- Forward exactly the headers Python expects (`X-Eclipse-User`, user identity,
  operator token only on Python routes, never on fallback paths), preserve
  `Last-Event-ID`, strip hop-by-hop headers, keep `Cache-Control: no-store` on
  health.
- Keep the existing guard: `HARNESS_PY_URL` remote split-brain protection and
  never injecting the operator token toward `BE_FALLBACK_URL`.

### 1.4 Error envelope, headers, timeouts, streaming
- Map Python `detail` responses through the same error envelope/shape used by
  Next wrappers (`{ error, code }` plus status mapping). Document all special
  cases as contract fixtures.
- Add response security headers equivalent to `next.config.ts`:
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`,
  `Referrer-Policy: strict-origin-when-cross-origin`,
  `Permissions-Policy: camera=(self), microphone=(self), geolocation=()`,
  HSTS for production/HTTPS behavior.
- Enforce per-route timeout budgets matching today's wrappers (e.g. 45s JSON,
  60s UI/plugins, 150s notebook; SSE streams unbounded). Verify abort actually
  cancels upstream work.
- Preserve SSE zero-buffering, terminal-frame fallback, and event-stream proxy
  behavior in `be-proxy`; add streaming e2e smoke.

### 1.5 Static SPA serving parity
- Serve `dist-spa/` with path-traversal protection, correct MIME types,
  cache-control/immutable hashed assets, `index.html` fallback for client-side
  routes, public dir assets/fonts/backgrounds/sounds, correct 404 semantics
  (mirror current Next public behavior without exposing `.next` internals).
- Ensure `/offline` and service-worker behavior still work when the server is
  down; verify pre-paint theme/setup scripts in `index.html`.

### 1.6 Native settings/secret/config routes
- Verify the existing native routes (`/api/setup`, `/api/settings`,
  `/api/llm/active`, `/api/provider-keys`, `/api/auth/me`,
  `/api/settings/privacy`, `/api/workspace/*`, `/api/git/status`,
  `/api/updates`, `/api/health`) match Next contract tests 1:1; add missing
  methods (`POST/DELETE`, validation, error shapes).
- Confirm `BE_ENABLE_NATIVE_API_ALIASES` gating does not hide required routes
  in the final cutover and document why the flag can be removed.

### Phase 1 exit gate
- Contract harness passes for security/auth/mutation/header/error cases on
  `be-server`; zero-fallback smoke covers auth-on and auth-off modes; no
  operator token or secret leaks to fallback/upstream logs.

---

## 4. Phase 2 — API route burn-down (534 → 0 Next-only routes)

Work in small batches: **one group per batch**, adding routes to Rust or Python,
verifying with contract tests, then deleting the Next `route.ts` files for that
group. Never add a prefix to `rust/route-parity.json` until the Next handler is
confirmed to be a pure passthrough to the same Python path (or the documented
rewrite has tests).

### Standard batch recipe (repeat per group)
1. List every `(method, path)` in the group; classify from Phase 0 report.
2. For pure passthroughs: add/verify Python endpoint and add rule to
   `rust/route-parity.json` (`prefix`, `exact`, `strip`, `prepend`, `exclude`
   as needed; exclude subpaths that are not passthroughs).
3. For Rust-native CRUD: add `sqlx` queries/routes under `be-db` / `be-server`
   with an integration test against a temporary SQLite DB using Prisma column
   names and identical JSON shapes.
4. For TS-logic routes: move orchestration to Python (recommended when it is
   agent/domain logic) or Rust (desktop/session/update logic); **no logic stays
   in Next**.
5. Add contract tests comparing Next baseline fixture vs new owner.
6. Delete the covered `src/app/api/**/route.ts` files, run `cargo test`,
   `cargo clippy`, `npm run rust:parity`, `npx tsc --noEmit`, relevant Vitest /
   Python suites, and timed zero-fallback smoke against `be-server`.
7. Update `rust/route-parity.json` + docs only where contracts/architecture
   changed; record in `docs/CHANGELOG.md`.

### Wave A — pure Python passthrough groups (fastest, lowest risk)

As of 2026-12-21 the largest remaining groups are:

| Group | Remaining route files | Action |
| --- | --- | --- |
| `harness` | 64 / 70 | Split: pure proxies first (plugins/notebook/projects/gallery already mapped; remaining read-only routes, memory/search/mcp/grants), then chat/run orchestration (Wave B) |
| `evolution` | 51 / 51 | Most already back onto Python `routers/evolution*.py`; verify payload shaping/queries then add prefixes or explicit per-path rules |
| `skills` | 31 / 31 | Verify Python `skills.py`/bundle endpoints; add passthroughs |
| `code` | 31 / 31 | Verify Python `code.py`; separate streaming/SSE from plain JSON |
| `learning` | 8 / 8 | Map to Python `learning.py` |
| `workflows` | 8 / 8 | Persistence/trigger routes need Rust/Python ownership; pure list/get can move first |
| `graph-runs` | 7 / 7 | Map to Python graph runtime endpoints |
| `graph-studio` | 6 / 6 | Assets/content routes (streaming/binary needs contract tests) |
| `sessions` / `session-search` / `learning-review` | 5 / 4 / 4 | Pure passthroughs after contract check |
| `skill-bundles` | 5 / 5 | Python skills bundle endpoints |
| `data-sources` | 5 / 5 | Test/install/presets/candles: some call external providers (Wave D) |
| `graphs` / `bots` | 4 / 4 each | Verify Python graph/bots endpoints; Prisma-backed bot state excludes until Wave C |
| `chat` | 7 / 7 | Not pure passthrough: needs LLM config resolution, validation, history, SSE fallback (Wave B) |
| `agent` | 6 / 6 | Preset/diagnostics; move to Python (Wave B) |
| `investor-eye` | 26 / 26 | Domain computation in Python (Wave D) |
| `orderflow` | 13 / 13 | Domain computation/stream in Python (Wave D) |
| `journal` | 28 / 28 | Prisma/JDDS CRUD → Rust `be-db` (Wave C) |
| `workspace` | 12 / 13 | Remaining file/folder mutations → Rust (Wave C) |
| `economics` | 5 / 5 | Python economics/domain endpoints (Wave D) |
| `news` | 4 / 5 | Remaining CRUD/refresh → Rust `be-db` or Python as fits |

(Exact counts come from `npm run rust:parity`; re-run before starting each
batch because counts change as routes land.)

### Wave B — TS orchestration and streaming → Python (or Rust for desktop)
- **Chat / run creation / streams**: `chat` (7), `harness/chat*`,
  run creation, model-runtime/model-settings/model lists, provider-key
  resolution into sidecar env and hot rotation. Move orchestration into the
  Python run service; Rust forwards with zero transformation.
- **Workflow/automation triggers** (`workflows/*/trigger`, schedules,
  webhooks, `cron/*`, `workflow-webhooks`, `workflow-schedules`): webhook HMAC
  verification + schedule tick ownership in Python/Rust; persistence in Rust
  (`be-db`) or Python per ownership table, no dual writer.
- **Voice**: transcription stays Python (`transcription.py`), config route
  moves to Python; `video` streaming/binary routes verify positive.
- **Agent diagnostics/test routes** → Python.
- **Model/LLM config**: Rust owns secret vault export; verify hot key rotation
  reaches the Python process without restarting the front door.

### Wave C — Prisma/JDDS-backed CRUD → Rust `be-db` / `be-server`
Target groups and requirements:
- `journal` (28), `tables`, `goals`, `theses`, `stocks`, `markets`, `quote`,
  `indices`, `alerts`, remaining `news`, remaining `workspace`,
  `chat` transcripts/sessions if stored in JDDS, workflow/schedule/webhook
  persistence tables, settings/auth/llm remnants (only if still DB-backed).
- Use `sqlx` against `jdds.db` with Prisma-compatible column names and existing
  JSON response shapes (camelCase mapping where Next did it).
- No schema change without a migration; keep schema source of truth
  `prisma/schema.prisma` until a deliberate migration decision (dev-only Prisma
  CLI can stay for generation if it does not ship).
- Each port gets integration tests on a temp SQLite DB (WAL, foreign keys,
  busy timeout) and contract comparison against the Next response.
- Keep mutations transactional; enforce the same validation/error codes;
  preserve honest `UNAVAILABLE` 404 behavior for missing symbols/records.
- Add authorization/session checks inside handlers.

### Wave D — domain reads and TS data bridges → Python (preferred) or Rust
- `investor-eye` (26), `orderflow` (13), `economics` (5), `research-data`,
  `research`, `backtest`, `portfolio`, `commodities`, `forex`, `fundamentals`,
  `factors`, `regime`, `heatmap`, `price-history`, `symbols`, `charts/*`,
  `harness/data`, `harness/charts/*`, `harness/financial/providers`,
  `harness/market/*`, `data-sources/*`, `market`, `quote`, `indices`, `stocks`
  reads that call providers.
- Python owns the data/quant/retrieval engines; make these Python routes and
  delete Next wrappers. Do not keep a Node data bridge in the shipped app.
- Preserve provenance labels: MCP/external results must never be labeled
  Eclipse-verified; unavailable data remains explicit `UNAVAILABLE`.
- Streaming/chart-binary responses need contract fixtures (content type,
  caching, range behavior if any).

### Wave E — desktop/session/update/dev/health/settings
- `desktop/*`, `updates` + `updates/apply`, `dev/*`, `runtime/*`, `health`,
  `auth/*`, `setup`, `settings/*`, `provider-keys`, `workspace/*`,
  `git/status`: all Rust-native. Complete missing methods and remove the
  opt-in gating before cutover.
- `terminal` / `fabric` / `events` / `canvas` / `delegations` / `artifacts`:
  verify existing proxy mappings handle websockets/SSE if applicable;
  otherwise add explicit Rust rules with contract tests.
- `security`, `finance-guardrails`, `advisory`, `trading`, `a2a`, `ml`,
  `ledger`, `sod` are already mapped — add method/edge-case contract tests and
  clean up remaining exclusions (`/api/ui/stream`, `/api/bots/diagnostics`,
  bot Prisma routes, etc.).

### Phase 2 exit gate
- `npm run rust:parity` reports **534 / 534 route files covered** (or every
  unported file deleted with its replacement tested) and method-level coverage
  is 100%.
- Zero-fallback smoke passes with `fallback_hits == 0`.
- Remaining `next/server` imports are only in files scheduled for deletion in
  Phase 3 (no live route handlers remain).

---

## 5. Phase 3 — Frontend: Vite SPA becomes the only UI build

1. **Finish route/page parity** for the root `/` (`StockChat`) and all 9
   standalone routes: `/alerts`, `/app-view`, `/events`, `/fabric`, `/figure`,
   `/login`, `/recovery`, `/theses`, `/terminal`. Verify:
   - client-side navigation + refresh on every route returns `index.html`;
   - query/hash handling (`/terminal?session=&shell=`), auth redirects,
     `/login?next=...`, `/offline`;
   - pre-paint theme/setup scripts in `index.html` match `layout.tsx`;
   - `public/` assets, fonts, KaTeX, backgrounds, sounds, branding;
   - error boundaries, chunk reload guard, service worker, offline banner.
2. **Remove Next-only imports**:
   - replace the 18 `next/dynamic` with `src/lib/compat/next-dynamic.tsx` (or
     `React.lazy` + `Suspense`) — verify every lazy component loads in Vite;
   - replace the 1 `next/headers` usage in `src/lib/journal/owner.ts` (move
     ownership resolution to Rust/Python or client-provided context);
   - relocate page components currently under `src/app/**/page.tsx` into a
     Vite-owned directory (e.g. `src/spa/routes/` or `src/screens/`) so no
     Next App Router conventions remain;
   - delete/relocate `src/lib/auth/handlers.ts`, `src/lib/harness/python-proxy.ts`
     and other `*-server.ts` helpers that only existed to adapt Next's
     `NextResponse` to browsers.
3. **Delete Next page plumbing**: `src/app/layout.tsx`, `src/app/page.tsx`,
   `src/app/api/`, `src/app/**/route.ts`, `src/app/**/page.tsx` once all
   components are moved; `src/middleware.ts` (replaced by Rust gate);
   `next.config.ts`, `next-env.d.ts`, `.next*` dirs/pinning/scripts.
4. **Test conversion**: Vitest tests that import `next/server` (`middleware.test.ts`,
   route tests) must be rewritten against the Rust contract tests or removed
   with equivalent Rust coverage; keep Python and frontend suites green.
5. **Dev loop**: `npm run vite:dev` proxies `/api` to `be-server` on the dev
   channel port; `BE_USE_RUST_SERVER=1` + Vite is the default dev workflow.
   Replace `desktop:live` Node/Next bootstrap with Vite + `be-server`.

### Phase 3 exit gate
- `npm run vite:build` is the only UI build; `npm run build` no longer invokes
  `next build`; no `next/*` imports remain under `src/`; no `.next*` directory
  is needed to run the app.

---

## 6. Phase 4 — Desktop shell and process supervision cutover

1. **Default boot to Rust**: change `desktop/src-tauri/src/main.rs` to launch
   bundled/`release`/`debug` `be-server(.exe)` by default with
   `BE_AUTO_SPAWN_PYTHON=1`; keep a temporary `BE_USE_NEXT_SERVER=1` escape
   hatch only until the phase gate passes, then delete it and `find_node()` +
   Node error text.
2. **Root resolution**: resolve app root by finding `be-server` +
   `dist-spa/index.html` + `python/harness/` (packaged layout and repo layout),
   not `scripts/desktop-server.js`.
3. **Port remaining `scripts/desktop-server.js` responsibilities to Rust**:
   - channel/data-dir env (`scripts/lib/channels.js` semantics → `be-core`);
   - single-instance lock/owner marker, owned-server respawn, port
     attach/conflict identity checks, `@@BE:ATTACH@@` / `@@BE:CONFLICT@@` /
     `@@BE:ERROR@@` / `@@BE:READY@@` protocol;
   - immutable build pin for `dist-spa` (copy/promote rather than serving a
     mutable build dir), build ID/hash readback;
   - `db-guard` / backup scheduling, personal-data wipe, data fallback dir;
   - `/api/health` and `/api/updates` watchdogs with the existing timing
     budgets; graceful shutdown that kills the Python sidecar and descendants
     (Windows Job Object already; add Unix process groups).
4. **Desktop shell scope cleanup**: the Tauri shell now owns `be-server`; keep
   its window/tray/keep-warm/prefs/single-child responsibilities and remove
   Node-specific scope comments/code.
5. **Cross-platform checks**: verify paths, sidecar names, process-group kill,
   loopback binding, `CREATE_NO_WINDOW` equivalents on Windows, macOS, Linux.
6. **Dev/promote scripts**:
   - `desktop:refresh` = `npm run vite:build` + `cargo build --release` for
     `be-server`/Tauri + promote `dist-spa` + restart;
   - `desktop:build:dev`, `desktop:build:dev-shell`, `desktop:promote`,
     `desktop:rollback` operate on Rust/Vite artifacts, not `.next`;
   - `desktop:live` uses Vite HMR + `be-server`.

### Phase 4 exit gate
- Default packaged/desktop launch has **zero node process** in its process
  tree; `BE_USE_RUST_SERVER` and `BE_USE_NEXT_SERVER` flags are removed;
  `scripts/desktop-server.js` is no longer referenced or shipped.

---

## 7. Phase 5 — Packaging, updates, CLI

1. **Payload** (`scripts/desktop-payload.js`, `desktop-package.js`,
   `desktop-installer.js`, `desktop-bundle.js`, `release-build-zip.js`):
   package `Black Eclipse.exe`, `be-server(.exe)`, `dist-spa/`, bundled Python
   runtime + `python/harness/`, plus required data schema/seed assets. Do **not**
   ship `node.exe`, `.next*`, `server.js` standalone, or `node_modules` needed
   only by Next.
2. **DB/schema/seed on install**: audit every install-time Node script
   (`prisma db push`/seed scripts under `scripts/lib/seed-db.js` if invoked by
   the installer). Move schema creation/seed to Rust (`be-db`/`be-cli`) or
   Python; keep `postinstall`/`setup-python.js` dev-only. Clean install on a
   machine with **no Node.js installed** must populate `jdds.db` and start.
3. **Updates** (`scripts/update.js`, `update-apply.js`, `update-sign.js`,
   `update-keys.js`, `scripts/lib/build-artifact.js`):
   - release artifact is the Rust/Vite payload (signed manifest), not a compiled
     `.next`;
   - update check/verify/apply works from the shipped app without Node —
     port to Rust (`be-cli`) or invoke bundled Rust binary; preserve signature
     verification and rollback behavior;
   - `scripts/update.js` may remain a dev-maintenance wrapper only if unused by
     the shipped runtime; otherwise port it.
4. **CLI**: replace `bin/black.js` / `scripts/eclipse.js` shipped paths with
   `be-cli` (`open`, `doctor`, `status`, `channels`, `update`, `backup`,
   `restore`); keep `black eclipse` / `start` / `proxy` honest exit-1 messages
   per AGENTS.md. Keep `black` dev command only if it delegates to the Rust
   binary; never require Node at runtime.
5. **Packaging tests**: assert payload contents have no `node*.exe` /
   `.next` / Next `server.js`; run installer smoke on Windows and CI Linux/macOS
   jobs; refresh SBOM/THIRD-PARTY-NOTICES and size budget as runtime deps change.

### Phase 5 exit gate
- Release zip/installer contains no Node binary and no Next standalone output;
  install + update + rollback + first-run onboarding pass on a clean machine
  without Node installed.

---

## 8. Phase 6 — Removal, docs, final gates

### Delete
- `src/app/api/**` (must already be empty/covered), `src/app/**` Next pages/layouts,
  `src/middleware.ts`, `next.config.ts`, `next-env.d.ts`, `.next*` dirs and
  build pinning code, `scripts/desktop-server.js`, Next-specific helpers in
  `scripts/lib/server.js`, `scripts/desktop-payload.js` Next standalone path.
- Dependencies: `next`, `eslint-config-next`, Next-only packages; remove Prisma
  client/runtime from shipped path if no TS server code remains (keep dev-only
  tooling only if explicitly needed and documented; prefer removing).
- Next scripts/env: `next build`, `next start`, `next dev`, `NEXT_DIST_DIR`,
  `BE_STANDALONE`, telemetry flags in shipped paths.

### Update docs (required by AGENTS.md)
- `docs/ARCHITECTURE.md` (front door/harness placement, foundations),
- `docs/DATA-FLOW.md` (request path now Tauri → Rust → Python),
- `docs/environments.md` (dev live loop, build artifacts, no `.next`),
- `docs/desktop-app-plan.md`, `docs/DEPLOYMENT.md`, `docs/QUICKSTART.md`,
- `rust/README.md`, `docs/NAVIGATION.md`, `docs/CHANGELOG.md`,
- record the retirement decision in `docs/DECISIONS.md` / `skills/ARCHITECT.md`
  if not already captured; keep any ADR numbering rules.

### Final definition of done (all must hold)
- [ ] `npm run rust:parity` reports **534/534 (100%)** route files covered (or
      replacements tested and Next files deleted), and method-level parity is
      100%.
- [ ] `fallback_hits == 0` across the full desktop smoke suite: chat
      send/stream, settings, onboarding, workspace, journal, charts, bots,
      memory, terminal, skills, evolution, workflows/triggers, updates.
- [ ] `be-server` serves `dist-spa/` with **zero `next` processes and zero Node
      processes** in the process tree.
- [ ] `cargo test --manifest-path rust/Cargo.toml --offline` passes (with
      contract tests for every batch); `cargo clippy --all-targets --offline`
      clean.
- [ ] `npx tsc --noEmit` passes; Vitest/Python/eval gates pass.
- [ ] Clean install on a machine with no Node.js works; installer/payload has
      no `node.exe`, `.next`, or Next standalone `server.js`.
- [ ] Updates check/verify/apply and rollback work from the rust-only app.
- [ ] `next`, `next.config.*`, `src/middleware.ts`, `.next*`, Next deps, and
      `scripts/desktop-server.js` are deleted from the runtime/packaging path.
- [ ] Docs updated and `docs/CHANGELOG.md` records the cutover.

---

## 9. Recommended execution order and dependencies

| Step | Work | Depends on | Gate |
| --- | --- | --- | --- |
| M0 | Phase 0 guardrails + method-level parity + contract harness + zero-fallback smoke | — | parity gate + smoke fails on fallback |
| M1 | Phase 1 Rust front-door parity (auth/session, mutation guard, identity JWT, errors, timeouts, static serving) | M0 | contract tests + auth smoke |
| M1b | Native settings/secrets/workspace/health contract completion | M1 | zero-fallback reads |
| M2a | Wave A pure passthroughs (harness reads, evolution, skills, learning, sessions, graph-runs, etc.) | M1 | parity ≥ 50%, no new fallback |
| M2b | Wave B orchestration/streaming (chat/runs/models, workflows triggers, voice) | M1, M2a patterns settled | chat SSE + run smoke |
| M2c | Wave C JDDS CRUD → `be-db` (journal, investor-eye/orderflow persistence, workspace mutations, etc.) | M1 | `be-db` integration + contract tests |
| M2d | Wave D domain/data-bridge reads → Python | M1 | parity ≥ 85% |
| M2e | Wave E native desktop/update/runtime/auth remnants; delete covered Next route files | M1–M2d | parity 100% files + methods, fallback_hits 0 |
| M3 | Vite SPA page parity + remove `next/*` imports; delete Next UI plumbing | M2 (agents/data contracts settled) | `vite:build` only, no `next/*` |
| M4 | Desktop shell defaults to `be-server`; port bootstrap/supervision; remove Node spawn | M2, M3 | packaged launch tree has no Node |
| M5 | Packaging/updates/CLI/installer without Node; clean-machine test | M4 | clean install no Node |
| M6 | Delete Next deps/config/scripts; docs + final gates | M3–M5 | full definition of done |

**Parallelization:** Waves A and D (Python passthrough/domain) can progress in
parallel once M1 is stable; Wave C (Rust DB) can progress in parallel with
Python waves using strict ownership boundaries; Phase 3 UI route parity can
start once the page/API client surface is frozen, but deletion of `next/*`
imports must wait until the moved pages/components stop relying on Next router
or server helpers. Phase 4 shell changes can be developed behind
`BE_USE_RUST_SERVER=1` in parallel, but the default cutover happens only after
M2 + M3 gates.

**Effort shape:** the API burn-down (Phase 2) is the dominant cost: ~446
uncovered route files across ~15 large groups. Pure passthroughs are mechanical
(rule + contract tests); JDDS CRUD and orchestration/streaming need real
implementation and security review. Do not start packaging/removal work until
the smoke gates are green; bundling early would only mask fallback routes.

---

## 10. Risks, rollback, and controls

- **Silent contract drift**: every moved route needs a baseline contract
  fixture recorded before porting and replayed against the new owner.
- **Security regression**: port `api-guard`/middleware and identity minting in
  Phase 1, before any mutating route moves; test cross-site, oversized-body,
  webhook-HMAC-exempt, and operator-token-not-forwarded cases.
- **SQLite dual-owner corruption**: keep `jdds.db` Rust-only and memory DBs
  Python-only; no dual writers; use single-owner integration tests with temp
  DBs.
- **SSE/streaming breakage**: chat/UI streams have separate framing/timeout
  behavior; add explicit stream tests before deleting Next streaming wrappers.
- **Platform differences (Windows/macOS/Linux)**: process cleanup, sidecar
  naming, path resolution, and installer payload need tests on each target;
  Windows Job Object is not portable.
- **Build/memory pressure**: Vite build replaces multi-GB Next/Turbopack build
  complexity; remove `.next` cache/pinning and keep `vite:build` memory/CI
  budgets measured.
- **Rollback**: until M6 keep `BE_USE_RUST_SERVER` opt-in and
  `BE_FALLBACK_URL` escape hatch; add a temporary `BE_USE_NEXT_SERVER` during
  M4 if needed, delete both escape hatches and fallback code only after the
  zero-fallback gate passes.
- **Scope creep**: do not add new features to Next route handlers during
  migration; new endpoints go directly to the final owner (Rust or Python), and
  Next files are deleted as their groups complete.
