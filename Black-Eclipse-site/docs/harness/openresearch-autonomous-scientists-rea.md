---
title: OpenResearch — How It Uses Autonomous AI Scientists (REA)
status: Current
last-verified: 2026-12-22
---

# OpenResearch — How It Uses "Autonomous AI Scientists"

**Date:** 2026-12-22
**Target:** `https://github.com/alphaXiv/OpenResearch` — `main` @
`e47a3f9f66045ff06ac8c85622ce42a301f46fc2` (2026-12-22 02:19 UTC,
`feat: let agents decide when to keep researching (#1485)`), with its parent
`c7a6bce` (`fix: keep failures where they happened in chat (#1484)`) fetched
for the diff. MIT licensed.
**Method:** focused source/architecture REA (normal repository inspection, as
required for a complete source repo; no binary decompilation, no app or agent
execution). The shipped `v0.2.32` binary REA is the separate
`OpenResearch REA.md` dossier; this report adds the source-level autonomy
analysis and captures the `#1485` autonomy redesign, which is newer than that
release.

**Confidence labels used below**
- **Observed** — read directly in source, docs, or tests at the target commit.
- **Inference** — a conclusion from the observed structure; not separately
  executed here.
- **Unknown** — not established by static source inspection.

---

## 1. Executive summary

**Observed:** OpenResearch does not ship its own "AI scientist" model or
autonomous research loop. It is a **harness that turns existing coding agents
(Claude Code, Codex, OpenCode, Cursor, Antigravity, ACP agents) into research
agents**. Its autonomy is a layer of:

1. **Prompt + skills** (`SYSTEM_PROMPT.md`, `agent-skills/orx-*`) that tell the
   external agent how to form hypotheses, grow an experiment tree, read run
   evidence, review progress, and decide when to stop.
2. **A harness-owned scheduler/state machine** that persists research state per
   chat, asks the agent to continue after a turn, and gates it on turns, run
   readiness, dequeued news, usage limits, pause/stop, and quiet-wake backoff.
3. **Evidence infrastructure** — Git worktrees/branches, SQLite experiment/run
   records, run logs/signals/watchers, result notices, status reports, and
   review/swarm state.

**The main finding of `#1485` (2026-12-22):** OpenResearch changed continuous
research from an `orx`-driven "research never ends on its own" wake loop into an
**agent-owned mode**:

- A chat **stops at the end of its turn** unless the agent explicitly runs
  `orx research start "<goal>"`.
- While that mode is on, `orx` sends a hidden `[orx] Review your progress`
  message after turns. The agent is instructed to spawn a **fresh reviewer**
  with `delegate({ review: true, ... })` (same agent + model as the chat, a
  fresh chat, an oriented evidence-review brief), then decide: continue, wait
  for in-flight runs, or `orx research stop "<why>"`.
- The old `orx milestone --stop` floor (requiring three direction reviews before
  stopping) and the automatic "research never ends" playbook were removed.
- Migration `0007_agent_started_research` resets all previously researching
  chats to off and drops the review-counter fields.

**Inference:** This is a meaningful shift in the autonomy contract. The harness
still owns scheduling, persistence, and wake-up mechanics, but the **agent now
owns the start/stop decision**, with a reviewer as a social/procedural
cross-check rather than a hard gate. It is more "AI scientist as persistent
research operator" and less "harness forces the agent not to end".

**Second finding:** OpenResearch has **two distinct autonomy tiers**:

- **Solo continuous research** — agent-started, agent-stopped, soft-reviewed,
  gated only by the global `keep_researching` setting plus user Stop/pause.
- **Research Swarm** — explicitly human-gated: the agent can only *propose* a
  swarm card; a user must click **Start swarm**. After that, a fresh Director
  session has standing authority inside a frozen concurrency/time/spend/roster
  envelope, including surgical steers, run cancellation, and optional model
  swaps.

