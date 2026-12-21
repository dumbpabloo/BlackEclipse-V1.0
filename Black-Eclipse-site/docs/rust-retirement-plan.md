---
title: Retiring Next.js and the Node runtime — detailed migration plan
status: Current
last-verified: 2026-12-20
---

# Retiring Next.js and the Node runtime

The shipped desktop app currently runs **Node.js + Next.js** as its front door
(`scripts/desktop-server.js` → `next start` / standalone `server.js`), with
Python as the agent/domain sidecar and Rust as an opt-in backend
(`BE_USE_RUST_SERVER=1` → `be-server`). The goal is **no Node.js runtime and no
Next.js process in the shipped app**: the Tauri shell owns a native Rust
`be-server`, which serves the Vite React SPA and the API, supervises Python, and
owns `jdds.db` + OS secrets.

This plan is ordered so each phase is shippable and verifiable with
`fallback_hits == 0` as the hard gate.

## 0. Current baseline (measured 2026-12-20)

| Piece | State |
| --- | --- |
| Native Rust backend | `be-server` (Axum, 3.93 MB release, ~7.58 MB working set) with `be-core`, `be-db`, `be-secrets`, `be-supervisor`, `be-proxy`, `be-cli` |
| Rust-native API routes | 34 route patterns in `be-db` / `be-secrets` / `be-server` (`/api/db/*`, top-level DB aliases, `/api/provider-keys`, `/api/auth/me`, `/api/setup`, `/api/settings`, `/api/llm/active`, `/api/settings/privacy`, `/api/workspace/*`, `/api/git/status`, `/api/updates`, `/api/health`) |
| Python proxy rules | 25 rules in `rust/route-parity.json` — the single source of truth consumed by `be-proxy` |
| Next.js API routes | 532 `route.ts` files; **88/532 (16.5%) covered** by Rust today (`npm run rust:parity`) |
| Frontend | Vite SPA exists in `src/spa/` (`npm run vite:build`, ~5,896 modules); Next.js remains the served default |
| Desktop front door | `desktop/src-tauri/src/main.rs` launches `scripts/desktop-server.js` by default; `BE_USE_RUST_SERVER=1` opts into `be-server` |
| Tooling | `npm run rust:parity` is the burn-down gate; `rust/route-parity.json` is the route table |

### Newly landed in this step

- `rust/route-parity.json` replaces the hardcoded prefix list in `be-proxy` and
  adds verified passthroughs: conversations, tasks, events, eclipse-memory,
  memory-providers, artifacts, chart-tools, delegations, channels, automations,
  agent-presets (`→ /agents`), canvas (`/api/canvas → /canvas/artifacts`), UI
  (excluding `/api/ui/stream`), and the harness plugin/notebook/projects/gallery
  proxies.
- Native `GET /api/health` in `be-server` matching the Next liveness contract
  (the Tauri watchdog probes this route; without it the opt-in Rust front door
  fails the shell watchdog).
- `scripts/rust-migration-status.js` (`npm run rust:parity`) reports covered
  routes and top groups still on Next.js.

## 1. Target architecture

```
Tauri shell (Rust)
  └─ be-server (Rust, loopback :3100/:3101)
       ├─ dist-spa/ static Vite SPA (client-side routes, no SSR)
       ├─ Rust-native routes: jdds.db CRUD, secrets, settings, workspace,
       │   git status, updates, auth/me, health, model-config/secret resolution
       ├─ Python proxy: /api/* → sidecar FastAPI (agent runtime + domain APIs)
       └─ PythonSupervisor (auto-spawn, Job Object cleanup, /health 250ms probe)
```

Ownership stays strict:

- **Rust** owns `jdds.db`, the OS credential vault, desktop identity/session,
  static assets, and the front door.
- **Python** owns `agent-memory.db` / `eclipse-memory.db`, agents, tools, runs,
  and domain services (ledger, trading, quant, etc.).
- **Next.js** progressively shrinks to zero and is then deleted.
- **Node.js** is removed from the installer/runtime; developer tooling (Vite,
  Vitest, scripts) may still use Node until Phase 6 replaces it.

## 2. Phase 1 — API parity burn-down (532 → 0 Next-only routes)

Work the groups in dependency order. Every batch:

1. Confirm the Next handler is a pure passthrough or note its transformations.
2. Add/verify the Python endpoint (or Rust route) and its contract test.
3. Add the rule to `rust/route-parity.json` or a Rust route.
4. Run `cargo test --manifest-path rust/Cargo.toml`, `npm run rust:parity`.
5. Run a live zero-fallback smoke against `be-server`.

### 1A. Pure Python passthroughs (~300 of 532 routes)

These Next handlers already forward to Python; verify wrappers for response
shapes/guards, then add rules. Priority groups:

- `harness` (70): runs, chat/stream, models, model-runtime, mcp, workflows,
  annotations, grants, usage, search, shares, runtime/restart. Chat/stream and
  run creation need special handling (checklist below), while read-only and
  already-direct groups can move immediately.
