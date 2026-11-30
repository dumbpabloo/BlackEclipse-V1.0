---
title: Improvement Plan - from LangAlpha comparison to execution
status: Draft
last-verified: 2026-11-29
---

# Improvement Plan - from LangAlpha comparison to execution

**Who this is for:** the owner and the next engineer who picks up the work.
This is a **plan, not a promise**: no code has been changed for it, no dates are
committed, and every phase has an explicit gate before the next one starts.

**Input:** `docs/harness/langalpha-comparison.md` (42-row scorecard, gaps G1-G23).
This document turns those gaps into sequenced workstreams (W1-W23), with the
current state, the design, the acceptance evidence and the dependencies for
each one.

**Scope update (2026-11-29):** macOS/Linux build publication (W2) is **deferred
by owner decision**. Phase 0 therefore ships W1 (CLI), W3 (deliverable
verification) and W4 (design standard); the Windows installer is unchanged.
The Phase 0 exit gate reads "install on the published platform" until W2 is
re-opened.

---

## 0. How to use this plan

1. Read section 1 (goal and measures) and section 3 (principles). If either is
   wrong, stop and correct it before estimating anything.
2. Pick a phase. Do not start a phase whose **entry gate** has not passed.
3. A workstream is done only when its **acceptance evidence** can be reproduced
   by someone else. "It works on my machine" is not evidence.
4. Every landed change follows `AGENTS.md`: `npm run test`, `npx tsc --noEmit`,
   a changelog entry, and the owning doc updated.
5. Workstream IDs match the gap IDs in the comparison: W1 closes G1, W16 closes
   G11, and so on. Nothing here is a new capability invented for its own sake.

---

## 1. Goal and success measures

**Goal.** Make the depth Eclipse already has reachable and trustworthy for more
people, without giving up local-first, zero-config, or the "model never invents a
figure" rule.

**The one-sentence strategy.** Close the four blockers first (Windows-only, only
while open, only with an API key, only in a chat window), then close the three
workflow gaps that change daily work (code-first tool calling, a persistent
workspace, deterministic data cards), then improve the delivery loop (live
workbooks, HTML reports, render-and-look), and only then take on hosted,
multi-user and licensed-data work.

### Measures

| Measure | Today | Target after Phase 2 | How it is measured |
|---|---|---|---|
| Time from install to first useful answer | UI-only, requires a model key | < 5 minutes, CLI or app | Timed clean-VM run, three users |
| Platforms with a published, signed installer | 1 (Windows) | 3 (Windows/macOS/Linux) | Release assets + `stable.json` per platform |
| Deliverables passing the render/verification gate | Not measured | >= 95% of a 20-deliverable eval set | New `deliverable` eval tier |
| Deep-research token cost per task | Baseline run | 30-40% lower | Fixed 10-task corpus, same model, median |
| Long-thread cache hit ratio | Not recorded | >= 60% on a 100-turn fixture | `run.timings` cached-token field |
| Cross-thread continuity | Artifacts only | 100% of a 10-thread project fixture | Workspace eval |
| Financial accuracy / hallucination | 0.9963 / 0.0 | Do not regress | Existing live gate |
| Crash-free runs | Measured by soak | No regression | Existing soak + `run.failed` rate |
| MCP write actions without approval | 0 (writes disabled) | 0, with writes enabled under approval | Adversarial MCP test server |

**Non-goals for this plan:** replacing the Python harness, rewriting the UI,
adding a browser lane, multi-tenant SaaS by default, or copying LangAlpha's
cloud-first architecture. See section 12.

---

## 2. Current state, in one page

What Eclipse already has (do not rebuild it):

- Python agent runtime with LangGraph, tool registry, permission/effect classes,
  durable runs, leases, at-most-once effects, SSE, watchdogs and recovery.
- Deterministic finance/quant/portfolio engines and an evidence-grounded
  research flow with receipts and `UNAVAILABLE`.
- 19 broker kinds behind one governed order path; 18 channel providers; 91
  bundled skills; 8 plugin bundles; MCP with OAuth; memory with contradiction
  detection; RSL self-improvement with drift detection; computer use.
- Office/PDF editing that is preservation-first, a structured `DeckSpec` editor,
  a Python chart engine, a validated response-block renderer, a Canvas dock, and
  an Artifact Center with versioning.
- A two-tier evaluation gate with an independent financial grader, plus CI,
  CodeQL, SBOM, OSS preflight and size budgets.

