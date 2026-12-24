---
name: black-eclipse-review
description: Review a BlackEclipse change before reporting it complete. Use for code, data, UI, docs or configuration work when checking functional correctness, architecture fit, financial-data accuracy, security, regression risk and verification evidence. Scales the review depth to the size of the task.
---

# BlackEclipse pre-completion review

Run the relevant parts of this review before reporting a task complete. This is a
financial product: **data accuracy and correctness outweigh visual polish**, and
you must never claim something is verified without evidence.

## Scale the review to the task

| Task size | Minimum review |
|---|---|
| Typo / copy / styling-only | Check the diff visually; no test run required |
| Small bug fix or localized refactor | Functional check + affected targeted tests + `npx tsc --noEmit` if TypeScript |
| Feature / behavior change | Functional, architecture, regression and data checks; relevant targeted tests; docs/changelog per the change-based table in `AGENTS.md` |
| Architecture, data contract, security, trading or financial logic | Full checklist below; ADR if a durable decision was made; full relevant suites before push/PR/release |

Never run the entire app test suite after every edit; run what the change touches.
The full `npm run test` + typecheck gate is required before a push, PR, release or
shared-contract change. Never fabricate a passing test.

## Hard rules

- **Git:** do not commit, push or create branches/PRs unless the user explicitly
  asks. When asked, inspect `git status`/`git diff`, stage only intended files,
  and never commit secrets or `jdds.db`.
- **Evidence:** report what you actually ran and what remains unverified. A
  passing check you did not run is not evidence.
- **Financial integrity:** unavailable data is `UNAVAILABLE`; stale/simulated
  data is labelled; never invent prices, returns, sources or citations.
- **Recovery:** if a change breaks the build or runtime, stop, inspect what
  changed, take the smallest safe recovery that preserves unrelated work, and
  verify before continuing.

## Functional review

- [ ] Does the change actually work? Run it or exercise the path; do not assume.
- [ ] Are all requested requirements implemented?
- [ ] Are edge cases handled (empty input, missing data, null/undefined)?
- [ ] Are loading, empty and error states handled?
- [ ] Do APIs return the expected shape? Is server-only logic kept out of client
      components?

## Architectural review

Read `Black-Eclipse-site/docs/ARCHITECTURE.md` and `docs/DECISIONS.md` when relevant.

- [ ] Does the implementation follow the documented architecture and layer rules
      (Python agent runtime, desktop front door, JDDS data layer)?
- [ ] Is existing functionality reused instead of duplicated (components, hooks,
      UI primitives, shared services)?
- [ ] Is business logic in the correct layer/service/file?
- [ ] Did the change add unnecessary coupling, dependencies or a parallel stack?
- [ ] Did it re-bloat a large file instead of extracting a hook/module?

## Financial / data review

Read `Black-Eclipse-site/docs/DATA-FLOW.md` when touching market data.

- [ ] Is data accurate (financial correctness first)?
- [ ] Are stale, simulated or missing values labelled honestly (`LIVE`/`CACHED`/
      `DEMO`/`UNAVAILABLE`) and never presented as live?
- [ ] Are timestamps, time zones (journal dates are UTC), symbols and units
      consistent? Is `getTradingViewSymbol()` used where relevant?
- [ ] Are null/undefined cases, market-cap/volume string parsing and sentiment
      classification reasonable?
- [ ] Are provenance and failure reasons preserved instead of silently falling
      back to fabricated values?

## Security review

- [ ] Authentication/authorization (operator gates, approvals) is respected.
- [ ] No secrets or API keys in client-side code or logs.
- [ ] Environment variables and vault reads stay server-side.
- [ ] Input is validated; mutating routes are guarded; no injection or SSRF risks.
- [ ] No unintended API exposure or sensitive data in logs.

## Performance & simplicity review

Standing goal: the product must stay **simple, fast and light** (see
`AGENTS.md`).

- [ ] No unnecessary API/DB calls, N+1 queries or sequential awaits that should
      be concurrent.
- [ ] No memory leaks (intervals/timeouts/subscriptions cleared).
- [ ] No avoidable re-renders; filtering/pagination happens server-side.
- [ ] No new dependency without justification; the lighter option was chosen.
- [ ] Files stay small; the simpler solution was preferred over a new abstraction.

## UI/UX review

Read `Black-Eclipse-site/skills/IMPRINT.md` for UI changes.

- [ ] Matches the dark green-on-black identity and frosted-glass system (no raw
      blur/flat fills).
- [ ] Reuses existing components/tokens; no arbitrary colors/spacing.
- [ ] Loading, empty and error states are present; skeletons mirror real content.
- [ ] Responsive and accessible (keyboard, contrast, focus states, reduced motion).
- [ ] Numbers/prices are formatted consistently and scannably.
- [ ] A UI change was verified in the desktop window build (`desktop:refresh`).

## Regression review

- [ ] What existing functionality could this change break? Inspect related code
      and dependencies before declaring success.
- [ ] Relevant targeted tests were run and pass.
- [ ] `npx tsc --noEmit` passes when TypeScript changed (or the failure is
      pre-existing and called out honestly).
- [ ] The affected screen/flow was exercised when feasible.

## Documentation review

The obligation is change-based (see `AGENTS.md`):

- [ ] If the change affects behavior, architecture, a data shape/contract, setup
      or operations, update the owning doc via `docs/NAVIGATION.md`.
- [ ] If it created an architectural decision, add an ADR to `docs/DECISIONS.md`
      (single authoritative `ADR-NNN` log; `ADR-HNN` only in
      `docs/harness/decisions.md`).
- [ ] If the table calls for a changelog entry, append it to
      `docs/CHANGELOG.md`; do not add meaningless `no doc change` entries.
- [ ] Any now-wrong doc is marked `status: Stale` with a note (never deleted).
- [ ] `last-verified` was bumped only on docs actually re-read against the code.

## Final report

For substantial changes, state the evidence plainly:

- **Implemented:** what changed and where.
- **Verified:** exact tests/checks run (or why none were needed).
- **Reviewed:** architecture/data/UI/security points checked.
- **Residual risk:** anything unverified or still stale.
