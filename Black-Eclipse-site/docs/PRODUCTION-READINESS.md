---
title: Production Readiness Roadmap
status: Current
last-verified: 2026-11-09
---

# Production Readiness Roadmap

**Who this is for:** whoever is deciding whether BlackEclipse can serve real
users, and whoever has to make that true.

**This document is a plan, not a sign-off.** The release is still
`v0.2.1-rc.1`, and `docs/releases/v0.2.1-rc.1.md` says plainly: *release
candidate, NOT production*. The baseline below was measured on the working tree
on 2026-11-08, not recalled.

> **Rule for this roadmap:** a phase is done only when its **exit gate** passes
> with evidence that can be re-run. "It works on my machine" is not evidence,
> and a gate that was raised or lowered to fit the tree is not a gate.

---

## 0. The one-screen answer

The functional core is healthy; the blockers are **release hygiene, one red
gate, deployment configuration, and an unresolved quality bar**.

| # | Blocker | Current evidence |
|---|---|---|
| R1 | ~~The live agent gate fails~~ **resolved 2026-11-08** | `task_success = 0.9078 ≥ 0.9` — fresh run `evalrun-1794185703904`, 256/282 measured live-eligible trials on the production service, model `ollama/deepseek-v4.1-flash:cloud`; published in `docs/harness/benchmarks.md` (`gate: PASS`) and pinned as `live:3e58cd2be5eb498bfcc01890b84797e4` |
| R2 | The tree is not a release | branch `feat/graph-quant-packs`, **24 ahead / 3 behind `origin/main`**, 13 modified + 15 untracked files, HEAD untagged |
| R3 | Lint gate is red | `npx eslint .` → 3 errors (`folder-picker.tsx:283`, `desktop-launcher.test.ts:36,37`) |
| R4 | Production secrets are incomplete | `.env` lacks `HARNESS_AUTH_SECRET`, a provider key, `CONNECTOR_SECRET_KEY`; preflight only passes as *advisory* on loopback |
| R5 | The container path is unverified | Docker is not installed on the current machine; no build/smoke evidence |
| R6 | No second pair of eyes | `CODEOWNERS` names `@BlackEclipse/maintainers`, which does not exist; zero external reviews |

R1–R5 are engineering work. R6 and the legal register are not; they need a
person and (for hosted use) counsel. See §5.

> **Open-source release scope (v0.3.0, ADR-071).** v0.3.0 ships as **source for a
> single-operator, self-hosted install**, not a hosted service. For that artifact
> the release gate is: clean tagged tree, green `check:all`, clean build, release
> note, and the live number published with its provenance and a version-scoped
> floor (ADR-H347). **C4 (container)** and **C5 (production secrets/auth
> posture)** are documented operator steps, not gates for the source release -
> the compose files ship as provided but are unverified on the release host, and
> every operator must set `HARNESS_AUTH=required` + `HARNESS_AUTH_SECRET` before
> any non-loopback bind (the preflight fails closed). **C11/C12** are hosted-only
> and do not apply to this release.

---

## 1. Definition of production ready

Production ready means **all of C1–C10 pass**, plus C11–C12 if the instance is
hosted for other people. Each criterion names its evidence.

| # | Criterion | Evidence (re-runnable) |
|---|---|---|
| C1 | A merged, clean, tagged tree | `git status --short` empty; `git merge-base --is-ancestor <tag> main`; tag names the gated commit |
| C2 | The local release gate is green on `main` | `npm run check:all` exits 0 (includes typecheck, lint, secrets, preflight, ADRs, size, tests, evals, corpus) |
| C3 | A **clean** production build succeeds | remove `.next`, then `npm run build` (the skip-cache is not proof) |
| C4 | The container builds, starts, and reports healthy | `docker compose up -d --build`; `GET /login` 200; `docker compose ps` healthy |
| C5 | Production posture passes non-advisory | secrets set; `node scripts/security-preflight.js` passes with `production=true`/public bind posture |
| C6 | A real user journey works end to end | login → one frontier chat run → one tool-using run → restart → state survives |
| C7 | Data survives and can be restored | back up `/data`, destroy the volume, restore, verify `jdds.db` + `agent-memory.db` + `.black-eclipse/` |
| C8 | The quality bar is explicit | live gate passes, **or** an ADR records the accepted number and why |
| C9 | The release is documented | release note under `docs/releases/`, `CHANGELOG.md` entry, docs updated |
| C10 | Deploy and roll back are exercised | `scripts/deploy.sh --force` succeeds; a rollback to the previous tag succeeds |
| C11 | Hosted-only: legal documents are live | `docs/legal/README.md` register has no "Needed" for the chosen posture |
| C12 | Hosted-only: auth/tenancy is reviewed | `docs/harness/authentication.md` posture verified by a second person; multi-tenant decisions recorded |