- `evolution` (51): routes already back onto Python `routers/evolution*.py`;
  verify each Next wrapper's payload shaping and add rules.
- `skills` (31), `code` (29), `eclipse-memory` (39 — most already mapped via
  the new prefix), `learning` (8), `workflows` (8), `graph-runs` (7),
  `graphs` (4), `skills` bundles/executions (5+2), `learning-review` (4),
  `session-search` (4), `sessions` (5), `scraper` (3), `scheduler/cron` (3),
  `workflow-schedules`/`webhooks` (4), `memory-providers` (3), `data-sources`
  (5), `ml` (already mapped), `skills` etc.
- `chat` (7) and `harness/chat*`: these are not pure passthroughs — they resolve
  the active LLM config, validate run input, assemble history, and relay SSE
  with terminal-frame fallback. Port the orchestration into Rust or Python
  (recommended: Python run-service owns it; Rust forwards with no transformation)
  before adding the rule.
- `harness/model-runtime/*` + `harness/models` + `harness/model-settings`:
  need provider-key resolution from the Rust vault into the Python sidecar env
  (already exported at startup; verify hot key rotation).

### 1B. Prisma/JDDS-backed routes (~81 routes) → Rust `be-db`/`be-server`

Port local data CRUD to Rust using `sqlx` against `jdds.db` with Prisma-compatible
column names, preserving existing JSON shapes:

- `journal` (28), `tables` (2), `workspace` (remaining 12 — files/git already
  ported), `alerts` (5), `news` (5), `stocks` (4), `markets` (2), `quote` (2),
  `screenshots/artifacts`-linked records, `goals` (3), `workflows` persistence
  (`Workflow`/`WorkflowVersion`/`WorkflowSchedule`), `webhook` tables,
  `chat` transcript/session storage (7 routes) if stored in JDDS,
  `settings`/`auth`/`llm` remnants.
- Rules: no schema changes without a migration; untracked `jdds.db` stays
  untracked; secrets never enter SQLite.
- Each port gets an integration test against a temp SQLite DB (pattern already
  used in `be-db` tests) and a contract comparison against the Next response.

### 1C. TS server-only logic (Rust or Python)

These are not simple proxies; assign an owner and port the logic:

- `investor-eye` (26), `orderflow` (13), `economics` (5), `factor`/`regime`/
  `commodities`/`forex`/`fundamentals` routes: financial computation reads —
  Python owns the data/quant engines; make them Python routes and drop the Next
  wrappers.
- `agent` (6), `autonomy`, `runtime/*`, `desktop/*`, `dev/*`, `voice` (2),
  `updates` (2): desktop/session/update logic. `desktop/*` and `updates` are
  Rust-native; voice transcription stays Python; `agent` preset/diagnostics
  move to Python.
- `research`, `backtest`, `portfolio`, `theses`, `notebook`: Python domain
  endpoints; remove Next-only guards/shims after Rust mutation guard lands.
- `harness/data`, `harness/charts/*`, `harness/financial/providers`,
  `harness/market/*`, `data-sources/*`: TS data-bridge satellites call
  providers with Node. Port to Python retrieval/data layer or Rust HTTP client;
  do not keep a Node data bridge.

### 1D. Cross-cutting front-door parity (must land before mutating routes move)

- **Mutation guard / CSRF** (`src/lib/api-guard.ts`) in `be-proxy`: same-origin
  check, `CRON_SECRET` bearer/x-api-key, loopback-only rule, rate limits.
- **Tenant identity JWT** (`X-Harness-Identity`, HS256 `HARNESS_AUTH_SECRET`)
  minted by the Rust front door from the local/session auth context; currently
  Next mints it. Rust must mint or omit exactly as Next does.
- **Headers**: forward `X-Eclipse-User`, preserve `Last-Event-ID`, strip
  hop-by-hop headers (already done), keep `Cache-Control: no-store` on health.
- **Error envelope**: standardise Python `detail` → `{error, code}` mapping used
  by the Next wrappers.
- **Timeouts**: match per-route abort budgets (45s JSON, 60s UI/plugins,
  150s notebook, SSE streaming unbounded).

## 3. Phase 2 — Frontend: Vite SPA becomes the only UI build

- Complete Vite parity for all 9 standalone routes and `StockChat`; verify
  client-side routing on refresh, `index.html` pre-paint theme/setup scripts,
  `public/` assets, fonts, KaTeX, CSS.
- Replace remaining `next/*` imports with local shims/standard React
  (`next/dynamic` shim exists; audit `next/image`, `next/link`, `next/navigation`,
  `next/headers`, `useSearchParams`).
- Remove Next-only route handlers (`api/**/route.ts`) only after their Rust or
  Python equivalents pass contract tests.
- Delete `next.config.*`, `.next*` build dirs/pinning, Next dev/build scripts,
  and Next dependencies once `vite:build` + `be-server` is the verified path.

