---
title: Native Coding Runtime — contracts, turn continuity, project state, watcher
status: Current
last-verified: 2026-12-21
---

# Native Coding Runtime

This document owns the native Eclipse coding-runtime layer adapted from
OpenResearch's harness patterns. It is additive over the existing runtime: no
second agent loop, execution plane, event log, approval store, scheduler or
model client.

## One-loop invariants

- `python/harness/graph.py` remains the ONE LangGraph loop.
- `RunLineage` (`run_lineage.py`) remains the ONE checkpoint store; checkpoints
  carry bounded references, never a trace.
- `mcp/approvals.py` remains the ONE single-use, digest-bound approval store.
- `code/policy.py::AUTONOMY_PROFILES` is the authority for permission profiles;
  a runtime descriptor never grants a tool, path or effect.
- All model calls go through the existing `build_chat_model` / graph path.

## W0 — runtime contract + admission

- `python/harness/coding_runtimes/contract.py`: data-only `RuntimeSpec`,
  `RuntimeCaps`, `PermissionChoice`, `ReasoningChoice`, registry
  (`RUNTIMES`, `get_runtime`, `list_runtimes`, `register_runtime`) and validation
  errors (`UnknownRuntime` → `RUNTIME_UNKNOWN`, `UnsupportedRuntimeOption` →
  `RUNTIME_OPTION_UNSUPPORTED`).
- `coding_runtimes/native.py`: the shipped `eclipse-native` descriptor. Its
  permission choices are asserted at import to equal `AUTONOMY_PROFILES`
  (`plan_only`, `edit_verify`, `approve_external`). There is no bypass mode.
- `coding_runtimes/admission.py`: `admit_runtime(request)` validates and maps
  `runtimeId`/`permission`/`autonomy`/reasoning before `execute_run` creates a
  run row, emits an event or calls a model/tool. A conflict (e.g. `permission`
  maps to a different autonomy) fails honestly with `INVALID_INPUT` and
  `deliveryState=not_sent`, `recoveryAction=none`. A legacy request with no
  runtime/autonomy stays unset; selecting a runtime explicitly resolves its
  default profile.
- `GET /code/runtimes` returns read-only metadata. `POST /code/tasks` accepts
  `runtimeId`/`permission`, validates them and forwards the mapped autonomy.
- `RunRequest` / `RunResult` carry additive optional `runtimeId`, `permission`,
  `settingsRevision`, `deliveryState`, `recoveryAction`.

## W1 — turn continuity and checkpoint hardening

- `python/harness/turn_state.py` owns frozen turn controls (`TurnControls`),
  pending-control descriptors, delivery-state classification and the
  checkpoint/resume helpers used by `graph.py`.
- Every checkpoint stores bounded `turnControls` (runtime, autonomy, permission,
  plan mode, provider/model, reasoning level, settings revision, model pin,
  workspace id, allowlist hash) and (when relevant) `pendingControls`
  descriptors (no tool arguments/secrets).
- `TurnControls.modelPin` is a secret-free digest of provider/model/settings
  revision (`coding_runtimes.native.model_pin`). `apply_frozen_controls` keeps a
  resumed turn under its starting runtime/autonomy/permission/workspace and
  re-pins the frozen model unless `settingsRevision` was explicitly changed.
- `resume_state_from_checkpoint` + `resume_entry_node` route an `agent_step`
  checkpoint (model decision made, tools not executed) back to the `tools`
  node, never `agent`. Re-entering uses the same idempotent `ToolTurn` so
  recorded results are reused, pending approvals re-attach and effects are not
  re-run.
- `classify_delivery_state` derives `deliveryState` (`not_sent`, `rejected`,
  `accepted`, `unknown`) and `recoveryAction` (`none`, `retry`, `continue`):
  completed → accepted/none; invalid input or resume conflict → not_sent/none;
  failed after an accepted step → accepted/continue; failed before a boundary →
  unknown/continue (conservative, never claim it was never sent).
- `latest_pending_controls` reads only the latest checkpoint so stale
  `agent_step` descriptors never resurface after `tool_results`/`replan`/
  terminal. `pending_approval_controls` lists run-scoped pending approval /
  clarification descriptors without deciding or consuming them.
- Clarification/approval decisions remain in `ApprovalStore`; the descriptors
  are visibility only.

## W2 — deterministic project-state playbook

- `python/harness/code/project_state.py::build_project_state_block` builds a
  bounded (`MAX_PROJECT_STATE_CHARS = 2000`), deterministic block describing:
  workspace root/id/strategy, git branch/head/dirty counts (or `UNAVAILABLE`),
  controls (runtime, autonomy, permission, plan mode, settings revision,
  pending controls), current plan step/counts, verification ledger counts/latest
  check, and project-instruction sources/digest/missing (never duplicated raw
  rules text). Missing facts are reported as `UNAVAILABLE`; nothing is guessed.