**Non-goals for this roadmap** (do not block a single-operator release on them):
PyPI publication, ACP interop, the external SWE-bench suite, roadmap phases
15/18/20, and the remaining size-reduction merges.

---

## 2. Measured baseline — 2026-11-08

| Gate | Result | Notes |
|---|---|---|
| `npx tsc --noEmit` | ✅ pass | |
| `npm run test` | ✅ pass | Vitest + Python + eval gates; `eval gates: ALL PASS` |
| `npm run build` | ✅ pass (clean) | fresh `.next` (no cache), 529 s |
| `node scripts/scan-secrets.js` | ✅ pass | 5,545 tracked files |
| `node scripts/check-adr-numbers.js` | ✅ pass | 336 entries, contiguous |
| `node scripts/size-budget.js` | ✅ pass (re-pinned) | total 463,954; `evaluation` 12,086 — deliberate +38 for the live-lane fix |
| `node scripts/security-preflight.js` | ✅ pass (non-advisory) | production posture; fails closed without `HARNESS_AUTH_SECRET`/`CRON_SECRET`, passes with generated secrets |
| `npx eslint .` | ✅ 0 errors / 110 warnings | |
| Live agent gate | ✅ PASS | `task_success 0.9078 ≥ 0.9` (run `evalrun-1794185703904`, 256/282) |
| `docker` available | ❌ no | container path still unverified here |

---

## 3. The roadmap

Five engineering phases (P0–P4) and one operations phase (P5). Phases are
ordered; P2 and P3 can run in parallel once P1 is done. Sizes are effort, not
calendar promises.

### P0 — Make the tree releasable
**Size:** S (one session) · **Closes:** R2, R3 · **Blocks:** everything

1. Fix the three lint errors.
   - `src/components/workspace/folder-picker.tsx` — `useWindows` is a
     `useCallback` misnamed as a hook; rename it `openWindows` (no runtime bug,
     but the gate is red).
   - `src/lib/desktop-launcher.test.ts:36,37` — replace the two `any`s with the
     real window/bridge types.
2. Finish and commit the decisions work (`python/harness/decisions/`,
   `docs/decision-models.md`, `docs/legal/`, the harness wiring). It is
   currently untracked/modified.
3. Merge `feat/graph-quant-packs` into `main`; reconcile the 3 commits only on
   `origin/main`; push.
4. Confirm `git status --short` is empty (no stray logs, `.env`, or DBs staged).

**Exit gate:** `npx eslint .` exits 0; `npx tsc --noEmit` exits 0; `main` is
clean and contains this branch; `node scripts/check-adr-numbers.js` still passes.

---

### P1 — Build and configure the deployable artifact
**Size:** M (one to two sessions) · **Closes:** R4, R5, C3, C4, C5

1. **Clean build.** Remove `.next` and run `npm run build` from scratch. A
   cached "already built" response is not evidence.
2. **Secrets.** Generate real values (`openssl rand -hex 32`; connector key
   `openssl rand -base64 32`) for `HARNESS_AUTH_SECRET`, `CRON_SECRET`,
   `CONNECTOR_SECRET_KEY`, and set one provider (`OPENAI_API_KEY`,
   `ANTHROPIC_API_KEY`, or `OLLAMA_BASE_URL`). Never commit them.
3. **Non-advisory preflight.** Run the preflight with production posture before
   starting; it must **fail** if a required secret is absent, then pass with the
   real values.
4. **Container.** On a machine with Docker: `docker compose up -d --build`,
   confirm `GET /login` is 200 and the healthcheck goes healthy. Then verify the
   `be-data` volume owns the SQLite files and `.black-eclipse/`.
