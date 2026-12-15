---
title: Autonomy — goals, gates, loops and heartbeats (W4)
status: Current
last-verified: 2026-12-14
owner: Agent runtime
---

# Autonomy (W4)

Eclipse can carry an objective across turns without a human re-prompting it, and
it can run a session-scoped cadence. The design rule is simple: **deterministic
gates are authoritative; the judge is advisory; the user always wins.**

This doc explains the system as built. The plan and slice history are in
`docs/harness/roadmap/w4-autonomy-plan.md`.

## Why it exists

Hermes-style harnesses offer `/goal`, `/loop` and `/heartbeat`. Eclipse already
had durable tasks, leases, retries, evidence verifiers and a sandboxed command
broker. W4 connects those existing seams into a bounded autonomy loop instead of
adding a second agent loop or scheduler.

## Components

| Piece | File | Responsibility |
|---|---|---|
| Goal contract | `python/harness/tasks/model.py` (`GoalContract`, `GoalGate`) | Objective, deliverables, constraints, acceptance, budgets, `verification`/`boundaries`/`stop_when`; a gate names a closed command class |
| Goal store | `python/harness/goals/store.py` | `GoalRecord` (contract/gates/turns/session/model/workspace/`currentRunId`), `GoalVerdict`, `GoalGateRun`, `AutonomyLoop`; additive migrations `2026-11-12-006-goal-autonomy` and `2026-11-17-007-goal-live-turn` |
| Goal loop | `python/harness/goals/goal_runtime.py` | Create, start a turn (a durable task), evaluate gates → judge → verdict, apply `done/continue/blocked/wait`, pause/resume/cancel, diagnostic no-progress counter (never a hard stop) |
| Gate runner | `python/harness/goals/gates.py` | Closed `COMMAND_CLASSES` + validated argv → `policy.decide_command` → `sandbox.run`; tail-only output; exit-code failure is definitive |
| Judge | `python/harness/goals/judge.py` | One strict-JSON model call (one repair), gate-aware downgrade, no tools, no transcript |
| Loop runtime | `python/harness/goals/loop_runtime.py` | Session loops/heartbeats; idle-only, coalescing, digest suppression, max ticks, one run in flight |
| Wiring | `python/harness/goals/bootstrap.py`, `python/harness/tasks/bootstrap.py` | Install on the service, subscribe terminal task events, register the heartbeat on the automation tick |
| API | `python/harness/routers/autonomy.py`, `src/app/api/{goals,loops}` | Operator-gated create/read/control/verdicts/health |
| Commands | `src/lib/harness/commands/*` | `/goal`, `/goal status|pause|resume|cancel`, `/loop`, `/heartbeat` |
| UI | `src/components/chat/goal-bar.tsx`, `src/components/chat/goal-row.tsx`, `src/lib/harness/goal-transcript.ts`, `src/lib/harness/goal-activity.ts`, `src/lib/harness/use-goal-running.ts`, `src/lib/harness/clients/autonomy-browser.ts` | ONE goal strip in the chat screen (session-scoped, one goal, Pause + `⋯` menu) and ONE transcript card per goal (`goal-<goalId>`, rewritten each turn); the composer's submit button becomes Pause while the goal runs. The card also renders the turn's parallel fan-out through the shared `ParallelAgentsPanel`. The browser calls the Next `/api/goals` + `/api/loops` front door (never the server-only `autonomy-client`, which imports the Python launcher) |

## The turn loop

```
goal created ──► plan + first task (durable)
                     │
             TaskScheduler claims it
                     │
              service.run (the ONE runtime)
                     │
        terminal task event (completed/failed/blocked)
                     │
              GoalRuntime.evaluate
                     ├─ run gates (deterministic, sandboxed)
                     │    └─ any fail ──► continue (or blocked at the turn cap); judge NOT called
                     ├─ all pass ──► judge (strict JSON, one repair)
                     │    ├─ done     ──► complete through the task verifier
                     │    ├─ continue ──► next durable task with a compact brief
                     │    ├─ wait     ──► paused + nextRunAt
                     │    └─ blocked  ──► park the task BLOCKED with the reason
                     └─ no-progress counter: diagnostic only, never a stop
```

A queued turn asks the task scheduler to tick immediately (`TaskScheduler.wake`),
so the first model call starts in well under a second instead of waiting for the
periodic pass.