**Unknown:** Static evidence cannot establish how often agents actually use
`orx research start` well, whether they honor the "no edits/runs/delegate" line
in a reviewer brief, or whether the reviewer materially improves research
outcomes. Those need live/e2e outcome data.

---

## 2. What "autonomous AI scientist" means here

OpenResearch’s README promises "research agents that can review literature,
develop hypotheses, run experiments, and produce research artifacts", and
`AGENTS.md` describes the harness as turning the user’s own coding agents into
research agents. In source terms:

- The unit of orchestration is a **chat** with a **private Git worktree** of a
  project (`SYSTEM_PROMPT.md:16-19`; `AGENTS.md:3`).
- The agent works through a **turn**. A turn is one agent invocation; a chat can
  have queued messages, run-result notices, delegate messages, and reviewer
  messages delivered as subsequent turns.
- The research method is encoded in the **experiment-tree skill**: the project
  is a tree of experiment nodes; the root is a baseline; siblings are one round
  of co-equal options under a parent; the next round descends on the previous
  winner (`agent-skills/orx-experiment-tree/SKILL.md:8-25`).
- Autonomy is the question of **when new turns are started without the user
  sending a message**. OpenResearch answers that with persistent per-chat state,
  background tasks, and hidden `[orx]` turns, not with a hidden chain-of-thought
  loop inside the model.

This is closer to **Sakana AI Scientist’s "run the loop" idea adapted to a
harness** than to a model that plans experiments internally: the model is still
an external coding agent; OpenResearch supplies the persistent research state,
evidence store, and scheduling around it.

---

## 3. The persistence model (what actually changed in #1485)

Per-chat autonomy state lives directly on `chat_sessions` in SQLite
(`crates/store/migrations/0006_chat_research/up.sql`,
`crates/store/migrations/0007_agent_started_research/up.sql`,
`crates/chats/src/db/research.rs:10-20`):

| Column | Meaning |
|---|---|
| `research_from` | Timestamp marking an active research run; `NULL` means not researching. |
| `research_goal` | The goal string supplied by the agent (added in 0007). |
| `research_woke_at` | Last time `orx` woke the chat with a review prompt. |
| `research_quiet_wakes` | Consecutive wakes that launched no run and received no new result. |
| `research_stopped_at` | Set when research is explicitly stopped; blocks restart until user writes/resumes. |

Global control lives on `ui_state.keep_researching` (`0006` line 7), defaulting
to **true** (`DEFAULT 1`). Turning it off ends research for every chat
(`src/commands/up/ui_state.rs:320-322`) and blocks new starts
(`crates/chats/src/commands/mod.rs:2592-2594`).

`0007` drops the old `research_reviewed_at` and `research_reviews` columns and
resets every chat’s research columns to off on migration
(`0007_agent_started_research/up.sql:1-8`). **Observed:** existing users lose
continuous research state on upgrade until the agent starts it again.

---

## 4. How the continuous research scheduler works

**Start path (agent-initiated).**
`orx research start "<goal>"` is a CLI command that only works from the agent’s
shell in a chat (`src/commands/research.rs:4-16`). It calls
`POST /api/chat/sessions/{id}/start-research`
(`crates/chats/src/commands/mod.rs:2560-2606`). The server:

- normalizes and bounds the goal to `MAX_NOTE` (500 chars);
- refuses if the user disabled `keep_researching`;
- refuses unless the chat is a **main chat** outside a swarm, delegate, or side
  chat (`is_main_chat`; `db/research.rs:36-49`);
- refuses if the chat is paused or explicitly stopped, or if
  `research_stopped_at` is set (`db/research.rs:83-98`).

It does **not** require an operator approval card or a user click.

**The background loop.**
`Chats::new` spawns `research::run_research`
(`crates/chats/src/lib.rs:953-957`; implementation in
`crates/chats/src/research.rs:35-66`). It wakes on:

