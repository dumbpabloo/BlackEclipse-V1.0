---
title: LangAlpha - an unbiased comparison against Eclipse
status: Current
last-verified: 2026-11-29
---

# LangAlpha - an unbiased comparison against Eclipse

**Who this is for:** anyone deciding what Eclipse should build next, or
explaining how Eclipse differs from the most visible open-source "agentic
trading" harness.

**Evidence base.** Two sources, kept apart on purpose:

- **LangAlpha** - `github.com/ginlix-ai/LangAlpha` at `main`
  (`c761fb55e6cfd646a5e85bc564640fcd5fc0c5f2`, fetched 2026-11-29): the README,
  `pyproject.toml`, `agent_config.yaml`, `DESIGN.md`, and the full recursive git
  tree (7,968 files). Product claims are README claims unless a repo path backs
  them; those paths are named here.
- **Eclipse** - this working tree at `da731395` (`v0.4.32`, 1,250 commits):
  module source, docs and generated numbers. Every Eclipse count below is
  reproducible with the commands in section 10.

Neither project was run end to end for this note. Treat LangAlpha's benchmark-like
claims as unverified marketing, and treat Eclipse's numbers as self-measured with
its own grader (see `docs/harness/benchmarks.md` for that caveat).

---

## 0. Executive summary

1. **They are different products that overlap in the middle.** LangAlpha is a
   hosted-first "Claude Code for markets": persistent file workspaces, a
   code-first tool model, team workspaces, five chat channels, four consumer
   brokers, and a polished web/desktop/CLI surface. Eclipse is a local-first,
   single-operator finance harness: deterministic calculation, citation
   discipline, quant/portfolio depth, nineteen broker adapters, eighteen chat
   channel providers, and an unusually deep evaluation and governance layer.
2. **Eclipse is ahead on correctness and financial depth.** The deterministic
   finance engine, `UNAVAILABLE` honesty invariant, evidence receipts, quant
   backtesting, portfolio accounting, and the two-tier evaluation gate have no
   equivalent in LangAlpha's tree.
3. **LangAlpha is ahead on reach, on the "agent lives in a workspace" model, and
   on the deliverable loop.** Three-OS desktop builds, a hosted tier, a
   scriptable CLI, shared workspaces, subscription model access, code-first tool
   calling, isolated cloud sandboxes, shareable deliverables, and a
   build/recalc/audit/render-and-look pipeline for every file format are the
   gaps that matter most.
4. **Most of Eclipse's apparent gaps are narrower than they look.** Eclipse
   already has 18 channel providers (vs 5), 19 broker kinds (vs 4), 91 bundled
   skills (vs 35), preservation-first Word/Excel/PowerPoint/PDF editing, a
   structured deck editor, a plugin platform, and subagent steering. The real
   gaps are about **distribution, isolation, model access, workspace
   persistence, and the delivery loop** - not about missing finance features.
5. **The highest-leverage improvements are cheap.** A headless CLI, publishing
   the macOS/Linux builds that already exist, default-on read-only Code Mode with
   higher limits, a per-project workspace directory, subscription auth, and
   making render-and-look a required delivery step are each a bounded change
   against modules Eclipse already owns.

---

## 1. What each product is

| | LangAlpha | Eclipse |
|---|---|---|
| One line | "The harness for agentic trading" - research, thesis, size, order, watch | "An open-source agentic harness designed to help you automate finance" |
| Default shape | Hosted web app + desktop + channels; self-host via Docker | Native Windows desktop app; local runtimes bundled; no account |
| User model | Multi-user, per-user data, shared workspaces | Single operator; auth optional for non-loopback only |
| Runtime | FastAPI + LangGraph, Postgres + Redis + S3, multi-worker | FastAPI + LangGraph, SQLite (`jdds.db`, `agent-memory.db`, `eclipse-memory.db`), one process |
| License | Apache-2.0 | MIT (the isolated `pine-engine/` is AGPL-3.0-only) |
| Public signal | ~2.4k stars, 393 forks, 4,992 commits, 20 open issues, 16 open PRs | Public since 2026-11-17, 1,250 commits, v0.4.32 |
| Docs shape | Public docs site (`docs.langalpha.ai`), product tour, CLI reference, demo links | 363 in-tree docs, landing page, README/QUICKSTART |

The difference in **product posture** explains most of the feature gaps:
LangAlpha optimizes for a hosted multi-user service; Eclipse optimizes for a
zero-config local install that never fabricates a number. Some gaps are therefore
choices, not defects - but they still cap adoption, and the report separates
"build this" from "do not copy this".

---

## 2. Scorecard

Verdicts are about capability, not quality of marketing. "Parity" means both have
a credible implementation; the notes say where one is deeper.

