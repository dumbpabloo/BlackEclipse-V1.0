---
title: Experiments, Verified Metrics & Gated Research Swarms
status: Current
last-verified: 2026-12-22
---

# Experiments, Verified Metrics & Gated Research Swarms

This layer implements the OpenResearch borrow plan's core phases (A–E) on
Eclipse's ONE runtime: no second agent loop, queue, event log, model client or
database.

## Experiment tree (`python/harness/experiments/`)

- `model.py` — contracts: `Experiment`, `ExperimentRun`, `ExperimentMetric`,
  `ExperimentView`, `CostBreakdown`, `SwarmSession`, `SwarmClaim`.
- `store.py` — additive tables on `agent-memory.db`: `Experiment`,
  `ExperimentRun`, `ExperimentMetric`, `ExperimentView`, `ExperimentEvent`,
  `SwarmSession`, `SwarmClaim`. Links to worktrees/tasks/runs/artifacts by id.
- `service.py::ExperimentService` — tree create (root/child, unique `orx/<slug>`
  branch), archive, one in-flight run per experiment unless `force`, computes
  quote/snapshot/receipt, writes run log under `.black-eclipse/experiment-logs`,
  records metrics, publishes views, renders deterministic report Markdown and
  optionally registers it in the Artifact Center.
- `metrics.py` — `verify_metric_line` reads the exact cited log/signal path:line
  (confined to the run root when supplied), parses JSON-lines or `name=value`,
  refuses missing/unreadable/out-of-range/unparseable/non-finite/mismatched
  values. `compare_metric_values` compares to the nearest ancestor experiment
  metric (same unit, direction higher/lower, threshold) and reports
  improved/regressed/neutral or `UNAVAILABLE`.
- `views.py` — bounded, closed data-only specs: `table`, `stats`, `signal`,
  `diff`; compiled from OK metrics only, never model-authored.
- `compute.py` — `ComputeBackend` contract (`quote`, `stage_snapshot`, `execute`,
  `cancel`), `LocalBackend` over the existing `code.sandbox`, and immutable
  content-addressed snapshots (`stage_snapshot_files` deterministic tar.gz;
  `stage_snapshot_git` via `git archive`). Unknown backends fail closed with
  `BACKEND_UNAVAILABLE`; local price is `local_free`; remote adapters are
  additive implementations of the same contract.
- **Durable queued runs:** `ExperimentService.run_experiment(..., queued=True)`
  (tool `experiment_run` args `queued`/`async`, route `RunBody.queued`) saves a
  `QUEUED` run and submits a durable Fabric job of type `experiment` on the
  existing `code` queue (60-minute timeout). The code worker calls
  `ExperimentService.execute_queued_run`, which reuses the same compute/log/cost
  path and emits `experiment.run.finished|failed|cancelled`; `jobId` is stored
  on the run row, Fabric cancellation is requested on cancel, and missing Fabric
  fails honestly with `EXPERIMENT_FABRIC_UNAVAILABLE`.

## Verified-result rules

- A metric is stored only with `status="OK"` and a verified `locator`,
  `rawLine`, `sourceHash`; a missing/failed locator raises `METRIC_*` and stores
  nothing.
- Cost records `computeQuoteUsd`, `computeSpendUsd`, `modelSpendUsd`,
  `pricingSource`; an unpriced backend is `null`/`unavailable`, never 0.
- Run rows record `cancelRequestedAt`; cancellation is verified
  (`cancelVerifiedAt`) only for a not-yet-started run or backend-confirmed stop.
- Terminal run events (`experiment.run.finished|failed|cancelled`) are also
  published on the shared `EventBus` for live subscribers such as Research Mode.
- `metadata.researchId` / `researchTurnId` tags on runs launched by a Research
  Mode work turn let the scoped grant enforce `maxExperimentRuns` and let
  reviewer evidence references include the run.

## Gated research swarm (`experiments/swarm.py`)