- run events (`RunEvent::Changed` / `Notices`),
- chat/turn events (`TurnEvent::ChatBusy { busy: false }`),
- a 30-second tick (`research.rs:40-56`).

Every sweep opens the store and returns immediately if global
`keep_researching` is off (`research.rs:72-79`), then iterates only chats where
`research_from IS NOT NULL`, not stopped, not paused, not archived, and still a
main chat (`db/research.rs:40-49`).

**When it wakes a chat (`plan`, `research.rs:126-210`).**
A chat is skipped if:

- no active `research_from`;
- any member of the chat’s delegate family (or the chat itself) has pending run
  notices or unread subscribed-chat news (unless a delegate is paused)
  (`research.rs:127-143`);
- there is no latest turn that is completed (or a failed turn whose delivery
  was never accepted/sent after the last wake) (`research.rs:144-160`);
- the chat has a stopped limit timer or a usage limit hit
  (`research.rs:161-169`);
- the chat’s delegates/side chats are still busy (`research.rs:170-179`);
- the chat is in a “quiet” state and still has active runs: quiet means no new
  run launched and no new result since the last wake
  (`research.rs:180-192`);
- the exponential backoff has not elapsed (`research.rs:193-206`). The base
  wait is 2 minutes (`IDLE_WAIT`), doubling per quiet wake.

After **3 consecutive quiet wakes** (`EMPTY_WAKES_BEFORE_STOP = 3`), `plan`
returns `GiveUp`; `consider` calls `give_up_chat_research`, which clears
`research_from` and emits the session update (`research.rs:212-232`;
`db/research.rs:58-67`). **Observed:** this auto-give-up does not write a
milestone reason or a chat message by itself; it simply turns the flag off. The
third wake is explicitly labeled “the last review” and tells the agent to run
`orx research stop` if nothing is worth launching (`research.rs:249-250`).

**The wake message.**
It is sent as an `orx` chat message (not a user message) with display status
`research_review`, hidden from normal user-message styling
(`research.rs:257-274`). The message:

1. says continuous research is on and states the goal;
2. tells the agent to call `delegate` with `review: true` and no
   `model`/`route`/`effort`, using the brief in
   `orx-experiment-tree/references/review.md`, then end its turn;
3. says the answer arrives as a new message, and the agent should decide:
   take a step now (without relaunching running work), wait if in-flight runs
   are the step, or run `orx research stop "<why>"` and report.

There is also an explicit fallback: “If you can’t delegate, review it yourself.”

**Stopping.**
`orx research stop "<why>"` calls the `Milestone` command with
`stop: true` (`src/commands/research.rs:17-25`). That command requires a
non-empty reason, records a milestone in the status report, and clears
`research_from` (`crates/chats/src/commands/mod.rs:3120-3165`). Stop also
stops every delegate below the chat (`commands/mod.rs:2627-2630`).
User-driven stop is separate: the composer turns into a **Stop** control while
the chat is researching and idle (`ui/src/components/ChatPanel.tsx:1122`,
`ui/src/components/ChatPanel.tsx:3955-3966`) and calls
`POST /api/chat/sessions/{id}/stop-research`; it sets `research_stopped_at`
without pausing the chat (the e2e spec explicitly checks that Stop between
turns ends research without showing Resume:
`e2e/tests/research.spec.ts:43-52`).

**User message behavior.**
`note_user_wrote` clears `research_from` for a paused chat, then
`note_user_resumed` clears `research_stopped_at`/`research_from` for explicitly
stopped chats, while resetting `research_from` to now (and quiet counter to 0)
for chats that are still actively researching (`db/research.rs:100-124`;
`crates/chats/src/lib.rs:1382-1386`, `1468-1470`). In other words: a user
message during research resets the wake clock but keeps research on; after
explicit Stop, a later user message clears the stop flag but does **not** by
itself restart research. This matches the system prompt’s “If the user stops
the chat and then writes, research is off: start it again only if their
message still calls for it” (`SYSTEM_PROMPT.md:79-81`).

