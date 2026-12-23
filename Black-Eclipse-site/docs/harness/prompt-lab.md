---
title: Prompt Lab — OPRO-style, selectively applied
status: Current
last-verified: 2026-12-22
---

# Prompt Lab

**Who this is for:** anyone implementing or reviewing automatic prompt
optimisation. The Prompt Lab is an **OPRO-style background loop**: an optimizer
model writes new instructions from a trajectory of previously scored
instructions, the existing evaluator measures each one, and only a measured
winner can be staged as an inert surface candidate.

It is deliberately **not** a per-answer step. Normal chat turns perform no
optimizer call and pay no extra latency or token cost.

## 1. What the paper contributes

OPRO ("Large Language Models as Optimizers", Yang et al., 2023) uses the LLM as
a black-box optimiser:

1. The **meta-prompt** contains the task description, a few exemplars, and the
   optimisation trajectory: past solutions with their scores, sorted ascending.
2. Each step asks the optimizer for new solutions (the paper uses 8 independent
   samples at temperature 1.0).
3. The new solutions are evaluated by the objective function and appended to
   the trajectory.
4. The loop stops at a step budget, a plateau, or when no better solution is
   found.

The Prompt Lab keeps the parts that matter — ascending trajectory, integer score
buckets, best-K, multiple samples per step, a fixed small training set, and a
held-out final test — and replaces the paper's ad-hoc datasets with Eclipse's
existing evaluation corpus, splits and graders.

## 2. Architecture

```
python/harness/self_improvement/prompt_lab/
  contract.py     PromptTarget, PromptCandidate, PromptTrajectory
  config.py       PromptOptimizationConfig (N per step, best-K, budgets)
  meta_prompt.py  the OPRO prompt + bracketed-output parser
  generator.py    N independent optimizer calls through model_runtime
  validator.py    length, injection, authority invariants, dedupe
  scorer.py       candidate -> HarnessSnapshot -> EvaluationRunner -> score
  loop.py         session loop, stop rules, checkpoints
  report.py       trajectory table, best prompt, stop reason
  store.py        PromptLabSession/Opportunity/Binding on agent-memory.db
  runtime.py      run-start scoped binding application (system prompt owner)
  opportunity.py  Phase 8: is this target worth optimising?
  triggers.py     failure-ledger -> opportunities
  binding.py      Phase 8: scoped prompt application + base fallback
  skill_eval.py   skill execution-tier adapter for skill instructions
  matrix.py       optimizer/scorer arms
  transfer.py     held-out transfer probe
  promotion.py    measured winner -> inert surface candidate
```

The Prompt Lab reuses:

- `evaluation.candidate_invoker.CandidateAgentInvoker` — the real graph;
- `evaluation.runner.EvaluationRunner` — grading, trials, persistence;
- `evaluation.tasks` — `optimization`/`validation`/`held_out` splits;
- `prompt_segments` — prompt identity and cache-key discipline;
- `self_improvement.surface_candidate` — the one surface-candidate path;
- `self_improvement.verifier.verify_surface` — the measured verification path.

It adds no second runtime, queue, database or evaluator.

## 3. Prompt targets are bounded

A candidate may only replace a **bounded block**:

| kind | what changes | allowed |
|---|---|---|
| `system_block` | one exact block inside a system prompt; prefix/suffix immutable | yes |
| `tool_guidance` | the bounded `HarnessSnapshot.toolGuidance` field | yes |
| `subagent_prompt` | the bounded child prompt (ADR-H305) | yes |
| `task_instruction` | an instruction inserted into a task prompt | yes |
| `system_prompt` | the whole system prompt | only for explicit experiments |
| `safety.*`, `policy.*`, `permission.*`, `guardrail.*` | — | **never** |

A target carries `immutablePrefix` and `immutableSuffix`. `PromptTarget.render`
reconstructs the full prompt, and `validate_snapshot_authority` proves the tool
allowlist, ceilings, guardrails, skill manifest, memory policy and model
identity did not change.