| # | Dimension | Verdict | Evidence |
|---|---|---|---|
| 1 | Financial correctness / anti-hallucination | **Eclipse** | Deterministic `finance_facts/` with formula, inputs, assumptions, seed; `UNAVAILABLE` invariant; `FinancialGrader` recomputes instead of model-judging (`docs/harness/benchmarks.md`) |
| 2 | Evaluation and gates | **Eclipse** | 347 tasks / 15 datasets, offline 0.9970 and live 0.9748 task success, citation 1.0; LangAlpha publishes no benchmark harness |
| 3 | Quant research / backtesting | **Eclipse** | Anti-lookahead engine, walk-forward, Deflated Sharpe, overfitting checks, 460-alpha factor zoo, portfolio construction/risk (`quant/`, `factors/`, `portfolio/`) |
| 4 | Portfolio, journal, reconciliation | **Eclipse** | Holdings, attribution, risk decomposition, trade journal, broker reconciliation (`portfolio/`, `journal_tools.py`) |
| 5 | Broker coverage | **Eclipse (breadth)** | 19 registered kinds incl. MT5/MT4, IBKR, Alpaca, 11 crypto venues, OANDA, Tradier, Zerodha, Trading 212 (`trade/adapters/`); LangAlpha has 4 (Robinhood, IBKR, moomoo, Webull) |
| 6 | Consumer-US broker UX | **LangAlpha** | Robinhood/Webull/moomoo, order preview, paper trading, staged orders confirmed in the broker app; Eclipse has no Robinhood/Webull/moomoo adapter |
| 7 | Chat channel coverage | **Eclipse (breadth)** | 17 providers incl. Slack, Discord, Telegram, Teams, Lark, Google Chat, Matrix, Signal, email, webhooks (`channels/providers/`); LangAlpha ships 5 |
| 8 | Always-on delivery | **LangAlpha** | Hosted 24/7 delivery, automations fire while the machine sleeps; Eclipse channels require the app/runtime to be up |
| 9 | Deterministic workflow engine | **Eclipse** | Graph Studio typed IR, 100+ node kinds, DAG orchestration with retries/leases/recovery; LangAlpha uses JavaScript `agent()/parallel()/pipeline()` workflows |
| 10 | Skills and plugins | **Eclipse (count), LangAlpha (ecosystem)** | 91 bundled skills + 8 plugin bundles + GitHub skill install (Eclipse); 35 skills + 6 bundles following Agent Skills / Agent Plugins 1.0 (LangAlpha) |
| 11 | Document deliverables | **Parity** | Eclipse edits docx/xlsx/pptx/pdf and renders presentations (`documents/edit/`, `presentations/`); LangAlpha ships the same as skills |
| 12 | Interactive artifacts | **LangAlpha (polish), Eclipse (range)** | LangAlpha serves shareable live dashboards from the sandbox; Eclipse has canvas, interactive response blocks, model3d, Artifact Center, but no public share link |
| 13 | Memory | **Eclipse** | Dedicated memory DB, contradiction detection, retention, policy, external providers, session search; LangAlpha has memory tiers and a FUSE-mounted store |
| 14 | Persistent agent workspace | **LangAlpha (snapshots), Eclipse (working tree)** | Both have `agent.md` + `data/` + per-task dirs; Eclipse shipped the confined project directory and manifest 2026-11-29, but not artifact-store snapshots or a Canvas file browser |
| 15 | Programmatic tool calling | **LangAlpha (broader), Eclipse (read-only path shipped)** | LangAlpha is code-first and turns MCP servers into Python modules; Eclipse `tool_code` is now default-on for the research agent with 200 calls, an 8MB data bridge and `data.fetch` provenance, but MCP-as-module is still missing |
| 16 | Sandbox isolation | **LangAlpha** | Daytona/E2B/Docker/SSH providers, snapshots to S3/Postgres, warm resume; Eclipse uses a local process sandbox with CPU/memory caps |
| 17 | MCP openness | **LangAlpha (code modules), Eclipse (governed writes)** | Both allow any selected tool; Eclipse now activates read/write per tool with single-use approvals + effect tokens, while LangAlpha still offers MCP-as-Python-module and per-tool summary/detailed exposure |
| 18 | Model access | **LangAlpha** | Claude/ChatGPT subscription sign-in, coding plans, ~20 providers, native Responses/Messages APIs, preserved thinking, mid-thread switching; Eclipse now has native Responses + a trace policy, but no subscription auth or mid-thread switching |
| 19 | Context engineering | **LangAlpha (slightly)** | Both have a stable cache-ordered prefix and window-scaled compaction presets; Eclipse records a cached-token ratio per run, LangAlpha still has more cache points and a provider-correct runtime channel |
| 20 | Subagents and teams | **Parity** | Eclipse: A2A delegation, async read/cancel/steer, DAG teams, independent review; LangAlpha: 5 built-in subagents, live cards, resume with history |
| 21 | Provenance / sources | **Eclipse (discipline + execution records)** | Eclipse builds typed citations and receipts and now records every executed call (redacted args, fingerprint, per-turn/thread pagination); LangAlpha still captures raw sandbox Python/Bash reads, which Eclipse deliberately does not |
| 22 | Trading governance | **Parity** | Eclipse: mandates, typed phrase, margin cap, kill switch, reconciliation, at-most-once effects; LangAlpha: capability consent, approval token bound to attempt/tool/arg hash, host-side egress relay |
| 23 | Desktop/OS reach | **LangAlpha** | macOS/Windows/Linux desktop + web; Eclipse publishes Windows only (macOS/Linux builds exist but are unpublished) |
| 24 | CLI / headless use | **LangAlpha (breadth), Eclipse (front-door parity)** | `langalpha`/`la` runs threads, workspaces, automations, skills, models with SSE; Eclipse has `eclipse chat -z` (in-process, env settings) and, since 2026-11-29, `black run` (front-door SSE, vault settings, exit codes) but no workspace/automation CLI |
| 25 | Collaboration | **LangAlpha** | Shared workspaces, team membership, per-member threads (`migrations/141-149_shared_workspace*`) |
| 26 | OSS operations | **Eclipse** | CodeQL, OSS preflight, live evals, SBOM/notices, ADR checks, size budget, RSL rotation, drift watch; LangAlpha has 13 CI workflows incl. desktop release/nightly |
| 27 | Zero-config / offline | **Eclipse** | Bundled Node + Python + SQLite + seeded vault; LangAlpha self-host needs Docker, Postgres, Redis and keys |
| 28 | Global market coverage | **Eclipse** | 25+ markets, Brazil lane, crypto/FX/commodities, non-bar assets; LangAlpha self-host is US-centric Yahoo/FMP |
| 29 | Localization | **LangAlpha** | README in English/Chinese/Japanese; Eclipse has UI i18n but an English-only README |
| 30 | Public onboarding | **LangAlpha** | Docs site, hosted trial, shareable demo conversations/artifacts; Eclipse has a landing page and in-tree docs |
| 31 | Answer presentation | **Eclipse** | Answer-first prose plus one validated `eclipse-response` envelope with metric/table/chart/citation/control/simulation/3D blocks (`src/lib/response/`); LangAlpha uses prose plus typed tool cards |
| 32 | Inline data cards | **Eclipse (payload-derived)** | Both render typed cards from tool results; Eclipse's cards are projected deterministically from `result.data` with a payload fingerprint and a generic fallback, while LangAlpha still has more card types (company overview, movers, artifact, automation) |
| 33 | Chart generation | **Eclipse** | Python chart engine: validated spec, simple + compositional scene marks, matplotlib PNG plus Plotly vector, zoom/pan/hover, cached, exported (`docs/chart-engine.md`) |
| 34 | Chart interaction / annotation | **LangAlpha** | Agent-drawn support/resistance, trendlines, Fibonacci and event markers on a live chart, saved per symbol/timeframe; "ask about this layer" and chart comments (`usePanelChart.ts`, chart comment layer) |
| 35 | Answer-side panel | **LangAlpha (breadth), Eclipse (editing)** | LangAlpha's right panel has files/transcript/chart/browser/drive/status tabs; Eclipse's Canvas Dock is a focused, resizable answer editor with versioning and AI ops (`docs/canvas.md`) |
| 36 | Sources/provenance UI | **LangAlpha (browsing), Eclipse (framing)** | LangAlpha groups, dedupes and fingerprints sources per turn and per thread; Eclipse shows numbered sources, coverage legs, conflicts and limitations inline below the answer |
| 37 | Sharing and comments | **Eclipse (artifacts), LangAlpha (threads)** | Both have expiring share links and anchored comments that return to the agent; Eclipse shares an artifact read-only, LangAlpha also shares whole threads and chat channels |
| 38 | Editable spreadsheet models | **Eclipse (deterministic), LangAlpha (script workflow)** | Both build live-formula workbooks and assert sensitivity centres; Eclipse's verifier uses a closed mini evaluator (LibreOffice render optional), while LangAlpha's skill uses a build script + LibreOffice recalc/audit |
| 39 | Deliverable verification loop | **LangAlpha** | Every format ends render-to-PNG-and-look plus a validator; Eclipse has `document_render` and package verification, but not a mandatory visual step |
| 40 | Self-contained HTML reports | **Eclipse (governed), LangAlpha (CDN/JS)** | Both write one-file HTML with inline data and print-to-PDF; Eclipse's template is script-free with a CSP and escaped text, while LangAlpha permits inline JS behind its CDN allowlist |
| 41 | Document viewers | **Eclipse (governed PDF viewer), LangAlpha (comments)** | Both have a real PDF viewer with a text layer, page rail and selection-to-chat; LangAlpha additionally has page-anchored comments and Excel/HTML viewers |
| 42 | Deliverable design standard | **LangAlpha** | `ui-design` skill governs typography, print, colour and chart restraint for any output; Eclipse has deck/chart themes but no general report style guide |

---

## 3. Where Eclipse is genuinely ahead

These are strengths to protect, not gaps. They are also the reasons not to
copy LangAlpha wholesale.

1. **The model cannot invent a number.** Every calculation returns its formula,
   inputs, assumptions and seed; a missing input renders `UNAVAILABLE`. LangAlpha
   relies on the model writing Python correctly and cites sources after the fact.
2. **Evaluation is a gate, not a claim.** 347 tasks across 15 versioned datasets,
   78.1% graded by an independent oracle, with a live/offline split. LangAlpha's
   README makes capability claims with no reproducible quality harness.
3. **Financial breadth is deeper.** Quant backtesting with anti-lookahead and
   Deflated Sharpe, portfolio construction/risk, accounting, journal and
   reconciliation are first-class subsystems, not skills.
4. **Broker and channel breadth.** 19 broker kinds and 18 channel providers beat
   LangAlpha's 4 and 5. The governed path (mandates, typed phrase, margin cap,
   kill switch) is at least as strict.
5. **Local-first really is zero-config.** Bundled runtimes, seeded vault, offline
   open, no account, no Docker, no Postgres. LangAlpha self-hosting is a
   multi-service deployment.
6. **Operations are unusually mature for a young repo.** CodeQL, secret scanning,
   SBOM + third-party notices, ADR numbering, size budgets, OSS preflight,
   live-eval and drift workflows.
7. **Self-improvement is real and bounded.** The RSL/evolution subsystem measures
   candidates and never auto-lands them; drift detection is a separate read-only
   signal. LangAlpha has no equivalent.
8. **Computer use.** Eclipse can drive the OS desktop with a finance action
   firewall (`computer/`); LangAlpha's "computer" is a sandbox, not a desktop.

---

## 4. UI and deliverables: how work is presented

This section compares the two surfaces directly: the answer body, charts, the
Canvas/right panel, sources, activity, sharing, the report/PDF pipeline and the
design systems. It reads the code and the shipped skills, not screenshots.

### 4.1 The answer body