---

## 5. The reviewer: fresh, same-model, advisory

**Observed** in `crates/chats/src/commands/tools.rs:168-199` and
`1760-1825`:

- `delegate` now accepts `review: Some(true)`.
- With `review: true`, `model`, `route`, and `effort` are **forbidden**; the
  reviewer runs on the calling chat’s own harness and model. For native agents
  the child inherits `native_model(caller)` or the caller’s `model`.
- The reviewer’s effort is the caller’s `reasoning_level`, except
  `none`/`minimal`/`low` are dropped to the route default (so it is not made
  weaker than the agent under review).
- The reviewer is a normal delegated chat: it is created with only its `task`,
  gets a permission mode no broader than the caller (`delegate_permission`,
  `crates/chats/src/delegation.rs:43-77`), inherits the caller’s worktree by
  default, and its answer returns as a message to the parent chat.
- **The “no edit files, no launch/cancel runs, no delegate” instruction is
  prompt-only** (`agent-skills/orx-experiment-tree/references/review.md:38-39`);
  the reviewer is not sandboxed into read-only tools by this flag. It inherits
  the reviewer’s normal agent tools and permissions. Nested delegation is off
  by default via the user setting `nested_delegation` (`0001_store/up.sql:467`),
  unless the user enabled it.
- The brief asks four questions: is the best result real; did the last step
  move toward the goal; what is the strongest untried idea; and recommend
  refine / pivot / raise the bar / wait / stop, with run IDs and numbers
  (`review.md:19-40`).
- The agent is told the reviewer *advises* and the agent decides
  (`review.md:44-67`), and that a review that did not read the runs does not
  count (`review.md:16-17`). This is a procedural rule, not an enforced check.

---

## 6. Autonomy in the experiment loop (outside the scheduler)

Even when continuous research is off, the harness keeps substantial autonomy
machinery around the agent:

### 6.1 The experiment-tree loop
`orx-experiment-tree` defines:
- root baseline + child branches (`orx/<slug>`), fixed run command/environment,
  code changes on branches (`SKILL.md:8-33`);
- launch with `orx exp run`, end the turn, and wait for result messages
  (`SKILL.md:43-46`);
- four moves after each result: **repair**, **refill**, **promote**, **review**
  (`SKILL.md:47-52`; expanded in `references/loop.md`).

The system prompt explicitly makes delegation the default for multi-step work
and keeps the user decisions (new goal, hardware/data, spend beyond budget) for
the question tool (`SYSTEM_PROMPT.md:38-54`).

### 6.2 Run results, watchers, flags, and status reports
These are separate from the review scheduler and still operate automatically:

- **Run notices** are hidden turns delivered when a chat is idle; they do not
  interrupt turns; result delivery is durable (`arc/experiments.md:98`,
  `crates/chats/src/run_notices.rs:285-370`). A stopped/paused chat holds them.
- **Run watcher** uses one cheap model per chat to write a sentence about each
  run and a living Markdown status report edited in place; the watcher has no
  tools and only sees a bounded digest (`arc/experiments.md:167-174`;
  `crates/chats/src/report.rs:38-107`). Status reports open only when a chat
  keeps working after a run ends or the user turns them on; updates happen at
  milestones, after turns, or via `orx milestone`.
- **Tripwires and flags** watch live runs for non-finite values, signals far
  worse than the parent, stalls, silence, and new error kinds
  (`arc/experiments.md:178-183`). A flag **never stops a run by itself**; it
  carries cited log lines and wakes an agent-driven chat (or waits for a user).
  Rules declared beside a plan can stop a run, and a stop goes through the
  engine cancel with no model involved (`arc/experiments.md:159-163`).
- `orx milestone "<what changed>"` is the agent’s only way to push a note into
  the status report and trigger an immediate report update; it is not a
  separate scheduler.

