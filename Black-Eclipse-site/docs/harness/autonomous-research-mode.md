---
title: Native Autonomous Research Mode
status: Current
last-verified: 2026-12-22
---

# Native Autonomous Research Mode

Opt-in durable research loop on Eclipse's ONE runtime: a working agent
advances a bounded goal through experiment turns, a fresh read-only reviewer
checks recorded evidence, and the controller continues, waits or stops within
explicit budgets. It is off by default and adds no second agent loop, queue,
database, event log, artifact catalog or approval store.

Plan and rationale: `docs/harness/autonomous-research-mode-plan.md`. Source
REA: `docs/harness/openresearch-autonomous-scientists-rea.md`.

## Enable and configure

Set `HARNESS_RESEARCH_LOOP=on` (default `off`; `shadow` records would-be
turns as skipped rows/events without launching tasks). Optional defaults:
`HARNESS_RESEARCH_MAX_WORK_TURNS` (12), `HARNESS_RESEARCH_MAX_REVIEWS` (24),
`HARNESS_RESEARCH_MAX_WALL_MINUTES` (120), `HARNESS_RESEARCH_MAX_QUIET_WAKES`
(3), `HARNESS_RESEARCH_MAX_TOKENS` (0 = no cap), `HARNESS_RESEARCH_MAX_COST_USD`
(0 = no cap). Per-session `budget` overrides are validated by
`research_mode/model.py`; unknown keys and out-of-range values fail closed.

The global autonomy kill switch also disables Research Mode. Turning the flag
off stops active sessions on the next automation tick and revokes their grants.

## State and controller

`python/harness/research_mode/` owns five additive tables on
`agent-memory.db`: `ResearchSession`, `ResearchTurn`, `ResearchReview` and
`ResearchGrant` (plus a rollback-safe `experimentRunBaseline` column migration).
No credentials are stored; model snapshots contain provider/model/base URL only.

`ResearchService` is the single controller for this Python sidecar process:

- **Start** (`POST /autonomy/research/sessions/{sessionId}/start` or the
  approval-gated `research_start` tool) refuses when the flag is off, another
  research session or active goal/loop owns the chat, or a user run is active.
  It freezes budget/model/workspace, creates a scoped grant and schedules work
  turn 1 through the existing `TaskScheduler` (`TaskType.GENERAL`, metadata
  carrying `sessionId`, `workspaceId`, `autonomy`, `maxSteps`, `allowedTools`
  and `research*` tags).
- **Work and review turns** are ordinary `Task` rows executed by
  `service.run`; `tasks/bootstrap.py` forwards the metadata to `RunRequest`,
  and `research_mode/prompt.py` adds a work or reviewer prompt block in
  `graph.py`. They are not a second execution path.
- **Controller-driven reviewer:** after a completed work turn, the controller
  schedules a FRESH review task/run. Review tasks carry `autonomy="plan_only"`
  and a remove-only `allowedTools` allowlist (`REVIEW_ALLOWED_TOOLS`: experiment
  read tools, run/log/artifact reads, filesystem reads, memory search only).
  The reviewer never receives the session grant, write tools, delegation,
  shell or `research_start`/`research_stop`.
- **Review validation:** strict JSON `{verdict, recommendedMove, summary,
  optional nextIdea, evidenceRefs}`. Unknown fields/verdicts/moves, empty
  summaries and unknown evidence IDs are rejected. One repair turn is allowed
  per invalid review; a second invalid answer blocks the session rather than
  auto-continuing. Valid `done`/`blocked` close it, `wait` parks until an
  experiment terminal event or the 2-minute wake timeout, and `continue`
  schedules the next work turn with the review report as advisory data.
- **User priority:** a normal chat run active in the session prevents a new
  research task; when it finishes, its query becomes bounded steering input,
  quiet wakes reset, and work resumes. Research/review task runs are recognised
  by task/run lineage and are never mistaken for user messages.
- **Budgets and quiet stop:** before each scheduling transition the controller
  checks work/review turn caps, wall clock, token/cost caps, optional
  `maxExperimentRuns` (runs tagged with `researchId`) and quiet wakes. A work
  turn with no new experiment/run/verified metric increments `quietWakes`; at
  `maxQuietWakes` the session stops with a visible reason. Wait backoff uses
  the existing transient-cooldown helpers and 2-minute quiet waits.
- **Pause/Resume/Stop:** pause revokes the active grant and starts no new
  turns (an already queued/running turn finishes); resume resets quiet wakes,
  reissues a bounded grant with the same scope/expiry and wakes scheduling.
  Stop is immediate, cancels/flags the active queued research task, revokes the
  grant, persists the reason and emits `research.stopped` (or
  `research.completed`/`research.blocked`). `research_stop` is a safe
  de-escalation admitted only for the caller's own active/paused research chat.
- **Reports:** terminal states register a deterministic Markdown summary
  (goal, turns, reviews, experiment tree, verified metrics/locators, stop
  reason, cost/tokens with missing values shown as `UNAVAILABLE`) through the
  existing `ArtifactService` and store its id on the session. A missing
  artifact service does not invent a report.
- **Events/tick:** the controller subscribes to the existing `EventBus` for
  task terminal events, normal run completion (user input/cancellation) and
  `experiment.run.finished|failed|cancelled`; periodic wake checks use the
  existing automation engine tick hook. Events include `research.started`,
  `research.turn.queued`, `research.paused|resumed|stopped|completed|blocked`,
  `research.waiting`, `research.review.completed|invalid`,
  `research.grant.issued|revoked`, `research.turn.recovered_failed` and
  `research.turn.shadow`.