A continuation is a **fresh run**, carrying the contract, the last failing gate
tail, the evidence handles and the next-step hint — never the transcript. The
turn cap (`HARNESS_GOAL_MAX_TURNS`, default 20) and the goal's `TaskBudget` are
the spend ceiling; exceeding a budget ends the task BLOCKED with the violated
cap named (the existing scheduler path). Reaching the turn cap ends the goal
**BLOCKED** with the reason named; `/goal extend <turns>` (bounded, audited) is
the only way to grant more.

**The cap ends with a report, not a dead end.** OpenCode spends its last step on
a forced text-only answer; Eclipse spends one **non-counted report turn** before
the block. When the cap is reached and the turn still says `continue`, the goal
queues a task whose brief is "FINAL REPORT — do not start new work" with
`maxSteps=2`; the runtime's existing `finalizing` path unbinds the tools on the
last step, so the turn produces a handoff instead of another tool loop. That turn
does not consume the budget (it is the report, not work), can happen only once
per goal (`contract.wrapUpDone`), and its verdict is forced `blocked` — the goal
is still honest that the work was not verified done. `HARNESS_GOAL_WRAPUP=off`
restores the immediate block. The goal's output is stored on the verdict, so the
card and `/goal show` display the handoff (see "Goal output").

Two invariants keep a turn honest:

- **A failed run never reaches the judge.** Gates and the judge are skipped when
  the dispatched run did not complete; the next turn's brief carries the failure.
  (Before this, a failed run still paid for a gate sweep and a judge call.)
  The verdict reason is the RUN's actual error (unwrapped from `{code, message}`),
  never a bare "the turn did not complete".
- **A configuration failure, an exhausted account quota or a missing
  entitlement ends the goal at once.** A missing API key, an unknown provider, a
  refused endpoint, a provider with no base URL, a provider 429 such as "monthly
  usage limit reached", a 403 "this workspace doesn't have OpenCode Go", or a
  402 "requires more credits" cannot be fixed by retrying the same turn, so the
  first such run verdicts `blocked` with the remedy instead of burning all 20
  turns on identical failures. A provider whose credential pool is **cooling**
  is the exception: a cooldown is transient and self-healing, so the goal
  verdicts `wait` with a wake time (the pool's exact remaining cooldown, or
  `HARNESS_GOAL_COOLDOWN_WAIT_S`) and resumes on its own — it never blocks.
  `/goal resume` remains available for an operator to retry sooner.
  **A refused key is not cooling.** The pool records a 401/403 as a *rejected*
  credential and the run error carries the provider's own sentence
  (`the provider rejected this credential (HTTP 403): …`), with no fake wake
  time. The goal therefore blocks immediately with the remedy instead of
  waiting out an hour for a key that can never recover on its own.

## Credentials for a scheduled turn

A goal turn is dispatched by the TaskScheduler, not by a chat request, so it has
no per-request model payload to carry the operator's credential. Historically it
fell back to `HARNESS_TASK_API_KEY` / `HARNESS_JOB_API_KEY` — a **snapshot of the
process env taken when the Python child was spawned**. A key saved in Settings
*after* the runtime started was therefore invisible to the worker, and every turn
after the first failed with `Provider '<id>' is not configured (missing API key)`
even though Settings showed the key.

Resolution now happens **at turn time**, in this order:

1. `python/harness/model_credentials.py` → `GET /api/harness/model-settings`
   on the front door, which reads the encrypted Settings vault for the pinned
   provider — the authoritative, always-current source, then
2. `HARNESS_TASK_API_KEY` / `HARNESS_JOB_API_KEY` as a fallback for an env-only
   deployment or an unreachable front door.

The ordering is deliberate. The env pair is a **spawn-time snapshot**, so after
an operator fixes a key the turn (which carries the fresh credential per
request) would succeed while the goal's **judge** — which resolves its own
settings in the long-lived process — still called the provider with the dead
key and blocked the goal with `the judge could not answer: 401 Invalid
credential`. Vault-first means one key fix reaches the judge too, with no
restart.

The front-door route is loopback-only, requires the operator token when one is
configured, and answers `no-store`. The key lives in the Python process's memory
for a short TTL only — never on disk, in a log, or in an error message.

The response distinguishes two failures that used to be reported identically
(`ModelSettings.key_status`):

| `key_status` | Meaning | Goal verdict |
|---|---|---|
| `absent` | the vault answered and holds no key for this provider | `blocked` — "not configured (missing API key)" |
| `undelivered` | a key EXISTS in Settings but could not be read/delivered (vault decrypt failure, front door unreachable) | `blocked` — "configured in Settings but was not delivered to the agent runtime; restart Eclipse" |

