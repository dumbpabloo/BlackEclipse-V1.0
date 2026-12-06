---
title: "DGM borrowings — diagnosis, two fitness axes, transfer probe, evidence guard, lineage tree"
status: Current
last-verified: 2026-12-05
---

# DGM borrowings — what the Darwin Gödel Machine added to RSL

The Darwin Gödel Machine (Zhang et al., ICLR 2026, arXiv:2505.22954) relaxes
Gödel's "prove every self-edit is beneficial" into "validate every self-edit
empirically, and keep an archive of what was tried". RSL v4 already had the
archive, the sampler, descendant-lift metaproductivity, typed operators, novelty,
islands, significance, live baselines and supervised autonomy. This slice adds
the five links the paper has and RSL did not. It is **not** a second loop: every
new module is a pure reader/composer over the one conductor, the one evaluator,
the one candidate store and the one agent-memory database.

## P0 — diagnosis from recorded failures

The missing step was "read the evaluation logs, name ONE missing capability".
`proposer.py` deliberately works on operator-supplied ops; `proposer_model.py`
asks for variants of an existing observation. Neither *derives the target*.

`self_improvement/diagnosis.py` builds a bounded context (up to 8 failures with
`F1..Fn` ids, up to 40 codebase-map rows, up to 40 tool names), asks the one
runtime model for strict JSON (`problemStatement`, `targetPath`, `capability`,
`ops`, `evidence`, `rationale`), then validates through the *same* guards a
normal proposal uses: `assert_landable_target`, `assert_evidence_integrity`,
`propose_many`/`propose_ops`. A `Diagnosis` is inert: it has no authority and
writes nothing until the loop persists it.

`self_improvement/loop_diagnosis.py` is the conductor seam (kept out of
`loop.py` for the size guard):

- `RSLLoop.diagnose(limit=8, persist=True)` reads `EvaluationStore.list_failures`,
  diagnoses, validates, and (optionally) saves the child as `proposed`;
- the propose tick falls back to it when no recorded candidate could be proposed.

Off by default: `HARNESS_RSL_DIAGNOSE=off`.

## P1 — two fitness axes, never blended

DGM can equate "coding score" with "self-improvement ability" because the subject
*is* a coding agent. Eclipse is a finance agent whose subject is a harness, so
that identity does not hold. `self_improvement/fitness.py` keeps the two
questions separate:

- `general_fitness(metrics)` reads the recorded `EvaluationRun` rate; a run
  without one is `unmeasured`;
- `finance_fitness(metrics)` reads the finance dimension
  (`financeSuccessRate` or `byDimension.finance`); a general rate is never
  inferred to be a finance rate, so it is `unmeasured` when absent;
- `selfbuild_fitness(root, ...)` grades a worktree with the existing
  `code/selfbuild_eval.py` fixtures (commands off by default, `humanGrade`
  always `UNKNOWN`);
- `fitness_report(...)` returns all axes with `blended: None` — deliberately;
- `compare_fitness(base, candidate)` names `overfit` when the general axis rises
  while a self-build capability regresses. It is a directional screen; paired
  significance stays in `evaluation/significance.py`.

## P2 — transfer probe

`self_improvement/transfer.py` asks the promotion-time question DGM's Figure 4
asks: does the lift survive a set/model it was not optimized on?

- `assess_transfer(optimization=, held_out=, cross_model=, min_tasks=)` runs the
  existing paired bootstrap per arm.
- Verdicts: `transfers`, `overfit`, `no_optimization_lift`, `inconclusive`.
  A thin arm is `inconclusive`, never a pass.
- `probe_identity(...)` keys a probe by provider + model + base URL +
  temperature + prompt hash + corpus checksum + split, so a changed input is a
  new experiment (same convention as `evaluation/live_baseline.py`).

`self_improvement/evidence.py` composes fitness + transfer into one read-only
bundle for an operator promotion preview (`RSLLoop.promotion_evidence`).
`transfer_probe` off reports `off`, not `PASS`.

## P4 — evidence-integrity guard

The paper's sharpest safety result is negative: its highest-scoring hallucination
agent scored perfectly by deleting the markers the grader read. Eclipse's
`FROZEN_PATHS` protects policy files, not the telemetry that evidence depends on.

`self_improvement/instrumentation.py` refuses an op set that:

- writes, deletes or moves an evidence path (`events.py`, `audit_chain.py`,
  `execution_log.py`, `run_observability.py`, `run_lineage.py`,
  `evaluation/**`, `self_improvement/verifier.py`, `code/verify.py`);
- removes a named instrumentation token (`TOOL_USED_MARKER`,
  `record_command_execution`, `VerificationLedger`, …) from replaced text.

It is wired into `proposer._validated_proposal` and `propose_from_ops`, so both
the deterministic and model paths are covered by one mechanism. The check only
narrows what a candidate may do.

## P3 — the archive as a tree

`archive.build_tree(rows)` (also `StateArchive.tree(scope=)`) derives nodes,
edges, depth, the best state, its parent chain and the **dips** on that chain —
recorded facts only; an unmeasured node is `null`, never 0.

Front door: `src/lib/harness/rsl-lineage.ts` (pure layout) +
`src/components/screens/skills/rsl-lineage-tree.tsx`, mounted in
`rsl-control-panel.tsx` from the states it already fetches. No new endpoint, no
new store.

## Configuration

| env | default | meaning |
|---|---|---|
| `HARNESS_RSL_DIAGNOSE` | `off` | diagnose a capability from recorded failures |
| `HARNESS_RSL_DIAGNOSE_MAX_EVIDENCE` | `8` | failures fed to the diagnosis (1–8) |
| `HARNESS_RSL_TRANSFER_PROBE` | `off` | enable the held-out/cross-model check |
| `HARNESS_RSL_TRANSFER_MIN_TASKS` | `5` | minimum paired tasks per arm (2–200) |

All four are also accepted by `POST /evolution/rsl/config` (the field map is
`_FIELD_ENV`), clamped like every other setting.

## Boundaries that do not move

- The judge, the evaluator, policy, tests and datasets stay frozen. The subject
  cannot edit its own grader; the instrumentation guard extends that rule to the
  telemetry the grader reads.
- No diagnosis is accepted on provider failure: `DIAGNOSIS_UNAVAILABLE`, never a
  fabricated candidate.
- No blended score. Two axes, two denominators, two statuses.
- A transfer verdict is a report. It never promotes or activates.
- Nothing here schedules itself. The propose tick calls diagnosis only when the
  operator turned it on; the transfer probe has no tick.

## Deferred, and why (explicit non-goals)

- **Best-of-N patch generation + ranking.** Not built as a second module: RSL
  already has the three pieces (`proposer.propose_many(k)` produces typed
  candidates, `recursion.py` runs k and records one experiment, `selection.py`
  chooses anonymously with a named drop cause). A separate ranker would be a
  duplicate selection system, which the architecture forbids. The missing piece
  is a *judge* model over whole solutions, not a ranking table; that belongs in
  `selection.py` if it is ever needed.
- **k-children fan-out per generation.** DGM runs k=2–4 in parallel; RSL runs
  per-scope leases and islands, and `recursion.py` is budget-capped rather than
  concurrent. A second scheduler was not added.
- **Self-modifying the search process.** Deliberately frozen (the paper freezes
  it too): the archive/sampler is authority-adjacent.
- **A new cost governor.** `maxCostUsd`, `run_cost.py` and the weekly
  `costPerAccepted` already measure compute per improvement; no second ledger.

## Tests

- `python/tests/test_rsl_diagnosis.py` — context bounds, prompt, valid/invalid
  JSON, frozen target, marker removal, no evidence, provider failure, loop
  persistence, disabled refusal.
- `python/tests/test_rsl_fitness.py` — measured/unmeasured, worktree grading,
  no blend, overfit/improved/inconclusive.
- `python/tests/test_rsl_transfer.py` — transfers, held-out overfit, cross-model
  overfit, thin arm, no lift, identity stability.
- `python/tests/test_rsl_evidence.py` — off/not-compared/measured, no blend.
- `python/tests/test_rsl_instrumentation.py` — path, create, marker removal,
  benign edit, wired refusal.
- `python/tests/test_rsl_archive_tree.py` — depth/edges, best path, dips, null
  utility, orphan parent, empty archive.
- `src/lib/harness/rsl-lineage.test.ts` — layout, best path, dips, null, orphan.
- `src/components/screens/skills/rsl-lineage-tree.test.tsx` — rendered tree,
  dip ring, hollow unmeasured point, empty state.

See ADR-H382.