**Inference:** When continuous research is enabled, result notices and review
wakes coexist: the scheduler waits while notices are pending or runs are
active, then the review prompt becomes the post-turn check. When continuous
research is off, result notices are still delivered, but no review-wake
follow-up is sent after a turn.

### 6.3 Human checkpoints in solo research
- Global `keep_researching` switch (Settings: “Let agents keep researching
  between messages”; `ui/src/components/SettingsPage.tsx:1241-1251`) and
  per-chat Stop button.
- A per-token billing warning appears while researching on API-key agents
  (`ui/src/components/ChatPanel.tsx:4125`; `PerTokenWarning.tsx`).
- **Not present as a code gate:** an explicit approval/confirmation before
  `orx research start`; a code-level requirement that a reviewer complete
  before `orx research stop`; a code-level enforcement that the reviewer stays
  read-only. These are prompt/skill rules only, except where the global toggle
  or stop/pause state blocks the action.

---

## 7. The separate, stronger autonomy tier: Research Swarms

**Observed:** Swarms are gated differently from solo research.

### 7.1 Preparation vs start
- The agent **proposes** a swarm via `propose_swarm` / `propose_swarm_setup`
  (`crates/chats/src/commands/tools.rs:1225-1249`;
  `crates/chats/src/swarm.rs:991-1106`). The tool creates/updates a card; its
  response explicitly says the user can review/tweak it and click **Start
  swarm**.
- Starting is a separate local API action (`POST /api/projects/{id}/swarms`,
  `CreateSwarm` in `crates/chats/src/commands/swarm.rs:95-143`), driven by the
  dashboard Start button. The agent cannot start a swarm by calling
  `propose_swarm`.
- The skill instructs asking the user before preparing unless the user already
  asked for a swarm, and says nothing starts until **Start swarm**
  (`agent-skills/orx-swarm/SKILL.md:17-31`).

### 7.2 Director autonomy and envelope
- A fresh **Director** session is created at start as a companion chat on the
  swarm’s roster (`swarm.rs:721-830`); its skill says it has standing
  authority to execute coordination/research-ops actions within the goal,
  guardrails, compute backend, time limit, and spend limit, without asking for
  obvious tactical changes (`agent-skills/orx-swarm-director/SKILL.md:8-38`).
- Swarm state defaults: max 48 members (`swarm.rs:49`), check-in interval
  default 60 min, clamped 5–240 min (`swarm.rs:56-58`, `487-493`). Steers
  trigger an earlier follow-up check-in
  (`mcp_swarm_steer`, `swarm.rs:1526-1604`); qualifying breakthroughs or
  blockers can pull a check-in earlier (`swarm.rs:1609-1645`, `1774-1834`).
- Envelope enforcement:
  - `max_concurrent_runs` is validated and checked at dispatch/slot logic
    (`swarm.rs:1411`, `1461`, `3383`, `3513`);
  - `ends_at = now + time_limit_ms` (`swarm.rs:487`); the coordinator sweep
    completes the swarm when time is reached (`swarm.rs:3130-3145`);
  - agent and compute spend limits are monitored in the sweep; reaching one
    completes the swarm, and a compute-limit completion also cancels metered
    runs (`swarm.rs:3147-3205`).
- Model swaps are **off by default** (`SwarmConfig::default`,
  `crates/chats/src/db/swarm_rows.rs:35-76`) and only Director calls with the
  user having allowed `allow_model_swap` at start can use `swarm_swap_model`
  (`swarm.rs:2119-2141`).
- Questions: members ask via `swarm_ask`; the Director triages with
  `swarm_triage_question`, escalating human-only decisions to the operator
  queue (`orx-swarm-director/SKILL.md:40-50`).
- **No auto-merge:** swarm members work in separate worktrees; the director
  promotes a verified base commit but does not merge/publish automatically
  (`agent-skills/orx-swarm/SKILL.md:9-13`; previous dossier §3.3/§5).