## 4. Phase 3 — Desktop shell and process supervision

- Change `desktop/src-tauri/src/main.rs` to launch bundled `be-server.exe`
  (release path, then sidecar resource path) by default; remove `find_node()`,
  Node path probes, and `scripts/desktop-server.js` spawning.
- Move the remaining `desktop-server.js` responsibilities to Rust:
  channel/data-dir env, single-instance lock, owned-server respawn, port
  attach/conflict identity checks, build pin for `dist-spa` (immutable copy),
  `db-guard`/backup scheduling, readiness markers (`@@BE:READY@@`).
- Keep the `@@BE:ATTACH@@` / `@@BE:CONFLICT@@` / `@@BE:ERROR@@` protocol and
  the `/api/health` watchdog (now served by Rust).
- Verify dev loop: `vite` hot reload + `be-server` only; replace `desktop:live`
  Node bootstrap with a Rust/Python dev launcher or keep it dev-only.

## 5. Phase 4 — Packaging, updates, CLI

- Package payload: `Black Eclipse.exe` (Tauri), `be-server.exe`, `dist-spa/`,
  Python runtime + `python/harness/`. **No bundled `node.exe`, no Next
  standalone payload.**
- Replace `bin/black.js` / `scripts/eclipse.js` shims with `be-cli` (already has
  channels/doctor/status; add open/update/backup/restore commands).
- Port `scripts/update.js` / update manifest/signature verification to Rust
  (or Python); `desktop:refresh` rebuilds `vite:build` + Rust release binary and
  restarts the shell.
- Update `scripts/lib/channels.js` consumers to `be-core` channel table; keep
  one canonical port/data-dir table.
- Installer/branding tests: assert no `node` or `.next` artifacts in payload;
  assert startup without Node installed.

## 6. Phase 5 — Removal and gates

Definition of done for retiring Next.js/Node runtime:

- [ ] `npm run rust:parity` reports **532/532 (100%)** covered, or every
      unported file has been deleted with its replacement tested.
- [ ] `fallback_hits == 0` across a full desktop smoke run (chat send/stream,
      settings, onboarding, workspace, journal, charts, bots, memory, terminal).
- [ ] `be-server` serves `dist-spa/` with zero `next` processes and zero Node
      processes in the process tree (`Get-Process node` empty after launch).
- [ ] `cargo test --manifest-path rust/Cargo.toml` passes (add contract tests for
      every batch), `npx tsc --noEmit` passes for the SPA, Vitest/Python gates
      pass.
- [ ] Clean install works on a machine with no Node.js installed.
- [ ] `next`, `next.config.*`, `.next*`, `scripts/desktop-server.js`,
      `server.js` standalone artifact, and Node/Next dependencies are deleted
      from the runtime/packaging path.
- [ ] Docs updated: `docs/ARCHITECTURE.md`, `docs/DATA-FLOW.md`,
      `docs/environments.md`, `docs/desktop-app-plan.md`, `rust/README.md`,
      `NAVIGATION.md`, `CHANGELOG.md`.

## 7. Sequencing / rough effort

| Step | Scope | Gate |
| --- | --- | --- |
| 1 | Route table + `/api/health` + parity script (done) | cargo test, parity report |
| 2 | Mutation guard + identity JWT parity in Rust; port read-only Python passthroughs (harness/evolution/skills/memory/plugins/artifacts/UI) | parity ≥ 60%, zero-fallback smoke on reads |
| 3 | Port chat/run orchestration + streams to Python/Rust; port Prisma CRUD to `be-db` | parity ≥ 85%, chat smoke |
| 4 | Port TS data-bridge/domain routes; remove Next route files group by group | parity 100%, fallback_hits 0 |
| 5 | Vite SPA final parity + delete Next deps/config | `vite:build` + UI smoke |
| 6 | Tauri launches Rust by default; delete Node bootstrap/payload; CLI/update port | clean install without Node |

Node will still be needed at *development* time for Vite/Vitest/npm scripts until
Step 6; if "no Node at all" includes the developer toolchain, add a follow-up to
replace the build/test scripts with Rust/Python equivalents (or a standalone
Vite binary) — that is independent of the shipped-runtime retirement and does
not block removing Node from the product.

## 8. Risks and mitigations

- **Silent contract drift**: every moved route needs a contract test comparing
  JSON/status/headers against the Next implementation before deletion.
- **Security regression**: Rust proxy must enforce the same origin/secret/
  identity rules before mutating routes move; never inject operator token toward
  fallback (already enforced).
- **Mixed ownership of SQLite**: keep `jdds.db` Rust-only and memory DBs
  Python-only; no dual writers during transition.
- **Darwin/Linux**: Tauri sidecar binary naming, path resolution, and process
  group kill must be tested beyond Windows (existing Job Object is Windows-only).
- **Rollback**: until the final cutover keep `BE_USE_RUST_SERVER` opt-in and a
  `BE_FALLBACK_URL` escape hatch; delete only after the zero-fallback gate.
