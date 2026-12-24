# AGENTS.md — BlackEclipse engineering rules

Read before working. This is the only always-on instruction file; load linked
docs and specialist references when relevant.

## Non-negotiable rules

- **Never fabricate financial data.** Missing data renders `UNAVAILABLE`;
  simulated/stale data is labelled. JDdS (`jdds.db`) is the default native vault
  but one source, not universal or always fresh. MCP tools are called directly
  for user-directed workflows, never routed through JDdS/the verifier and never
  labelled Eclipse-verified. Native retrieval picks sources by fit, freshness
  and provenance.
- **Python is the agent runtime.** Agents, tools, models, events and run
  persistence live in `Black-Eclipse-site/python/harness/` (FastAPI + LangChain
  + LangGraph). Do not rebuild the loop, tool registry or model adapters in
  TypeScript; the desktop front door validates input, resolves config, serves
  the read-only JDdS bridge and proxies.
- **Desktop only.** The native app is the front door; browser/server lanes are
  deleted (`BE_ALLOW_WEB` gone). Do not add a website server, proxy, TLS/hosts
  tooling or browser launcher without an explicit product decision. `bin/black.js`
  is desktop-first; updates run through `scripts/update.js` →
  `scripts/desktop-refresh.js`.
- **Zero-config must keep working.** `npm install` + `npm run desktop:refresh`
  (or the installed app) must need no manual setup. `postinstall` installs
  Python; `doctor.js` repairs it. If Python is unavailable, fail honestly
  (503 "runtime unavailable") — never fake an agent.
- **Never commit, push or open a PR unless asked.** When asked, inspect
  `git status`/`git diff`, stage only intended files, never secrets/runtime data.
- **`main` takes merge commits only (ADR-088).** Never squash/rebase-merge a
  reused branch; keep `npm run check:branch-sync`.
- **Never commit `jdds.db`.** It is untracked runtime data (`*.db` gitignored);
  fresh clones/installers seed generated data instead.
- **Reuse before rebuild; stay simple, fast, light.** Prefer existing
  components/hooks/services; justify new dependencies; filter/paginate
  server-side; avoid N+1 calls, leaks and heavy payloads.
- **A UI change is not done until the WINDOW serves it.** Iterate with
  `npm run desktop:live`; finish with `npm run desktop:refresh` (or
  `desktop:dev`). Python changes are live on next runtime start. See
  `Black-Eclipse-site/docs/environments.md`.
- **Keep files small; follow existing UI conventions.** Memory is tight; split
  large files. UI uses frosted glass (`skills/IMPRINT.md`), not raw blur/flat
  fills; customizable pages use the workspace kernel (`skills/CUSTOMIZE.md`).
- **Verify in proportion to the change.** Run targeted tests for touched code
  and `npx tsc --noEmit` for TypeScript. Full `npm run test` + typecheck before
  push/PR/release/shared-contract changes; doc-only/style edits need no test run.
  Never claim a check you did not run.
- **On breakage, stop and recover safely.** Identify what changed, take the
  smallest safe recovery, preserve unrelated work, verify before continuing.

## Documentation and changelog (change-based)

> **Document what the code cannot tell you — intent, "why", invariants, and how
> to navigate. Do not re-document what you can read from the source.**

| Change | Documentation |
|---|---|
| Minor styling or typo | None |
| Internal refactor | Only if behavior or architecture changes |
| Bug fix | Relevant tests; changelog if user-facing |
| New feature | Relevant feature docs and changelog |
| Architectural decision | ADR and affected architecture docs |
| Breaking change | Changelog and migration guidance |

- **Architecture:** `Black-Eclipse-site/docs/ARCHITECTURE.md` is authoritative.
- **Decisions:** `Black-Eclipse-site/docs/DECISIONS.md` is the sole authoritative
  `ADR-NNN` log; harness/runtime `ADR-HNN` decisions live only in
  `docs/harness/decisions.md`.
- **Finding docs:** use `docs/NAVIGATION.md`; update it only when a top-level
  folder or major module is added or moved.
- **Changelog:** append to `docs/CHANGELOG.md` only when the table calls for it;
  never rewrite history. Older months rotate to `docs/changelog/YYYY-MM.md` via
  `npm run rotate:changelog`. Do not add boilerplate `no doc change` entries.
- Mark stale docs `status: Stale` (never delete); bump `last-verified` only when
  re-reading a doc against the code. If docs and code disagree, code wins — then
  fix the doc.

## References (load on demand)

- **Core docs:** `Black-Eclipse-site/docs/` — `ARCHITECTURE.md`, `DECISIONS.md`,
  `DATA-FLOW.md`, `OVERVIEW.md`, `NAVIGATION.md`, `README.md`, `harness/`.
- **Review skill:** `Black-Eclipse-site/skills/black-eclipse-review/SKILL.md` —
  run before reporting completion (depth proportional to task). OpenCode
  auto-discovers the thin pointer at `.opencode/skills/black-eclipse-review/SKILL.md`;
  other agents read the canonical file directly.
- **Specialist references:** `skills/IMPRINT.md` (UI/design) and
  `skills/CUSTOMIZE.md` (workspace patterns).
- **Feature plans:** active plans under `docs/` and `docs/harness/roadmap/` are
  feature-specific; load only when touching that feature.

## Repository layout

`Black-Eclipse-site/` holds the native desktop shell + Rust `be-server` +
Vite/React SPA, Python agent harness, and Prisma/SQLite. Canonical docs are in
`docs/`; specialist agent references in `skills/`; OpenCode skills in
`.opencode/skills/`. Full file map: `docs/NAVIGATION.md`.