Both stay non-retryable (`_NON_RETRYABLE_MARKERS`): retrying the same turn
repeats the same failure. The distinct message points at the real remedy instead
of sending the operator to rotate a key that was never the problem. The same
resolver backs session loops (`loop_runtime._settings_for`), the goal judge, and
pinned automation/bot runs (`automation/dispatcher.py`).
  `POST /goals` also refuses to create a goal when the effective provider has no
  key (the goal would run as a scheduled task and cannot inherit chat's
  per-request key).
- **A judge `done` must pass the task verifier.** Completion goes through
  `verify_task` — the same authority the chat settlement path uses — and the task
  is completed *before* the goal is marked completed. A judge can say `continue`,
  `blocked` or `wait`; it can never complete a goal on prose alone.
- **Provenance is not delivery (2026-12-12).** Before a `done` can stand, the
  record must contain an answer the run actually wrote (`outputRecorded`) and
  `goals/delivery.answer_delivery_issue` must accept it: empty, cut-off or bare
  refusal answers are `continue` (or `blocked` at the turn cap), whatever the
  judge and the evidence ledger say. This is the gate that used to report a goal
  "done" while its final message ended mid-sentence.
- **A long goal persists its verdict first.** When a completed turn carries a
  long answer (or a finance/research/data/code task), `goals/delivery.write_goal_report`
  writes it to a Markdown artifact before completion is decided and records the
  `reportArtifact` (`path: artifact://…`) on the goal verdict. A truncated chat
  message can no longer lose the report; the artifact is the durable copy.
  `/runs/<id>/status` and the `run_inspect` tool expose the goal verdict, stop
  reason and artifact ids for an operator.

The **no-progress counter** hashes the verdict, the gate results, the evidence
handles *and the turn's normalized output*. It is **diagnostic only**: a repeat
digest never terminates a goal. The turn cap and the task budget are the only
hard stops. This guard used to terminate a productive gate-less research goal at
turn 4/20 merely for repeating the same verdict shape — the exact failure the
user saw. An explicit `/goal resume`, `/goal re-judge` or `/goal extend` also
clears the counter.

A goal created from chat is **session-scoped** (`sessionId`), so the "user always
wins" rule has a session to inspect. A goal turn is also **visible in the chat
transcript**, as ONE message per goal (not one per turn): `useGoalWatch` polls the
front door while the conversation is open, creates/writes the card by
`goal-<goalId>`, and rewrites that same id with the turn's live steps and
then the verdict — so a ten-turn goal is one card. The live steps come from the
run's **whole persisted trace**, not only its tool rows: memory recall/profile,
the response and quant plans, the repo map, every tool call and a failed
`run.failed` row carrying the real error, so a turn that stops before its first
tool call still shows why. A terminal error or a verdict closes the card; a late
activity poll can never rewrite it with a blank "failed". A goal that leaves the
open set (the turn that finishes it) is swept one
last time for its closing verdict, because it records the verdict and flips its
status in the same instant; goals that finished before the chat mounted are never
replayed. While a turn runs, its run id is not exposed by the task (the task's
`assignedRunId` and execution rows appear only when it finishes), so the watcher
derives `taskrun_<taskId>_<attempt>` candidates and keeps the first the runtime
knows. The one GoalBar strip is mounted by the chat screen, scoped to that
session, and shows a single goal; the composer's submit button becomes Pause
while the goal is active (`useGoalRunning`).
One active goal per session is enforced
(`GOAL_ALREADY_ACTIVE`) unless the caller passes `allowParallel`. A goal turn is
a normal task run dispatched **inside the goal's workspace**
(`RunRequest.workspaceId` from the task metadata), so the agent's edits and the
gates check the same tree.