**Eclipse.** One rule governs the shape: **answer first, then the block**
(`response_mode.ANSWER_FIRST`). The first sentence is the answer in prose,
outside any structured block; the block carries detail beside it. A model may
append exactly one ```` ```eclipse-response ```` fenced JSON envelope
(schema 1.0), validated block by block by `src/lib/response/contract.ts`. A bad
block degrades to markdown instead of erroring, and the fence is stored verbatim
in `Message.content`, so reopening/exporting is the ordinary message pipeline.
Registered blocks include markdown, metric grid, table, chart, citations,
diagram, timeline, controls, deterministic simulation, anatomy figure, 3D model,
gallery, node graph and layout primitives. Below the prose, Eclipse renders
purpose-built panels the model cannot fake: `ResearchEvidencePanel` (numbered
sources, coverage legs, conflicts, limitations, receipt), code-verification and
document/vision panels. Export is JSON/PDF (charts embedded)/PNG/Markdown, plus
**Save to Artifact** and **Open in Canvas**.

**LangAlpha.** The answer is prose plus Markdown, with citations as bubbles, and
the *tool result itself* becomes a typed card: quote, stock price, company
overview, screener, options chain, market movers, SEC filing viewer, web search,
artifact, automation, chart layer, inline preview. Each card opens a detail panel
in the same visual language (`TermCard`/`TermPanel`). A turn's tool calls fold
into a status line with counts; subagents get a status bar; a minimap indexes
turns; sources live in a dedicated panel.

**Verdict: Eclipse wins on presentation grammar and honesty; LangAlpha wins on
deterministic data surfaces.** Eclipse's blocks are generated by the model, then
validated and constrained; LangAlpha's cards are rendered directly from the tool
payload, so the number on the card cannot drift from the number the tool
returned. Eclipse's explicit answer-first rule is stronger than a
prose-plus-cards convention, but a model-authored metric block is still a second
encoding of a number that a deterministic renderer could own.

### 4.2 Charts

**Eclipse.** Every chat chart is drawn by the Python runtime (`docs/chart-engine.md`):
a validated `ChartSpec` goes in; matplotlib produces a PNG artifact and Plotly
produces a vector figure. The browser shows the vector figure with zoom, pan,
hover readout, legend and a PNG/zoom toolbar, and falls back to the PNG when the
chart library cannot load. Two forms are supported: a simple `chartType` +
`series`, or a compositional **scene** of panels and marks (so violin, box,
Gantt, funnel, ridgeline, dual-axis charts need no new chart kind). Renders are
cached per spec and recorded in the Artifact Center; the same spec can generate
notebook source. The rest of the app (price chart, portfolio,
dashboard, backtest equity curve) stays on ECharts because those redraw at
interactive rates.

**LangAlpha.** Charts are a first-class workspace: a live chart in Market View,
sparklines in cards, a chart tab beside the chat, and agent-drawn annotations -
support/resistance, trendlines, Fibonacci levels and event badges - saved per
symbol and timeframe. A chart opened beside the chat hands its visible views and
an "ask about this layer" context pill back to the composer, and comments can be
pinned to a chart element or an HTML page (`usePanelChart.ts`, chart comment
layer).

**Verdict: complementary.** Eclipse is better at *producing* an analytical chart
from arbitrary data with a validated spec and a portable artifact; LangAlpha is
better at *working on* a live market chart with the agent, with annotations and
chart-linked conversation. Eclipse's scene grammar already supports trendlines
and regression marks, so the missing piece is the live-chart annotation and
comment loop, not the renderer.

### 4.3 Canvas and the right sidebar

**Eclipse.** The right-hand surface is the **Canvas Dock**
(`components/screens/canvas/canvas-dock.tsx`): a real sibling column in the
shell row (the header and active tab shrink, it is not an overlay), resizable,
and full-screen on phones. It is viewer-first - "Open in Canvas" **moves** the
response body out of the chat into the dock and leaves a compact banner with
`Edit` / `Show in chat`. Kinds are document (Tiptap, canonical Markdown), code
(Monaco), visual (the same response envelope, per-block editor + source JSON +
preview) and presentation (deck editor, PowerPoint/PDF/PNG export). A visual
artifact **is** an Artifact Center artifact, so versioning, revision guard,
undo/redo, export and download come from the existing store, not a second one.
An AI panel proposes typed operations that the user accepts or rejects.

The **Agent Workspace** - the old always-on desktop execution rail with output,
changes, approvals, artifacts and history - was **removed from desktop on
2026-11-28**; it survives as a phone bottom sheet only (`docs/agent-workspace.md`).
There is no workspace file tree, browser tab, transcript tab or status tab beside
the chat on desktop.

**LangAlpha.** `useRightPanel.ts` is a full right-panel controller: states
`file | detail | preview | null`, desktop column vs mobile sheets, drag-resize
with remembered widths, an expanded mode that lays the panel over the view for a
spreadsheet/deck/long report, and deep-link routing. The file panel has tabs for
**Files** (workspace tree, upload, edit, download), **Chart**, **Browser** (a live
sandbox browser with sign-ins), **Transcript** (tool calls/subagents), **Drive**
(memos) and **Status** (a running watch). Tool-call rows open the detail panel;
file references and `@` mentions open the right tab. It is a second workspace,
not just a viewer.

**Verdict: Eclipse wins on answer editing and versioning; LangAlpha wins on
breadth.** Eclipse's Canvas is a better *document* surface and its artifact-backed
versioning is cleaner. LangAlpha's panel is a better *workspace* surface. If
Eclipse adds a per-project workspace directory (G5), the natural home for it is a
second tab set in the Canvas Dock - files, transcript, status - not a new rail.

### 4.4 Sources and provenance

**Eclipse.** `ResearchEvidencePanel` renders **below** the answer, in a fixed
order: Sources (numbered `[1]`, `[2]`), optional Calculations (formula + inputs),
Limitations (never hidden), then run metadata (coverage, claims, conflicts,
retrieval paths, receipt). Every source carries a tier - primary, official,
structured, secondary, derived, cached, unknown - and the panel never says
"verified" for a claim the validator left `needs_review`. It is inline, compact
and answer-scoped; there is no per-turn/thread toggle and the collector caps at
40 citations / 40 routes.

**LangAlpha.** A `SourcesPanel` dialog and a card **deck** group records by
source type (web search, web fetch, SEC filing, market data, MCP tool, file,
memo, memory), dedupe by identifier, show a favicon or typed icon, a result
fingerprint, redacted arguments and a timestamp, and switch between **this turn**
and **the whole thread**. Clicking a file/memo/memory source opens it; clicking a
web source opens the page. Records include calls made from the agent's own
Python/Bash.

**Verdict: LangAlpha wins on browsing and scale; Eclipse wins on epistemic
framing.** Eclipse tells the reader *how much is established*; LangAlpha lets the
reader *audit the trail*. The ideal combines them: keep the coverage/conflict
framing, add per-turn/thread grouping, fingerprints and pagination.

### 4.5 Activity, navigation and sharing

**Eclipse.** `ActivityFeed` is a collapsible group above the prose; the header
names the latest running step, and `ResponseStatusLine` derives its label from
the typed lifecycle so it never says "thinking" while a tool runs. Approvals are
first-class cards, and `MessageRail` puts one tick per user turn on the right
edge with a hover preview. This is roughly at parity with LangAlpha's
`ActivityBlock`, though LangAlpha's status line is more polished (per-step
counts, file-tool grouping, shimmer, settled rows).

**LangAlpha.** Turns fold into a status line, subagents stream their own
transcripts and can be messaged, a minimap indexes turns with scrollspy, threads
and artifacts can be **shared** (`ShareThreadDialog`, `ThreadSharePanel`,
`PublishDialog`), and comments can be pinned to chart elements or HTML and sent
back to the agent. Eclipse has no share link, no artifact comment layer and no
public thread view; its only outward path is export.

**Verdict: LangAlpha wins.** Sharing and anchored comments are collaboration
features Eclipse cannot approximate with a PDF download.

### 4.6 UI scorecard

| Surface | Eclipse | LangAlpha | Winner |
|---|---|---|---|
| Answer-first discipline | Enforced by prompt + answer-shape recovery | Prompt-level, no equivalent recovery | Eclipse |
| Structured answer blocks | ~40 validated block types, degrades safely | Markdown + typed tool cards | Eclipse |
| Tool-result fidelity | Model re-encodes into a block | Card rendered from the tool payload | LangAlpha |
| Analytical chart generation | Python spec, vector + PNG, compositional | Client charts + sparklines | Eclipse |
| Live chart annotation | Trendline/regression marks only | Support/resistance, Fib, events, per symbol/TF | LangAlpha |
| Answer-side panel | Canvas: read/edit/version/export | Files/browser/transcript/status tabs | LangAlpha (breadth) / Eclipse (editing) |
| Sources | Inline, coverage + conflicts + limitations | Grouped deck, fingerprints, per-turn/thread | LangAlpha (browse) / Eclipse (framing) |
| Activity | Feed + typed status line + approvals | Folded status line + counts + subagent cards | Parity |
| Navigation | Per-turn tick rail | Minimap + scrollspy + hover card | Parity |
| Sharing/comments | Export only | Share links + anchored comments | Eclipse (W14 backend); LangAlpha (threads/channels) |

### 4.7 Reports, PDFs and editable deliverables

This is where the two products diverge most in *method*, not just format support.
Both can emit Word, Excel, PowerPoint and PDF. They get there differently.

**Eclipse: a neutral contract, then a deterministic writer.**

- `document_create` takes neutral blocks (`heading`, `paragraph`, `bullets`,
  `numbers`, `table`, `page_break`) and writes `.docx`, `.xlsx`, `.pptx`,
  Markdown, CSV, JSON or text in-process (`documents/authoring.py`). No Office
  runtime is needed, and each format degrades independently if its library is
  missing.
- PDF reports are drawn by the vendored Matplotlib PDF backend from the same
  neutral blocks (`documents/reporting.py`: Letter pages, margins, headings,
  paragraphs, bullets, tables, page breaks). It is deterministic and offline,
  but it is a layout, not a typographic HTML/CSS system.
- `document_edit` is **preservation-first**: a closed op allowlist mutates only
  the named OOXML parts, copies every other part byte-for-byte, then proves it
  (`documents/edit/verify.py`). Untouched-part hashes, relationships, XML
  safety, expected text and package order are checked; a failed check publishes
  nothing. DOCX revisions can be accepted/rejected; XLSX structural edits rewrite
  A1 references, tables, charts and pivots; PDF supports form fill, rotate,
  annotation, metadata and redaction, with a PyMuPDF incremental path.
- Decks are a **versioned `DeckSpec` JSON**, not a `.pptx` (`presentations/`).
  Four themes, thirteen layouts, a deterministic fit ladder shared with the
  browser, native charts, real notes, and PowerPoint/PDF/PNG export from the
  same render model. Preview and export agree by construction. `presentation_import`
  can turn an existing `.pptx` into an editable outline.
- `document_intelligence.document_render` can render a PDF page (pypdfium2) or
  an Office page (LibreOffice when installed) to an image for visual inspection,
  and says `RENDERING UNAVAILABLE` with the text-extraction fallback when it
  cannot. It is a tool the agent may use, not a mandatory step in a delivery
  recipe.
- The chat response exports JSON, PDF (jsPDF A4 with chart PNGs embedded), PNG
  and Markdown (`src/lib/response/export.ts`). A quant experiment has its own
  self-contained HTML/notebook export (`quant/report_export.py`), but there is no
  general agent-facing HTML report deliverable.

**LangAlpha: one skill per format, each with a build -> verify -> render -> look
loop.**

- Every deliverable is a real file in the task directory, opened in the right
  panel's viewer (HTML, PDF, Excel, PowerPoint, images).
- **PDF** (`skills/pdf/SKILL.md`): `info.py` -> `extract.py --tables/--layout` ->
  `render.py`, so the agent inspects structure, text and tables before trusting
  them. Create with reportlab (Platypus flow), fill AcroForms, merge/split/rotate/
  encrypt with qpdf. Verify by rendering pages to PNG and looking. No OCR; a
  scanned page is named as unreadable.
- **HTML report** (`skills/html-report/SKILL.md`): one self-contained file with
  inline CSS/JS, embedded JSON data, a CDN allowlist, and app theme variables with
  standalone/print fallbacks. It renders with full browser semantics in the panel
  and exports to PDF through the browser's print path. Multi-file reports can
  reference sibling `charts/` assets.
- **XLSX** (`skills/xlsx/SKILL.md`): a build script is the source of truth; every
  derived cell is a formula, inputs are blue, cross-sheet links green. Then
  `recalc.py` (IronCalc/LibreOffice) must reach `status: success`, `audit.py
  --strict` must pass (formula/number-format/sensitivity checks), the workbook is
  rendered to PNG and inspected, and three numbers are hand-checked. Sensitivity
  grids must be wired, with the centre cell asserted equal to the model output.
- **DOCX** (`skills/docx/SKILL.md`): build with python-docx, or edit an existing
  file with tracked changes and comment threads; render every page to PNG,
  validate, then spot-read the delivered file with pandoc.
- **PPTX** (`skills/pptx/SKILL.md`): outline first (one declarative claim per
  slide), build with pptxgenjs, then `check.py --strict` for bounds, overlap,
  overflow, fonts and placeholders, then render a montage and look at it. Fixed
  geometry bands, type sizes, a single accent, and a strict green/red meaning.
- **Interactive dashboard** (`skills/interactive-dashboard/SKILL.md`): a served
  FastAPI/Vite app behind a signed preview URL, with CSP-safe event wiring, when
  the data must be live or too large to embed. A static snapshot stays an HTML
  report.
- **Design taste** is a shipped skill (`skills/ui-design/SKILL.md`): research
  desk, not marketing page; dense, left-aligned, tabular numerals; serif or
  distinctive grotesque headings; no purple gradients, emoji icons, rainbow
  categorical charts or uniform rounded-card grids; WCAG AA and green/red
  reserved for P&L.

**Verdict: Eclipse wins on safe editing and structured decks; LangAlpha wins on
producing an editable financial model and on the delivery loop.** Eclipse's
preservation proof is stronger than a library round-trip, and its DeckSpec means
what you see is what you export. But LangAlpha's xlsx skill is a real modelling
discipline (formulas, recalc, audit, sensitivity checks), its docx path authors
tracked changes and comments, and every format ends with "render it and look".
Eclipse can render for inspection, but does not make that the default recipe, and
its `document_create` spreadsheet is rows, not a live model.

### 4.8 The design systems

**Eclipse: a terminal, not a document.** The app is a dense black terminal with
a lime brand (`--primary: #b4ff42` in dark mode), a red bearish counterpart,
oklch tokens, a 0.6rem radius scale, system sans for UI and JetBrains Mono for
data. The signature surface is **frosted glass**: translucent tint + strong blur
+ saturation + inset highlights, with hard-won rules about backdrop roots,
transforms and animation fill modes (`.opencode/skills/black-eclipse-ui/SKILL.md`).
Its market-state indicator is the Aurora glow - an explainable regime reading,
not decoration. Deck exports have four themes (`eclipse`, `paper`, `midnight`,
`slate`) and a shared fit ladder; charts use a dedicated matplotlib theme. The
result is high-contrast, information-dense and recognisably a trading terminal.