**Inference:** The swarm is the strongest expression of OpenResearch’s
"autonomous AI scientist team" idea, but its autonomy is delegated by an
explicit human Start action and bounded by a declared envelope. The solo
research mode is almost the opposite: the agent chooses whether to enter the
mode, while the user gets a global switch and a Stop button.

---

## 8. Old vs new autonomy (the #1485 diff)

| Concern | Parent `c7a6bce` (before) | Current `e47a3f9` (after) |
|---|---|---|
| System prompt | “Research never ends on its own… orx wakes you” when Keep researching on (default) | “You decide when to keep researching”; run `orx research start "<goal>"` |
| Who starts continuous research | Harness armed chat automatically (Keep researching on by default) | Agent explicitly invokes `orx research start` (gated by global setting) |
| Wake kind | `research_continue` nudges and recurring `research_review` direction reviews (after 3 results / every 3 hours) | Single `research_review` prompt after turns; always asks for fresh reviewer |
| Stop gate | `orx milestone --stop` refused until 3 direction reviews since user last wrote/resumed; required at least two pivots/failed mechanisms in skill | `orx research stop "<why>"` records milestone and ends research; no review-count code gate |
| Review model | Direction review by the same agent; skill-defined four moves | Fresh reviewer delegate (`review: true`, same model/agent), reviewer advises, agent decides |
| Migration | `0006` added columns, default `keep_researching=1` | `0007` clears all active research state, drops `research_reviews`/`research_reviewed_at`, adds `research_goal` |
| User stop | `stop_chat_research` set stopped_at | Also stops delegates of stopped chat; UI Stop works between turns without pausing |
| E2E tests | Old scenarios | New tests: stops after turn unless agent starts; Stop ends research without Resume; writing after stopping leaves research off; agent stop; 3 quiet reviews auto-end; reviewer line, not delegate card (`e2e/tests/research.spec.ts`) |

Source for the “before” column: `git diff c7a6bce..e47a3f9` on
`SYSTEM_PROMPT.md`, `crates/chats/src/research.rs`,
`crates/chats/src/commands/mod.rs`, `crates/chats/src/db/research.rs`,
`agent-skills/orx-experiment-tree/references/review.md`, and
`crates/store/migrations/0007_agent_started_research/`.

---

## 9. Strengths, gaps, and risks

### Strengths (observed design, inferred benefit)
1. **Clear separation of concerns:** the external agent reasons; the harness
   persists state, schedules turns, stores evidence, and enforces budgets and
   process-level gates. This avoids embedding a model-specific scientist loop.
2. **Fresh-reviewer protocol:** requiring a new chat avoids self-review and
   same-context anchoring; same model/agent avoids making the judge weaker;
   the four questions and evidence-only instruction are precise.
3. **Durable, resumable state:** research columns, run notices, pause/stop,
   and scheduler logic survive restarts; start/stop are explicit DB fields.
4. **Backoff and quiet-stop:** 2-minute exponential backoff and 3 quiet wakes
   prevent infinite silent token burn when the agent has nothing to do.
5. **Tiered human control:** solo mode has global switch + per-chat Stop +
   per-token warning; swarm has explicit Start + frozen envelope + limits.
6. **Evidence-first loop:** results arrive as hidden turns; watcher/status
   report summarize bounded evidence; flags never stop runs on their own.

### Gaps and risks (observed in code/docs; consequences are inference)
1. **Agent can self-start continuous research without a discrete approval
   card.** With `keep_researching` defaulting to true in the migration
   (`0006` line 7), the agent’s `orx research start` is a CLI call inside its
   normal permission mode. The user gets a per-token warning and Stop button,
   but not a “start research?” confirmation. This is a product choice, not a
   hidden bug, but it is the largest trust shift in #1485.
