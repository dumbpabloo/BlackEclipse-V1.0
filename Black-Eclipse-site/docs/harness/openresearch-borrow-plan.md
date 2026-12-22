---
title: OpenResearch REA — What Eclipse Should Borrow
status: Current
last-verified: 2026-12-21
---

# OpenResearch REA — What Eclipse Should Borrow

**Who this is for:** the owner/engineer deciding which patterns from
alphaXiv/OpenResearch should become Eclipse capabilities, and in what order.

**Status:** core phases implemented (2026-12-21): `python/harness/experiments/`
(experiment tree, log-verified metrics/views, local compute contract, gated
swarm governance/board), `python/harness/research/web_lit.py` (systematic
literature-review mode), tools/API and `test_experiments_openresearch.py`.
Remote compute adapters, automatic A2A dispatch from swarm dispatch, optional
milestone direction gates and a dedicated Experiments UI remain follow-ups.
Native implementation plan: `docs/harness/autonomous-research-mode-plan.md`.
The prior Eclipse coding-runtime work already adapted OpenResearch W0?W4 ? see
`docs/harness/coding-runtime.md` and `docs/harness/experiments-and-swarms.md`.

**Evidence base**
- Full REA dossier (local working note, 2026-12-20; not committed).
  Source analyzed: `github.com/alphaXiv/OpenResearch` `main` at
  `69ebeef208cf17383031cd4c7513efc5b8598d28`, shipped release `v0.2.32`
  (`67fde0c6ce5432fe41e6c44a3d8cf1a64064b5a6`), MIT.
- Dossier method: shipped-win64 payload extraction + Ghidra/static evidence +
  source inspection; no binaries were executed. Runtime behavior claims below
  are source/string-corroborated inferences, not live observations.
