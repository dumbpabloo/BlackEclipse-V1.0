---
title: Autonomous Research Mode — Native Eclipse Plan
status: Implemented
last-verified: 2026-12-22
---

# Autonomous Research Mode — Native Eclipse Plan

> **Implementation status (2026-12-22):** implemented natively; see the
> canonical operating doc `docs/harness/autonomous-research-mode.md`. Shipped:
> ResearchMode tables/controller/events/tick, TaskScheduler work+reviewer turns,
> read-only reviewer allowlist + strict JSON/evidence validation, scoped
> revocable grant in the experiment authorizer, Fabric-backed durable
> experiment runs and result wakeups, report artifact registration,
> operator routes, agent tools, compact chat strip/commands and tests. Remote
> compute adapters, automatic swarm Director and a full Experiments workspace
> remain out of scope/follow-ups as planned.

**Question:** should Eclipse build the OpenResearch-style autonomous AI
scientist loop natively, and if so how?

**Recommendation:** **Yes — but as an opt-in "Research Mode" composed on
Eclipse's existing W4 task scheduler, agent runtime, experiment layer, event
system, approval/grant store and Artifact Center.** Do not port OpenResearch's
external-agent wrapper, single binary, second store or swarm Director in phase
one. The highest-value native piece is a durable, budgeted, reviewed
"continue the experiment loop without the user prompting every turn" mode.