2. **Reviewer restrictions are procedural, not enforced.** `review: true`
   forces same agent/model and rejects model/route/effort override, but the
   brief’s “do not edit files, launch or cancel runs, or delegate” is not a
   tool allowlist. A reviewer inherits the caller’s permission ceiling and
   default worktree. Misbehavior is possible if the model ignores the brief;
   an explicit read-only/deny-tool profile for reviewers would harden it.
3. **No code-level fresh-review precondition for stop.** The old three-review
   stop gate was removed; the new rule (`review.md:63-64`, `SYSTEM_PROMPT.md:78`)
   exists only in prompt/skill text. An agent can call `orx research stop`
   without a reviewer having run.
4. **Quiet auto-stop is silent and unreasoned.** `GiveUp` clears the research
   flag without a milestone note or visible explanation; only the third wake
   warns the agent. A user returning later may see research off with no
   explicit stop reason in the report.
5. **Reviewer’s “freshness” is a new chat, not an isolated context.** It is
   fresh relative to the parent agent’s context, but the reviewer has the same
   model, project, worktree, and tools; it receives the parent’s brief, so the
   parent could omit or bias context (the skill explicitly says to leave out
   the theory/preferred step, but that is not enforced).
6. **Autonomy depends on the external harness permission model.** The agent’s
   shell/command permissions are enforced by each harness (Claude Code, Codex,
   etc.) and the `orx` plan gate; continuous research does not add a separate
   per-turn approval gate. This is consistent with OpenResearch’s harness
   philosophy, but it means “autonomous scientist” autonomy is only as strong
   as the underlying agent’s permission mode.
7. **Swarm Director autonomy is broad by design.** Standing authority covers
   steers, cancellations, model swaps (when enabled), milestones, and
   delegation; the envelope limits time/spend/concurrency but not all
   directions of reasoning. This is intentional but means trust in the initial
   Start click is high.
8. **Unknown live effectiveness.** No runtime observation or benchmark was
   performed for this REA; claims about reviewer quality, quiet-wake frequency,
   and scientific productivity are not established by static source.

---

## 10. What Eclipse should take from this (delta to the borrow plan)

The existing OpenResearch borrow plan already identified experiment tree,
verified metrics, local-first compute contract, gated swarms, and lit-review
mode. This focused REA adds five concrete autonomy lessons:

1. **Make research mode an explicit persisted state, not a prompt vibe.**
   Model `research.active/goal/wakeAt/quietWakes/stoppedAt` on the chat/session
   (or Eclipse’s job/run record) and gate scheduling on it; do not let “the
   agent should keep going” be implicit.
2. **Decouple turn end from research continuation.** A background sweeper that
   reacts to run/turn events and only wakes idle main sessions is a clean,
   external-loop-compatible pattern. Eclipse’s ONE event log/Fabric can emit
   these wakes; no second agent loop is needed.
3. **Use fresh-reviewer delegation as a first-class mode.** Require same
   agent/model (or stronger) and a strict evidence brief; in Eclipse’s
   permission model, consider enforcing the reviewer’s read-only scope in tools
   rather than relying on instructions.
4. **Keep explicit human start gates for high-blast-radius autonomy.** Eclipse
   already requires operator approval for experiment/swarm mutations. The
   OpenResearch contrast suggests solo research start could remain an explicit
   user/operator action or at least have a clearly visible armed state; swarm
   start must stay human-gated. Also make quiet auto-stop record a reason.
5. **Add review evidence and stop reasons to the durable record.** If Eclipse
   adopts continuous research, requirement/approval gates and the report should
   show: who started research, goal, reviewer id/time, decision, and stop/quiet
   reason. That keeps “autonomous scientist” auditable rather than opaque.

---

## 11. Evidence ledger