**LangAlpha: a quiet workspace.** The app is charcoal and paper, not pure black;
the accent is burnished amber used **only as an annotation colour** (never a
button fill), depth comes from borders before shadows, and type is Sora for
headings, Geist for UI/body and JetBrains Mono for figures (`DESIGN.md`,
`tokens.css`). Radii follow a 4/6/8/12/16 scale; motion has named durations and
springs and is only for state change. Its deliverable design is a separate,
explicit taste layer (`ui-design` skill) aimed at a sell-side research note.

**Verdict: different, both coherent.** Eclipse's design is more distinctive and
better suited to a live terminal; LangAlpha's is more restrained and better
suited to long reading. The real gap is not the app skin - it is that LangAlpha
ships a **deliverable design standard** (report typography, print rules, chart
restraint) while Eclipse's design guidance is strongest for the app and the deck,
and thinner for generated reports/PDFs.

### 4.9 Deliverable scorecard

| Surface | Eclipse | LangAlpha | Winner |
|---|---|---|---|
| New Word/Excel/PowerPoint/PDF | Neutral blocks -> in-process writers | Per-format build scripts | Parity |
| Edit an existing Office file | Preservation-first, byte-proof, closed ops | python-docx/pptx + tracked changes | Eclipse (safety) / LangAlpha (authoring) |
| Live spreadsheet model | Rows + `set_formula`; no recalc/audit | Formulas, recalc, strict audit, sensitivity assert | LangAlpha |
| PDF creation | Matplotlib neutral report | reportlab, docx->soffice, HTML->print | LangAlpha (typography) / Eclipse (offline determinism) |
| PDF reading / forms / merge / encrypt | Fill, rotate, annotate, redact; no read/extract/merge/encrypt | Inspect, extract tables, fill, merge/split/encrypt | LangAlpha |
| Decks | DeckSpec editor, 4 themes, 13 layouts, fit ladder, PPTX/PDF/PNG | Build script + strict checker + montage render | Eclipse (structure) / LangAlpha (QA loop) |
| HTML report | Quant-only self-contained export | General self-contained HTML report, print/PDF | LangAlpha |
| Render-and-look | `document_render` available (optional) | Mandatory per-format render step | LangAlpha |
| Viewers | PDF in sandboxed iframe; no page rail | PDF viewer with text layer, rails and page comments; Excel/HTML viewers | LangAlpha |
| Deliverable design guidance | Deck themes + chart theme | Research-desk design skill for any output | LangAlpha |
| App visual design | Frosted-glass terminal, lime/black, aurora | Quiet charcoal/amber editorial | Tie (different goals) |