A turn is enqueued as a **TODO** task: the scheduler's atomic claim accepts only
TODO, so marking a turn IN_PROGRESS at enqueue time (the old behavior) stranded
it invisibly and the goal sat active forever. `start_tasks` also repairs rows the
old path left behind (`repair_orphaned_goal_tasks`, scoped to `metadata.goalId`).
A plan that `recompute_plan` marked COMPLETED when the previous turn finished is
reopened before the next task is queued (`resume_plan_for_work`, audited REOPEN;
plus the same repair at boot), because the scheduler only runs tasks in a
RUNNING plan. The completion verifier is chosen from the contract's `taskType`; `/goal --type
finance|research|code|...` pins it, and inference prefers an explicit code
*action* ("build", "implement", "fix") over a passing mention of a code noun —
"data available in this app" no longer makes a backtest goal a code task.

`/goal retry` (API `POST /goals/{id}/reevaluate`) re-reads the **last finished
turn's** run and judges it again without starting a new run. It is the recovery
path for a transient judge/schema failure or a verifier that has since become
satisfiable. The status strip lists every active goal (not just the newest) and
shows its phase: `queued` while the turn is TODO, `running` while the task is in
flight, plus the live run id and per-goal verdict history.

A task-dispatched turn keeps the agent's **own** tool surface
(`context.taskRun` skips the chat code profile) and enables the analysis sandbox
(`RunRequest.analysisEnabled`). Without those, a finance goal could describe a
backtest but never fetch `get_historical_prices` or compute with `analysis_run` —
the exact failure the live finance goal exposed. A **backtest is research, not
execution**: the trading-intent classifier is word-bounded and treats
backtest/simulation markers as analysis, so a rule's “entry”/“exit” and an
acceptance's “all” can never narrow the run to the 18-tool trade surface; task
runs skip the trade surface entirely, so a quoted previous verdict cannot
re-classify them. The turn brief for `finance`/`data` goals names that
data/compute route explicitly. The judge now also receives the run's token/tool/
step counts (it used to read an always-empty `metrics` object).

## Gates

A gate is **not** a shell string:

```json
{ "id": "typecheck", "check": "typecheck", "args": {}, "timeoutSeconds": 600, "retries": 0 }
```

`check` is one of `unit_test`, `python_test`, `typecheck`, `lint`, `build`,
`format_check`. `build_argv` pins an absolute executable and validates every
argument; `sandbox.run` scrubs the environment (no `HARNESS_*`, no callback
token, no provider keys), uses the workspace root as cwd, and enforces the
timeout/output caps.

- A goal with gates **must** have a live `workspaceId`; creation refuses
  otherwise (`WORKSPACE_REQUIRED_FOR_GATES`). When the code workspace capability
  is installed the id is also resolved at creation, so a released workspace is
  refused (`WORKSPACE_UNAVAILABLE`) instead of failing every turn.
- A `plan_only` goal cannot declare gates (`GATES_REQUIRE_EXECUTION`).
- A non-zero exit is returned once and never retried. Only infrastructure
  failures (`COMMAND_EXECUTABLE_MISSING`, `SANDBOX_UNAVAILABLE`, timeout) may be
  retried, up to the gate's `retries`.
- Output is stored tail-only (3 KB) and the judge is told it is untrusted data.

## The judge

- Called **only** when every gate passed (or when the goal declares no gates).
- Returns `done | continue | blocked | wait`, a reason, evidence handles, an
  optional `nextStep`, and `wakeAt` (required for `wait`).
- Invalid JSON: one schema-repair attempt, then `blocked`
  (`JUDGE_INVALID_OUTPUT`). Before validation the answer is normalized: a
  `decision`/`status`/`result` key is accepted as the verdict, `completed`/
  `in_progress`/`stuck` map to the closed enum, `explanation`/`summary` is the
  reason, snake_case fields are accepted, nulls and extra keys are dropped, and
  fenced JSON is unwrapped. The VALUE is still validated against the enum, so a
  near-miss key can never manufacture a verdict the model did not give. A `done` with a red gate or a non-completed run is
  downgraded to `continue`.
- The judge never sees messages, never runs a tool, and never streams to the UI.
- Model precedence: `HARNESS_GOAL_JUDGE_PROVIDER`/`MODEL` → the goal's stored
  provider/model → `HARNESS_TASK_*` / `HARNESS_JOB_*` defaults.

## Loops and heartbeats

A loop is a **heartbeat on the existing automation tick**
(`AutomationEngine._loop → _tick → _due_tick`), not a scheduler.

`/loop [interval] <prompt>` and `/heartbeat every <interval> <prompt>` start one;
`/loop status|pause|resume|cancel [id]` inspects and controls the session's loops
from chat (the GoalBar exposes the same actions).

- `fixed` repeats at `intervalSeconds`; `self_paced` backs off `1→2→4→8→15` min.
- A tick never fires while any run in that session is active; it defers.
- A heartbeat additionally defers while the newest session run is not its own.
- Missed ticks coalesce to one.
- A reply whose normalized digest is unchanged is not delivered; after
  `HARNESS_LOOP_MAX_NO_CHANGE` (default 3) the loop auto-pauses.
- `maxTicks` (default `HARNESS_LOOP_MAX_TICKS`, 50) ends the loop `completed`.
- Cancellation is cooperative; an active run is cancelled through
  `service.cancel(runId)`.
- `nextTickAt` is durable, so a restart resumes the cadence; a missed tick fires
  once.

## Flags

| Flag | Default | Meaning |
|---|---|---|
| `HARNESS_GOAL_LOOP` | `on` | `on` / `shadow` (record goal verdicts; start no autonomous turn or loop) / `off`. The loop is user-initiated (`/goal`) and `HARNESS_AUTONOMY=off` still vetoes it. With `off`, `POST /goals` refuses (`GOAL_ENGINE_OFF`) instead of creating a goal nothing will evaluate. |
| `HARNESS_AUTONOMY` | unset = on | Pre-existing global kill switch; `off` vetoes W4 |
| `HARNESS_GOAL_MAX_TURNS` | 20 | Hard turn ceiling |
| `HARNESS_GOAL_WRAPUP` | `on` | Spend one non-counted report-only turn at the cap so the goal ends with a handoff instead of a bare `blocked` (`off` = block immediately) |
| `HARNESS_GOAL_GATE_TIMEOUT_S` | 600 | Per-gate ceiling |
| `HARNESS_GOAL_JUDGE_PROVIDER` / `_MODEL` | empty | Optional judge model |
| `HARNESS_GOAL_MAX_TOKENS` | 0 | Optional per-turn token cap |
| `HARNESS_GOAL_COOLDOWN_WAIT_S` | 300 | Fallback ceiling (s) when parking a goal on a cooling credential pool; the pool's exact cooldown is used when known |
| `HARNESS_LOOP_MIN_INTERVAL_S` | 60 | Minimum cadence |
| `HARNESS_LOOP_MAX_TICKS` | 50 | Default loop cap |
| `HARNESS_LOOP_MAX_NO_CHANGE` | 3 | Auto-pause threshold |

## API

Operator-gated (transport/token only, same as `/code/*`):

- `POST /goals`, `GET /goals`, `GET /goals/{id}`
- `POST /goals/{id}/pause|resume|cancel|extend|reevaluate`
- `GET /goals/{id}/verdicts` (`?includeOutput=1` adds each turn's answer; the
  default stays lean because the strip polls it)
- `POST /loops`, `GET /loops`, `POST /loops/{id}/pause|resume|cancel`
- `GET /autonomy/health`

The Next.js front door mirrors them under `/api/goals`, `/api/loops` and
`/api/autonomy/health`. Create requests carry provider/model/baseUrl only; a
credential is never stored on a goal or loop. `POST /goals` returns **409
`GOAL_ENGINE_OFF`** when `HARNESS_GOAL_LOOP=off` — it refuses to create a goal
the engine will never evaluate.

## Goal output

A verdict records the decision; the goal's answer is a separate thing and it is
the reason the goal exists. Each `GoalVerdict` carries `output` (bounded to
20 000 chars), `outputRecorded` (an answer existed, even an empty one) and
`truncated` (the provider cut it off). That copy survives a chat reload; the run
keeps the full text and, for a long answer, `delivery.write_goal_report` stores a
Markdown artifact referenced by `lastVerdict.reportArtifact`.

Three surfaces read it:

- **The chat card** (`goal-transcript.ts`) renders the verdict, then the answer
  beneath a divider (first 12 000 chars), with a `Full report` link when the
  artifact exists and a cut-off label when the provider truncated it. The card is
  one message per goal, rewritten each turn; the output is persisted with it.
- **`/goal show <id>`** prints the latest turn's output (first 2 400 chars).
- **The watch** (`use-goal-verdict-watch.ts`) reads the answer from the turn's
  run (`GET /api/harness/runs/{id}`) once per terminal turn, because the verdict
  list stays output-free by default.

## Subagents inside a goal turn

A goal turn is a background task run, so its `delegate` fan-out never reaches the
chat's SSE stream. The runtime still persists `delegation.started`,
`delegation.child.started/completed/failed/refused` and `delegation.aggregated`
on the turn's run, and the goal watcher already polls that trace. `goal-activity.ts`
feeds those events through the **same** `normalizeHarnessEvent` →
`applyDelegationEvent` reducer the live chat uses, so the goal card renders the
existing `ParallelAgentsPanel`: one row per part with its agent id, model,
approach, status and real tokens, the `best_of` winner, and the dropped-claims
count. The card is one message per goal; a verdict closes the text but preserves
the fan-out rows.

**What a poll can see.** `delegation.progress` is live-only (never written to
SQLite), so the polling card shows each part's started state and its terminal
state, not per-second activity ticks. Per-tick progress is available only on the
turn run's SSE stream (`GET /api/harness/runs/{id}/stream`), which the chat does
not subscribe to for goal turns. That is the next increment, not a fabricated
percentage: the card shows what the durable trace proves.

## Status strip (UI)

`GoalBar` is the composer strip over `/api/goals` + `/api/loops`; `GoalRowView`
is the unit-testable row. Three behaviours are deliberate:

- **Active goals are always visible.** `isLiveGoal` (`goal-visibility.ts`)
  shows every `active` goal even before its first run id exists, because hiding
  it would hide the only Pause control. The staleness heuristic (no run, no
  wake, no turns, no verdict) still hides idle **paused/blocked** records.
- **Pause is a control, not a label.** It renders for every non-terminal active
  goal (including a queued first turn) with the accent treatment, a tooltip,
  and a request spinner. Pause takes effect before the next turn; it does not
  abort the run already executing.
- **The row shows liveness without inventing progress.** While a turn is
  working the row gets a spinner, a per-turn elapsed clock and a soft sweep; a
  queued turn gets a breathing dot. The clock is presentation only (started
  from the runtime's last write), never a percentage.

The strip polls at 5s while work is active and 10s otherwise, refreshes on
window focus/visibility, and subscribes to the browser event
`be:goals-changed` (`src/lib/harness/goals-events.ts`). `/goal` mutations and
new verdicts dispatch it, so a just-started goal appears immediately instead of
on the next poll. The event carries no data — the runtime stays authoritative.

## Events

`goal.created`, `goal.turn.queued`, `goal.turn.started`, `goal.gate.started`/`finished`,
`goal.verdict`, `goal.extended`, `goal.completed`/`paused`/`blocked`/`cancelled`,
`loop.created`, `loop.tick`, `loop.delivered`, `loop.no_change`,
`loop.paused`/`cancelled`/`completed`. They ride the existing event bus; a run's
own trace is unchanged.

## Known limitations (honest)

- **Background credentials.** A goal/loop continuation uses the same provider
  resolution as a scheduled task: the Python runtime reads `HARNESS_TASK_*` /
  `HARNESS_JOB_*` (or the provider's environment key). The TS settings vault is
  not readable from Python, so a cloud provider configured only in the vault
  will make the continuation/judge `blocked (unconfigured)` rather than invent an
  answer. A keyless local provider (Ollama) works out of the box.
- **Gate workspace.** Gates require a durable code workspace id. `/goal` fills
  it from the session's newest code task when `--workspace` is omitted, and
  refuses (`NO_WORKSPACE`) rather than looping on `WORKSPACE_MISSING`.
- **Judge quality.** The judge is advisory by design. It cannot pass a red gate,
  and a `done` still has to pass `verify_task`, so a weak model can only cause
  `continue`/`blocked`, never a false completion.
- **No-progress detection.** The digest excludes the judge's free-form reason
  (verdict + gates + evidence + the turn's normalized output) and is
  **diagnostic only**. It never terminates a goal: the turn cap and the task
  budget are the only hard stops. (It used to block a gate-less research goal at
  turn 4/20 while the agent was still producing new analysis.)
- **`/subgoal`.** Not implemented; the task DAG already expresses sub-work.
  Deferred deliberately.

## Tests

- `python/tests/test_w4_autonomy.py` — flags, contract, store roundtrip,
  gate ordering/retry rules, judge invalid JSON and red-gate downgrade,
  continuation/turn cap, task-event bridge, loop unchanged-reply pause,
  busy-session deferral, plus the hardening cases: digest stability, verifier
  refused completion, one-active-goal, turn rollback, live-run cancel,
  released-workspace refusal, failed-run short-circuit.
- `python/tests/test_w4_autonomy_api.py` — operator gate, goal/loop lifecycle,
  workspace-required gates, engine-off refusal, extend, health.
- `python/tests/test_tasks_scheduler.py` — a task's declared workspace reaches
  `RunRequest.workspaceId`.
- `src/lib/harness/commands/command-handlers-autonomy.test.ts` — session +
  workspace binding, repeated gates, gate scoping, engine-off copy, extend,
  show/verdicts.
- Existing coverage that must stay green: `test_goal_runtime.py`,
  `test_c4_goals.py`, `test_tasks_*`, `test_automation_*`, `test_flags.py`.