- Focused autonomy addendum: `docs/harness/openresearch-autonomous-scientists-rea.md`
  (source `main` @ `e47a3f9`, including PR #1485's agent-owned research mode).
- Eclipse source read for this plan: `python/harness/{a2a,orchestration,fabric,
  goals,artifacts,code,coding_runtimes,research}`, `src/lib/harness`,
  `src/components/screens`, `src/app/api`, and the owning docs in
  `docs/harness/`.
- Adjacent open research-agent projects surveyed for complementary patterns:
  `Intelligent-Internet/ii-researcher`, `assafelovic/gpt-researcher`,
  `bytedance/deer-flow`, `stanford-oval/storm`,
  `meituan-longcat/LongCat-DeepResearch`. Their patterns are noted only where
  they change a recommendation; OpenResearch remains the primary REA target.

---

## 1. What OpenResearch actually is

OpenResearch is not a model, a coding agent, or a hosted agent loop. It is a
local-first **research harness/workspace** that wraps agents the user already
has (Claude Code, Codex, OpenCode, Cursor, Antigravity, or any ACP agent) and
adds:

1. **Git-backed research workspaces** — one private worktree per chat; hidden
   keeper processes preserve external agents across server restarts.
2. **Experiment tree in SQLite + Git** — hypotheses become branches
   (`orx/<slug>`), runs execute an immutable archived commit snapshot, and
   results/metrics/figures/reports attach to the experiment/run. The engine
   advances only on evidence (receipts, verified stop, terminal provider state),
   never a timer.
3. **Backend-agnostic run engine** — adapters for local, SSH, Slurm, Kubernetes,
   Ray, Modal, Hugging Face Jobs, Vercel, Tinker and managed rentals; launch
   intent is committed before side effects, launches are idempotent in run ID,
   logs are append-only with resumable log debt, cancellation is proven.
4. **Research swarm** — multiple agents in separate worktrees plus a shared
   board (claims/posts/replies), cross-lab reviewers, a Director with steer/
   cancel/model-swap powers inside a declared concurrency/spend/time envelope,
   and explicit human "Start swarm" approval.
5. **Experiment tracker + views** — local SQLite/FS tracker whose records are
   designed to be read and acted on by agents: experiment tree, run lifecycle,
   logs/signals folded into monotonic checkpoints, published views (signal/
   table/chart/diff vs parent), costs with honest unknown pricing, watcher
   reports and flags.
6. **Literature layer** — `discover`/`paper` over alphaXiv/OpenAlex/bioRxiv/
   PubMed, a citation-disciplined literature-review skill, and paper/figures/
   report outputs.
7. **Human-in-the-loop autonomy** — "research never ends on its own"; repairs/
   refills/promotions/reviews wake chats; milestone gates require direction
   reviews and two verified failed mechanisms before stopping; stop pauses
   across restarts.

**Core design lesson:** Git holds code, SQLite holds the tree, and filesystem
holds logs/artifacts/snapshots. The agent is a researcher in a workspace, not
a chat completion that writes a final report and disappears.

---

## 2. What Eclipse already has (do NOT duplicate)

| OpenResearch idea | Eclipse already owns | Implication |
|---|---|---|
| Permission/plan-mode bridges; per-agent tools | `code/policy.py` `AUTONOMY_PROFILES`, `mcp/approvals.py`, `coding_runtimes/`, `turn_state.py` | Already adapted (W0–W4). Add experiment-specific commands only through existing policy. |
| Run watcher / status report / flags | `code/run_watch.py`, `GET /code/tasks/{id}/status`, `task-status.tsx` | Extend the same watcher to experiment metrics; do not add another watcher. |
| Delegation / QoS / result merging / review | `a2a/` (durable delegations, budgets, merge/conflicts, supervisor/QA), `delegation_tools.py` (split/best_of/board) | Add only a swarm *session/envelope* over A2A, not a second swarm system. |
| DAG/parallel execution, retries, leases, recovery | `orchestration/`, `fabric/` (durable SQLite queue + workers), `goals/` | Remote compute must be backend adapters beneath Fabric durable jobs, never a second scheduler. |
| Private worktrees, checkpoints, verification ledger | `code/` worktrees/checkpoints, `code/verify`, `artifacts/` | Experiment tree links to existing worktrees/runs/artifacts. |
| Evidence-backed research/citations | `research/web_*` (adaptive rounds, notes, cited reports, point-in-time, release gate) | Literature-review mode should be a `web_*` strategy/mode, not a second research engine. |
| Artifact catalog, versions, Canvas | `artifacts/` + `canvas/` | Experiment figures/reports are ordinary artifacts linked by id. |
| Memory/skills/playbooks | `eclipse_memory/`, project skills, prompt guides, `agent_presets.py` | No second skill or prompt-injection layer. |
| Goals/autonomy/continuity | `goals/` GoalContract/gates/judge/loop, `turn_state.py` | Milestone/direction gates extend GoalContract/gates. |
| Code/scoring/eval harness | `code/eval`, `selfbuild_eval.py`, `sample` gates, RSL | Experiment/swarm features ship with deterministic eval fixtures. |

**Reject / defer from OpenResearch:** wrapping five external coding-agent CLIs
(Eclipse has its own loop), shipping a 99 MB single binary with no
cargo-auditable SBOM, global dashboard with no authentication, `0.0.0.0`
unauthenticated sharing, embedding UI assets, or duplicating its process
managers. Eclipse already has a stronger local-first Python runtime, signed
plugin/eval surfaces and explicit operator gates.

---

## 3. Gap register (what is worth copying)

Severity: **P0** = unlocks a new research capability cleanly over existing
subsystems; **P1** = important quality/scale improvement; **P2** = polish or
later.

### G-OR-01 (P0) — No durable experiment tree / scientific lineage

**OpenResearch:** experiments are Git branches; parent/child tree, hypotheses,
run commands, status and results are SQLite rows; runs bind exact commits;
figures/reports attach to experiment ids.

**Eclipse today:** code tasks are flat worktree builds; `goals` track an
objective; artifacts are catalogued; there is no durable "experiment" object
tying hypothesis → branch/commit → run(s) → metrics → result → next experiment.

**Borrow:** additive `Experiment`/`ExperimentRun`/`ExperimentMetric` tables on
`agent-memory.db`, a tree (parent/root, branch, commit, command, hypothesis,
status, archived flag), and links to existing code workspace/task ids, run ids,
artifact ids, and evidence/eval refs. Branch creation uses the existing worktree
helpers; runs use existing task/service execution or Fabric durable jobs.

**Acceptance:** create baseline + child experiment; run records exact commit
and snapshot; result/cost/artifact link back; tree survives restart; previous
snapshot remains queryable; no new DB or scheduler.

### G-OR-02 (P0) — Results and metrics are not verified against actual run logs

**OpenResearch:** `orx-results` forbids inferring a result from run status or
memory; it requires variant/config/final metric/trajectory from actual logs,
with run tags/files. Signals are JSON lines folded into monotonic checkpoints;
views declare signal/table/chart/stats/media with parent comparison.

**Eclipse today:** verification ledger and code eval report run outcomes;
watcher flags non-finite/stall/regression from run rows; research metrics are
deterministic. There is no general experiment-metric record whose values must
trace to a run log/signal line.

**Borrow:** deterministic `experiment_metric_record` contract: value + source
run id + log/signal locator + unit + step/epoch + parent comparison + status
(`OK`/`UNAVAILABLE`/`AMBIGUOUS`); views are pure-data specs bounded like
`run_watch`/`artifact` previews. Invalid/missing log evidence yields
`UNAVAILABLE`; never a guessed number. Reuse the existing `run_watch` digest/
watcher for flagging and `code/eval` for thresholds.

**Acceptance:** metric recorded from a real log line passes; metric without a
log locator is refused; regression flag compares to parent's recorded metric;
view renders a bounded table/chart spec deterministically; no model invents a
metric.

### G-OR-03 (P1) — Compute is local-only; no remote backend contract

**OpenResearch:** backend adapters share one lifecycle: preflight → immutable
commit archive (content-addressed tar/zip) → launch intent committed before
side effects → launch handle → observe/cancel/logs → receipts; cancellation
proof and log debt survive restarts; pricing captured at launch and honest when
unknown.

**Eclipse today:** Fabric is deliberately single-host SQLite with a documented
"not supported: multiple machines"; code execution is local/sandbox; no remote
compute adapters and no immutable source snapshot for runs.

**Borrow (staged):** define a pure `ComputeBackend` contract inside the
existing Fabric/code execution boundary (not a second queue): `preflight`,
`stage_snapshot`, `launch(idempotency_key)`, `observe`, `cancel`, `collect_logs`,
`receipt`, `quote`. Implement `LocalBackend` first over current sandbox/process
code; only then add one remote adapter (SSH or Slurm) behind explicit operator
config. Snapshot artifacts/commit ids are content-addressed; jobs remain Fabric
`DURABLE` jobs; launch intent is a row committed before dispatch; retries use
the existing idempotency key; cancel writes intent and only marks cancelled on
verified stop/terminal receipt; unknown pricing is `UNKNOWN`, never 0.

**Acceptance:** duplicate dispatch returns same handle; crash/restart recovers
launch/observe/log debt; cancel before launch never starts; a remote adapter is
optional and fails closed with a named unavailable reason.

### G-OR-04 (P1) — No gated research swarm session over A2A

**OpenResearch:** Research Swarm = multiple agents in separate worktrees +
shared board (claims/posts/replies), cross-lab reviewers, Director inside a
declared envelope (`maxConcurrentRuns`, spend/time limits), question triage,
and a silent **Start swarm** approval card.

**Eclipse today:** A2A has durable delegation, budgets, merge/conflict detection,
supervisor/QA, spawn and isolated worktrees; `delegation_tools.py` has split/
best_of/board. There is no explicit swarm session object with an envelope,
shared claim board, reviewer assignment, director tools, or start-card gate.

**Borrow:** a thin `SwarmSession` layer over A2A + orchestration + Fabric:
roster, envelope (concurrency/spend/time/permissions), shared claim/result
board, reviewer tasks, Director `steer/cancel/ask/triage` tools constrained by
the frozen envelope, launch only after explicit user approval (unless an
existing policy explicitly authorizes it), no auto-merge. Reuse existing A2A
budget/delegation/permission intersection and board tools; do not add agents'
own scheduler or new message store.

**Acceptance:** no work runs before start approval; concurrency cap enforced at
dispatch; Director cannot exceed spend/time envelope; every claim links to a
run/evidence handle; cross-review outcome is durable; restart preserves session;
no auto-merge.

### G-OR-05 (P1) — Systematic literature-review mode is not first-class

**OpenResearch:** `orx-lit-review` discipline — difficulty 1–10 controls
follow-up rounds, fixed publication window/priority, discipline-specific source
tiers, acronym expansion, dedupe by id/DOI/arXiv/title, read original pages
for claim-level synthesis, strict citation contract; discovery across
alphaXiv/OpenAlex/bioRxiv/PubMed.

**Eclipse today:** adaptive multi-round web research with source-type routing,
dedupe, notes, cited reports; academic_search exists but no systematic review
workflow/screening table/citation chasing.

**Borrow:** `lit_review` mode in `research/` (not a new engine):
- deterministic protocol/brief: question, population/intervention/comparison,
  date window, inclusion/exclusion criteria, source tiers;
- screening ledger (retrieved → deduped → title/abstract excluded with reason
  → included → extracted), counts visible in report;
- citation chaining / seed-paper expansion via existing academic provider;
- evidence table extraction per included paper (claim, method, sample,
  limitation, locator) anchored to `EvidenceId`;
- same round/gap/conflict/report machinery and citation validation.

**Acceptance:** deterministic fixture produces screening counts and evidence
table; exclusions include a reason; every extracted cell cites a real evidence
locator; point-in-time still enforced; no second research loop.

### G-OR-06 (P1) — Experiment cost/spend envelopes not unified with goals

**OpenResearch:** launch quote + running estimate + provider-reported billing;
running spend vs cap; unpriced shown unavailable; goal/swarm budgets separate
compute spend from model spend.

**Eclipse today:** web research cost ledger, run cost tracking, task budgets,
automation spend caps. No experiment-level compute vs model cost record.

**Borrow:** extend `GoalContract`/experiment budget with explicit `modelSpend`
and `computeSpend` (quote/running/actual/unavailable), persist per run/backend
via Fabric metadata; enforce caps before launch; unknown price never becomes 0.

**Acceptance:** launching over cap is refused with the cap named; provider
billing replaces estimate; unpriced backend shows unavailable; cost is visible
on experiment tree/report.

### G-OR-07 (P2) — Milestone/direction gates for long autonomous research

**OpenResearch:** stop gate requires 3 direction reviews since last user
message and two distinct failed mechanisms with verified results; stopped chats
stay paused across restarts; milestone reports are versioned/condensed.

**Eclipse today:** goal gates/judge/loop, bounded turn cap, report turn and
paused/resume controls already exist.

**Borrow (only if needed):** add optional direction-review milestone checks to
GoalContract (e.g., before an expensive direction change or stop), persisted as
ordinary GoalGate rows/verdict reasons. Do not block ordinary research or add a
second judge.

### G-OR-08 (P2) — Bundled research examples/eval fixtures are thin

**OpenResearch:** bundled nanochat demo ties literature → diagnosis → branch →
recorded run → figure/report → follow-up experiment.

**Eclipse today:** self-build eval/download eval fixtures exist; no deterministic
end-to-end experiment-tree/swarm/lit-review fixture.

**Borrow:** add a small deterministic fixture (synthetic metric generator or
existing deterministic toy task, no GPU/model needed) that proves baseline →
child branch → verified metric from log → regression flag → report artifact →
next experiment; use it as the eval gate for G-OR-01/02/03/04.

---

## 4. Copy / adapt / reject summary

| OpenResearch feature | Decision | Eclipse home |
|---|---|---|
| Experiment tree + Git branches/commit snapshots | **Copy/adapt (P0)** | `python/harness/experiments/` (new additive module) on `agent-memory.db`, existing worktree/code/artifact ids |
| Verified results/metrics from logs + bounded views | **Copy/adapt (P0)** | `experiments/` + `code/run_watch.py` + `artifacts/` |
| Backend-agnostic compute lifecycle | **Adapt local-first (P1)** | contract under `fabric/`/`code/execution.py`; `LocalBackend` first; remote optional |
| Research Swarm + Director envelope | **Adapt thin layer (P1)** | `a2a/` + `orchestration/` + `fabric/`; no new queue/store |
| Systematic literature review | **Copy protocol pattern (P1)** | `research/web_brief.py` + `web_deep.py` + `web_report.py` + academic providers |
| Compute/model spend split + quote | **Adapt (P1)** | `goals/` budget + `experiments/` + Fabric metadata |
| Milestone/direction stop gates | **Only if needed (P2)** | `goals/` |
| Bundled demo/eval | **Copy (P2)** | `python/tests/` + `code/eval` |
| Wrapping Claude/Codex/OpenCode/cursor CLIs; keepers | **Reject** | Eclipse is its own runtime; ACP adapter already exists for explicit external runtimes |
| 99 MB single binary / global unauthenticated dashboard | **Reject** | Eclipse local-first Python + operator-gated routes |
| Embedding a second agent loop/knowledge store | **Reject** | violates repository invariants |

**Adjacent patterns worth noting (not primary targets):**
- `ii-researcher`: simple ReAct-style search/reflection loop with streaming API +
  Next UI + MCP — validates keeping our stream/API/MCP surfaces thin.
- `gpt-researcher`: modular retriever registry and "smart context filtering"
  — our provider registry already covers retrievers; context filtering could be
  a later evidence-compression tune, not an architecture change.
- `deer-flow`: skills + subagents + sandboxes — already present in Eclipse
  (skills, A2A, coding runtime, code sandbox).
- `storm`: perspective-guided question asking — useful as an optional
  `lit_review`/research brief question generator, not a loop replacement.
- `LongCat-DeepResearch`: executable ResearchSpec + section-scoped revision —
  our report writer already uses structured sections; section-scoped revision is
  a possible future report-edit mode.

---

## 5. Recommended delivery phases

**Phase A — Experiment tree + verified metrics (P0, ~1 focused slice)**
1. Additive models/store in `python/harness/experiments/{model,store}.py` on the
   existing `AgentMemoryStore` connection; tables keyed by experiment/run ids
   and linked to existing workspace/task/run/artifact/evidence ids.
2. Pure rules: experiment state transitions, branch naming `orx/<slug>` (or
   `exp/<slug>`), one in-flight run per experiment by default (`force` flag),
   tree/ancestor validation, archived flag.
3. Deterministic metric/result contract + bounded view compiler (table/chart/
   signal/diff) over actual log/signal locators; `UNAVAILABLE` on missing proof.
4. Tools (`experiment_create`, `experiment_tree`, `experiment_run`,
   `experiment_record_result`, `experiment_view_set/get`) registered on the ONE
   registry with read permission for readers and approval-gated mutations.
5. Routes under `/experiments/*` (operator-gated) + minimal Experiments UI
   screen or extend an existing evaluation/experiments tab; Artifact Center
   producer for experiment reports.
6. Tests: tree/branch/run lineage, immutable snapshot/commit record, log-backed
   metric acceptance/refusal, parent regression, restart survival, no model
   fabrication.

**Phase B — Compute backend contract (P1)**
- `ComputeBackend` protocol + `LocalBackend` using existing code sandbox/process
  execution; snapshot archive + launch-intent row; Fabric durable job type wraps
  experiment run; idempotent dispatch/retry; log debt collection; cancel proof;
  quote/unknown pricing record. Add optional `SshBackend` later behind explicit
  config; fail closed when unavailable.

**Phase C — Literature-review mode (P1)**
- Add `lit_review` protocol/brief fields, screening ledger, seed citation
  chaining and evidence-table extraction over `research/web_*`; reuse academic
  connectors and `EvidenceStore`; report renders screening counts + evidence
  table with locators; add fixture/eval.

**Phase D — Gated research swarm (P1)**
- `SwarmSession` over A2A/orchestration/Fabric: roster from agent registry,
  frozen envelope, shared claim/result board on existing board/A2A tables,
  reviewer assignment, bounded Director tools, explicit start approval and
  pause/cancel; enforce concurrency cap at launch; no auto-merge. Add eval
  fixture proving envelope/cap enforcement.

**Phase E — Milestone gates + demo fixture (P2)**
- Optional GoalContract direction-review gate; deterministic end-to-end
  experiment fixture and Artifact report; benchmark scripts.

---

## 6. Non-negotiable invariants for any adoption

- **One agent loop** (`graph.py` / Python runtime). No second model loop,
  second tool registry, second scheduler, second queue or second database.
- **One durable store** (`agent-memory.db` + existing `eclipse-memory.db` for
  memory), **one artifact catalog**, **one event log**, **one approvals store**.
- **No fabricated results:** an experiment metric is only `OK` when backed by a
  recorded log/signal locator; missing/unpriced/ambiguous stays `UNAVAILABLE`/
  `AMBIGUOUS`; never infer from run status or memory.
- **Permissions fail closed:** experiment mutations and swarm start follow
  existing autonomy/approval/operator gates; remote backend config is explicit.
- **No auto-merge/auto-push:** Git branches/worktrees remain private until an
  operator action; existing promotion/rollback path owns landing.
- **Credentials never persist** in experiment/snapshot/report rows.
- **Keep files small:** add focused modules rather than growing `service.py`,
  `graph.py`, `web_tools.py` or existing oversized routers; run size budget.

---

## 7. Top five recommendations (if only a little is built)

1. **Experiment tree + verified result metrics** (G-OR-01/02): the highest-leverage
   missing piece; turns Eclipse code/research work into an evidence-backed
   experimental loop and naturally reuses worktrees, run_watch, artifacts and
   evidence.
2. **Lit-review mode** (G-OR-05): low-risk extension of the just-shipped deep
   research engine; immediately useful for finance/academic research.
3. **Local-first compute backend contract** (G-OR-03): define the lifecycle now
   over local execution so remote adapters are additive later.
4. **Gated swarm session** (G-OR-04): thin envelope/claim-board/reviewer layer
   over existing A2A/orchestration; only if multi-agent research is a priority.
5. **Deterministic demo/eval fixture** (G-OR-08): prove the loop before GPU or
   paid compute is involved.