---

## 5. Gaps, ranked by leverage

Each gap names the LangAlpha evidence, the Eclipse state, why it matters, and the
Eclipse module to change. Effort is S (<1 week), M (1-4 weeks), L (>1 month) for
one experienced engineer.

### G1 - Distribution: one OS, one form factor (Impact: high, Effort: S/M)

- **LangAlpha:** desktop for macOS/Windows/Linux, a hosted web app, CLI, and five
  channels (`README.md`; `.github/workflows/desktop-release.yml`).
- **Eclipse:** Windows x64 is the only published artifact; `docs/install.md` says
  macOS/Linux builds are handled but "not published yet"; the browser lane was
  deliberately deleted.
- **Why it matters:** most finance users are not on Windows-only desktops, and
  every reviewer asks "can I try it?".
- **Fix:** publish the existing macOS/Linux artifacts and sign them; keep the
  desktop-only decision but add a documented "server mode" for a private host if
  a second machine is needed. Do not resurrect the web lane without a product
  decision.

### G2 - Hosted / always-on / collaboration (Impact: high, Effort: L)

- **LangAlpha:** per-user accounts, 24/7 AWS automations, shared workspaces with
  membership and per-member threads (`migrations/141-149_shared_workspace*`).
- **Eclipse:** single-operator, accountless desktop; auth exists but is off by
  default; no shared workspace or team membership (`docs/harness/authentication.md`,
  `docs/PRODUCTION-READINESS.md` C12).
- **Why it matters:** price triggers and morning notes only fire while the app is
  running; two analysts cannot share a thesis.
- **Fix:** do not jump to multi-tenant SaaS. First ship an optional "agent host"
  profile (the same runtime on a small always-on box, reached through the existing
  channel gateway), then add workspace membership once auth/tenancy has a second
  reviewer. This preserves the local-first promise while closing the "sleeping
  laptop" gap.

### G3 - Model access: subscriptions and native APIs (Impact: high, Effort: M)

- **LangAlpha:** Claude Code and ChatGPT subscription sign-in, coding plans
  (Kimi/GLM/MiniMax/OpenCode Go), native OpenAI Responses and Anthropic Messages
  APIs, preserved signed thinking, per-model guidance/reasoning/compaction dials
  (`README.md` "Models"; `pyproject.toml`; `src/llms/`).
- **Eclipse (as analysed):** `PROVIDER_CATALOG` had 17 rows, almost all speaking
  OpenAI-compatible chat completions; there was no subscription OAuth path and no
  signed-thinking preservation. **Partially shipped 2026-11-29:** a native-Responses
  connection option + `ResponsesAdapter` (native Responses wire
  protocol, reasoning-effort dial, encrypted reasoning items requested on demand)
  and a `thinking.py` preserve/replay/drop layer; subscription sign-in is
  declared (`subscription` flag) but still decision-gated (see plan W13).
- **Why it matters:** a user who already pays for Claude or ChatGPT should not
  need a second API bill; reasoning quality degrades when thinking blocks are
  dropped on replay.
- **Fix:** add subscription-auth adapters under `model_runtime/providers/` (Claude
  Code custody is the harder one; Codex/ChatGPT is simpler), a Responses-API
  adapter for OpenAI, and a `thinking` passthrough in the message serializer.
  Keep the existing fallback/routing and budget accounting.

### G4 - Code Mode is opt-in, read-only and small (Impact: high, Effort: M)

- **LangAlpha:** programmatic tool calling is the default; MCP servers are
  generated as Python modules in the sandbox; arbitrary Python/shell, background
  jobs, bulk data stays out of context (`README.md` "Programmatic tool calling";
  `src/ptc_agent/`).
- **Eclipse (as analysed):** `code_mode.py` required `HARNESS_CODE_MODE=1`,
  exposed the read-only catalog, capped at 20 tool calls / 20,000 chars, ran with
  no network, 60s default (120s max), and refused effectful tools without an
  authorizer. **Shipped 2026-11-29:** default-on for `eclipse-agent`, 200 calls /
  50k code chars / 300s, 8MB data into the child, and a bridge-mediated
  `data.fetch` with provenance (see plan W5).
- **Why it matters:** ten years of daily bars for a dozen tickers is ~30k rows;
  as JSON tool calls it floods the context. This is the single biggest token-cost
  and research-depth lever.
- **Fix:** make read-only Code Mode default-on for data/research agents; raise the
  caps (e.g. 200 calls / 200k chars / 300s) with a per-run budget; expose a
  **bridge-mediated** fetch (not raw internet) so code can pull prices through the
  existing gateway and provenance layer; generate importable Python shims for
  approved MCP servers. Keep effectful calls on the current authorizer path.

### G5 - No persistent agent workspace (Impact: high, Effort: M)

- **LangAlpha:** one workspace per thesis; `agent.md`, shared `data/`, one folder
  per task; files persist across threads and sandbox rebuilds via snapshots to
  S3/Postgres (`README.md` "Workspaces and memory";
  `migrations/039_workspace_file_blobs.py`, `src/server/app/workspace_files/`).
- **Eclipse (as analysed):** `projects/` was a *scope* that references
  strategies, experiments, datasets, artifacts, chats and notes; the Agent
  Workspace is an execution
  observability rail; artifacts are a catalog, not a working directory
  (`docs/projects.md`, `docs/agent-workspace.md`). **Shipped 2026-11-29:** the
  project workspace directory, manifest, confined `workspace_*` tools and a
  bounded prompt index (see plan W6). Artifact-store snapshots remain.
- **Why it matters:** a thesis runs for weeks. Without a home directory the agent
  re-derives context every thread, and "open the model we built last week" is a
  catalog lookup, not a file read.
- **Fix:** give each project a real directory under
  `.black-eclipse/workspaces/<projectId>/` with `agent.md`, `data/`, `notes/` and
  per-task subfolders; expose it through the existing `code/fs` tools; inject a
  bounded index into `runtime_context`; snapshot versions through the Artifact
  store. This is composition, not a new subsystem.

### G6 - Sandbox isolation is local-process only (Impact: medium-high, Effort: L)

- **LangAlpha:** Daytona, E2B, Docker and SSH providers; snapshots, auto-stop,
  cold archive, warm resume (`agent_config.yaml`; `src/ptc_agent/core/sandbox/`).
- **Eclipse:** `code/sandbox.py` is a process-tree sandbox with scrubbed env, CPU
  and memory caps; there is no container/VM provider, snapshot or remote runtime.
- **Why it matters:** untrusted model-written code, reproducibility, and long jobs
  that outlive a chat are all weaker. It also blocks multi-user hosting.
- **Fix:** add a `SandboxProvider` seam with `local` (today), `docker` (WSL2 on
  Windows), and one remote (Daytona or E2B) behind a setting. Persist workspace
  snapshots to the Artifact store; keep the existing permission/effect checks
  above the provider.

### G7 - No shareable deliverables (Impact: medium-high, Effort: S/M)

- **LangAlpha:** artifacts and conversations publish as
  `app.langalpha.ai/a/<id>` / `/s/<id>` links, and files can be delivered to
  Slack/Discord/Telegram (`README.md`).
- **Eclipse (as analysed):** the Artifact Center served `/artifacts/*` locally;
  there was no public or signed share route (the gallery is still not a
  marketplace). **Shipped 2026-11-29:** signed, expiring, revocable read-only
  tokens for ONE artifact, hashed at rest and OFF by default
  (`HARNESS_SHARE_LINKS=1`), plus comments anchored to a PDF page / chart point /
  HTML element that each become one queued chat turn (plan W14).