What is actually missing or weaker (the plan's scope):

1. Reach: Windows-only, app-only, no scriptable CLI.
2. Agent model: Code Mode is opt-in and narrow; MCP is read-only; no persistent
   per-project workspace; provenance caps at 40 and misses code-level reads.
3. Delivery: spreadsheets are tables, not models; render-and-look is optional;
   no general HTML report; PDFs open in a bare iframe.
4. Model access: no subscription sign-in, no native Responses API, no thinking
   passthrough, no compaction presets.
5. Collaboration: no share links, no comments, no shared workspaces; single
   operator only.
6. Coordination: no always-on host, no remote sandbox provider.
7. Market surface: no Robinhood/Webull/moomoo, no real-time US options/market
   structure.

---

## 3. Principles and constraints

These are not negotiable while executing the plan.

1. **Local-first stays the default.** A hosted profile may exist; it must not be
   required, and it must not weaken the offline path.
2. **Zero-config stays true.** `npm install` then `desktop:refresh` must still
   work with no manual setup. New optional capabilities must degrade one feature,
   not the install.
3. **One governed path per effect.** No second order path, no second approval
   store, no second tool registry. Changes compose into the existing seams.
4. **The model may plan; code computes.** Any new numeric surface goes through a
   deterministic engine or renders the tool payload directly. No model-authored
   number becomes the primary figure.
5. **Fail honest, fail named.** A missing capability returns a typed refusal
   with a reason; it never silently degrades or invents.
6. **Boring, reversible changes.** New risky surfaces sit behind a
   `HARNESS_*` flag, default off, with a kill switch.
7. **Memory and size budgets are real.** No new long-lived process or large
   dependency without a measured budget and an uninstall path.
8. **Document intent, not code.** Each workstream updates the owning doc and the
   changelog. No competing architecture documents.

---

## 4. Prioritization and dependency graph

Priority = (user-visible impact x confidence) / (effort + risk). The phases
below are ordered by dependency, not by wishlist.

```
Phase 0  reach + trust
  W1 CLI            W2 mac/linux       W3 render-and-look     W4 design standard
      \                /                     |                      |
       \______________/                      |                      |
Phase 1  agent foundation                    |                      |
  W5 Code Mode ---> W6 workspace ---> W9 source records            |
      |                 |                    |                      |
      +----> W7 tool cards                  |                      |
      +----> W8 MCP any-tool                |                      |
                                             |                      |
Phase 2  delivery + models                   v                      v
  W10 live workbook   W11 HTML report   W12 PDF viewer   W13 model access
      |                    |                  |                 |
      +--------------------+------------------+-----------------+
                           |
Phase 3  collaboration + scale
  W14 share links ---> W15 Canvas tabs ---> W18 always-on host ---> W19 sandbox
  W16 compaction/cache   W17 plugin spec   W20 consumer brokers   W21 data
  W22 chart annotations  W23 docs site
```

Hard dependencies:

- W6 (workspace) before W15 (Canvas files tab) and before W18 (host persistence).
- W5 (Code Mode) before W9 (source capture for code calls) and before the cost
  target.
- W13 (model access) before W16 (provider-specific cache markers) can be measured.
- Auth/tenancy review (`PRODUCTION-READINESS` C12) before W14 (share links) for
  anything beyond loopback and before W18.
- W19 (sandbox provider) before multi-user execution of untrusted code.
- Legal/licence decisions before W20 (brokers) and W21 (real-time data).

---

## 5. Phase 0 - Reach and trust (target: 2 weeks)

**Entry gate:** clean `main`, green `npm run test` + typecheck, owner available
for a release.
**Exit gate:** a person on macOS or Linux can install and run one real task
without the desktop UI; every generated report/deck passes a visual check; the
deliverable design standard exists and is referenced by the skills.

### W1 - Headless CLI (closes G8, enables CI/cron)

**Status (2026-11-29):** `black run` shipped in `scripts/lib/cli-run.js`
(front-door SSE, JSONL, documented exit codes, `--out`), and `black artifacts
list|get` shipped in `scripts/lib/cli-artifacts.js` (checksum-verified
download). Remaining: `runs tail`, an optional `--ensure` that starts the front
door, and a `black chat` loop.

**Current state.** `bin/black.js` opens/refreshes/stops the app. `python -m
harness.cli` manages runtime/plugins/kernel/UI. `eclipse chat -z`
(`python/harness/chat_cli.py`) runs one turn in-process with `HARNESS_JOB_*`
settings, but there was no command over the app's configured front door, no
SSE/JSONL stream and no documented exit-code contract. The `/runs` SSE API and
`harness.public.AgenticService` already exist; `black run` now uses the former
(`scripts/lib/cli-run.js`, shipped 2026-11-29).

**Design.**

- New subcommands on the existing `black` binary, not a second CLI:
  `black run`, `black chat`, `black runs tail`, `black artifacts get`.
- `run`: reads the prompt from `--input` or stdin, resolves agent/preset/model
  from the same settings vault, POSTs to the local runtime, streams SSE as JSONL
  by default, and exits with a documented code.
- `--json` for machine output; `--quiet` for only the final answer; `--out` to
  write artifacts to a directory; `--timeout` and `--max-steps`.
- Exit codes: `0` completed, `2` refused by policy, `3` runtime unavailable,
  `4` provider/config error, `130` cancelled. Never `0` on a failed run.
- Auth: reuse the local runtime token/handshake. No new secret, no network bind.
- `chat` is interactive (stdin loop) but uses the same transport.
- `artifacts get` resolves by id or name and verifies the checksum.

**Files likely touched.** `bin/black.js` (dispatch only), a new
`scripts/lib/cli-run.js`, `python/harness/main.py` only if an endpoint is missing,
`docs/CLI.md` (new), `docs/QUICKSTART.md` (one section), tests under `src/lib/`
or `scripts/`.

**Acceptance evidence.**

- `echo "Value AAPL for Q3" | black run --json` returns a completed run and a
  parseable event stream.
- A cancelled run exits `130` and the runtime records `run.cancelled`.
- A run with no model key exits `4` and prints the Settings path.
- A CI script produces one artifact and verifies its SHA-256.
- `black run --help` documents every flag and exit code.

**Risks.** Duplicating server logic (keep the CLI a thin client); SSE reconnect
semantics (reuse the existing client); Windows quoting (test PowerShell + bash).

**Effort:** S (3-4 days). **Depends on:** nothing.

### W2 - Publish macOS and Linux builds (closes G1)

**Status (2026-11-29): deferred by owner decision.** Do not spend release work
on macOS/Linux until re-opened; the Windows artifact remains the release.

**Current state.** Installers exist for all three platforms; only Windows is
published. `docs/install.md` says macOS/Linux builds are "not published yet".

**Design.**

- Publish the existing artifacts from `desktop-release.yml` with per-platform
  `stable.json` entries and `SHA256SUMS.txt`; do not build a new pipeline first.
- macOS: sign + notarize with the owner's Developer ID; harden the helper and
  Python entitlements already in `desktop/resources/`.
- Linux: AppImage (primary) and `.deb` (secondary); document the FUSE
  prerequisite and the fallback.
- `scripts/update.js` learns a platform key; a missing platform manifest is an
  honest "no update published" rather than a failed check.
- Keep the Windows-only "download" hero until the other builds are verified, then
  switch the README in one edit.

**Acceptance evidence.** Clean VM install on macOS 14 and Ubuntu 24.04; launch,
onboard, run one task; update from `v0.4.x` to the new build; checksums verify;
no admin prompt on Linux per-user install.

**Risks.** Signing credentials are an owner input (decision D2); Linux sandbox
differences (WebKit/Chromium); notarization rejection. **Effort:** S/M (2-5
days, mostly credentials and VM time). **Depends on:** D2.

### W3 - Make render-and-look a required delivery step (closes G20)

**Status (2026-11-29):** `deliverable_verify` shipped in
`python/harness/documents/verify.py` (page/package/content checks, formula-error
and values-only detection, first-page render, honest `unavailable`) and the
report/PDF/deck skills now require it. Remaining: workbook recalc and a
sensitivity-centre check (W10), and slide/sheet-level render depth.

**Current state.** `document_intelligence.document_render` can rasterize a PDF
page (pypdfium2) or an Office page (LibreOffice when installed) and returns an
honest `RENDERING UNAVAILABLE`. It is a tool, not a delivery step. The
`artifact-report` / `artifact-pdf` / `artifact-presentation` skills say "verify it
opens", not "look at every page".

**Design.**

- New `deliverable_verify` tool: takes an artifact id, infers the format, renders
  every page/sheet/slide to PNG, returns asset ids, page count, dimensions and a
  one-line summary. Bounded by page count and total bytes.
- A shared `delivery` recipe used by the three artifact skills: create -> verify
  -> (if a failure) fix -> deliver. The reply must state what was checked, or
  name the renderer that was unavailable.
- For XLSX, verification is not just a render: flag `###` overflow, missing
  number formats, and formula cells with no cached value.
- For PPTX, reuse `presentations/fit.py` warnings plus the render.
- Do not block delivery on a missing *optional* renderer; block it on a missing
  *required* check (e.g., a PDF that cannot be parsed).

**Acceptance evidence.** A fixture with a deliberately overflowing table is
caught and repaired before delivery; a fixture with a missing LibreOffice
returns a named limitation, not a pass; the three skills reference the recipe;
one eval task per format asserts the check ran.

**Risks.** LibreOffice availability varies (state it); rendering cost on large
files (page/byte caps). **Effort:** S/M (3-5 days). **Depends on:** W3 tool is
independent, but the skill wiring lands after W1 so it can be tested headlessly.

### W4 - Deliverable design standard (closes G23)

**Status (2026-11-29):** `docs/deliverable-design.md` shipped and the three
artifact skills link it. Remaining: apply it to the HTML report template (W11)
and review two sample deliverables against it.

**Current state.** App design is specified in the frosted-glass skill; decks have
four themes and a fit ladder; charts have a theme. There is no written standard
for generated reports/PDFs/HTML (typography, margins, number alignment, print).

**Design.** A new `docs/deliverable-design.md` plus a short bundled skill that
the report/deck/PDF tools reference:

- Type: one serif or distinctive grotesque for headings, one clean sans for body,
  mono with tabular numerals for figures. A restrained scale.
- Layout: left-aligned reading column, consistent baseline, explicit print
  margins, page furniture (title, date, page number, source line).
- Data: right-align numbers, consistent precision per column, units in the
  header, green/red reserved for P&L, no rainbow categorical palettes.
- Colour: paper/ink plus one accent; the app's lime is not a report accent.
- Restraint list: no gradients, emoji icons, uniform rounded-card grids, or
  decorative hero sections.
- Print: what must be legible in grayscale, how tables break across pages.

**Acceptance evidence.** The doc exists; the three artifact skills and the deck
theme doc link to it; two sample deliverables (one PDF report, one deck) are
reviewed against it and the review is recorded.

**Risks.** Becoming a style police (keep it a checklist, not a renderer).
**Effort:** S (1-2 days). **Depends on:** nothing.

---

## 6. Phase 1 - Agent foundation (target: 5-6 weeks)

**Entry gate:** Phase 0 exit met; a feature-flag convention agreed; a budget for
one breaking-ish internal change accepted.
**Exit gate:** a deep research run uses code-first tools by default with lower
token cost; a project survives across threads and a restart; data cards render
from payloads; MCP write tools are usable under approval; sources are auditable
at thread scale.

### W5 - Code Mode default-on, wider, and data-aware (closes G4)

**Status (2026-11-29):** shipped. `tool_code` is default-on for `eclipse-agent`
and off for other agents (`HARNESS_CODE_MODE=1|0` overrides); the budget is 200
calls / 50k code chars / 300s, data up to 8MB crosses into the child while only a
20k result returns, and `data.fetch(kind, **params)` maps a fixed set of
read-only retrieval operations with a `code.data_fetch` provenance event. Tests
include a 5,000-row context fixture. Remaining from the original design: MCP
servers as importable shims (W8).

**Current state.** `code_mode.py` requires `HARNESS_CODE_MODE=1`, exposes the
read-only catalog, caps at 20 tool calls / 20k chars, no network, 60s default
(120s max), and refuses effectful tools without an authorizer.

**Design.**

- **Surface:** default-on for the research/data agents; still off for trading and
  any agent whose surface includes an effectful tool without an authorizer.
- **Limits:** per-run budget object (calls 20 -> 200, chars 20k -> 200k, wall
  300s, result 12k). A run can spend less; it cannot exceed the ceiling.
- **Data access:** a `data.fetch` bridge call that resolves an allowlisted
  provider through the existing market/retrieval gateway, writes a provenance
  record, and returns rows to the child. No raw sockets, no arbitrary URLs.
- **MCP in code:** generate importable Python shims for servers the operator has
  enabled, with docs from the existing MCP schema cache. Effectful calls still
  cross the approval path; they are not importable as silent functions.
- **Isolation:** keep the process-tree sandbox, scrubbed env, no network, CPU and
  memory caps; add a per-run temp root and an explicit kill on timeout.
- **Observability:** emit `code.started`, `code.tool_call`, `code.finished` with
  counts, bytes and duration; include in `run.timings` and cost.

**Acceptance evidence.**

- A 12-ticker, 10-year daily-bar task stays under 20k context tokens and returns
  one computed table; the raw rows never enter the model messages.
- `data.fetch` to an unconfigured provider refuses with a named code.
- An effectful tool called from code without an authorizer refuses before
  execution; with an authorizer it goes through the same approval.
- Timeout, OOM and recursive `tool_code` tests pass.
- Token/cost baseline vs today on the fixed 10-task corpus shows the target
  reduction or the plan is revised.

**Risks.** Cost blowups from generous limits (budget + telemetry); prompt
injection through data (treat rows as data, never instructions); sandbox escape
(existing tests + no network). **Effort:** M (2 weeks). **Depends on:** nothing,
but W9 should follow immediately.

### W6 - A real per-project workspace (closes G5)

**Status (2026-11-29):** shipped the working tree, manifest, five confined
`workspace_*` tools and the bounded prompt index
(`python/harness/projects/workspace.py`, `workspace_tools.py`). Files persist on
disk and the manifest on `agent-memory.db`; path escapes, symlink escapes and
byte/file caps are refused. Remaining: artifact-store snapshots and the Canvas
Files tab (W15).

**Current state.** `projects/` is a scope that references strategies,
experiments, datasets, artifacts, chats and notes. The Agent Workspace is an
execution rail (phone-only since 2026-11-28). There is no agent home directory.

**Design.**

- Layout: `.black-eclipse/workspaces/<projectId>/` with `agent.md` (agent-
  maintained goals/findings/index), `data/` (shared inputs), `notes/`, and
  `tasks/<runId>/` for per-run outputs. The Artifact Center remains the durable
  catalog; the workspace is the working tree.
- Manifest: one row per path with hash, size, mtime and origin run, on the
  existing `agent-memory.db` connection. Bytes are content-addressed in the
  artifact store; the workspace is a projection, not a second blob store.
- Tools: `project_workspace_list/read/write/search/note` use the project-root
  confinement in `projects/workspace.py` (not the code checkout's `code/fs`) and the
  existing confinement rules. Writes go through `policy.decide_write`.
- Prompt: a bounded index (max ~2k chars) injected in `runtime_context`, never in
  the stable prompt head. It names `agent.md`, top-level folders and recent
  files, not file contents.
- Migration: existing project members become references; no file is moved
  destructively. A project without a directory is created empty on first use.
- Snapshot: after a run, changed paths are recorded; restore is per-file, not a
  full disk image.

**Acceptance evidence.**

- Thread A writes `notes/thesis.md`; thread B reads it and cites it.
- Restart the runtime; the file and its index survive.
- 10-thread project fixture: every thread sees the same `agent.md` and `data/`.
- A path outside the project is refused; a symlink escape is refused.
- Size caps: 5k files / 200MB per project fail honestly.

**Risks.** Bloat (caps + pruning); duplicate truth between project members and
files (declare files canonical, members are links); migration complexity (start
additive). **Effort:** M (2 weeks). **Depends on:** W5 for code-mode writes, but
the fs tool path can land first.

### W7 - Deterministic data cards (closes G16)

**Status (2026-11-29):** shipped. `python/harness/tool_cards.py` projects a
bounded card from `result.data` (quote, price history, screener, options, SEC
filing, web search, generic fallback) and stamps a payload sha256; `tool.completed`
carries it, the activity reducer persists it on the message, and the transcript
renders up to six cards per turn. Malformed/empty payloads produce no card, never
a broken one. Tests cover projection, bounds, the generic fallback, fingerprints,
coercion and the reducer. Remaining: per-card detail panels and card context
attachments.

**Current state.** The chat renders approval, capability, clarification, quote
and shell-run cards. Market tool results arrive as text/JSON and the model may
re-encode them into a `metric_grid`. LangAlpha renders the tool payload directly.

**Design.**

- A `ToolCardRegistry` keyed by `(toolName, schemaVersion)` with a pure
  projection from the result payload to a card model. No model call.
- Card model: title, symbol, as-of, source, fields (label/value/unit/delta),
  optional table/series, raw payload hash, status (`ok`/`stale`/`unavailable`).
- First six: quote, price history, screener, options chain, SEC filing, web
  search. A generic "tool result" card is the fallback for everything else.
- Detail panel reuses the existing response/artifact detail surface. A click can
  attach the card as context to the next turn.
- The model may still add a `metric_grid` for synthesis, but the primary figures
  are the card. Prompt guidance says the card is authoritative.
- Contract test: the card value must equal the payload value for a fixture set.

**Acceptance evidence.**

- Six snapshot tests, one per card.
- A schema-mismatch payload falls back to the generic card, never a broken one.
- A card for a stale feed says `STALE`; a missing feed says `UNAVAILABLE`.
- No card is rendered from model text alone.

**Risks.** Schema drift (version the key); layout duplication (one card frame);
scope creep into every tool (start with six). **Effort:** M (1.5 weeks).
**Depends on:** W6 only for linking a card to a workspace file.

### W8 - MCP: any tool, governed writes (closes G9)

**Status (2026-11-29):** the pre-existing MCP layer already supported per-tool
selection, declared effects and single-use approvals; this slice closes the
effect-token gap by minting a C6 token from the approval itself (so
`HARNESS_EFFECT_TOKENS=enforce` binds the write to the exact call) and adds
adversarial coverage for denial, replay, changed arguments, tampered tokens and
prompt injection. No new tool surface was added.

**Current state.** Only selected read-only MCP tools activate; write tools are
effectively unsupported.

**Design.**

- Per-tool activation: `read` (default), `write` (requires an approval policy),
  `disabled`. A server-level default with per-tool override.
- Exposure: `summary` (one line, schema on demand) or `detailed` (full schema in
  the prompt), per tool/server, matching the existing disclosure ideas.
- Write calls route through the existing approval store and effect token. A
  write is never callable from Code Mode directly; it is a governed call.
- Secrets: keep the existing encrypted store; never place a token in the prompt
  or a tool result. Redaction is applied on the way out.
- Diagnostics: a "why is this tool not available" panel with the exact reason
  (server off, tool disabled, approval required, schema invalid).

**Acceptance evidence.**

- A test server with `read` and `write` tools: read works, write requests an
  approval, denial is audited, approval executes once, replay fails.
- An unknown permission or malformed schema refuses at activation.
- A prompt-injection fixture inside a tool description cannot grant a write.

**Risks.** Security regression (default read-only, explicit opt-in); third-party
server instability (isolated launch, health checks). **Effort:** M (1.5 weeks).
**Depends on:** nothing; coordinates with W5 for code shims.

### W9 - Source records at thread scale (closes G10)

**Status (2026-11-29):** shipped. One `SourceRecord` per executed tool call on the
ONE `agent-memory.db`, with redacted args and a bounded result fingerprint;
per-turn/whole-thread pagination via `/provenance/records` and the chat's Sources
browser (25/page); 5,000/thread prune; `data.fetch` is captured as its nested
retrieval tool. Tests include 500 records across runs and pagination.
Remaining: richer source-type filters and a per-source detail view.

**Current state.** `source_collector.py` builds typed citations from retrieval,
capped at 40 citations / 40 routes. Tool executions are persisted, but there is
no unified per-execution source record and no per-turn/thread browser.

**Design.**

- `SourceRecord`: id, runId, turnId, agentId (main/subagent), tool, provider,
  redacted args, result hash, bytes, timestamp, source type, identifier/url,
  freshness, status. One row per execution that touched external data.
- Capture: every tool result through the registry, plus `data.fetch` from Code
  Mode. Raw sandbox file reads are not captured; say so in the doc.
- UI: the existing evidence panel keeps coverage/conflicts/limitations. Add a
  "All sources" view with per-turn/thread toggle, grouping, fingerprints,
  pagination and open-file/open-page actions.
- Caps: per-run and per-thread byte/count limits with eviction of the oldest,
  but never silently drop a citation used in the answer.
- Retention: follow the existing memory retention policy; deletable by project.

**Acceptance evidence.**

- A 500-record thread renders and pages without a full-page stall.
- A code-mode `data.fetch` appears as a source; a raw `open()` inside code does
  not, and the doc says why.
- Redaction tests for keys/tokens.
- A citation used in the answer cannot be evicted from the turn view.

**Risks.** Storage growth (caps + retention); performance (virtualize/paginate);
double-counting (dedupe by provider+identifier+hash). **Effort:** M (2 weeks).
**Depends on:** W5.

---

## 7. Phase 2 - Delivery and model access (target: 6-8 weeks)

**Entry gate:** Phase 1 exit met; deliverable eval tier exists; a decision on
LibreOffice as an optional dependency.
**Exit gate:** a user can build a live workbook, a self-contained HTML report and
a deck that pass automated + visual checks; a subscription model can run a
thread with preserved thinking; a PDF can be read, annotated and asked about.

### W10 - Live workbook creation and verification (closes G19)

**Status (2026-11-29):** shipped `workbook_create` / `workbook_verify` in
`python/harness/workbooks/`. Creation supports formulas, named ranges and explicit
sensitivity grids; verification reads the file back, checks that every formula
cell still carries the spec's formula text and every named range exists, scans
error values, recalculates with a deterministic mini evaluator (closed formula
vocabulary; `IF` is lazy), asserts each sensitivity centre against its expected
model value, and renders page 1 when LibreOffice is available. A disabled or
unavailable recalculator is `warn`, never a pass. Tests cover a DCF fixture, a
typed value in a formula cell, a swapped formula, a missing named range, a broken
sensitivity grid and an unavailable recalculator.
Remaining: LibreOffice-based recalc parity for formulas outside the mini
evaluator's closed vocabulary.

**Current state.** `document_create` writes sheet rows. `xlsx.set_formula` is an
edit op. There is no recalc, audit, sensitivity check or render step.

**Design.**

- `workbook_create`: inputs block, calculation block, output block, named ranges,
  number formats, sheet order. Formulas are first-class values, not strings that
  happen to start with `=`.
- `workbook_verify`: recalc (LibreOffice if available; otherwise a vendored calc
  engine or an honest `RECALC_UNAVAILABLE`), formula coverage, `#REF!/#DIV0!`
  scan, number-format check, sensitivity-centre assertion, render to PNG.
- Deterministic: same inputs -> same workbook bytes except timestamps.
- Reuse the finance engine for computed values; the workbook is a presentation of
  the model, and the two must agree (a check compares them).
- A workbook artifact carries its source spec and a checksum of the inputs, so a
  later run can re-verify it.

**Acceptance evidence.**

- A DCF fixture recalculates; changing one input moves all dependents.
- A deliberately typed value in a formula cell fails the audit.
- A sensitivity grid whose centre is not the model output fails.
- A missing recalculator returns `RECALC_UNAVAILABLE`, not a false pass.
- The workbook and the finance-engine result agree within tolerance.

**Risks.** Formula coverage is a rabbit hole (start with common functions); calc
engine availability (honest fallback); security (no macros, no external links).
**Effort:** M (2-3 weeks). **Depends on:** W10 reuses W3 verification.

### W11 - A general self-contained HTML report (closes G21)

**Status (2026-11-29):** shipped. `eclipse_report(format="html")` renders one
self-contained file from the neutral block vocabulary plus `chart`, `metrics`,
`sources` and `quote`; inline SVG charts, inline CSS with theme variables and a
print stylesheet, escaped text, inert embedded JSON (10MB cap), no scripts and no
external assets. `allowCdn` keeps only allowlisted HTTPS source links. The
Artifact Center previews `text/html` in a `sandbox=""` iframe and the inline
download route adds a `sandbox` CSP header. `deliverable_verify` gained HTML
checks (doctype/charset/CSP/print/scripts/external/embedded-JSON). Tests:
`python/tests/test_html_report.py` (8). Remaining: a true browser-print regression
harness (Chrome/Firefox) and PDF/A.

**Current state.** Chat exports PDF via jsPDF; documents use Matplotlib PDF;
`quant/report_export.py` writes HTML only for a stored experiment. No general
HTML report format.

**Design.**

- `report_create(format="html")` with a fixed, safe template: inline CSS, a print
  stylesheet, embedded JSON data, no external JS by default, optional allowlisted
  CDN for charts behind an explicit flag.
- Sections: title, as-of, executive summary, metrics, tables, figures, sources,
  assumptions/limitations, footer. The same neutral blocks as `document_create`
  plus `chart` and `sources`.
- Theme variables with standalone fallbacks; light/dark; grayscale print legible.
- Register as an artifact; preview in a sandboxed iframe; "Export PDF" uses the
  print path or the server PDF writer.
- CSP and sanitization: escape all text, reject scripts and external URLs beyond
  the allowlist, no `fetch()` from the document.

**Acceptance evidence.**

- Opens offline in a fresh browser; prints to a clean PDF.
- An XSS fixture is escaped, not executed.
- A 10MB embedded dataset is rejected with a named size error.
- The same spec renders in the app and standalone identically enough for review.

**Risks.** XSS/SSRF (strict template); print fidelity (test with Chrome/Firefox);
scope (no arbitrary HTML authoring). **Effort:** M (2 weeks). **Depends on:** W3.

### W12 - A real PDF viewer (closes G22)

**Status (2026-11-29):** shipped. The runtime serves page metadata, one page's
text lines with normalized boxes, and one page raster on demand
(`python/harness/artifacts/pdf_viewer.py` → `/artifacts/{id}/pdf`,
`/pdf/pages/{n}`, `/pdf/pages/{n}/text`). The viewer
(`src/components/artifacts/pdf-viewer.tsx`) fetches only the current page ±1,
has prev/next, a numeric page input, a page rail, 50–300% zoom, a selectable
text layer, keyboard-free toolbar controls, and a "Quote in chat" action whose
quote carries `name · p. N`; the Artifacts screen hands the quote to the chat
composer and switches to chat. A corrupt/non-PDF/out-of-range file is a named
error (`PDF_INVALID`, `PDF_NOT_A_PDF`, `PDF_PAGE_OUT_OF_RANGE`,
`PDF_RENDER_UNAVAILABLE`), not a blank frame. Tests:
`python/tests/test_pdf_viewer.py` (9) + `src/lib/artifacts/pdf-viewer.test.ts`
(7) + `src/components/artifacts/pdf-viewer.test.tsx` (5). Measured on a generated
200-page PDF: metadata 89 ms, page 150 raster 121 ms and text 2 ms, so page 1 is
independent of page count. Deferred: page-anchored comments (waiting on W14),
thumbnail images in the page rail (the rail is numeric), a mobile full-screen
sheet, and a browser perf harness for the 200-page/2s claim.

**Current state.** PDFs render in a 320px sandboxed iframe; no page rail, zoom
state, text selection or page comments.

**Design.**

- Use the platform webview with pdf.js (or the existing PDF render route) for page
  navigation, zoom, text layer and selection.
- A selection can become a quote attached to the next chat turn (the existing
  `QuoteCard` path).
- Page rail with thumbnails for long documents; lazy range loading; a 200-page
  file must not load all pages.
- Comments are out of scope until W14's share/comment model exists; the viewer
  reserves the seam.
- Mobile: full-screen sheet, same controls.

**Acceptance evidence.**

- A 200-page PDF opens under 2s to first page; page 150 loads on demand.
- Selecting text and sending it attaches the quote with the page number.
- A corrupt PDF shows a named error, not a blank frame.
- No network request leaves the app for a local file.

**Risks.** pdf.js bundle size (lazy load); Windows webview quirks; accessibility.
**Effort:** M (2 weeks). **Depends on:** nothing; W14 for comments later.

### W13 - Subscription and native model access (closes G3)

**Status (2026-11-29): partial, native access shipped.** A native Responses
*connection option* (`LLMConfig.apiStyle` in Settings -> `ModelSettings.apiStyle`)
and `ResponsesAdapter` (`model_runtime/providers/responses.py`) select the same
official endpoint on the Responses wire protocol. It is deliberately not a second
provider row: a duplicate OpenAI base URL would make URL matching ambiguous. A normalized `reasoningEffort` maps to
`reasoning_effort`, and `preserveReasoning` asks the API for encrypted reasoning
items; `providers/thinking.py` extracts, replays and (with a named reason) drops
those items when a target cannot accept them. Subscription rows are **declared
only** (`ProviderSpec.subscription`) — Claude Code / ChatGPT OAuth custody,
refresh/revoke and the graph-level reasoning replay are not built and need an
owner ToS decision plus encrypted-at-rest token storage. Tests:
`python/tests/test_w13_native_models.py` (12). Graph replay (2026-11-29): opaque reasoning items are persisted per
session/provider/style (`HarnessReasoningTrace`) and merged into the last
assistant history message on the next turn when the style matches; mismatches are
dropped with a reason and `HARNESS_REASONING_REPLAY=off` disables it. Tests:
`test_reasoning_replay.py` (8). Context channel (2026-11-29): the runtime block keeps its slot but uses
`developer` (OpenAI/Responses), `system` (Anthropic/GLM) or `user` (unknown
compatible gateway). Tests: `test_context_channel.py` (5). Remaining: subscription
sign-in/refresh/revoke (skipped: no subscription in use).

**Current state.** 17 provider rows, almost all OpenAI-compatible chat
completions. No Claude/ChatGPT subscription sign-in, no Responses API adapter, no
signed-thinking preservation.

**Design.**

- Provider adapters under `model_runtime/providers/` for:
  - Anthropic Messages with signed thinking blocks preserved on replay.
  - OpenAI Responses with encrypted reasoning items preserved.
  - Subscription auth: Claude Code and ChatGPT/Codex OAuth, tokens encrypted at
    rest in the existing secret store, refresh handled out of band.
- Per-provider runtime context channel: `developer` for OpenAI-shaped APIs,
  mid-conversation `system` for Anthropic/GLM, user message elsewhere.
- Model dials: guidance level, reasoning effort ladder, compaction profile.
- Mid-thread switch: keep the transcript, translate thinking items only when the
  target provider can accept them; otherwise drop them and say so in telemetry.
- Token/cost accounting must attribute subscription usage as "included" rather
  than inventing a price.

**Acceptance evidence.**

- A multi-turn thread with a thinking model preserves its reasoning across turns
  (recorded fixture).
- Switching provider mid-thread does not crash; dropped thinking is logged.
- Subscription sign-in/refresh/revoke works; a revoked token fails with a named
  code and no secret in logs.
- Cache markers are emitted for each provider and the cached-token ratio is
  recorded.

**Risks.** Terms of service for subscription use (owner decision); provider API
drift; secret handling. **Effort:** M/L (3-4 weeks). **Depends on:** D3.

---

## 8. Phase 3 - Collaboration and scale (decision-gated)

**Entry gate:** Phase 2 exit met; C12 auth/tenancy review complete; legal and
licence decisions recorded.
**Exit gate:** optional always-on host works without weakening local-first;
workspace tabs and sharing are usable; sandbox provider and consumer brokers are
behind flags.

### W14 - Share links and comments (closes G7)

**Status (2026-11-29): backend shipped; UI and channel delivery pending.**
`python/harness/sharing/service.py` mints an opaque, expiring, revocable
read-only token for ONE artifact (`v1.<opaque-id>.<hmac>`, stored SHA-256 only, so
the URL carries no artifact id or owner). Every resolve checks revoke/expiry, is
rate-limited (`SHARE_RATE_LIMITED`) and is audited without PII; public routes are
OFF unless `HARNESS_SHARE_LINKS=1`. Comments are anchored to `pdf_page`,
`chart_point` or `html_element`, validated/bounded, capped per link, and
`mark_queued` is the single transition that turns one comment into one prompt
(`comment_prompt`) for the existing run pipeline. Routes
(`routers/sharing.py`): operator `/shares*`, public `/share/{token}[, /comments]`,
and a download that still requires the operator transport. Tests:
`python/tests/test_sharing.py` (10: token opacity/tamper, expiry, revoke, audit,
rate limit, ownership, anchors, one-queued-turn, API lifecycle + default-off).
UI (2026-11-29): the Artifact Center drawer has a Share panel that creates/revokes
1/7/30-day links, shows the one-time token, lists comments and queues one comment
to one chat turn; anchors default to the PDF page the viewer is on. Tests:
`src/components/screens/artifacts/share-panel.test.tsx` (5). Channel delivery (2026-11-29): `POST /shares/{id}/deliver` mints a fresh 7-day
link and sends its absolute URL through the existing channels service, refusing a
loopback-only base URL and reporting provider failures honestly. Tests:
`test_sharing.py` (15). Channel picker (2026-11-29): the Share panel selects Slack/Discord/Telegram and a
destination, calls the delivery route and shows the URL or refusal. Tests:
`share-panel.test.tsx` (8). Remaining: C12 gate (2026-11-29): beyond loopback,
public share routes require an allowlisted Host and a verified identity; loopback
is unchanged and deny-by-default applies. Tests: `test_share_access_c12.py` (6).

- Signed, expiring, read-only tokens for one artifact or thread; revoke and
  audit; default off; rate-limited.
- Comments anchored to a PDF page, a chart mark or an HTML element; a comment
  becomes a queued chat turn. Reuse the run pipeline, not a second one.
- Acceptance: expired/revoked denied; no PII in the share payload; a comment
  produces one run and one reply.
- Effort M (2 weeks). Depends on C12 for non-loopback.

### W15 - Canvas Dock tabs (closes G17)

**Status (2026-11-29): shipped for Canvas, Files, Runs and Status.** The dock tab
strip (`src/lib/canvas/dock-tabs.ts`) remembers its tab in
`be_canvas_dock_tab` and supports arrow keys; Files reads the bound project's
workspace via two new operator-gated routes, Runs lists recent runs and their
event transcript, Status lists automations with next/last run. The dock remains a
sibling column with its remembered width and the phone full-screen sheet; no new
rail or store. Tests: `dock-tabs.test.ts` (5), `dock-panels.test.tsx` (6),
`python/tests/test_project_workspace_files_api.py` (3). A Browser tab (2026-11-29) previews the runtime's code preview or a manual loopback
URL in a sandboxed iframe; remote hosts and credentials are refused. Tests:
`browser-preview.test.ts` + `browser-panel.test.tsx`. The Files tab is now a
collapsible folder tree (`lib/canvas/file-tree.ts`) with an inline editor that
saves through the workspace writer (`POST /projects/{id}/workspace/file`); a
truncated file stays read-only. Tests: `file-tree.test.ts`,
`dock-panels.test.tsx`, `test_project_workspace_files_api.py`. Remaining: a file
watcher / auto-refresh, and a drive-style panel.

- Tabs: Canvas (today), Files (project workspace tree), Runs/Transcript, Status
  (automations/watches). Sibling column, remembered width, mobile sheet.
- Reuse `code/fs`, the run history and the automation store; no new rail.
- Acceptance: open a project file from chat, edit under guard, see the transcript
  of the current run without leaving chat.
- Effort M (2 weeks). Depends on W6.

### W16 - Compaction presets and cache telemetry (closes G11)

**Status (2026-11-29): shipped.** `context_budget.CONTEXT_PRESETS` defines the
100K/128K/200K/272K/400K/500K/640K/750K bands; `preset_for_window` picks the largest band that fits,
and `compute_history_budget` scales the verbatim tail, the summary reserve and
`compactAtTokens` (80% of the window) from it, with explicit arguments still
winning. `ContextBudget.compaction_warning` reports pressure and what will be
folded before truncation. `RunTimings` now records `promptTokens`, `cachedTokens`
and `cachedRatio` from `model.completed` (graph emits `cachedTokens` from
`usage_metadata.input_token_details.cache_read` or
`prompt_tokens_details.cached_tokens`), and never invents a ratio when the
provider reported none. Tests: `python/tests/test_context_presets.py` (6),
extended `test_run_timings.py` (3) and updated `test_context_budget.py`.
Cache points (2026-11-29): Anthropic now uses up to four `cache_control`
breakpoints, OpenAI-compatible rows report `prefix`, Google reports `implicit`,
and `prompt.cache` carries `cachePoints`. Tests: `test_prompt_cache_plan.py`
(10). Remaining: a visible ratio panel (the event/run.timings carry it).

- Presets mapped to the resolved context window (100K-750K), per-provider cache
  markers, cached-token ratio in `run.timings`, and a visible trace.
- Acceptance: a 100-turn fixture shows the target cache hit; compaction warns
  before truncation and names what was folded.
- Effort M (1.5 weeks). Depends on W13 for provider markers.

### W17 - Agent Plugins 1.0 import/export (closes G12)

**Status (2026-11-29): shipped for the bundle core.** `plugins/bundle.py` reads
`plugin.json` (the existing permission-checked manifest), optional `mcp.json` and
`skills/<slug>/SKILL.md`, validates paths/size/servers/symlinks, and refuses an
unknown permission or manifest key. `plugin_bundle_import` installs the plugin
inert, writes MCP servers disabled with no selected tools, and reports skills for
explicit activation; `plugin_bundle_export` writes a lossless bundle back. Tools
are write/medium and management stays operator-gated. Tests:
`python/tests/test_plugin_bundles_w17.py` (9). Zip/git import (2026-11-29): `read_bundle_zip`/`read_bundle_git`, the
`POST /plugins/bundles/import` route and the Plugins-screen import panel accept a
zip, a public https git URL or a local path, with zip-slip/symlink/credential
refusals. Tests: `test_plugin_bundle_import_w17.py` (9) +
`plugins-import.test.tsx` (2). Bundle skills (2026-11-29): each `skills/<slug>/` tree is installed through
the existing skill pipeline as `draft` with `author=bundle:<id>` and recorded in
`install.json`; an explicit Activate action flips one skill to `enabled`, re-trusts
the root and reloads the registry. Tests: `test_bundle_skills_w17.py` (4) +
`plugins-import.test.tsx` (3). Remaining: nothing in W17's stated scope.

- Import a bundle (`plugin.json` + `mcp.json` + `skills/`) into the existing
  manifest/permission model; export the reverse. Keep Eclipse's permission
  vocabulary as the enforcement layer.
- Acceptance: a sample third-party bundle round-trips; an unknown permission is
  refused, not ignored.
- Effort M (1.5 weeks). Depends on W8.

### W18 - Optional always-on host (closes G2)

**Status (2026-11-29): opt-in headless profile shipped (Windows).** `python -m
harness.host.headless` / `npm run host:headless` runs the SAME runtime, automation
scheduler and channel gateway with no desktop window. It is off unless
`HARNESS_HEADLESS=1`, binds loopback by default, and a remote bind needs
`HARNESS_HEADLESS_ALLOW_REMOTE=1` + `HARNESS_AUTH_SECRET` with auth not off.
`--print-config` is safe. Tests: `test_headless_host_w18.py` (5). Remaining:
Linux/macOS packaging and a service installer (out of scope here).

- A headless runtime profile for a small always-on machine, reached through the
  existing channel gateway; no default, no silent cloud.
- Requires auth/tenancy (C12), W6 persistence, W19 isolation, and a documented
  upgrade/backup path.
- Acceptance: an automation fires with the laptop off; unauthorized access is
  refused; local mode is unchanged.
- Effort L (4+ weeks). Decision D1.

### W19 - Sandbox provider seam (closes G6)

- `SandboxProvider` with `local` (today), `docker` (WSL2 on Windows), and one
  remote (Daytona or E2B) behind a setting. Snapshots to the artifact store;
  egress policy; no credentials in the sandbox.
- Acceptance: the same run passes in local and docker; a snapshot restores after
  a restart; network is off by default.
- Effort L (4+ weeks). Depends on W18.

### W20 - Consumer brokers (closes G14)

**Status (2026-11-29): paper-first adapters shipped; live partner-gated.** Webull
and moomoo are registered demo-only kinds backed by an offline paper book
(`adapters/paper_us.py`) with preview, submit, cancel, magic-scoped kill switch,
close and reconciliation over persisted JSON. Live execution needs partner
credentials and the official APIs, so it is refused by the mode gate rather than
faked. Tests: `python/tests/test_paper_brokers_w20.py` (7) + broker suites (68).

- Webull and moomoo first, then evaluate Robinhood (local-app OAuth). New
  adapters behind the existing `TradingAdapter` and mandate gate; paper first;
  legal review before live.
- Acceptance: preview, paper order, approval, reconciliation and kill switch on
  each; no second order path.
- Effort L/partnership. Depends on D4.

### W21 - Real-time market structure (closes G15)

**Status (2026-11-29): explicit labelling shipped; licensed live tier not.** The
source catalog derives a closed `live` / `delayed` / `unavailable` label (with a
reason) from adapter availability, credential state and declared timeliness;
unknown is `unavailable`, never guessed live. A licensed real-time feed remains a
vendor decision.

- A licensed real-time US equities/options tier, or a clear "not available"
  state. Extend the source catalog; label delayed vs live; no scraping.
- Effort L/partnership. Depends on D5.

### W22 - Chart annotations and chart comments (closes G18)

**Status (2026-11-29): annotations shipped; comments reuse W14.** A persistent
`ChartAnnotation` store keyed by symbol/timeframe supports line/zone/marker
annotations, and every one must cite a source or be marked as opinion. The
`chart_annotate` tool and operator-gated HTTP routes add/list/remove; the history
chart maps them to ECharts markLine/markArea/markPoint and drops an off-axis
marker instead of misplacing it. Tests: `test_chart_annotations.py` (7) +
`src/lib/charts/annotations.test.ts` (6). Click-to-annotate (2026-11-29): clicking the price line or pressing Annotate opens
a seeded form that enforces source-or-opinion, saves through the annotations API
and refreshes the marks (`annotation-picker.ts` + `annotation-form.tsx`). Tests:
`annotation-picker.test.ts` (5) + `annotation-form.test.tsx` (4). Annotation comments (2026-11-29): a comment attaches to one annotation with the
same source-or-opinion rule, exposed by `chart_annotate` (`comment`/`comments`)
and `GET/POST /charts/annotations/{id}/comments`; the mark label shows
`label ? N`. Tests: `test_chart_annotations.py` (10) + `annotations.test.ts` (7).
Comment thread (2026-11-29): a Comments (N) list opens a per-annotation thread
with a source-or-opinion add form, refreshing the mark count after save. Tests:
`annotation-thread.test.tsx` (3) + `annotation-picker.test.ts` (6). Remaining: none
in W22's stated scope.

- Annotation store keyed by symbol + timeframe (line, zone, marker with note and
  source); render on the ECharts price chart; `chart_annotate` tool; comments
  after W14.
- Acceptance: markers persist across restarts and symbols; an annotation cites a
  source or is marked as opinion.
- Effort M (2 weeks). Depends on W14 for comments.

### W23 - Public docs site and demo gallery (closes G13)

**Status (2026-11-29): site + journeys shipped; live captures pending.** A static
generator (`python/harness/docs_site/site.py` + `scripts/build-docs-site.py`)
publishes the pages in `docs/site.json` into a self-contained offline site
(escaped Markdown subset, no scripts/CDN, relative links, `search.json`), and
three journeys under `docs/journeys/` carry the exact prompts and expected
verified artifacts. Screenshots must come from a live run and are not committed
without one (`docs/journeys/README.md`). Tests: `python/tests/test_docs_site.py`
(5). Prompt gallery (2026-11-29): `docs/gallery/prompts.json` + the generator's
gallery page publish verified prompts with their expected artifacts and journey
links, filtering unverified entries and containing code fences. Tests:
`test_docs_site.py` (9). Remaining: capture the journey screenshots from the
desktop app.

- Publish a public subset of `docs/` as a static site; three recorded journeys
  (value a company, backtest an idea, morning brief) with real artifacts; a
  "try this prompt" gallery.
- Acceptance: a new user can follow a journey start to finish without reading
  source; every screenshot is from the running app.
- Effort S/M (1-2 weeks). Depends on W1 for CLI examples.

---

## 8b. Phase 2 - the four gaps still worth closing (2026-11-30)

Phase 1 closed G1-G23. Four items from the comparison remain both **useful** and
**buildable without a vendor**: code-mode-first execution, deeper context
layering with real cache points, a plugin gallery with a first-class install
flow, and an always-on host. They are sequenced W24-W27. W27 is decision-gated
(D1/D8); the other three are not.

Ground rules for all four: no new runtime, no new dependency without a measured
need, every behaviour is a flag or a profile that can be turned off, and every
slice ships with tests plus a doc update.

### W24 - Code-mode-first execution (closes G4)

**Status (2026-11-30): implemented.** `AgentConfig.executionProfile` + an
`eclipse-agent` `code_first` profile, a prompt directive, a collapsed read-only
tool menu (dispatch still uses the full allowlist), a one-shot advisory nudge
after three tool calls, `run.timings.codeMode` and a Runs-panel chip derived from
the `codeMode` records (`lib/canvas/run-insights.ts`). Tests: `test_code_mode.py`
(+4), `test_run_timings.py` (+2), `run-insights.test.ts` (4).

**Current state.** `python/harness/code_mode.py` already gives the research agent
a sandboxed Python program with a JSON-lines tool bridge, a fixed `data.fetch`
surface, process isolation and effect gating. It is enabled by default for
`eclipse-agent` (`DEFAULT_ENABLED_AGENTS`). What is missing is that the agent
still *thinks* in single tool calls: nothing in the prompt or the loop prefers
one program over five calls, and the full read-only tool schemas stay in context
either way.

**Design.**

1. **Execution profile per agent.** Add `execution_profile: "tools" |
   "code_first"` to the agent presets (`python/harness/agents.py`) and resolve it
   in `RunSpec`. `eclipse-agent` defaults to `code_first`; code/desktop agents
   stay `tools`. `HARNESS_CODE_MODE=0` still force-disables the capability, and a
   profile never overrides the sandbox refusal.
2. **One directive, not magic.** In `prompts.py`, the `code_first` variant of the
   tool section says: for two or more dependent retrieval/aggregation steps, or
   any result you would otherwise paste and re-read, write ONE program; use a
   direct tool call only for a single action. It must also say what stays
   outside the program: effectful tools, approvals and anything needing the
   user's confirmation.
3. **Collapsed tool menu.** When the profile is `code_first`, the model sees
   `tool_code` plus a compact catalog (name + one line + the `data.fetch` kinds)
   instead of one JSON schema per read-only tool. Inside the sandbox the child
   gets `tools.call(name, **args)` and `tools.help(name)`; the parent still
   validates every name/argument against the real registry, so the catalog is
   documentation, never authority. Effectful tools keep their full schemas.
   Flag: `HARNESS_CODE_MODE_TOOLS=full|collapsed` (default `collapsed` for the
   profile, `full` elsewhere).
4. **Runtime nudge, still the model's choice.** Count consecutive read-only tool
   steps; after the third one in a turn with no code run, append a system
   reminder ("this turn is doing repeated retrieval; one program may be
   cheaper"). No forced rewrite, no hidden second call.
5. **Telemetry.** Emit `code_mode.summary` once per code run: `{codeCalls,
   bridgedToolCalls, durationMs, resultChars, refused?}`; add `run.timings.codeMode`
   aggregates and a small "code mode" chip on the run row. This is how we prove
   the change instead of asserting it.
6. **Limits unchanged.** 50k code chars, 200 tool calls, 120s default timeout,
   20k result chars; a refusal stays a refusal.

**Acceptance.**
- A fixture turn ("compare 5 symbols' 1y returns and correlation") completes in
  **one** code run, at most 2 model steps, with >=5 bridged tool calls, and the
  numbers match a deterministic reference.
- With `HARNESS_CODE_MODE=0`, the same turn still answers through normal tools.
- An effectful tool inside a program without an authorizer is refused; with one,
  the existing approval chain and effect token still fire.
- Trace shows the profile, the collapsed menu and `code_mode.summary`.

**Files.** `agents.py`, `prompts.py`, `graph.py` / `tool_turn.py`, `tools.py`,
`code_mode.py`, `run_timings.py`, run row UI, `python/tests/test_code_mode.py`
(+ new fixture), docs `harness/architecture.md`.

**Effort.** 2-3 days. **Risks.** Sandbox unavailable on a host (must refuse, not
fall back); over-eager programs hiding a needed approval; timeout tuning.
**Gate.** Tool calls per research run drop without a correctness regression.

### W25 - Context layering and real cache points (closes part of G5)

**Status (2026-11-30): core implemented, two provider extras open.** The message
list is now ordered L0-L4, `prompt.plan.layers` reports all five layers, and
Anthropic breakpoints sit on the leading L0-L2 system run plus the L3 history
tail (never the turn, never a tool-call message). Tests: `test_prompt_*
(+6)`, `test_context_channel.py` (+1). Both provider extras are implemented: OpenAI receives
`prompt_cache_key` via `extra_body` with one-time degradation on a 400/422, and
Google explicit `cachedContents` is opt-in with an implicit fallback. Tests:
`test_prompt_cache_hints_w25.py` (8).

**Current state.** `prompt_segments.py` already has static and run-frozen
segments, an 8-band preset ladder, per-provider cache mechanics and a
`cachePoints` telemetry field. Anthropic gets up to four `cache_control`
breakpoints, but they are applied to the **system messages that exist**, not to
explicit layer boundaries; OpenAI sends no cache hint; Google relies on implicit
caching only; cache read/write tokens are not normalized into one number.

**Design.**

1. **Name the five layers.** `CONTEXT_LAYERS` in `prompt_segments.py`:
   `L0 static` (policy, identity, tool schemas), `L1 project` (profile/repo map),
   `L2 capability` (skills + lessons), `L3 history` (conversation tail),
   `L4 turn` (runtime context + user message). `prompt.plan` carries
   `layers: [{id, tokens, segments, cacheable}]` so the UI and tests can see the
   shape instead of inferring it. No segment ids change.
2. **Build real block boundaries.** Add `build_context_messages(plan)` that
   returns ordered messages split at layer ends, keeping the current text
   byte-identical inside each block. `apply_cache_markers` then places
   Anthropic's four breakpoints at the ends of L0, L1, L2 and the history tail
   (skipping empty blocks and never inventing a fifth). Idempotent on re-apply,
   and never on providers without a documented marker.
3. **OpenAI cache key.** Send the stable `prompt_cache_key` (the existing
   `plan.cache_key`) through `extra_body` when the provider documents it, plus
   optional `prompt_cache_retention: "24h"` behind a flag. If the client/version
   rejects the field, drop it once and record that in the trace — never retry a
   400 twice.
4. **Google explicit cache (optional).** When the stable prefix is >= the
   provider's minimum and the user enabled it, create a `cachedContents` entry
   with a TTL and reference it for the run; on any failure fall back to the
   implicit path and label it. Explicit cache creation is a cost, so it is a
   setting, not a default.
5. **Normalize cache telemetry.** Read `cache_creation_input_tokens`,
   `cache_read_input_tokens` and `prompt_tokens_details.cached_tokens` in the
   model adapter and write one shape: `run.timings.cache {read, write, prompt,
   ratio}`. The Status tab renders layer bars plus that ratio; `prompt.cache`
   carries the same numbers.
6. **Keep the key honest.** The cache key keeps covering static content hashes
   only; L3/L4 never invalidate it. A test asserts two turns with different user
   messages share the key and produce identical L0-L2 blocks.

**Acceptance.**
- Anthropic request has at most 4 breakpoints, at the documented layer ends; a
  re-apply does not double them.
- Two consecutive turns produce an identical L0-L2 prefix and the same cache
  key; changing a skill changes the key.
- OpenAI receives `prompt_cache_key` exactly once; a simulated 400 without it
  degrades to a normal request and records the degradation.
- Google implicit is labelled `implicit`; explicit only when enabled and
  eligible, and a failure never fails the run.
- `run.timings.cache.ratio` matches a fake-usage fixture to the token.

**Files.** `prompt_segments.py`, `step.py`, `graph.py`, `model_runtime/*`,
`run_timings.py`, Status tab, `python/tests/test_prompt_*`, docs
`model-connections.md`, ADR-H for the layer contract.

**Effort.** 4-6 days. **Risks.** Provider field drift (must degrade, not fail);
block boundaries changing the prompt bytes (fixture-compare the rendered text);
explicit Google cache cost. **Gate.** Cache read ratio measurably improves on a
multi-turn fixture without changing answers.

### W26 - Plugin gallery and one-click install (closes G6)

**Status (2026-11-30): implemented.** The bundled offline gallery
(`registry_seed.json`) is served when no registry is configured,
`/plugins/registry/{id}/preview` reads the manifest and checksum WITHOUT
installing, and the Plugins screen has a Gallery panel (search, review,
install-disabled, explicit "listing only" state for bundled entries). Checksum
mismatch refuses before any write. Tests: `test_plugin_gallery_w26.py` (4),
`plugins-gallery.test.tsx` (5).

**Current state.** Backend registry index/search/install already exists
(`/plugins/registry*`), and the import route accepts a path, a zip (base64) or an
https git URL with bundle validation, draft skills and explicit activation. The
screen offers zip + path, not a gallery, not git, and not a pre-install review.

**Design.**

1. **Registry client hardening.** Cache the index with ETag/TTL; normalize each
   entry to `{id, name, version, publisher, description, categories,
   capabilities, skills, mcpServers, sha256, homepage, verified}`; paginate and
   filter. Ship a small offline seed (`plugins/registry_seed.json`) so a fresh
   install is not empty and a network failure is an honest "offline, showing
   cached" state.
2. **Review before install.** `GET /plugins/registry/{id}/preview` reads the
   bundle **without installing** and returns the same summary the importer
   prints: files, skills (draft), MCP servers, requested capabilities, hash.
   The UI shows that dialog with Install / Cancel. `verified` means "signed or
   hash-pinned by the registry", not "safe".
3. **One-click install as a job.** Reuse `install_from_registry` but run it as a
   background job with progress events (`queued -> downloading -> validating ->
   installing -> done/failed`), idempotent by plugin id+version, and no
   auto-enable. Update/reinstall uses the same path and keeps the old version
   until the new one validates.
4. **Bundle import parity.** Surface the git URL field the client already
   supports, and keep zip/path for self-hosted bundles. Every path ends in draft
   skills + explicit activation.
5. **Trust rules.** The registry is untrusted input: never execute code at
   install, confine paths, enforce the byte limits, refuse a hash mismatch,
   show publisher and capabilities, and never enable a plugin silently. A signed
   bundle with a bad signature is refused, not downgraded to unsigned.

**Acceptance.**
- Gallery lists seeded + remote entries, filters by category, searches, and
  marks installed versions.
- Preview shows capabilities and skills without writing anything (assert the
  plugin dir is unchanged).
- Install streams the five states and ends installed-but-disabled; a hash
  mismatch fails with no partial directory.
- Offline start shows the cached index and says so.
- Zip, git and path imports still pass the existing round-trip test.

**Files.** `python/harness/plugins/registry*.py` (or the manager), new
`registry_seed.json`, `routers/plugins.py`, `plugins-browser.ts`,
`plugins-screen.tsx` (+ gallery components), tests `test_plugin_bundles_w17.py`,
`plugins-import.test.tsx`, new gallery SSR test, docs `plugin-platform.md`.

**Effort.** 3-4 days. **Risks.** Registry supply chain (mitigated by review +
hash + no auto-enable); stale cache; UI sprawl (keep it one tab). **Gate.**
A fresh install can go gallery -> review -> installed in under a minute.

### W27 - Always-on host (decision-gated, closes G8)

**Status (2026-11-30): self-hosted profile implemented (default D8).** Service
plan/install (`service.py`, `black host`), hardened systemd unit output, online
SQLite backup/verify/restore with a SHA-256 manifest (`black backup`/`restore`),
and a desktop target resolver that never falls back from a configured remote to
localhost. Tests: `test_host_service_w27.py` (5), `test_host_backup_w27.py` (5),
`runtime-target.test.ts` (5). The remote token is now resolved front-door-side in
precedence order `HARNESS_RUNTIME_OPERATOR_TOKEN` (env or encrypted vault) ?
`CRON_SECRET` ? `HARNESS_AUTH_SECRET`, and the runtime accepts the same three
(`resolveOperatorToken`, `deps._operator_secrets`; tests
`runtime-auth.test.ts` + `test_operator_token_precedence_w27.py`). Still open:
the live service round-trip on a real mini-PC.

**Current state.** The opt-in Windows headless profile reuses
`harness.main:app`, defaults to loopback, and refuses a non-loopback bind unless
both `HARNESS_HEADLESS_ALLOW_REMOTE=1` and `HARNESS_AUTH_SECRET` are set. The
desktop still starts and talks to a **local** runtime; there is no supported way
for the window on a laptop to use the host on a mini-PC.

**Scope decision (D1/D8).** This is a **self-hosted, single-user always-on
runtime** - not a public web app, not multi-tenant SaaS. The desktop remains the
only front door, and the browser lane stays deleted. If the owner wants public
multi-tenant hosting, that is a separate product decision and a separate plan.

**Design.**

1. **Service packaging.** Windows: `scripts/host-service.js` installs/uninstalls a
   Task Scheduler job (SYSTEM or user at logon) that runs the headless host and
   restarts on failure. Linux: a hardened systemd unit (`User=`, `NoNewPrivileges`,
   `ProtectSystem`, `StateDirectory`) **only if Linux is in scope**; otherwise
   the unit is documentation. Both call the same entry point, no second runtime.
2. **Operational surface.** `/health` (version, uptime, DB, last automation
   tick), structured log rotation, SQLite WAL + `black backup` using the online
   backup API, and `black restore` behind a confirmation token. Upgrades re-pin
   and restart exactly like `desktop-refresh.js`.
3. **Desktop -> remote runtime.** A settings row (`runtimeBaseUrl`, token from
   the vault) with explicit precedence: remote if configured, else local. A
   health probe decides between "connected", "remote unreachable" (honest 503,
   no silent local fallback that would split the portfolio/automation state) and
   "auth rejected". Every API client already goes through
   `python-runtime`/`HARNESS_PY_URL`; the change is one resolver, not 30 edits.
4. **Access model.** Recommended: Tailscale/WireGuard private network; optional
   Cloudflare Tunnel + Access for off-network use. Raw port exposure is
   documented as unsupported. TLS terminates at the tunnel/proxy; the runtime
   still requires the secret and the C12 gate still applies to sharing.
5. **Backup/restore drill.** A test restores a backup into a temp state dir and
   asserts the journal, settings and artifacts counts match; a test asserts the
   desktop surfaces "remote unreachable" rather than an empty local book.

**Acceptance.**
- With the host running and the desktop pointed at it, a scheduled 08:00 brief
  fires while the laptop is off; opening the laptop later shows the run.
- Stopping the host makes the desktop show "remote unreachable" and start
  nothing locally.
- `black backup` + `black restore` round-trips; a bad token is refused; no
  secret appears in logs.
- C12 still refuses a non-loopback share without the allowlist.

**Files.** `python/harness/host/headless.py` (health/backup hooks),
`scripts/host-service.js`, `bin/black.js`, `src/lib/harness/python-runtime.ts`
(+ settings row/vault), `src/lib/settings.ts`, tests
`test_headless_host_w18.py` (+ service/backup), `runtime-config.test.ts`,
docs `headless-host.md`, `DEPLOYMENT.md`, ADR-NNN for the remote-runtime
decision.

**Effort.** 6-9 days including docs and a security pass. **Risks.** Credential
custody, split-brain state, backup corruption, support burden. **Gate.** A
security review of the remote path (the C12 reviewer) plus a restore drill.

### Sequencing and evidence

| Order | Workstream | Depends on | Evidence at the gate |
|---|---|---|---|
| 1 | W24 code-first | W5/W7 (done) | tool-calls-per-run drop; fixture answers |
| 2 | W25 layers + cache | W13/W16 (done) | block/breakpoint tests; cache ratio |
| 3 | W26 gallery | W17 (done) | gallery -> review -> install; hash refusal |
| 4 | W27 always-on | D1/D8 + C12 review | laptop-off scheduled run; restore drill |

W26 can run in parallel with W25. W27 starts only after the owner answers D1
("is always-on a product goal?") and D8 (self-hosted only, or public hosting
later?).

## 9. Release plan

| Release | Scope | Gate |
|---|---|---|
| `v0.5.0` | W1, W2, W3, W4 | Clean install on 3 OSes; render gate on 20 fixtures; design doc |
| `v0.6.0` | W5, W6, W7, W8, W9 | Cost target met; workspace continuity fixture; MCP adversarial suite; source scale test |
| `v0.7.0` | W10, W11, W12, W13 | Deliverable eval >= 95%; subscription fixture; XSS/PDF tests |
| `v0.8.0` | W14-W17 | Share/comment security review; plugin round-trip; cache target |
| `v1.0.0` (decision) | W18-W23 | C12 closed; legal/licence decisions; hosted profile optional |
| `v1.1.0` (decision) | W24-W26 | tool-call target met; cache ratio measured; gallery round-trip |
| `v1.2.0` (decision) | W27 | D1/D8 answered; security review; backup/restore drill |

Each release keeps the existing release gate (`check:all`, clean build, signed
artifact, release note, benchmark provenance) and adds the phase-specific gate.

---

## 10. Cross-cutting work

### Feature flags

- Every risky surface is `HARNESS_*`, default off, documented in
  `docs/environments.md`, with a kill switch and a startup log line.
- Phase 0-1 flags: `HARNESS_CODE_MODE` (default on for research agents only),
  `HARNESS_MCP_WRITES`, `HARNESS_WORKSPACE`, `HARNESS_SHARE_LINKS`.
- A flag must be removable: if it cannot be turned off safely, it is not ready.

### Evaluation

- Add a `deliverable` tier: 20 tasks across docx/xlsx/pptx/pdf/html, each with a
  structural check and a render check. This is the gate for W3/W10/W11.
- Add a `workspace` tier: write in thread A, read in thread B, restart, read
  again.
- Add a `code-cost` tier: fixed 10 tasks, token median, no accuracy regression.
- Add an `mcp-write` adversarial tier: injection, replay, denial, approval.
- Keep the existing live gate as the non-regression floor.

### Telemetry (local, opt-in)

- Per run: code calls/bytes/time, cached tokens, source records, deliverable
  check results, renderer availability. Stored locally; exported only on request.
- No prompt or result content in telemetry by default.

### Documentation

- New: `docs/CLI.md`, `docs/deliverable-design.md`, this plan.
- Update: `docs/harness/architecture.md` (Code Mode/workspace/MCP), `docs/trading.md`
  (only if W20 changes the contract), `docs/data-sources.md` (W21),
  `docs/environments.md` (flags), `docs/CHANGELOG.md` (every change).

### Security review gates

- W5: sandbox escape + prompt injection + budget exhaustion.
- W8: MCP write approval/replay/injection.
- W11: HTML XSS/SSRF.
- W14: share token leakage/revocation.
- W18/W19: tenancy + sandbox + credential isolation.
- A workstream that cannot name its refusal codes is not ready to land.

---

## 11. Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Code Mode cost blowup | Medium | High | Per-run budget, telemetry, default-on only for research, easy off |
| Workspace bloat / slow prompts | Medium | Medium | Caps, bounded index, prune old task dirs |
| Renderer unavailable on user machines | High | Medium | Honest limitation + text fallback; never a false pass |
| Formula coverage rabbit hole | High | Medium | Start with a documented function set; `RECALC_UNAVAILABLE` otherwise |
| Subscription auth ToS | Medium | High | Owner decision; API-key path remains first-class |
| Signing credentials delay | High | Medium | Ship unsigned mac/Linux with checksum if credentials slip; state it |
| MCP write security regression | Low | Very high | Default read-only, approval + effect token, adversarial suite |
| Share link data leak | Low | Very high | Default off, signed/expiring, no PII, revocation, review |
| Hosted scope creep | Medium | High | Hosted is a profile, not the default; decision gate |
| Browser/OS differences on Linux | Medium | Medium | VM matrix, WebKit smoke test |
| Team memory/time | High | Medium | Phase gates; stop after Phase 1 if capacity ends |

---

## 12. What we will not do (now)

- Rewrite the agent loop in TypeScript, or add a second loop for any feature.
- Reintroduce the browser/website lane.
- Make hosted/multi-tenant the default, or add accounts to the desktop app.
- Add a second order path or a second approval store.
- Let the model author the primary numeric card.
- Add a dependency for a viewer or renderer before checking the platform one.
- Copy LangAlpha's cloud stack (Postgres/Redis/S3) into the local product.

---

## 13. Decisions needed (owner inputs)

| ID | Decision | Needed by | Default if undecided |
|---|---|---|---|
| D1 | Is an always-on/hosted profile a product goal? | Before W18 | Do not build; keep local |
| D2 | Apple Developer ID + notarization credentials; Linux signing key | Before W2 | Publish unsigned with checksums and a warning |
| D3 | Are Claude/ChatGPT subscription sign-ins acceptable under their terms? | Before W13 | API keys only |
| D4 | Broker partnerships / legal review for Webull, moomoo, Robinhood | Before W20 | Keep the current 19 kinds |
| D5 | Real-time US options/equities data licence | Before W21 | Delayed data, labelled |
| D6 | Accept default-on Code Mode for research agents? | Before W5 | Flag on for research only, off elsewhere |
| D7 | Second reviewer for C12 auth/tenancy | Before W14/W18 | Loopback only, no sharing |
| D8 | Always-on host: self-hosted single-user only, or public multi-tenant later? | Before W27 | Self-hosted only; no public front door |
| D9 | Trust policy for the plugin registry (hash-pinned only, or signed publishers required?) | Before W26 | Hash-pinned + review; signatures optional |

---

## 14. First ten working days

| Day | Work | Evidence |
|---|---|---|
| 1 | CLI transport spike: `/runs` + SSE from Node; exit-code table | A run started and streamed from a script |
| 2 | `black run` stdin/`--json`; cancellation | Completed + cancelled fixtures |
| 3 | `black artifacts get`; checksum; docs/CLI.md | Artifact fetched and verified |
| 4 | mac/Linux release dry run; signing checklist | Draft release with three assets |
| 5 | `deliverable_verify` tool skeleton; page render | One PDF + one pptx page rendered |
| 6 | Wire the three artifact skills; overflow fixture | Fixture caught and repaired |
| 7 | Deliverable design standard v1 | Doc reviewed against two samples |
| 8 | Phase 0 eval fixtures + CI job | `deliverable` tier runs in CI |
| 9 | Release `v0.5.0` notes + SBOM + changelog | Signed draft, checksums |
| 10 | Retro: measure phase gate; start W5 design review | Gate checklist green or a named blocker |

---

## 15. Definition of done (per phase)

A phase is done when all of the following are true:

1. Every workstream's acceptance evidence exists and is reproducible.
2. `npm run test` and `npx tsc --noEmit` pass; new eval tiers pass.
3. No new fabricated-data path; the live gate has not regressed.
4. The owning docs are updated and the changelog has an entry per change.
5. Flags are documented, default-safe and have a kill switch.
6. The release artifact is signed, checksummed and installs on the target OSes.
7. A short retro records what was learned and what changed in this plan.

---

## 16. Bottom line

The first release does not need new architecture. It needs a CLI, two more
installers, a render check and a design standard - roughly two weeks. The second
release is the real one: make Code Mode the default way tools are used, give a
project a directory that survives, render market data from the payload, and let
MCP writes through the existing approval gate. Everything after that is delivery
polish and product decisions, and none of it is worth doing before the first two
phases are measured.