- `SwarmService`: create session in `DRAFT` with roster and frozen envelope
  (`maxConcurrentRuns` 1..32, `spendLimitUsd`, `computeSpendLimitUsd`,
  `timeLimitMinutes`). Unknown/out-of-range keys are refused.
- `approve_session` is the explicit operator checkpoint; `start_session`
  requires approval; dispatch refuses non-roster agents, inactive sessions,
  exhausted time/model/compute envelopes and concurrency-cap overflow.
- Claims live in `SwarmClaim`; members post claims with evidence refs and
  reviewers decide `SUPPORTED`/`REFUTED`/`NEEDS_EVIDENCE`; self-review is refused.
- Director actions are closed: `steer`, `cancel`, `ask`, `triage_question`,
  `assign_reviewer`; every action is recorded and constrained by the envelope.
- `stop_session` / `cancel` end the session and refuse further dispatch. Nothing
  auto-merges and no work starts before approve + start.
- Current boundary: this service owns durable governance/board/envelope state;
  actual member work is submitted through the existing A2A/task/Fabric surfaces
  (automatic A2A dispatch from `swarm_dispatch` remains a follow-up).

## Tools and HTTP surface

- `register_experiment_tools` called by `install_experiments_layer` from
  `AgenticService.__init__`; `EXPERIMENT_TOOLS` is in the Eclipse agent
  allowlist: `experiment_create|get|tree|run|run_cancel|metric_record|metrics|
  view_set|view_get|report` and `swarm_create|approve|start|dispatch|complete|
  director|claim|review|stop|get`.
- Reads (`experiment_get/tree/metrics/view_get`, `swarm_get`) are
  `permission="read"`. Every mutation (`experiment_create/run/run_cancel/
  metric_record/view_set/report`, `swarm_create/approve/start/dispatch/complete/
  director/claim/review/stop`) is `permission="write"` with effect `"write"`,
  listed in `policy.EXPERIMENT_WRITE_TOOLS`
  (removed from `plan_only`/unknown autonomy) and classified as `code.write` for
  the Security Gateway. `experiments/authorizers.py` composes into the ONE
  effect-authorizer chain and admits a mutation only with a single-use,
  digest-bound operator approval of kind `experiment_action`. No approval store
  means refusal.
  A valid scoped `ResearchGrant` for the calling task-scheduled Research Mode
  WORK turn in the same session/workspace also admits the mutation; see
  `docs/harness/autonomous-research-mode.md`.
- FastAPI router `python/harness/routers/experiments.py` (operator-gated):
  `/experiments`, `/experiments/{id}`, `/experiments/{id}/run|runs|metrics|views|
  report`, `/experiments/runs/{id}/cancel`, and
  `/experiments/swarm/sessions/*`.
- Front door: `rust/route-parity.json` rule `/api/experiments` → Python
  `/experiments/...`.
- UI for this layer is not built yet; operators use the API/tools/Artifact
  Center.

## R&D evaluation, outcome memory & tree scheduling

- `quant/evolve_eval.py` — 4-stage fail-fast evaluator (`lint` via
  `lookahead_lint.py` → `smoke` via `strict_bench.py` → `backtest` → `rigor`
  via `robustness_gates.py` DSR & 7-gates), bounded by `recovery/progress.py`.
- `experiments/outcome_memory.py` — derived read-only index over
  `ExperimentStore` separating verified wins (`COMPLETED` + `OK` metric) from
  refuted/failed attempts with exact failure signatures.
- `experiments/tree_scheduler.py` — `select_next_parent` (`latest`,
  `round_robin`, `sota_weighted`, `puct_mcts`), `build_diversity_context`
  (including factor correlation warnings), and `should_trigger_merge`.
- `quant/paper_extract.py` — citation-grounded extraction validator rejecting
  `MISSING_CITATION` / `UNGROUNDED_CITATION`.

## Tests

`python/tests/test_experiments_openresearch.py` covers tree/lineage, snapshot
and run receipts, metric verification/refusal/parent regression, bounded views,
content-addressed snapshot + traversal refusal, swarm gating/envelope/review,
literature-review protocol/screening/evidence table, engine integration, tool
registration and routes.