- **Why it matters:** research is a social product. "Send me the report" is the
  most common follow-up, and a local path does not travel.
- **Fix:** add signed, expiring, read-only share tokens for one artifact or one
  conversation, served by the existing Next front door; add "send to channel"
  through the channel gateway for users who have one connected. Default off.

### G8 - No front-door agent CLI (Impact: medium-high, Effort: S)

- **LangAlpha:** `langalpha`/`la` with `threads`, `workspaces`, `automations`,
  `skills`, `models`, `drive`, SSE streaming, JSON output (`cli/`).
- **Eclipse:** `black` opens/refreshes/stops the app and runs doctor; the Python
  CLI manages runtime/plugins/kernel/UI. `eclipse chat -z` runs one turn
  in-process with `HARNESS_JOB_*` env settings (`python/harness/chat_cli.py`), but
  there is no command over the app's configured front door, no SSE/JSONL stream
  and no documented exit-code contract.
- **Why it matters:** CI, cron and "run this prompt with the model I configured"
  workflows either need the env duplicated or stay behind the UI.
- **Fix:** `black run` over `/api/harness/chat/stream` (shipped 2026-11-29),
  then add `black artifacts get`, `black runs tail` and an optional `--ensure`
  that starts the front door.

### G9 - MCP is read-only and partial (Impact: medium, Effort: M)

- **LangAlpha:** any MCP tool can run as a direct JSON call or inside code; per-tool
  `summary`/`detailed` exposure; OAuth/header auth; third-party servers isolated
  through pinned `uvx`/`npx` (`README.md` "Skills and plugins";
  `plugins/README.md`).
- **Eclipse (as analysed):** `mcp/manager.py` activated only selected read-only
  tools; write tools were not part of the normal surface. **Verified + closed
  2026-11-29:** any selected tool may activate; read runs directly, write/
  external_action needs the effect enabled plus a single-use approval that now
  mints the C6 effect token. Adversarial tests cover denial, replay, changed args,
  tampered tokens and prompt injection (see plan W8).
- **Why it matters:** a user's own MCP server is often the reason they use a
  harness. Half-support makes the extension surface feel unsafe rather than
  governed.
- **Fix:** allow any MCP tool to be enabled per server; route mutating calls
  through the existing approval store and effect-token path instead of refusing
  them at activation. Add per-tool exposure modes and a one-line server manifest
  in the prompt.

### G10 - Provenance scale and code-internal capture (Impact: medium, Effort: M)

- **LangAlpha:** records every source the agent touches, including calls made from
  its own Python/Bash, with provider, redacted args, timestamp, result
  fingerprint, up to 64KB, per turn and per subagent; the Sources panel shows 14
  sources for a turn and 560 for a thread (`README.md` "Data provenance").
- **Eclipse (as analysed):** `source_collector.py` builds typed citations from
  retrieval results, capped at 40 citations / 40 routes; code-mode calls go
  through the registry, but raw reads inside a sandbox are not provenance
  records. **Shipped 2026-11-29:** one `SourceRecord` per executed tool call,
  redacted args + fingerprint, per-turn/whole-thread pagination and a Sources
  browser (see plan W9); raw sandbox file reads remain outside it by design.
- **Why it matters:** "show your work" is Eclipse's differentiator; capping it at
  40 and missing code-level reads weakens the claim exactly where LangAlpha is
  strongest.
- **Fix:** raise the caps or paginate; add a `SourceRecord` per tool execution
  (provider, tool, redacted args, hash, bytes) alongside citations; attribute
  records to `main` or subagent; surface a per-turn Sources panel from the same
  records.

### G11 - Context caching and compaction maturity (Impact: medium, Effort: M)

- **LangAlpha:** five layers ordered stable-to-volatile, four cache points, a
  frozen thread baseline, a market-stamp tail, provider-correct delivery
  (`developer` vs mid-conversation `system` vs user message), and eight
  compaction presets (100K-750K) (`README.md` "How the context is built").
- **Eclipse (as analysed):** `prompt_segments.py` had a stable
  `prompt_cache_key` and an Anthropic ephemeral marker; `compaction.py` builds a
  deterministic skeleton plus an optional narrative. There was no preset scale and
  no measured cache-hit budget per provider. **Shipped 2026-11-29:** four window
  presets (100K/200K/400K/750K) scale the verbatim tail, the summary reserve and
  the compaction trigger; `run.timings` records `promptTokens`, `cachedTokens` and
  `cachedRatio` when the provider reports cached input, and the budget emits a
  pre-truncation warning naming what will be folded (plan W16).
- **Why it matters:** long research threads are the core use case; cache misses
  dominate cost and latency.
- **Fix:** add named compaction presets mapped to the resolved context window;
  emit provider-specific cache markers for OpenAI/Anthropic/Google; record
  cached-token ratio in `run.timings` and show it in the run trace.

### G12 - Plugin/skill ecosystem compatibility (Impact: medium, Effort: M)

- **LangAlpha:** follows the Agent Skills spec and Agent Plugins 1.0.0; built-ins
  ship as plugin bundles (MCP + skills); users can upload a zip, install from a
  git URL, pick a slash command, and strip the extension block to stay portable
  (`README.md`; `plugins/`).
- **Eclipse (as analysed):** had a strong plugin platform (`plugin.yaml`,
  permissions, hooks, marketplace) and installs `SKILL.md` skills from GitHub, but
  its plugin format was its own and did not bundle MCP + skills as one portable
  package. **Shipped 2026-11-29:** an Agent Plugins 1.0 adapter
  (`plugins/bundle.py` + import/export tools) maps `plugin.json` + `mcp.json` +
  `skills/` onto the manifest and refuses unknown permissions (plan W17).
- **Why it matters:** ecosystem gravity. A skill written for LangAlpha/Claude
  should not need a port.
- **Fix:** add an import/export adapter for Agent Plugins 1.0 bundles (map
  `plugin.json` + `mcp.json` + `skills/` onto the existing manifest); keep the
  Eclipse manifest as the internal form. Do not replace the permission model.

### G13 - Public docs, examples and onboarding (Impact: medium, Effort: S/M)

- **LangAlpha:** docs site, product tour, CLI reference, hosted trial, shareable
  demo conversations and artifacts, README in three languages.
- **Eclipse (as analysed):** 363 in-tree docs (excellent for contributors) and a
  landing page, but no public task-oriented docs site or demo gallery. **Shipped
  2026-11-29:** an offline static docs site generator plus three journeys (value,
  backtest, brief) with exact prompts and expected artifacts (plan W23); live
  screenshot captures and a prompt gallery remain.
- **Why it matters:** the first ten minutes decide adoption. Internal docs answer
  "how is it built", not "show me a valuation I can click".
- **Fix:** publish a small static docs site from `docs/` (public subset), add
  three recorded journeys (value a company, backtest an idea, morning brief) with
  real artifacts, and add a "try this prompt" gallery. The `pages.yml` workflow
  already exists for the landing page.

### G14 - Consumer broker coverage (Impact: medium, Effort: M/L)

- **LangAlpha:** Robinhood, Webull, moomoo, IBKR; order preview; paper trading;
  staged orders confirmed in the broker app (`README.md` "Agentic trading").
- **Eclipse:** 19 kinds but no Robinhood/Webull/moomoo; MT5/IBKR/Alpaca/crypto
  are the practical retail paths.
- **Why it matters:** the retail user LangAlpha targets often only has one of
  those four accounts.
- **Fix:** add adapters behind the existing `TradingAdapter` contract; do not add
  a second order path. Prioritize Webull (documented API) and moomoo (multi-market)
  over Robinhood (local-app OAuth complexity).

### G15 - Live market structure data (Impact: medium, Effort: L/partnership)

- **LangAlpha hosted:** live US quotes/options with extended hours, options
  chains/snapshots, short interest, float, top movers; self-host falls back to
  delayed Yahoo/FMP (`README.md` "How self-host differs").
- **Eclipse:** strong global/delayed coverage, greeks and options analytics, but
  no real-time entitlement.
- **Why it matters:** options and market-structure work is where "live" changes
  the answer.
- **Fix:** treat this as a data-licensing decision, not code. The source catalog
  already models commercial terms; add a "real-time US equities/options" tier only
  when a licence exists. Until then, keep labeling delayed data honestly.

### G16 - No deterministic inline data cards (Impact: high, Effort: M)