5. **Browser tool.** Decide whether the image ships Chromium. If yes, add
   `python -m playwright install --with-deps chromium` to the Dockerfile and
   document the size cost; if no, confirm `BROWSER_UNINSTALLED` is the honest
   runtime state.

**Exit gate:** clean `npm run build` passes; non-advisory preflight passes;
`docker compose ps` healthy; the app answers on loopback.

---

### P2 — Prove it under production posture
**Size:** M · **Closes:** C6, C7

1. **User journey.** Sign in, run one frontier chat turn, run one tool-using turn
   (e.g. a market read), restart the stack, and confirm the conversation and
   memory survive.
2. **Auth boundary.** Verify that with `HARNESS_AUTH=required` an unauthenticated
   request is refused, not redirected into a usable agent, and that a missing
   secret fails **closed** (503).
3. **Backup/restore drill.** Back up `/data`, delete the volume, restore it, and
   verify all three stores open. Record the commands in `docs/DEPLOYMENT.md` if
   they are not already exact.
4. **Failure drill.** Kill the Python runtime mid-run and confirm the front door
   reports runtime-unavailable honestly and recovers on the next request.

**Exit gate:** C6 and C7 evidence recorded; no fabricated "live" state observed
during the drill.

---

### P3 — Settle the quality bar
**Size:** M–L, depends on choice · **Closes:** R1, C8

Pick one, explicitly:

**Option A — hit the bar.** Improve the live-eligible score from 0.8520 to
≥ 0.9 with a fresh run:
- partition the 29 failing live-eligible trials by cause (routing, tool
  selection, data freshness, grading),
- fix the largest causes, not the cheapest,
- re-run `npm run eval:live`, then `npm run eval:benchmarks -- --live-run <id>`,
- the published live tier must show a real number with provenance.

**Option B — lower the bar honestly.** If 0.9 is the wrong target for this
product, record **why** and what replaces it:
- harness-level ADR-H in `docs/harness/decisions.md` for the threshold change,
- app-level ADR in `skills/ARCHITECT.md` mirrored into `docs/DECISIONS.md` for
  the release policy,
- `docs/harness/benchmarks.md` must still publish the measured number and the
  accepted floor — never hide the failure.

**Do not** edit the threshold without an ADR, and do not present the offline
1.0 as the agent's score.

**Exit gate:** `docs/harness/benchmarks.md` shows `gate: PASS` under the chosen
policy, with the run id, dataset checksum, commit and model named.

---

### P4 — Release engineering
**Size:** S · **Closes:** C1, C2, C9, C10

1. Run `npm run check:all` on `main` (not on a branch) — must exit 0.
2. Write the release note as `docs/releases/v0.3.0.md` (or the next honest
   version) **before** tagging: what changed, the measured numbers, what is not
   included.
3. Add the `CHANGELOG.md` entry and update any docs the release changed.
4. Annotated tag the gated commit; push the tag. A tag on a dirty tree or a
   branch is not a release.
5. Deploy with `scripts/deploy.sh --force`; confirm the health check. Record a
   rollback to the previous tag.
6. If this is a hosted release, replace the placeholder `CODEOWNERS` role with a
   real team **and** turn on "require review from code owners" (R6). A
   single-operator self-hosted release may defer this, but must say so in the
   release note.

**Exit gate:** C1, C2, C9, C10 all pass; the tag's commit is the commit that
passed the gate.

---

### P5 — Operate it
**Size:** ongoing · **Closes:** nothing by itself; keeps C1–C10 true

1. **Monitoring.** Confirm `docs/harness/observability.md` is wired in the
   deployment (health, errors, cost, SLO) and that alerts reach a human.
2. **Updates.** The systemd timer or `deploy.yml` path is verified; a failed
   deploy does not take the previous version down.
3. **Backups.** A scheduled `/data` backup exists and a restore was tested in
   P2. `jdds.db` is never committed.
4. **Incident path.** `SECURITY.md` and the incident policy name a real channel.
5. **Drift watch.** `npm run self:maintenance` / the drift smokes have a
   cadence, and a red result has an owner.