Source basis: `docs/harness/openresearch-autonomous-scientists-rea.md` (REA of
OpenResearch `main` @ `e47a3f9`, PR #1485) and the existing Eclipse components
below.

---

## 1. Verdict: should we build it?

### Build it if the goal is one of these
- Let an agent iterate on a measurable objective over several rounds
  (backtest metric, factor/model tuning, deterministic coding benchmark,
  research experiment tree) while the user is away.
- Turn the experiment/metrics layer into an active loop rather than a passive
  API/tool surface.
- Give Eclipse a differentiated "autonomous scientist" capability that still
  obeys Eclipse's local-first, operator-gated, no-fabrication invariants.

### Do not build it if the goal is only these
- One-shot literature reviews or reports: the existing deep-research engine
  already covers that (`python/harness/research/`).
- A one-off code edit or a single experiment run: ordinary chat + experiment
  tools are enough.
- A clone of OpenResearch's external Claude/Codex/OpenCode wrappers: Eclipse
  already has its own ONE agent loop (`python/harness/graph.py`) and must not
  add a second runtime.

### Why it is worth doing here
Eclipse already owns most of the hard prerequisites, so the new work is a thin
orchestration/governance layer rather than a new platform:

| OpenResearch capability | Eclipse already has | What is missing |
|---|---|---|
| Agent loop & turns | `graph.execute_run`, `service.run`, checkpoints/resume, run events | A research-specific scheduler/prompt/state |
| Persistent continuation | W4 `TaskScheduler`, goals (`goals/goal_runtime.py`), loops (`goals/loop_runtime.py`), automation tick | Agent-owned open-ended *research* mode distinct from deterministic goal gates |
| Experiment tree | `python/harness/experiments/` (tree, branches, local compute, verified metrics, views, report) | Durable/async experiment runs, result wakeups, UI |
| Fresh reviewer | `a2a`/delegation, `RunRequest.allowedTools`, `plan_only` autonomy, TaskScheduler | A dedicated reviewer run contract and read-only enforcement |
| Budgets/approvals | `TaskBudget`, approval store, `grants.py`, `code/authorizers.py` | A session-scoped research approval envelope |
| Artifacts/reports | `ArtifactService`, existing report/artifact producers | Linking research reports into the catalog |
| UI/observability | GoalBar/GoalWatch, Event System, SSE/events | Compact research strip + activity card/panel |
| Durable queue | Execution Fabric (`fabric/`) | An `experiment` job path or durable experiment-run wrapper |

### Expected benefits
1. **Higher-leverage autonomy:** the agent can run multiple
   hypothesis → experiment → evidence → review cycles without the user typing
   "continue" each time.
2. **Better evidence discipline:** each continuation is grounded in recorded
   runs, logs, verified metrics and artifacts; a separate reviewer catches
   noise, leakage, unfair baselines and exhausted ideas before more compute is
   spent.
3. **Safety and auditability:** one durable research session per chat with
   explicit start/stop, scoped approval grant, turn/time/spend caps, quiet-wake
   backoff, and persisted review/decision records.
4. **Low build cost:** all core execution, scheduling, persistence, tools,
   artifacts and UI primitives already exist; the native implementation is a
   focused module plus small integration seams.
5. **Measurable and extensible:** deterministic fake-agent tests and eval
   fixtures can prove the loop; later the same state machine can support a
   Director-led swarm or remote compute without changing the core.

### Costs and constraints
- New state, controller, reviewer contract, scoped grants and UI surface.
- Long experiment runs currently block the calling tool/turn; real autonomous
  research needs durable Fabric-backed experiment jobs and result wakes.
- Chat history in Eclipse is largely client-side (the Rust/Chat front door
  sends history with each request); background research turns therefore need a
  server-owned research card/panel rather than pretending the existing chat
  transcript is server-authoritative.
- Autonomy can burn tokens; it must be off by default, operator-approved,
  visibly billed and hard-capped.

---

## 2. Scope and invariants

### In scope (first native version)
- A **Research Mode** attached to one chat/session, started by the user or by
  an approval-gated agent tool, stopped by user or agent, with persisted state.
- **Work turns** through the existing `TaskScheduler`/`service.run` that use the
  existing experiment tools and get a bounded research prompt.
- **Fresh reviewer turns**: separate runs with a read-only, tool-enforced
  reviewer profile and a strict evidence-review brief.
- **Durable, deterministic budgets**: max work turns, max reviewer turns, max
  wall time, max tokens/cost, max quiet wakes, per-turn `maxSteps`, optional
  local experiment run cap.
- **Scoped research approval grant** so experiment mutations inside an
  approved research session do not require a separate approval card for every
  call, while remaining bounded, auditable and revocable.
- **Compact UI**: research bar in chat + research activity/review card; no
  separate dashboard required.
- **Result wakeups** from experiment runs and normal chat/user messages.

### Out of scope for phase one
- A new agent loop, model adapter, queue/scheduler, database, event log,
  artifact catalog or approval store.
- Wrapping Claude Code/Codex/OpenCode/Cursor or adding OpenResearch keepers.
- Remote compute backends (SSH/Slurm/Modal etc.) inside the autonomous loop;
  the local sandbox/backend is enough for MVP, remote is a later explicit grant.
- Automated swarm Director/Research Swarm orchestration (keep existing gated
  `SwarmService`; revisit after Research Mode proves stable).
- Auto-merge, auto-push, publication or any out-of-workspace mutation.
- Porting OpenResearch's browser-free/unauthenticated dashboard model.

### Existing invariants that remain non-negotiable
- **ONE agent loop** (`graph.execute_run`); research turns and reviewer turns
  are normal runs.
- **ONE durable store** (`agent-memory.db`); new tables use the same connection.
  `eclipse-memory.db` remains memory only.
- **ONE scheduler/queue**: turns are `Task` rows dispatched by `TaskScheduler`
  (or Fabric for experiment jobs); the controller rides the existing automation
  tick/EventBus, never its own polling scheduler.
- **ONE event log** (Event System/HarnessEvent) and **ONE artifact catalog**
  (`ArtifactService`).
- **ONE approval/grant store**; no parallel permission store.
- **No fabricated results:** experiment metrics remain log-verified only;
  reviewer claims must cite recorded evidence; missing/unknown is `UNAVAILABLE`.
- **User always wins:** a user message/stop preempts autonomous continuation;
  no research turn starts while a user run is active in the session.
- **No new dependencies** unless a concrete need is proven.

---

## 3. Target architecture

```text
                         USER (chat UI / slash / approval card)
                                      │
              POST /api/autonomy/research/sessions/{sessionId}/...
                                      │
┌─────────────────────────────────────▼──────────────────────────────────────┐
│  ResearchController (new, thin, rides ONE automation tick + Event System) │
│  - single-writer lease + persisted ResearchSession state machine          │
│  - plan(): decide work / wait / reviewer / done / blocked / pause         │
│  - schedules TaskScheduler tasks (work turn, reviewer turn)                │
│  - listens run.completed/failed/cancelled + experiment terminal events     │
│  - enforces turn/time/quiet/token/cost/run caps                            │
│  - revokes scoped grant on stop/pause/feature-off                          │
└───────┬───────────────────────────────────┬────────────────────────────────┘
        │ Task (sessionId, metadata)        │ Read-only Task (reviewer)
        ▼                                   ▼
  Work turn: service.run ──► experiment tools ──► ExperimentService
  (normal agent loop, existing authorizers,     (local sandbox / Fabric job)
   research prompt block, goal snapshot)               │
                                                      ▼
                           ExperimentRun / verified metrics / results / logs
                                      │
                                      ▼
                         Fresh reviewer turn (plan_only + allowedTools)
                         reads tree/metrics/logs/artifacts, returns strict
                         evidence review; writes NO mutations, no delegation
                                      │
                                      ▼
                         Controller validates review + stores ResearchReview
                         → next Work turn with bounded review summary
                         → or stops/waits/asks user
```

### Key design choice: controller-driven reviewer, not agent-spawned reviewer
OpenResearch asks the main agent to call `delegate(review: true)` itself. Eclipse
should make the **controller** launch the reviewer run because:
- server code can enforce `plan_only` + `allowedTools` + `maxSteps` and reject
  any write/mutation tool call, instead of relying on prompt text;
- reviewer runs are durable/retryable Task runs with lineage, observations and
  cancellation through existing machinery;
- the main agent still makes the research decision: the next work turn gets
  the reviewer's bounded report, and the agent decides refine/pivot/wait/stop.

Optionally, expose a read-only `research_review` request/status surface or let
the agent request an earlier review, but the default post-turn review is
controller-scheduled.

### Key design choice: no server-side chat transcript rewrite
- Existing chat turns arrive from the Rust/TS front door with history; the UI
  owns the visible conversation.
- Research work/reviewer turns are still normal `service.run` runs with
  `sessionId=chatId` and `context.source="research"`; their outputs land in
  `HarnessRun`/events/artifacts.
- The UI renders a dedicated **Research strip** and **Research activity card**
  fetched from `/api/autonomy/research/...` (using the existing GoalWatch
  polling/SSE pattern). User messages stay in the normal chat; the controller
  treats them as priority input and resets the quiet counter.
- This avoids building a second chat-message store while keeping the loop
  observable and interruptible.

---

## 4. Data model (same `agent-memory.db`)

New package: `python/harness/research_mode/` (name chosen to avoid collision
with the existing `python/harness/research/` web-research engine).

### `ResearchSession`
One active (or last-stopped) research mode per chat/session; history rows kept
for audit/report.

Fields (bounded, no credentials):
- `id` (`research_<...>`), `sessionId` (chat), `goal` (bounded, e.g. 500 chars),
  `status` (`active | paused | waiting | stopped | completed | blocked`),
  `phase` (`work | reviewing | waiting_results | idle`),
- `startedBy` (`operator | agent | tool`), `approvalId` / `grantId`,
  `workspaceId` (bound at start; must match the session/workspace),
- `createdAt`, `updatedAt`, `startedAt`, `stoppedAt`, `stopReason`,
- `lastWakeAt`, `quietWakes`, `lastReviewId`, `lastWorkRunId`,
  `turnCountWork`, `turnCountReview`, `experimentRunCount`,
- `budget` JSON (frozen at start): `maxWorkTurns`, `maxReviewTurns`,
  `maxWallMinutes`, `maxTokens`, `maxCostUsd`, `maxQuietWakes`,
  `maxExperimentRuns`, `perTurnMaxSteps`,
- `usage` JSON: consumed turns, tokens/cost (unknown stays null/unavailable,
  never 0), startedAt/finishedAt for run tracking,
- `reviewerModel` optional snapshot: provider/model only, resolved credentials
  at run time via `model_credentials.py`; never API keys.

### `ResearchTurn`
One row per scheduled work or reviewer turn:
- `id`, `researchId`, `sessionId`, `ordinal`, `kind` (`work | review`),
  `trigger` (`start | user_message | run_result | review | resume | manual`),
  `taskId`, `runId`, `status` (`queued | running | completed | failed |
  cancelled | skipped`), `startedAt`, `finishedAt`,
  `summary` JSON (bounded output/reason/error), `artifactIds` refs.
- Idempotency key: `researchId + ordinal + kind + triggerKey` (prevents double
  scheduling after crash/retry).

### `ResearchReview`
- `id`, `researchId`, `turnId` (reviewer turn), `reviewerRunId`,
  `verdict` (`continue | done | blocked | wait`), `recommendedMove`
  (`refine | pivot | raise_bar | wait | stop`), `summary`,
  `evidenceRefs` (validated run/experiment/artifact/metric IDs),
  `validation` (`ok | repaired | rejected`), `createdAt`.

### `ResearchGrant` or scoped grant record
Reuse the existing approval/grant store with a new explicit kind
`research_session` (see §6). It must be session-scoped, expiring/revocable and
checked by the experiment authorizer. It is not a global `StandingGrant`.

### Events
Publish through the existing Event System (`service.bus`/Event System, same
event log), e.g.:
- `research.started`, `research.turn.queued`, `research.turn.completed`,
  `research.review.completed`, `research.waiting`, `research.blocked`,
  `research.paused`, `research.resumed`, `research.stopped`,
  `research.completed`, `research.grant.revoked`.
No separate research event table; `ResearchTurn` is state, events are audit/log.

### Migrations
Follow the module-owned additive migration pattern used by
`goals/store.py` / `experiments/store.py` on the ONE `AgentMemoryStore`
connection; no changes to `eclipse-memory.db`, no raw SQL outside the
repository's allowed store seam. Bump schema version and add rollback-safe
defaults.

---

## 5. Controller and state machine

### Single-writer
- `ResearchController` acquires the existing runtime/lease mechanism (same
  model as other background layers) so only one server process drives a
  session.
- It subscribes to:
  - existing **Event System** run completion/failure/cancel events
    (`run.completed`, `run.failed`, `run.cancelled`),
  - existing experiment terminal events (new hook from `ExperimentService`),
  - existing **automation tick** for periodic due checks/timeouts
    (`AutonomyService.tick` pattern; register via the existing automation
    bootstrap — no second interval loop in a new service),
  - user activity (a normal chat run completion or session message event).
- Every tick/event computes a pure plan for each active session and then
  performs at most one transition under the lease.

### Pure planning rules (like a deterministic reducer)
For an `active` session:
1. If feature flag is not effectively `on`, or the session is archived/
   deleted, or grant revoked → `stopped`/`paused` with explicit reason.
2. If any run is active for this session (user chat run, work run, reviewer
   run) → wait; never start a competing turn.
3. If a user run finished since last wake → reset `quietWakes` and treat the
   user's latest message as steering input for the next work brief; do not
   auto-start a research turn if a user turn is still queued/running.
4. If a work turn is queued/running → wait; on terminal:
   - completed → schedule reviewer turn (if budget remains) or close if budget
     exhausted;
   - failed/cancelled → apply the existing non-retryable/provider-cooldown
     classification (reuse `goals/goal_runtime.py` helpers where possible);
     retryable/transient → schedule one bounded retry or `wait` with wake time;
     non-retryable → `blocked` with actionable reason.
5. If a reviewer turn is queued/running → wait; on terminal:
   - valid review `done`/`blocked` → store review and close/block;
   - valid review `wait` → wait for experiment run events, with wake timeout;
   - valid review `continue` with `refine/pivot/raise_bar` → schedule next work
     turn with a bounded review summary;
   - invalid review → one repair attempt; if still invalid → `blocked`/`wait`
     with explicit reason (never fabricate a verdict);
   - reviewer failed due provider/limit → apply same failure policy as work.
6. If no work/review/active run and a due wake time has passed → schedule a
   work turn. Quiet-session accounting:
   - a wake that launches **no experiment run and receives no new experiment
     result** increments `quietWakes`; wait uses exponential backoff (default
     2 min base, capped);
   - at `maxQuietWakes` (default 3) transition to `stopped` with
     `stopReason="quiet"` and emit a visible event (unlike OpenResearch's silent
     give-up, Eclipse should persist and show the reason);
   - any new experiment run/result or user message resets the counter.
7. Budget checks run before every state transition: work/review turns, wall
   clock, tokens/cost (using existing usage fields; missing cost is
   `unavailable` in UI, never invented), experiment run cap, per-turn
   `maxSteps`.
8. Terminal states (`stopped`, `completed`, `blocked`): cancel/flag owned
   queued work? Decide: **stop cancels queued research turns and pending
   controllers**; in-flight experiment runs are left to the normal experiment
   cancel policy unless user chooses cancel, because they may have side effects
   already launched. `paused` cancels no work but starts no new turns.

### Start / stop semantics
- **Start** (`POST /api/autonomy/research/sessions/{sessionId}/start` or
  approval-gated `research_start` tool):
  - requires feature flag `HARNESS_RESEARCH_LOOP` not `off`;
  - requires no active goal/loop/research on the same session (one autonomous
    driver per session), no active user run;
  - binds workspace/root and model/agent snapshot; snapshots allowed limits;
  - creates the scoped grant via the approval/approval-store flow;
  - starts work turn 1 through `TaskScheduler`.
- **Pause / resume** (operator/UI): pause prevents new turns; active runs
  finish normally; resume resets `quietWakes` and wakes scheduling.
- **Stop**:
  - user/operator Stop is immediate and revokes the grant;
  - agent `research_stop(reason)` is allowed as a safe de-escalation (no
    approval needed; record reason as a milestone/report artifact);
  - reason persisted and visible; stopped sessions do not auto-restart on the
    next user message unless the user explicitly starts again or the agent
    receives a new approval-gated start request.
- **User message while active:** becomes steering context, resets quiet count,
  prioritizes the user turn; after it completes the loop resumes. User does
  not need to re-prompt "continue".
- **Delete/archive session/workspace loss/feature-off:** stop/park with reason,
  cancel queued tasks, revoke grant.

### Work-turn prompt and tools
- Do not grow `agents.py` with a large static prompt; add a conditional
  prompt/context block in `research_mode/prompt.py`, appended by `graph.py`'s
  existing context assembly when `context.source == "research"` or the session
  has active research. It teaches:
  - goal and current review verdict;
  - use the experiment tree tools (`experiment_tree`, `experiment_get`,
    `experiment_create`, `experiment_run`, metric/view/report tools) and never
    report a metric without a log locator;
  - one meaningful work round per turn, then end the turn (or wait for launched
    experiments);
  - stop or ask the user only when the goal is met/blocked/no idea/needs human
    decision; never ask "continue?" while active;
  - respect the approval grant/limits; no fabrication, no auto-merge/push.
- Work runs use the existing agent (`ECLIPSE_AGENT`/`CODE_AGENT`) and existing
  tool registry; experiment tools are already allowlisted via
  `EXPERIMENT_TOOLS`. New research tools (`research_start/status/stop`) are
  added to the closing allowlist surface and size budgets.
- Research run context tags: `context.source="research"`,
  `context.researchId`, `context.researchTurnId`, `context.goal` so
  `graph.py`/events/provenance can identify them and UI/observability can link
  them.

---

## 6. Reviewer design (read-only and evidence-bounded)

### Reviewer run contract
Create reviewer tasks with:
- fresh `runId` and fresh Task; `sessionId` = parent chat for lineage/UI, but
  `context.source="research-review"`, `conversationId=None` (do not pollute
  chat conversation memory);
- `agentId` = new `research-reviewer` preset (or `eclipse-agent` with a
  dedicated reviewer prompt supplied through `RunRequest.input.context` /
  research_mode prompt injection);
- `autonomy="plan_only"` (removes write/effectful tools via existing policy);
- `allowedTools` = closed read-only subset:
  experiment read tools (`experiment_get`, `experiment_tree`,
  `experiment_metrics`, `experiment_view_get`), run/log/status read tools
  (`run_inspect`, `runs`/logs read surface), artifact/evidence read/search
  tools, and read-only research/literature tools; **no** `experiment_create`,
  `experiment_run`, `experiment_metric_record`, `swarm_*`, `research_start`,
  `code_*` writes, terminal/shell, delegation, orchestration, git writes or
  MCP mutation tools. Enforce as the intersection of the preset and
  `allowedTools` (remove-only); add a regression test that a write tool call
  is refused by the runtime, not merely discouraged by prompt text.
- `maxSteps` capped (e.g. 6–10), `maxTokens`/timeout cap; credentials resolved
  through the existing `model_credentials` / task executor path;
- same provider/model as the parent session by default (so the reviewer is not
  weaker than the agent it judges); optional operator override for a stronger
  reviewer model, persisted only as provider/model id, never credentials.

### Evidence pack (bounded, no hidden thought)
The reviewer prompt receives only:
- goal text and current budget/phase;
- experiment tree summary (ids, titles, parent, branch, status, description);
- verified metric table + comparisons/views (existing `ExperimentService`);
- latest run receipts/log excerpts (bounded to locator lines/snippets) and
  quoted errors;
- artifact IDs/names and current research report status;
- previous review verdicts (bounded) so it does not repeat itself.
It does **not** receive raw browser/client chat transcript, secrets, hidden
agent reasoning or unrestricted filesystem access. It must cite run ids and
metric locators for claims; references are validated against the store.

### Reviewer output and validation
Strict JSON contract (parsed/validated like `goals/judge.py`):
- `verdict`: `continue | done | blocked | wait`
- `recommendedMove`: `refine | pivot | raise_bar | wait | stop`
- `summary` (bounded), `strongestNextIdea` (bounded)
- `evidenceRefs`: list of known experiment/run/metric/artifact IDs (validate;
  reject unknown IDs)
- optional `risks` / `questionsForUser`.
- One repair attempt for malformed JSON; after failure mark
  `reviewerStatus=UNAVAILABLE` and **do not auto-continue** (park/blocked with a
  reason, letting the user retry or stop). Never let an invalid reviewer output
  authorize another spending turn.
- Reviewer advises; next work turn prompt includes the validated review and
  tells the agent it may disagree with a one-line reason (mirrors OpenResearch
  `review.md`).

### Prompt-only vs enforced
Eclipse improves on OpenResearch here: reviewer read-only constraints are
**enforced by tool policy/allowlist**, not just text in the brief. Reviewer
output is untrusted data; the work-turn prompt quotes it as advisory data and
never treats it as system instructions.

---

## 7. Scoped research approval grant (avoid approval fatigue safely)

Current experiment tools require a single-use `experiment_action` approval per
mutation (`experiments/authorizers.py`). That is right for direct chat use but
would make an autonomous research session unusable: every
`experiment_create/run/metric` call would stall on an approval card.

**Proposal:** at research start, create a bounded `ResearchGrant` through the
ONE approval/grant store, from an explicit operator approval or Start Research
UI action:

- scope: `researchId`, `sessionId`, `workspaceId`, goal hash, start time,
  expiry/wall cap;
- allowed tool set: only research experiment mutations needed
  (`experiment_create`, `experiment_run`, `experiment_metric_record`,
  `experiment_view_set`, `experiment_report`) — no git push/merge, no swarm,
  no terminal/http/credential tools, no remote backend unless separately
  approved;
- limits: max experiment runs, max work turns, max tokens/cost, max wall time,
  max quiet wakes; enforced by controller and authorizer;
- every use is audited as an event with `researchId`/`turnId` and counts
  toward the cap; single-use/session-expiring; revocable from the pending
  approvals/permissions UI and automatically revoked on stop/pause/feature-off;
- `experiments/authorizers.py` checks an active grant for the calling run's
  research context **before** creating a per-call approval card; without a
  valid grant it keeps the existing single-use behavior;
- reviewer runs never receive the grant and cannot call mutation tools.

This is a new security surface, so it ships behind the feature flag and needs
its own authorizer tests + UI display of exactly what was granted and how much
budget remains. If the team is not comfortable with a session grant in phase
one, fallback is per-mutation approval cards (functional but poor UX).

---

## 8. Durable experiment runs and result wakeups

Autonomous research only becomes useful when an experiment can run
asynchronously and its result wakes the next turn.

### Current gap
`ExperimentService.run_experiment` executes through `ComputeBackend`
(`LocalBackend` over `code.sandbox`) directly within the calling tool/request
and writes a log; there is no Fabric job identity and no event that the
ResearchController can subscribe to. Long runs can outlive tool timeouts, and
there is no durable queue/receipt for an agent to "launch then end turn".

### Plan
1. **Fabric-backed experiment jobs (Phase 3 prerequisite):**
   - add an experiment worker or reuse the existing Fabric job mechanism
     (`fabric/manager.submit` with `Durable` mode); a job payload references
     `experimentId`, `runId`, command, snapshot, backend, timeout and invoking
     `researchId`;
   - `ExperimentService.run_experiment(..., queued=True)` creates the durable
     `ExperimentRun` row in `QUEUED` state and submits one Fabric job with an
     idempotency key; no second queue; the Fabric store is the queue/attempt
     log and existing run/event rows are the evidence;
   - the job runs the same `ComputeBackend.execute` path and updates the run
     row/log/cost; cancellation goes through Fabric + backend cancel proof;
     recovery replays only idempotent/never-started work;
   - emit `experiment.run.finished` / `experiment.run.failed` (and existing
     `ExperimentEvent`/Event System event) on terminal transitions.
2. **Keep synchronous behavior compatible:** the existing
   `/experiments/{id}/run` tool/API can keep its current wait/synchronous
   default; add an additive `queued`/`async` parameter or a dedicated
   `experiment_run_queued` path for research mode and future UI. The research
   prompt teaches launch-and-end-turn.
3. **ResearchController subscribers:** terminal experiment events for
   research-owned runs trigger a `work` turn with a bounded result digest
   (run id, status, exit, verified metrics if recorded, log locator); the
   worker does not invent missing metrics. The research mode transition from
   `waiting_results` to `work` happens under the same lease/idempotency.
4. **Report artifact on close:** when the session reaches `completed`,
   `stopped` (with report), or budget/quiet stop, call existing
   `ExperimentService.report_markdown`/`register_report_artifact` plus a
   bounded research-session summary (goal, turns, review verdicts, experiment
   tree, verified metrics, stop reason) and store the artifact id on
   `ResearchSession`. No second artifact store.

---

## 9. API, tools and permissions

### HTTP routes (operator-gated, under existing `/api/autonomy` passthrough)
Use the existing `/api/autonomy` → Python `/autonomy/...` front-door rule so
no new Rust route-parity rule is needed unless Rust adds native routes.

- `POST /autonomy/research/sessions/{sessionId}/start`
  body: `goal`, `budget` (bounded), optional `workspaceId`, optional
  `reviewerModel`, `start` mode; returns session + pending approval/grant info
  (or starts directly for operator UI call).
- `GET /autonomy/research/sessions/{sessionId}` (and list by session/project):
  state, phase, budget usage, turns, latest review, grant status.
- `POST /autonomy/research/sessions/{id}/pause|resume|stop`
  body reason/limits; stop revokes grant.
- `GET /autonomy/research/sessions/{id}/turns` and `/review/{reviewId}`:
  bounded turn/review history with run/experiment/artifact refs.
- Existing `/api/experiments/*` remains the operator surface for tree/metrics;
  research session links to experiment IDs.

### Agent tools
- `research_start(goal, maxWorkTurns?, maxMinutes?, maxTokens?, maxCostUsd?)`
  — `permission="write"`, effect `"write"`, classified with experiment/autonomy
  write class; authorizer requires single-use `research_action` operator
  approval (or UI Start). Handler validates flag/workspace/no active driver and
  creates session + grant from approval.
- `research_status()` — `permission="read"`.
- `research_stop(reason)` — safe de-escalation mutation; dedicated authorizer
  admits without an approval card only when it stops the caller's own active
  research session; records reason/milestone and emits event.
- Do not expose pause/resume to agents unless needed; operator UI can use them.
- Register in `EXPERIMENT_TOOLS` or a new `RESEARCH_TOOLS` allowlist; ensure
  `test_registry_visibility.py`, manifest generation, bypass audit and
  `policy` plan-only filtering stay green. Reviewer preset must NOT include
  `research_start`/`research_stop` (except maybe read-only status); keep the
  reviewer allowlist closed.

---

## 10. UI plan (compact, no new workspace)

Reuse the existing GoalBar/GoalWatch patterns (`goal-bar.tsx`,
`use-goal-verdict-watch.ts`, `use-goal-running.ts`), not a separate screen:

1. **Research strip in chat** (`src/components/chat/research-bar.tsx`):
   - visible when session has a research session; shows goal, status/phase,
     work/review counts, budget/time/token/cost (unknown shown as unavailable),
     quiet counter/next wake, latest reviewer verdict/move;
   - actions: Start research (operator), Pause/Resume, Stop; a "grant" badge
     showing the scoped experiment permissions and revoke path;
   - per-token billing warning while active (mirror existing token warning).
2. **Start flow:** a small dialog/command (`/research start "<goal>"`) with
   goal, budget caps, reviewer model (optional), workspace; Start creates the
   grant/approval and shows the card. If started from an agent tool, the normal
   single-use approval card shows the exact scope and budget before the run.
3. **Research activity card/watch hook** (`useResearchWatch`): fetch
   `/api/autonomy/research/...`; render a single transcript-like card or
   activity timeline (work turn → experiment run(s) → `Reviewed progress` line
   → decision) with links to runs/experiments/artifacts. Use existing
   SSE/event invalidation where available; poll like GoalWatch as fallback.
4. **Commands:** add `/research start|stop|status|pause|resume` in
   `src/lib/harness/commands/` (avoid duplicating existing `/goal`/`/loop`
   commands; help text explains one autonomous driver per chat).
5. **Artifact/Experiments links:** research report artifact opens in existing
   Artifact Center; research activity links to existing Experiment API; a full
   Experiments tree UI remains a separate later slice.
6. **Flag-off behavior:** Research strip/hidden, tools not advertised in
   effective allowlist, `/research` command explains feature disabled; no
   silent failures.

---

## 11. Files to add/change (predicted)

### New package `python/harness/research_mode/`
- `__init__.py`, `model.py` (contracts/enums/errors), `store.py` (tables/queries/
  migrations on AgentMemoryStore), `policy.py` (pure plan/transition rules),
  `controller.py` (lease/event/tick orchestration), `reviewer.py` (evidence
  pack, run contract, validation), `prompt.py` (work/reviewer prompt blocks),
  `tools.py` (research tools), `authorizers.py` (research start grant/stop
  admission), `bootstrap.py` (install layer, event subscriptions, automation
  tick hook), `report.py` (session report artifact).

### Integration seams
- `python/harness/service.py` / boot wiring (thin call only; mind size budget):
  install research layer after tasks/experiments/autonomy are available.
- `python/harness/main.py` or `routers/autonomy.py` + new
  `routers/research_mode.py`: include routes under `/autonomy/research`.
- `python/harness/schemas.py` maybe no change unless `RunRequest` needs an
  additive research field; prefer `input.context` tags already supported.
- `python/harness/tasks/bootstrap.py`: forward `metadata.allowedTools`
  (remove-only) to `RunRequest.allowedTools` for reviewer tasks; reuse existing
  `RunRequest.allowedTools`; no new execution loop.
- `python/harness/graph.py`: conditional research prompt/context injection and
  context tag handling; keep file under size ratchet by delegating to
  `research_mode/prompt.py` (re-pin only deliberately).
- `python/harness/code/policy.py`, `security/classification.py`,
  `code/authorizers.py`: research write tools/grant admission; add tests.
- `python/harness/experiments/service.py` / `store.py` / new
  `experiments/fabric_worker.py` (or `fabric/builtin_workers.py`): queued run
  path + terminal events + list/digest helpers for reviewer.
- `python/harness/agents.py`: add a minimal `research-reviewer` agent preset or
  conditional restricted surface; update allowlists/size budget.
- `python/harness/goals/`/`loop_runtime.py`: expose/check "one autonomous
  driver per session" guard (or research controller checks goals/loops stores).
- Front door: existing `/api/autonomy` and `/api/experiments` rules cover
  routes; verify `rust/route-parity.json` only, no new Rust route unless native
  Rust endpoints are desired.

### TS/UI
- `src/lib/harness/clients/research-browser.ts` (types/calls)
- `src/lib/harness/use-research-watch.ts`
- `src/components/chat/research-bar.tsx`
- mount in `src/components/chat/chat-pane.tsx`/`chat-input` near GoalBar
- `src/lib/harness/commands/command-specs-research.ts` + command registration
- tests under `src/**/*.test.ts(x)`/Vitest and existing size-budget ratchets.

---

## 12. Delivery phases and rough effort

Estimates assume one experienced full-stack engineer already familiar with the
repo; tests/docs included.

| Phase | Scope | Deliverable / exit gate | Rough effort |
|---|---|---|---|
| **0 — Decide & flag** | Confirm use cases, default-off flag `HARNESS_RESEARCH_LOOP`, reviewer/approval policy, budgets and one-driver rule; document migration/rollback | Approved RFC/plan + feature flag plumbing | 0.5–1 day |
| **1 — Research state + controller foundation** | Package, tables, pure state planner, lease/event/tick wiring, API start/status/pause/resume/stop, work turn via TaskScheduler with research prompt; stop/pause/budget/quiet logic; tests | A session can start, run one work turn through the normal runtime, pause/stop and persist across restart; no reviewer yet (or stub/manual) | 2–3 days |
| **2 — Fresh reviewer + continuation loop** | Read-only reviewer preset/allowlist, bounded evidence pack, strict review schema/validation, reviewer Task, work-turn continuation with review summary, transient/blocked handling, quiet backoff, report artifact | Work → review → next work loop works against a deterministic fake agent; reviewer cannot call writes; budgets/quiet/errors tested | 2–3 days |
| **3 — Scoped grant + durable experiments/result wake** | `ResearchGrant` in approval store + experiment authorizer check/audit/revoke; Fabric experiment worker/queued run + terminal event + controller wake; result digest; UI/status reads | Research session can launch a durable experiment, end its turn, be woken by verified result, and continue; approval/expiry/revocation tested | 3–4 days |
| **4 — UI, commands, observability** | Research bar, start dialog, activity/review card, commands, per-token warning, links to runs/experiments/artifacts, event integration | User can start/pause/resume/stop and watch the loop in chat; flag-off clean | 2–3 days |
| **5 — Hardening, recovery, evaluation & rollout** | Restart/recovery/idempotency, provider cooldown/non-retryable handling, workspace/session deletion, reviewer failure, feature-off kill, deterministic end-to-end eval fixture, live dogfood + safety tests, docs | Full targeted/full test suites, eval gate, security tests, docs updated; shadow→opt-in rollout | 2–3 days |

**Total MVP:** ~10–15 focused engineering days; add buffer for eval/live
hardening and review. Do **not** try to ship swarm Director/remote compute in
the same slice.

### Rollout gates
1. Flag **off** by default (no tool advertisement, no scheduling).
2. **Shadow** mode: compute & log would-be wakes/reviews without launching;
   inspect cost/noise on internal sessions.
3. **Opt-in on** for operator-started research; requires explicit approval
   grant and shows cost/stop controls.
4. Only later consider agent-requested start via approval card, optional
   stronger reviewer model, remote compute, and swarm integration.

---

## 13. Test and evaluation plan

### Python unit/contract tests (no live model)
- Pure `plan()` tests: every state transition, quiet backoff math, caps,
  review verdict handling, invalid/repaired/rejected review, budget
  exhaustion, user priority, one-driver guard, feature-off.
- Store/migration tests on isolated `agent-memory.db`: tables, idempotency keys,
  history survives restart, no secrets persisted.
- Controller integration with fake agent/run harness: start → work turn →
  reviewer turn → work turn → stop; restart mid-turn reconciles safely; no
  double scheduling; stop cancels queued tasks.
- Reviewer enforcement: reviewer run executes with `plan_only` + allowlist;
  calling `experiment_create`/`experiment_run`/`code` write/`delegate` is
  refused at runtime; read tools succeed; reviewer output validation rejects
  unknown evidence refs and malformed JSON.
- Grant tests: start creates scoped grant; experiment tool succeeds within
  scope/limits and logs audit; outside workspace/tool/limit/expired/revoked is
  refused; reviewer never sees grant; stop revokes; per-call approval still
  works without grant.
- Event/result wake tests: queued experiment terminal event triggers exactly
  one work turn; duplicate events/idempotent task IDs do not double schedule;
  metrics remain log-verified only; missing metric is never invented.
- Report artifact tests: close produces deterministic report registered through
  ArtifactService, no second catalog.
- Registry/policy/security audits: `test_registry_visibility`,
  `test_security_bypass_audit`, `test_security_integration`,
  `test_public_api`, size budgets.

### TS/Vitest tests
- Research bar state/render: active/waiting/paused/stopped/blocked, unknown
  cost shows unavailable, stop/pause/resume calls, flag-off hidden.
- Watch hook appends/updates one research card, ignores stale/duplicate
  responses, handles runtime starting/unavailable.
- Command parsing `/research start|stop|status|pause|resume`, event
  invalidation.

### Deterministic end-to-end eval fixture
Create a small non-GPU fixture (existing test harness) that proves:
1. baseline experiment created + run;
2. verified metric from cited log line recorded, parent comparison flagged;
3. reviewer run (read-only) reviews and recommends next move;
4. next child experiment created/pivoted and metric recorded;
5. budget/quiet stop or agent stop with reason;
6. report artifact registered and tree queryable;
7. adversarial cases: fabricated metric refused; reviewer write attempt refused;
   approval grant expiry/revoke blocks mutation; user message preempts loop.

Add to existing eval/construction/tests and record docs. Live model evals
should measure tokens per accepted experiment, no-progress rate, reviewer
agreement/quality and false-stop rate; do not claim scientific benefit without
measured live data.

---

## 14. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Token/API cost runaway | Default off; explicit approval grant; max work/review turns, wall time, tokens/cost caps; quiet 3-wake stop; per-token warning UI; stop kills queued turns. |
| Reviewer is same model and may miss flaws | Fresh context + strict evidence-only brief + cite run/metric IDs; optional stronger reviewer model; agent may disagree with one-line reason; user can stop; never treat review as proof. |
| Reviewer violates read-only intent | Enforce with `plan_only`, closed `allowedTools`, no delegation/experiment writes; runtime tests; review output treated as untrusted data. |
| Session grant over-permission | Only research experiment mutations in bound workspace/session; expires with budget/time; revocable; audited every use; no remote/git/shell/swarm; separate approval for anything else. |
| Approval fatigue vs safety | Session-scoped bounded grant is the compromise; fallback per-call cards if team rejects grant; start itself always explicit. |
| Two autonomous drivers fight (goal/loop/research) | One driver per session guard checked in API/tools/controller; UI shows which driver owns the session; user chat always preempts. |
| Crash/restart mid-turn | Single-writer lease, idempotency keys, durable Task/run rows, startup reconcile; queued work resumes only when safe; ambiguous outcomes become `blocked`/wait with reason, never silent retry. |
| Long experiment blocks turn | Phase 3 Fabric-backed queued experiment runs; Phase 1 limited to short deterministic experiments and clearly marked. |
| UI/chat history confusion | Research strip/card is server-sourced and distinct from client chat; roadmap can later add server-side chat message rows if desired, without pretending current client history is durable. |
| Scope creep into OpenResearch clone | Explicit non-goals (§2); defer swarms/remote/external CLIs; size-budget ratchets and tests guard new modules. |

---

## 15. Open decisions for the owner before implementation

1. **Start authorization:** UI Start only, or also agent-initiated
   `research_start` tool with an approval card? (Recommend: both, with
   agent tool requiring approval; default flag off.)
2. **Session grant:** accept the bounded `ResearchGrant` for experiment
   mutations, or keep per-mutation approval cards in v1? (Recommend grant;
   otherwise autonomous loops will stall.)
3. **Reviewer model:** same model as parent by default (OpenResearch choice) or
   configurable stronger reviewer? (Recommend same default + optional override.)
4. **Review failure policy:** on reviewer unavailable/invalid, park/pause for
   user or allow self-review fallback? (Recommend fail-closed `blocked`/`wait`
   with retry action; self-review fallback only if explicitly configured.)
5. **First target workload:** quant backtest/factor loop vs deterministic
   coding benchmark vs literature+experiment; pick one for the first eval
   fixture because experiment launch/verification requirements differ.
6. **UI depth:** compact chat research bar/card first vs full Experiments
   workspace; recommend compact chat first.

---

## 16. Bottom line

**Build it natively, in phases, as an opt-in Research Mode** over Eclipse's
existing task scheduler, agent runtime, experiment layer, Fabric, reviewer
delegation, events, artifacts and approvals. The payoff is an auditable,
budgeted, evidence-first autonomous experiment loop that no one else in the
local-first desktop niche offers out of the box. The main engineering risk is
not the agent loop — Eclipse already has it — it is **async experiment
execution + a safe session approval grant + a reviewer that is actually
read-only**. Deliver those three deliberately; reject the OpenResearch features
that violate Eclipse's invariants (second loop/store/queue, external-agent
wrappers, unauthenticated dashboard, auto-merge).