- **LangAlpha:** a tool result becomes a typed card - quote, price, company,
  screener, options chain, movers, SEC filing, web search, artifact - and a
  click opens a detail panel (`web/src/pages/ChatAgent/components/charts/Inline*Card.tsx`,
  `TermCard.tsx`).
- **Eclipse (as analysed):** the answer was prose plus a model-authored
  `eclipse-response` block; the chat had approval, capability, clarification,
  quote and shell-run cards, but no per-tool market-data card, and no
  SEC-filing/screener/options card. **Shipped 2026-11-29:** deterministic
  quote/price-history/screener/options/SEC/web cards projected from the payload,
  with a generic fallback and no card on a malformed shape (see plan W7).
- **Why it matters:** a card rendered straight from the tool payload cannot
  disagree with the tool. A model re-encoding the same number into a
  `metric_grid` can. This is the UI counterpart of Eclipse's "the model never
  invents a figure" rule.
- **Fix:** add a deterministic card registry keyed by tool name and result
  schema, rendered above/below the prose exactly like `QuoteCard`; reuse the
  existing frosted-glass card and `TermCard`-style vocabulary. The model may
  still add a `metric_grid` for synthesis, but the primary figures come from the
  card. Start with quote, price history, screener, options chain, SEC filing and
  web search - the six LangAlpha ships.

### G17 - The answer-side panel is not a workspace (Impact: medium-high, Effort: M/L)

- **LangAlpha:** the right panel carries files, chart, browser, transcript,
  drive and status tabs, remembered widths, an expanded overlay and multi-port
  previews (`useRightPanel.ts`, `FilePanel.tsx`).
- **Eclipse (as analysed):** the Canvas Dock edited/read the answer and the Agent
  Workspace rail was removed on 2026-11-28. **Shipped 2026-11-29:** the dock now
  carries Canvas / Files / Runs / Status tabs over the project workspace, run
  history and automation store (plan W15); a collapsible file tree, inline editing and a loopback browser preview now exist, so only a file watcher and a drive-style panel remain.
- **Why it matters:** once G5 gives each project a directory, the user needs to
  browse it while talking about it. Without that, the workspace is invisible.
- **Fix:** extend the Canvas Dock with a tab set: **Canvas** (today), **Files**
  (the project directory tree, reusing `code/fs`), **Runs/Transcript**, and
  **Status** (automations/watches). Keep it a sibling column with remembered
  width, and keep the phone bottom sheet. Do not resurrect the old always-on
  telemetry rail.

### G18 - No live-chart annotation or chart-anchored comments (Impact: medium, Effort: M)

- **LangAlpha:** the agent draws support/resistance, trendlines, Fibonacci and
  event markers on a live chart, saves them per symbol/timeframe, and comments
  can be pinned to a chart element or HTML page and sent to the agent
  (`README.md` "Chart with the agent"; chart comment layer).
- **Eclipse (as analysed):** the chart engine supported trendline/regression
  marks inside a generated chart (`charts/scene.py`), but there was no persistent
  annotation layer on the live price chart. **Shipped 2026-11-29:** a
  symbol/timeframe annotation store (line/zone/marker, source-or-opinion) with the
  `chart_annotate` tool, HTTP routes and ECharts marks on the history chart;
  W14 comments provide the anchored-comment half (plan W22).
- **Why it matters:** chart talk is how traders think; "mark what moved it" is a
  repeated workflow, and an annotation that survives is a reusable artifact.
- **Fix:** add an annotation store keyed by symbol + timeframe (drawn marks:
  line, zone, marker with note/source), render it on the existing ECharts price
  chart, and expose `chart_annotate` to the agent. Add a comment layer that
  anchors a message to a mark and reuses the existing run pipeline. This is
  additive UI over the current chart, not a chart-engine rewrite.

### G19 - Spreadsheet deliverables are not live models (Impact: high, Effort: M)

- **LangAlpha:** the xlsx skill builds a model, not a table: every derived cell is
  a formula, inputs are an isolated block, then `recalc.py` must succeed,
  `audit.py --strict` must pass, the workbook is rendered and inspected, three
  numbers are hand-checked, and every sensitivity grid's centre is asserted equal
  to the model output (`plugins/langalpha_deliverables/skills/xlsx/`).
- **Eclipse (as analysed):** `document_create` wrote sheet rows; formulas existed
  only as the `xlsx.set_formula` edit op, with no recalc, audit, sensitivity check
  or render step. A DCF exported from Eclipse was at risk of being a table of
  values where the user expects a model. **Shipped 2026-11-29:**
  `workbook_create` (formulas/named ranges/sensitivity grids) and
  `workbook_verify` (required-formula check, error scan, deterministic recalc,
  sensitivity-centre assertion, optional render) close it (see plan W10).
- **Why it matters:** "a workbook the agent delivers is a model" is exactly the
  finance expectation. A value-only workbook is a defect even when every number
  is right today.
- **Fix:** add a `workbook_create` path that accepts inputs + formulas + named
  ranges and a `workbook_verify` tool (recalc via the vendored engine or
  LibreOffice, formula-coverage check, number-format check, sensitivity-centre
  assertion, render sheets to PNG). Keep `document_create` for simple tables.

### G20 - Render-and-look is available, not mandatory (Impact: medium-high, Effort: S/M)

- **LangAlpha:** every deliverable skill ends with a render step and an explicit
  instruction to look at the PNG/montage; docx has `validate.py`, pptx has
  `check.py --strict`, xlsx has `audit.py --strict` and `recalc.py`.
- **Eclipse:** `document_render` can rasterize PDF/Office pages and
  `presentations/fit.py` proves text fits, but the authoring skills say "verify it
  opens", and no delivery recipe requires inspecting the rendered page
  (`python/harness/document_intelligence/tools.py:349`).
- **Why it matters:** clipped tables, overflowed columns and orphaned headings are
  visible in a render and nowhere else. This is the cheapest quality win in the
  whole deliverable stack.
- **Fix:** make render-and-look a step in the `artifact-report` / `artifact-pdf` /
  `artifact-presentation` skills, add a `deliverable_verify` tool that renders
  every page/sheet/slide and returns the images, and fail the delivery with a
  named reason when the renderer is unavailable (or state the limitation).

### G21 - No general self-contained HTML report (Impact: medium-high, Effort: M)

- **LangAlpha:** `html-report` authors one `.html` file with inline CSS/JS,
  embedded JSON, a CDN allowlist and theme-variable fallbacks; the panel renders
  it with browser semantics and exports it to PDF through print. It is the
  default "deliverable the user keeps, shares, or prints".
- **Eclipse (as analysed):** response PDFs were drawn by jsPDF and documents by
  Matplotlib; `quant/report_export.py` wrote a self-contained HTML report but only
  for a stored experiment, and `documents/authoring.py` had no `html`
  `FORMAT_EXTENSION`. **Shipped 2026-11-29:** `eclipse_report(format="html")` writes
  one self-contained file (inline CSS + print stylesheet, escaped text, inert
  embedded JSON, no scripts/external assets, CDN opt-in for source links only),
  the Artifact Center previews it in a sandboxed iframe, and `deliverable_verify`
  checks its CSP/print/script/external/data invariants (see plan W11).
- **Why it matters:** HTML is the only format that is simultaneously readable on
  screen, printable to PDF, themeable and diffable, and it is the best home for
  interactive tables/charts in a kept artifact. Matplotlib PDFs are robust but
  typographically limited.
- **Fix:** add `html` to the report formats with a fixed, safe template (inline
  CSS, embedded data, no external JS by default, print stylesheet), register it
  in the Artifact Center and open it in a sandboxed viewer. Reuse the chart PNGs
  or response figures; do not add a browser-based renderer to the core.

### G22 - Document viewers are shallow (Impact: medium, Effort: M)

- **LangAlpha:** a real PDF viewer with a text layer, page rail, range transport
  and page-anchored comments; an Excel viewer; an HTML viewer with comments and a
  widget PDF path (`web/src/pages/ChatAgent/components/viewers/PdfViewer.tsx`,
  `.../viewers/comments/pdf/`).
- **Eclipse (as analysed):** artifacts with `mime=application/pdf` rendered in a
  sandboxed `<iframe>` 320px tall (`src/components/screens/artifacts/artifacts-screen.tsx`),
  with no page rail, text selection, zoom state or page comment layer. **Shipped
  2026-11-29:** a real viewer on the runtime's on-demand page routes — page
  navigation + rail, zoom (bounded raster), a selectable text layer, and a
  selection that becomes a chat quote carrying the page number. Comments remain
  out of scope until W14 (see plan W12).