The controller assumes Eclipse's existing single Python runtime sidecar per
`agent-memory.db`; it relies on task rows/leases and idempotent turn checks,
not a second distributed lease system.

## Scoped research grant

`ResearchGrant` is stored in the same `agent-memory.db` and created by an
operator route start or an approved `research_start` tool call. It permits only
`experiment_create`, `experiment_run`, `experiment_run_cancel`,
`experiment_metric_record`, `experiment_view_set` and `experiment_report` for
the bound session/workspace until expiry. `experiments/authorizers.py` checks
the grant BEFORE creating a per-call approval card, and only when the calling
run is a task-scheduled, queued/running WORK turn of that same research session
(`ctx.task_id` -> `ResearchTurn`). Ordinary chat runs, reviewer turns, other
sessions and expired/wrong-workspace/paused/revoked grants keep the existing
single-use `experiment_action` approval path. Every grant use increments `uses`,
is checked against `maxExperimentRuns`, and emits `experiment.grant.used`.

## Durable experiment runs

`ExperimentService.run_experiment(..., queued=True)` (tool `experiment_run`
argument `queued` or `async`; route `RunBody.queued`) creates the normal
`ExperimentRun` row in `QUEUED` state and submits one durable Execution Fabric
job of type `experiment` on the existing `code` queue (worker kind `code`,
60-minute timeout, one attempt). The job payload references the run id,
snapshot metadata, command, timeout, workspace/session and optional
`researchId`; its idempotency key is `experiment-run:{runId}` and the job id is
stored on the run row.

The code worker detects `job.type == "experiment"` and calls
`ExperimentService.execute_queued_run`, which reuses the same `ComputeBackend`
receipt/log/cost path and updates the run row/experiment status, emitting
`experiment.run.queued|finished|failed|cancelled`. Cancelling a queued run asks
Fabric to cancel its job and records `cancelVerifiedAt` only for a job not yet
started or a worker-confirmed cancelled execution. Missing Fabric returns
`EXPERIMENT_FABRIC_UNAVAILABLE`; submit failure marks the run FAILED and emits
`experiment.run.failed`. Research work runs launched by experiment tools tag
their runs with `researchId`, enabling the grant's run cap and the reviewer's
evidence refs. Local backends run inside the existing isolated `code.sandbox`;
remote compute remains outside the session grant.

## Operator API, tools and UI

- Routes (`python/harness/routers/research_mode.py`, operator-gated, fronted by
  the existing `/api/autonomy` Rust passthrough): `GET
  /autonomy/research/sessions/{sessionId}`; `POST .../start|pause|resume|stop`;
  `GET .../turns` and `.../reviews`. Start body carries `goal`, optional
  `budget`, `workspaceId`, `reviewerModel` and provider/model/baseUrl.
- Agent tools (`register_research_tools` in `agents.py` `RESEARCH_MODE_TOOLS`):
  `research_start` (write, single-use `research_action` approval),
  `research_status` (read) and `research_stop` (write, own-chat de-escalation).
  `code/policy.py`, `security/classification.py` and `code/authorizers.py`
  include them in plan-only removal/effect classification/authorizer chain.
- Slash command: the existing `/research` command keeps `/research <question>`
  (cited web research) and `/deep-research` unchanged; when the first word is
  `start|status|pause|resume|stop`, `command-handlers.ts` routes it through
  `command-handlers-research.ts` to the Research Mode routes. This avoids a
  duplicate command name.
- Client: `src/lib/harness/clients/research-browser.ts` and
  `use-research-watch.ts` poll the status route and expose start/pause/resume/
  stop. `research-bar.tsx` mounts near `GoalBar` in chat: hidden when the flag
  is off and no session is active; start form with goal/turns/minutes/
  workspace/optional reviewer; active card with phase, work/review/quiet caps,
  token/cost (`UNAVAILABLE` when unknown), per-token billing warning, scoped
  grant badge, latest reviewer verdict/evidence, bounded activity timeline and
  report artifact link. `/research start|status|pause|resume|stop` explains a
  disabled flag instead of failing silently; the shared spec lives in
  `command-registry.ts` (existing `research.run`) and the control handler in
  `command-handlers-research.ts`.

## Boundaries and known follow-ups

- No remote compute backends, swarm Director, auto-merge/push/publication or
  separate Experiments workspace in this slice.
- The chat transcript remains client-owned; the research card is server-sourced
  from research routes and links to experiment/run/artifact data.
- Provider `totalCost` is not a persisted column on every run; cost shows
  `UNAVAILABLE` unless the run execution records it. It is never estimated.
- Automatic gated swarm dispatch from `swarm_dispatch` remains an existing
  follow-up in `docs/harness/experiments-and-swarms.md`.

## Tests

- `python/tests/test_research_mode.py`: start/driver guard, work->review->
  continue/done state machine, read-only reviewer surface, scoped grant
  task-turn/workspace/expiry/run-cap enforcement, pause/revoke/resume/reissue,
  quiet/backoff/wait, invalid review repair/fail-closed, user-run priority,
  shadow mode, durable Fabric queued experiment + terminal wake, tools/routes/
  authorizers and report artifact.
- `python/tests/test_experiments_openresearch.py`: experiment tree/metrics/
  views/swarms/lit-review plus existing run-receipt contracts.
- TS: `research-browser.test.ts`, `command-handlers-research.test.ts`,
  `research-bar.test.tsx`, command registry contract. The concurrent
  standalone-bold heading promotion required aligning the stale expectation in
  `src/lib/chat/math.test.ts` (heading instead of paragraph); no runtime change.