| # | Observation | Evidence |
|---|---|---|
| 1 | Current target is `e47a3f9` with #1485; parent `c7a6bce`. | `git log -1`, `git fetch --depth 2 origin main`, `git diff HEAD^ HEAD` |
| 2 | Agent decides when to keep researching; start for open-ended goals; stop with reason; fresh reviewer unless blocked. | `SYSTEM_PROMPT.md:71-83` |
| 3 | Continuous research state columns and default-on global switch; migration resets old state. | `crates/store/migrations/0006_chat_research/up.sql:1-7`; `0007_agent_started_research/up.sql:1-8`; `crates/chats/src/db/research.rs:10-20` |
| 4 | `orx research start/stop` CLI operates from agent shell and calls server commands. | `src/commands/research.rs:4-28`; `crates/chats/src/commands/mod.rs:2550-2630` |
| 5 | Start refuses if setting off, non-main chat, paused or stopped. | `crates/chats/src/commands/mod.rs:2578-2602`; `db/research.rs:36-49`, `83-98` |
| 6 | Sweeper listens to run/turn events + 30s tick; global setting; main-chat selection. | `crates/chats/src/research.rs:35-90`; `crates/chats/src/lib.rs:953-957` |
| 7 | Wake plan checks notices/news, turn completion, limits, busy side chats, active runs, exponential 2-minute backoff; 3 quiet wakes => GiveUp. | `crates/chats/src/research.rs:126-210`, `212-232` |
| 8 | Wake text includes goal, reviewer instruction, decision choices, last-review warning. | `crates/chats/src/research.rs:249-264`; `e2e/tests/research.spec.ts:28-41` |
| 9 | Reviewer mode: no model/route/effort; same harness/model; inherited permission ceiling; fresh delegate chat. | `crates/chats/src/commands/tools.rs:168-199`, `1760-1826`; `crates/chats/src/delegation.rs:43-77` |
| 10 | Reviewer brief requires evidence reading, four questions, no edits/runs/delegate—prompt-only. | `agent-skills/orx-experiment-tree/references/review.md:8-40` |
| 11 | Experiment loop uses tree, branches, launch-and-end-turn, four moves; results return as messages. | `agent-skills/orx-experiment-tree/SKILL.md:8-60`; `references/loop.md:1-120` |
| 12 | Run notices are hidden turns; watcher/status report; flags never stop runs by themselves; rules can stop via engine. | `arc/experiments.md:98`, `153-183`; `crates/chats/src/run_notices.rs:285-370` |
| 13 | Swarm proposes only; user starts; config and start validation; time limit and check-in defaults; envelope enforcement; model swap off by default. | `crates/chats/src/swarm.rs:388-425`, `487-493`, `991-1106`, `1526-1604`, `3130-3205`; `crates/chats/src/db/swarm_rows.rs:35-76`; `crates/chats/src/commands/swarm.rs:95-143` |
| 14 | Director standing authority within envelope; human-only decisions via swarm_ask. | `agent-skills/orx-swarm-director/SKILL.md:8-50` |
| 15 | User Stop between turns ends research without pausing; writing after Stop leaves research off. | `e2e/tests/research.spec.ts:43-77`; `crates/chats/src/db/research.rs:100-124` |
| 16 | Old stop gate (3 reviews) and old "research never ends" prompt removed in #1485. | `git diff c7a6bce..e47a3f9 -- SYSTEM_PROMPT.md crates/chats/src/research.rs crates/chats/src/commands/mod.rs` |

---

## 12. Verification boundaries

- **Performed:** shallow clone of `alphaXiv/OpenResearch`, fetch of parent
  commit, source/architecture-doc/test inspection, targeted diffs, and line
  cross-checking against `e47a3f9`. No OpenResearch build/tests or binaries were
  run (the project’s own `AGENTS.md` says e2e is the only test suite and should
  run in CI; not needed for static source analysis).
- **Not performed:** binary-level verification of the `#1485` behavior in a
  released artifact (behavior is newer than `v0.2.32`); live model runs;
  permission-mode experiments; qualitative evaluation of reviewer quality.
- **Unknowns:** exact release timeline for `#1485`, live safety outcomes, and
  whether future commits add code-enforced reviewer restrictions or research
  start approval cards.