- `project_state_context` wires it into `graph.py` for any request with an
  autonomy profile or the `code-agent`, emits `code.project_state`, and
  appends the block to the per-run `runtime_context` (data-only, never
  authority). It is a `project_state` prompt segment in `prompt_segments.py`,
  run-frozen and excluded from the reusable prompt cache key while its content
  hash is reported as `projectStateVersion`.
- The same module still owns `ensure_state_dir` for `<project>/.black-eclipse/`
  (self-ignoring `.gitignore`), used by worktrees/checkpoints.

## W3 — native options, model pinning, one-shot helper

- `coding_runtimes/native.py` exports `resolve_native_reasoning` (`default`
  maps to no `reasoning_effort` override), `model_pin`, `apply_model_pin`,
  `build_one_shot_request` and `run_one_shot`.
- A one-shot request is plan-only, tool-less (`tools=[]`, `allowedTools=[]`,
  `maxToolCalls=0`, `maxSteps<=2`), has `liveSurface=False`, validates the
  prompt bound and reasoning level, and is executed only through the caller's
  existing `run(request)` callable — used for titles, watcher looks and
  compaction summaries without a second loop or model client.
- `one_shot_text(prompt, model_settings, timeout_s=20)` is the direct
  tool-less completion path over the existing `ModelRuntime` +
  `build_chat_model`; compaction's optional model narrative now calls it and
  still fails closed to the deterministic five-section summary. It never binds
  tools and uses the existing `background_task` resolution.

## W4 — run watcher and status report

- `python/harness/code/run_watch.py` is a deterministic reader over existing
  durable rows (`HarnessRun`, checkpoints, pending approvals, tool results,
  verification blob). No scheduler or new store.
- `build_run_snapshot` builds a bounded digest; `RunWatcher.look` is
  change-triggered (unchanged digest reuses the report).
- `evaluate_watch` raises honest flags: `non_finite` (NaN/Infinity in metrics),
  `stall` (running with idle seconds over threshold), `regression` vs parent
  metrics with declared directions, `new_error` kinds vs previous look, and
  `pending_control`. Flags never stop a run; only an explicit frozen
  `WatchRule(flag_kind, action="stop"|"ask")` yields a stop/ask action.
- `build_status_report` produces a content-hashed, bounded report, condensed
  when long, with `previousVersion`. `GET /code/tasks/{id}/status` returns the
  read-only evaluation + report.

## Front-door / UI wiring

- Next.js proxies: `src/app/api/code/runtimes/route.ts` (`GET`) and
  `src/app/api/code/tasks/[id]/status/route.ts` (`GET`). `POST
  /api/code/tasks` forwards optional `runtimeId`/`permission` and keeps the
  legacy `plan_only` default when neither a permission nor a profile is given.
- `src/lib/harness/clients/code-client.ts` / `code-browser.ts` expose
  `getCodeRuntimes` and `getCodeTaskStatus` with the corresponding wire types.
- `src/lib/harness/code-runtime.ts` maps known runtime permission/flag ids to
  plain-language i18n keys and falls back safely; `builds.ts` owns the copy.
- Builds composer `src/components/screens/code/task-list.tsx` loads
  `/api/code/runtimes`, renders the permission selector (native fallback
  `plan_only`/`edit_verify`/`approve_external`) and sends `runtimeId` +
  `permission` on a new task.
- Task detail `src/components/screens/code/task-detail.tsx` mounts
  `task-status.tsx`, which renders the derived report flags/action as plain
  copy only — it never offers a stop/approve action from a flag.

## Tests

- `python/tests/test_coding_runtime_contract.py` (registry/options, admission,
  router routes, model pin, one-shot helper)
- `python/tests/test_turn_continuity.py` (delivery classification, pending
  descriptors, agent_step→tools resume, frozen controls/model pin, failed-run
  recovery)
- `python/tests/test_project_state.py` (determinism/hash, bounded block,
  unavailable facts, cache-key exclusion, graph event/injection)
- `python/tests/test_run_watch.py` (flags/rules, change-triggered watcher,
  condensed report, snapshot/route)
- `src/lib/harness/code-runtime.test.ts` (menu mapping/fallbacks), `src/app/api/code/tasks/route.test.ts`
  (runtime/permission forwarding + legacy default), `src/components/screens/code/code-screens.test.ts`
  and `code-screen-mounted.test.ts` (copy + UI/front-door reachability),
  `python/tests/test_history_compaction.py` (one-shot helper + fail-closed)