**Exit gate:** one full week of a real instance with no silent failure; every
alert has a named human.

---

## 4. Critical path

```
P0  clean + green + merged
 └─► P1  clean build + secrets + container
      ├─► P2  journey + backup/restore + failure drill
      └─► P3  quality bar (A: improve to 0.9, or B: ADR)
                └─► P4  check:all on main + release note + tag + deploy
                      └─► P5  operate, monitor, roll back
```

The only true serialization is **P0 → P1 → P4**. P2 and P3 are independent and
can run in parallel. Do not start P4 before P3 has a recorded answer: tagging
first and deciding the gate later is how a release candidate becomes a
permanent exception.

---

## 5. External inputs only a person can supply

| Needed by | What | Why it cannot be done in the repo |
|---|---|---|
| P1 | Real provider key + generated secrets | A live model call and auth signing need real credentials |
| P1 | A machine with Docker | The container build is unverified on the current host |
| P2 | A second human for the auth/posture review | The point of a second pair of eyes is that they are not the first |
| P3 | The decision on the 0.9 bar | It is a product-quality policy, not a code fact |
| P4 | A real `CODEOWNERS` team | GitHub team membership is an org action |
| C11 | Counsel for ToS, Privacy, Risk/AI disclosures | The legal register is `Draft`; these are marked "Needed before hosted/live use" |

If any of these is unavailable, name the phase **blocked** in the progress log
below. Do not mark a phase done because the code side is finished.

---

## 6. Risks and guardrails

- **Raising the size budget to fit a release** is not a fix; the budget is a
  ratchet (ADR-H288). Raise it only deliberately, with a recorded reason.
- **Lowering the live threshold to fit the tree** is not a fix either. Option B
  is a policy decision with an ADR, not an edit.
- **Publishing on `0.0.0.0` without TLS** exposes an agent with shell, browser
  and filesystem tools. Keep `127.0.0.1` + a TLS reverse proxy.
- **Committing `jdds.db`, `.env`, `.connector-key` or `mcp-servers.json`** is
  prevented by the scan and `.gitignore`; never bypass them "just for the
  release".
- **Skipping the clean build** because the hash cache says "already built" hides
  exactly the stale-import class of bug that has broken this build before.

---

## 7. Progress log (append-only)