- **Why it matters:** a delivered PDF is the artifact users spend the most time
  in. A browser iframe cannot support "point at this page and ask", which is the
  natural follow-up.
- **Fix:** add a PDF viewer built on the existing artifact download route (pdf.js
  or the platform viewer), with page navigation, zoom and a selection-to-chat
  action. Add page-anchored comments only after G7's share/comment model exists.

### G23 - No deliverable design standard (Impact: medium, Effort: S)

- **LangAlpha:** `ui-design/SKILL.md` is a shipped taste layer for every visual
  output: dense research-desk composition, type pairing, tabular numerals,
  restrained palettes, no AI-slop gradients/cards/emoji, WCAG AA, green/red
  reserved for P&L, and print mechanics.
- **Eclipse:** has strong app design (frosted glass) and credible deck/chart
  themes, but no equivalent written standard for generated reports, PDFs and
  HTML: typography, margins, table density, number alignment and print rules are
  left to each writer.
- **Why it matters:** a correct report that looks like a generic AI page still
  reads as untrustworthy to a portfolio manager, and the fix is a document, not
  code.
- **Fix:** write `docs/deliverable-design.md` (or a bundled skill) covering
  report typography and scale, tabular numerals and alignment, table density,
  colour semantics, chart restraint, print margins and page furniture. Point the
  report/PDF/deck skills at it. Do not restyle the app.

---

## 6. Recommended sequence

**Now (one release, mostly composition):**

1. `black run` headless CLI over the front door SSE (G8; shipped 2026-11-29).
2. Publish signed macOS/Linux desktop builds (G1).
3. Read-only Code Mode default-on with higher caps and bridge-mediated fetch (G4).
4. Per-project workspace directory with `agent.md` + `data/` (G5).
5. Deterministic tool cards for quote, price, screener, options, SEC and web
   search - rendered from the payload, not re-encoded by the model (G16).
6. Signed share links for one artifact/conversation (G7).
7. Make render-and-look a required step in the report/PDF/deck recipes (G20).
8. Write the deliverable design standard and point the artifact skills at it (G23).

**Next (one or two releases):**

9. Live workbook creation with recalc, audit and sensitivity checks (G19).
10. General self-contained HTML report + print-to-PDF (G21).
11. Subscription auth (Claude/ChatGPT) + OpenAI Responses + thinking passthrough (G3).
12. MCP: any tool, per-tool exposure, approvals for writes (G9).
13. Source records per execution + paginated Sources panel (G10).
14. Canvas Dock tabs for the project files, run transcript and status (G17).
15. A real PDF viewer with page navigation and selection-to-chat (G22).
16. Compaction presets + cache-hit telemetry (G11).
17. Agent Plugins 1.0 import/export (G12).

**Later (product decisions):**

18. Optional always-on agent host, then workspace membership (G2).
19. Sandbox provider seam with Docker and one remote provider (G6).
20. Consumer brokers (G14) and real-time data tier (G15).
21. Live-chart annotations and chart-anchored comments (G18).
22. Public docs site and demo gallery (G13).

---

## 7. What not to copy

- **Hosted-first defaults.** LangAlpha's cloud assumptions (Postgres, Redis, S3,
  Docker) conflict with Eclipse's zero-config promise. Add a hosted *profile*; do
  not make it the default.
- **Model-judged quality claims.** LangAlpha's README asserts outcomes without a
  reproducible harness. Eclipse's oracle-graded gates are a moat; do not trade
  them for demo polish.
- **A second order path.** LangAlpha's egress relay is well designed, but Eclipse
  already has one governed path. Adopt the *idea* (credentials never in the
  sandbox, exactly-once token) inside `trade/`, not a parallel system.
- **Unbounded autonomy.** LangAlpha leans on model judgment for research; Eclipse's
  `UNAVAILABLE` and no-silent-tool rules are the product. Keep them.
- **Multi-tenant before auth is reviewed.** `PRODUCTION-READINESS.md` C12 is still
  open. Do not expose a shared workspace until that gate closes.

---

## 8. Where the two are closer than they appear

These are often assumed to be LangAlpha strengths, but Eclipse already has a
credible implementation. Do not spend roadmap time here first.

| Claim | Reality in Eclipse |
|---|---|
| "Only LangAlpha has channels" | 17 providers in `channels/providers/`, with link-code binding, scopes and audit |
| "Only LangAlpha has many brokers" | 19 kinds in `trade/adapters/`, mandates, kill switch, reconciliation |
| "Only LangAlpha has subagents" | A2A delegation, async read/cancel/steer, DAG teams, independent review |
| "Only LangAlpha has Office deliverables" | docx/xlsx/pptx/pdf editing and presentation rendering in `documents/`, `presentations/` |
| "Only LangAlpha has skills from GitHub" | `skills/install.py` fetches a GitHub zipball, validates, scans and installs both formats |
| "Only LangAlpha has workflows" | Graph Studio typed IR plus a DAG orchestration engine with retries/leases/recovery |
| "Only LangAlpha has memory" | Dedicated memory DB with contradiction detection, retention, providers and session search |

The honest summary: Eclipse has **more financial machinery**; LangAlpha has a
**better delivery vehicle** for it.

---

## 9. Threats and risks to watch

1. **Ecosystem gravity.** If Agent Plugins 1.0 becomes the npm of agent skills,
   LangAlpha's compliance compounds while Eclipse's custom manifest stays
   isolated.
2. **Model-cost pressure.** Subscription access makes LangAlpha cheaper to run for
   the same frontier model. Users feel this immediately.
3. **"Try it now" funnel.** A hosted demo converts curiosity into usage; a 141MB
   unsigned Windows installer does not.
4. **Code-first context economics.** If a competitor keeps 30k-row datasets out of
   the context and Eclipse does not, Eclipse's cost per deep research run stays
   higher.
5. **Consumer broker network effects.** Robinhood/Webull/moomoo users are a large,
   vocal segment; adapter coverage is a distribution feature, not just a feature.

---

## 10. How to re-check the numbers

From `Black-Eclipse-site/`:

```bash
# Python harness size / test count
python - <<'PY'
import glob, os
py = glob.glob('python/**/*.py', recursive=True)
print('py files', len(py), 'lines', sum(sum(1 for _ in open(f, encoding='utf-8', errors='ignore')) for f in py))
print('py tests', len(glob.glob('python/tests/**/test_*.py', recursive=True)))
print('ts tests', len(glob.glob('src/**/*.test.ts*', recursive=True)))
print('docs', len(glob.glob('docs/**/*.md', recursive=True)))
print('skill.json', len(glob.glob('python/harness/skills/library/**/skill.json', recursive=True)))
PY

# Broker and channel breadth
ls python/harness/trade/adapters/*.py | wc -l
ls python/harness/channels/providers/*.py | wc -l

# Code Mode limits and gate
rg -n "HARNESS_CODE_MODE|MAX_TOOL_CALLS|MAX_CODE_CHARS|MAX_RESULT_CHARS" python/harness/code_mode.py

# MCP activation policy
rg -n "read-only|read only" python/harness/mcp docs/harness/architecture.md

# Provider catalog (no subscription OAuth)
rg -n "PROVIDER_CATALOG|oauth|subscription" python/harness/models.py python/harness/model_runtime

# Deliverable pipeline
rg -n "FORMAT_EXTENSION|def build_report" python/harness/documents
rg -n "DOCX_OPS|XLSX_OPS|PPTX_OPS|PDF_OPS" python/harness/documents/edit/plan.py
rg -n "THEMES|ThemePreset" python/harness/presentations/themes.py
rg -n "document_render|renderer_available" python/harness/document_intelligence/tools.py
```

LangAlpha side: re-fetch the README and tree at `main` (or pin the SHA above) and
check the paths named in each row. The star/fork/issue counts are live GitHub
numbers and will drift.

---

## 11. Bottom line

Eclipse does not need to become LangAlpha. It needs to remove the four things
that stop people from using what it already has: **it only runs on Windows, only
while the app is open, only with an API key, and only inside a chat window.** Fix
those (G1, G2, G3, G8) and the deeper financial machinery becomes reachable. Then
close the two model-level gaps that change daily work - **code-first tool calling**
(G4) and a **persistent workspace** (G5) - and the one UI gap that protects the
product's own promise: **render market data from the tool payload, not from a
model-written block** (G16). Do that, and Eclipse is ahead on all three axes:
correctness, usability and trust.