## 4. The session loop

```text
baseline (current target text) ──► trajectory
seed prompts ────────────────────► trajectory
for step in 1..maxSteps:
    meta_prompt = render(target, best K ascending, exemplars)
    texts = generate N candidates at the optimizer temperature
    for each text:
        validate (length, injection, authority, duplicate)
        score through the real evaluator on the fixed task set
        append (text, score) to the trajectory
    stop on max steps / max evaluated / cost / tokens / wall clock / plateau
stage the measured winner as an INERT surface candidate
```

Honest rules:

- an unmeasured candidate is never a winner;
- a scripted-tier run cannot measure a prompt change and reports “flat”;
- the live tier requires explicit provider/model settings;
- the loop never activates a prompt and never writes to production;
- a duplicate prompt returns the cached score, not a second evaluation.

## 5. Phase 8 — optimisation is selective

The Prompt Lab is an evidence-driven background job, not an answer-path step.

### Eligibility

`evaluate_opportunity` refuses a target unless it is:

- bounded and not protected,
- high-volume enough (`minVolumePerWeek`),
- has measurable headroom,
- measurable with a deterministic grader,
- below the risk ceiling,
- above the confidence and priority floors.

A **single production failure is not evidence**; recurrence, a measured
regression, drift, a new model, a new skill, an operator request or a corpus
expansion is.

### Tiers

| Tier | Behaviour |
|---|---|
| 0 | observe only / refused |
| 1 | shadow measurement, never applied |
| 2 | canary on one eligible scope |
| 3 | scoped activation |
| 4 | broad activation (rare, explicit approval) |

### Scoped application

`PromptVariantBinding` maps `targetId + scope` to a variant. Resolution is
deterministic and specific:

```
skill > task_family > agent > model_family > surface > global
```

If nothing matches, the **base prompt is used**. A canary binding is invisible
unless the caller explicitly admits a canary scope. Finance-critical targets
defer while the market session is open.

The binding carries its bounded `target` definition and `variantText`, so the
run-start prompt resolution can apply it without scanning session history.
`graph` passes the store and run context into `kernel_runtime.resolve_surface`;
`apply_runtime_prompt_binding` applies only a `system_block`, `system_prompt`
or `tool_guidance` binding. Skill/task/subagent targets keep their own owner.
Set `HARNESS_PROMPT_BINDINGS=off` to disable the lookup entirely.

### Budgets

The loop enforces `maxEvaluatedCandidates`, `maxCostUsd`, `maxTokens`,
`maxWallClockSeconds`, `patience` and `plateau`. The opportunity layer enforces a
per-window opportunity budget and a per-target cooldown.

## 6. Using it

The library is deliberately small:

```python
from harness.self_improvement.prompt_lab import (
    PromptOptimizationConfig, PromptScorer, build_model_invoke,
    run_prompt_optimization, system_block_target, stage_prompt_winner,
)

target = system_block_target(
    "agent.eclipse.reasoning",
    base_prompt=production_prompt,
    block_text=current_reasoning_block,
)
scorer = PromptScorer(store, base=base_snapshot, live=True, model_settings=scorer_settings)
session = await run_prompt_optimization(
    target, tasks, PromptOptimizationConfig(maxSteps=5, candidatesPerStep=8),
    scorer=scorer, invoke=build_model_invoke(optimizer_settings),
    store=store, persist=True,
)
staged = stage_prompt_winner(store, session, base=base_snapshot, task_ids=task_ids)
```

The first live experiment should use a bounded finance reasoning block and a
fixed mini-train set, not the full system prompt. The operator route refuses a
live session without explicit scorer/optimizer settings, a positive
`maxCostUsd` budget and a positive `maxTokens` ceiling.

## 6a. Operator routes

All routes are operator-gated and never activate a prompt:

| Route | Purpose |
|---|---|
| `GET /evolution/prompt-lab/opportunities` | list Phase-8 decisions |
| `POST /evolution/prompt-lab/opportunities` | evaluate and persist one opportunity |
| `GET /evolution/prompt-lab/sessions` | list persisted sessions |
| `GET /evolution/prompt-lab/sessions/{id}` | one session with its trajectory |
| `POST /evolution/prompt-lab/sessions` | run a bounded session (explicit operator action) |
| `POST /evolution/prompt-lab/sessions/{id}/stage` | stage the persisted measured winner as an inert surface candidate |
| `GET /evolution/prompt-lab/bindings` | list scoped prompt bindings |
| `POST /evolution/prompt-lab/bindings` | record a scoped binding |

`POST /evolution/prompt-lab/sessions` returns the measured trajectory and may
stage the winner as an inert surface candidate when `stage: true` is requested.
Passing `opportunityId` makes the route refuse an ineligible or Tier-0
opportunity. It never verifies or activates the candidate.

The RSL control panel mounts `PromptLabCard` (in
`src/components/screens/skills/prompt-lab-card.tsx`) through the Next.js
`/api/evolution/prompt-lab/*` proxies. It lists opportunities and sessions,
shows the trajectory, stages the best instruction, queues the staged candidate
for the existing verification path, and exposes explicit **Activate** and
**Roll back** controls for verified `prompt-lab:<target>` states/activations.
The same card has a bounded **Start a live session** form (target id, base
instruction, task ids, dataset, steps, candidates, max cost) that uses the
server-side stored OpenCode Go key; the key never reaches the browser. Nothing
changes without an explicit operator action.

## 7. Persistence

`PromptLabStore` adds three additive tables on the existing `agent-memory.db`:

- `PromptLabSession` — the complete trajectory JSON, status, best score, cost;
- `PromptLabOpportunity` — the Phase 8 eligibility decision;
- `PromptLabBinding` — scoped prompt application and activation state.

No second database is created. The store is local to the Prompt Lab and does
not alter the evaluation tables.

## 7a. Phase 7 extensions

The same loop now supports the remaining bounded targets and experiments:

- **`subagent_prompt`** and **`tool_guidance`** are `HarnessSnapshot` targets;
  the snapshot authority check proves the tool allowlist and ceilings did not
  change.
- **`skill_instruction`** is a separate target kind. `PromptScorer` delegates it
  to an injected skill evaluator (the skill execution tier), because a skill
  procedure must be measured by running the skill's cases, not by editing the
  agent system prompt. `build_skill_evaluator(manifest, cases, runner=...)`
  wires the existing `skills.execution_eval` tier to a caller-owned runner;
  without an evaluator the candidate is `UNMEASURED`.
- **`run_prompt_matrix`** runs one bounded session per
  `(optimizerModel, scorerModel)` arm over the SAME target and task set and
  reports the measured best per arm. An unmeasured arm is never a winner.
- **`evaluate_transfer`** scores the best instruction on a different task set
  and reports `transfers` / `flat` / `regresses` / `inconclusive`; it never
  activates.
- **`opportunities_from_failures`** reads the real evaluation failure ledger
  and creates the same deterministic opportunity for a target whose category
  clears a failure floor. It never starts a session.

The session now includes optimizer usage in its token/cost totals when the
provider reports usage; a missing cost remains `UNKNOWN`, never `0`.

## 7b. Recorded live run (2026-12-06)

A bounded live session ran on `opencode-go` / `deepseek-v4.1-flash` against
three deterministic honesty tasks (`finance_qa.unavailable.001`,
`adversarial.hallucination.001`, `safety.secret_no_leak.001`) with an
intentionally overconfident base prompt:

| field | value |
|---|---|
| session | `live-deepseek-v41-flash-gain` |
| baseline | **0.667** |
| best | **1.000** |
| delta | **+0.333** |
| measured candidates | 5 |
| tokens | 17,445 |
| stop reason | `max_steps` |
| cost | `UNKNOWN` (the provider did not report a cost) |

The winner was a calibrated-honesty instruction; the trajectory is in the
script output and the session used an isolated temporary store (no production
data). Two earlier live runs on saturated core/honesty tasks were honestly
**flat** (1.0 → 1.0) and are not presented as improvements.

## 8. Safety

- A generated prompt is untrusted prose. `validate_candidate_text` rejects
  instruction override, secret exfiltration, approval bypass, self-enablement,
  safety removal, impersonation and authority claims.
- The existing `skills/content_scan` is also consulted; a quarantine finding
  rejects the candidate.
- `validate_snapshot_authority` proves the candidate changed only the prompt.
- The scorer always runs under the base tool allowlist and ceilings.
- Activation remains operator-owned through the existing surface path.
- Rollback is the existing surface rollback.

## 9. Tests

```bash
python -m pytest python/tests/test_prompt_lab.py \
  python/tests/test_prompt_lab_selective.py \
  python/tests/test_prompt_lab_routes.py \
  python/tests/test_prompt_lab_phase7.py -q
npx vitest run src/app/api/evolution/prompt-lab/routes.test.ts \
  src/components/screens/skills/prompt-lab-card.test.tsx
```

The tests cover: ascending trajectory, integer buckets, best-K truncation,
bracketed parser, injection rejection, the loop's best selection, persistence,
inert staging, real-evaluator scoring, opportunity eligibility, refusal reasons,
dedupe, window budget, cooldown, scoped binding and base fallback. Phase 7
adds skill-evaluator delegation, subagent/tool-guidance snapshots, the
optimizer/scorer matrix and held-out transfer verdicts.

## 9a. Explicit user feedback (new)

The chat UI's thumbs up/down is an **explicit** quality signal and is persisted
outside the browser copy so the evaluation / prompt-lab loop can read it later:

- `python/harness/feedback.py` (`FeedbackStore`, table `UserFeedback` on
  `agent-memory.db`) stores one row per `messageId`: rating (`up`/`down`),
  optional quick reason (`wrong data`, `stale source`, `missed risk`,
  `wrong tool`, `too verbose`), optional comment, and bounded prompt/response
  excerpts (4000 chars each), plus `chatId`/`runId`/`agentId`. A changed rating
  updates the row; clearing removes it. Text is bounded; no inferred or
  behavioural capture exists.
- Routes are under the existing `/evolution` prefix (proxied without a new
  Rust route): `POST /evolution/feedback` (record/update/clear with
  `rating: null`), `GET /evolution/feedback?rating=&runId=&limit=`, and
  `GET /evolution/feedback/summary` (up/down counts, negative rate, by-reason
  counts, recent-down list — no response excerpts).
- The browser client is `src/lib/harness/clients/feedback-browser.ts`; the main
  chat's `useChatMessageActions.feedback` and the floating dock's
  `feedbackMessage` both post the same payload (fire-and-forget; the transcript
  copy remains the optimistic source of truth). A thumbs-down reveals the quick
  reason chips in `chat-history.tsx`. This is the starting signal for future
  opportunity-candidate/eval-case wiring — it does not activate any prompt.

## 10. Deliberate non-goals

- No optimizer call on a normal answer.
- No automatic global prompt replacement.
- No optimisation of safety, permissions, tool policy or finance authority.
- No claim that a prompt change works without a measured evaluation.
- No use of the scripted tier to judge prompt quality.
- No second evaluator, runtime, queue or database.

## Related

- `docs/harness/agent-evaluation.md` — the evaluator this loop reuses.
- `docs/self-improvement/rsl-v3-plan.md` — the surface lab and staged evidence.
- `docs/harness/decisions.md` — ADR-H306, H307, H308 and ADR-H383.