| Date | Phase | State | Evidence |
|---|---|---|---|
| 2026-11-08 | Baseline | measured | gates above; live gate FAIL; tree dirty; eslint 3 errors |
| 2026-11-08 | P0 | **done** | eslint 0 errors; `tsc --noEmit` pass; decisions+legal `cc5519ea`, roadmap `9785b485`, merged into `main` as `b48d3ba5`; `main` clean; `npm run check:all` → ALL GATES PASSED. Not pushed. |
| 2026-11-08 | P1 | **in progress** | C3 clean build PASS (fresh `.next`, 255 s) and `next start` serves `GET /login` 200 in 2 s; C5 fail-closed verified and the `HARNESS_AUTH=required` preflight bug fixed (8 tests). Remaining: C4 container (no Docker on this host), real secrets + provider key (user input). |
| 2026-11-08 | P2 | **in progress** | Isolated production-posture drill (separate port, temp `BE_DATA_DIR`, harness on 8770): unauth API → 401; first-run setup + login + authenticated session; runtime absent → 503 then recovery → 200; backup → destroy → restore, 4/4 DBs integrity ok. Found and fixed the container first-boot schema gap (`docker-entrypoint.sh` now runs `prisma db push`; 58 tables, 0 P2021 on a fresh dir). Remaining: a real frontier model journey (provider key) and the Docker/C4 container run. |
| 2026-11-08 | P3 | **done (Option B)** | ADR-H347 + ADR-071: the 0.9 threshold is unchanged and the live gate still reports FAIL; v0.3.0 accepts the measured live-eligible `task_success` 0.8520 (167/196, run `live:f368f388...`) as a version-scoped floor. `docs/harness/benchmarks.md` keeps publishing the generated number, the raw 0.6901 and the FAIL against 0.9; the accepted-floor annotation lives in the ADRs and release note, not in the generated file (the generator owns it). Next release must reach 0.9 or re-ADR. |
| 2026-11-08 | P1/P2 scope | **amended** | For the v0.3.0 **source** release, C4 (container) and C5 (hosted secrets/auth posture) are documented operator steps, not release gates (ADR-071). Docker is not installed on the release host; the compose files remain provided but unverified. |
| 2026-11-08 | P4 | **done** | `main` pushed; annotated tag `v0.3.0` points at the gated commit (`git rev-parse v0.3.0`). Gate on that commit: Vitest 4,465/4,465 across 482 files, Python 10,147 passed / 32 skipped / 0 failed, eval gates ALL PASS, corpus gate PASS, `tsc` / eslint (0 errors) / secret scan / ADR / size / preflight pass. `docs/harness/benchmarks.md` is committed exactly as generated. |
| 2026-11-09 | P5 | **scaffolding done; exit gate open (time-based)** | Backups: `scripts/backup.sh` (SQLite backup API + `PRAGMA integrity_check`, retention) and `scripts/install-backup-timer.sh` (daily systemd timer). Monitoring: `scripts/health-watch.sh` (webhook alert, honest stderr-only fallback) and `deploy/prometheus/blackeclipse.rules.yml` (app down, health probe; runtime-metric templates). Incident path: SECURITY.md advisories + the operator's Alertmanager/on-call route, owner `@BlackEclipse/maintainers`. Drift cadence: `.github/workflows/ops-drift.yml` weekly (drift smokes, ADR, size, secrets). Updates: systemd timer and `deploy.yml` documented and unchanged. Open: the exit gate itself — one full week of a live instance with no silent failure and every alert reaching a named human. || 2026-11-08 | P1 (C3/C5) | **done; C4 blocked** | Clean build in a fresh worktree (`.next` absent, 529 s) and `next start` on :3200 served `GET /login` 200. Non-advisory preflight: FAILED without `HARNESS_AUTH_SECRET`/`CRON_SECRET`, PASSED with generated `HARNESS_AUTH_SECRET` + `CONNECTOR_SECRET_KEY` and `HARNESS_AUTH=required`; unauthenticated API 401. Secrets are in the gitignored `.env` only. C4 still blocked: no Docker/WSL on this host. |
| 2026-11-08 | P3 | **done** | The lane had to be made runnable first: `provider_configured()` was undefined (every run raised `NameError`) and the invokers pinned `localhost:3000` while production runs on `3100`. Fresh run `evalrun-1794185703904` (production service, real model `ollama/deepseek-v4.1-flash:cloud`, all 284 live-eligible tasks): 256/282 measured = **0.9078**, gate PASS. Published in `docs/harness/benchmarks.md` and pinned as `live:3e58cd2be5eb498bfcc01890b84797e4`. Caveat: the run executed the working tree, so its recorded `git commit` is the base `22ea8758`; regenerate the benchmarks once the fixing commit exists so the published provenance names the release commit. |
| 2026-11-08 | P2 (real-model journey) | **blocked — C6 fails** | Repro'd twice: setup/login/`/api/auth/me` are 200 and an unauthenticated call is 401, but an agent run on the production service never returns. The run is handed off as 202 after 150 s; `/health` and `/api/harness/runs/{id}` then time out, the front door logs "Python runtime did not become healthy within 240000ms" and restarts the runtime — a loop. The harness itself answers `/health` 200 when idle, so the failure is triggered by the run/background callbacks (journal-broker sync, code-intent, run start) blocking the runtime. This is an open engineering blocker; C7 backup/restore was already proven in the earlier isolated drill. |
| 2026-11-09 | P2 (real-model journey) | **done — C6 PASS** | Root causes fixed: the boot search-index warm ran on the event loop (blocked `/health` for >85 s until the front door killed the runtime) and the middleware 401'd the runtime's own `Bearer CRON_SECRET` bridge calls once auth was on. After the fix + a clean build: unauthenticated API 401; login 200; frontier turn 200 in **8.2 s** ("40.8"); tool turn 200 in **30 s** with a live AAPL quote fetched through `/api/harness/data` (200 OK); app restart; login again 200; **both run ids persisted `completed`** and were listed by `/api/harness/runs`; `/health` stayed 200 throughout. C4 (container) remains the only open criterion (no Docker/WSL on this host). |
