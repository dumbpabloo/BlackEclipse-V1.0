---
title: Charts improvement & AI-created chart tools plan
status: In progress
last-verified: 2026-12-16
---

# Charts improvement & AI-created chart tools plan

**Who this is for:** anyone changing the Terminal → Charts page, the native
Canvas2D chart engine, the orderflow data plane, or the harness tools that let
the assistant author panes, overlays and orderflow tools.

**What this document is:** an implementation-ready plan. It states what the
charts have today, what is missing, the target architecture, the contracts
(including the Chart Tool SDK and display-list protocol), the harness tool
surface, the work breakdown with file touchpoints and exit tests, and the
risk/decision list.

**Related:** `docs/charting-and-orderflow.md` (§8 Charts page and §8.10 native
canvas engine; flowsurface analysis; P0–P6 orderflow phases),
`docs/chart-engine.md` (Python chat-chart engine), `docs/harness/ui-engineering`
material in `docs/NAVIGATION.md`, `docs/harness/capability-builder.md`,
`docs/harness/plugin-platform.md`, `docs/agent-workspace.md`,
`.opencode/skills/black-eclipse-workspace/SKILL.md`.

---

## 0.1 Implementation progress (2026-12-16)

Shipped in the first implementation pass:

| Piece | Status | Evidence |
|---|---|---|
| Chart Tool SDK runtime (declarative) | **Shipped** | `src/lib/chart/tools/{types,expression,manifest,examples,runtime,store}.ts`; closed expression evaluator + display-list execution; unavailable/host capability gate |
| Chart engine tool rendering | **Shipped** | `src/lib/chart/canvas/tool-renderer.ts`; `renderer.ts` tool panes (`type:'tool'`) and main-pane overlays; `engine.ts` `setTools` + pane stack; `CanvasChart` `tools` prop |
| Layout v2 | **Shipped** | `src/lib/charts/layout.ts` (`version: 2`, `tools[]`, sanitizer); `layout-store.ts` v2 cache with v1 fallback; v1→v2 tests |
| Charts page integration | **Shipped** | `charts-screen.tsx` fetches `/api/chart-tools`, merges built-in examples, evaluates attached tools into display lists, publishes `/api/chart-tools/state`; `chart-tools-panel.tsx` (Tools rail, Attach/Detach, "Create a tool with AI" chat prefill); `chart-tool-dock.tsx` for dock-placement tools |
| Python Chart Tool service + routes + harness tools | **Shipped** | `python/harness/chart_tools/{manifest,examples,store,service,bootstrap,tools}.py`; `routers/chart_tools.py`; `/chart-tools/*` in `main.py`; `CHART_TOOLS` on the ECLIPSE_AGENT allowlist; Next proxy `/api/chart-tools/*`; prompt guide `CHART_TOOLS_GUIDE` |
| Built-in example tools | **Shipped** | CVD pane, Volume bubbles overlay, Delta bars pane (identical in Python and TS examples) |
| Tool registry manifest | **Regenerated** | `docs/harness/tool-registry.json` (1,186 tools) |
| Sandboxed JS rendering | **Shipped** — hidden iframe with `sandbox="allow-scripts"` (no same-origin) + CSP `default-src 'none'; script-src 'unsafe-inline'`; bootstrap shadows network/DOM/storage/parent globals; `SandboxChartToolRuntime`/`useSandboxChartToolOutputs` run active tools and destroy frames on timeout/error; static validator + CSP tests |
| Orderflow data plane (stream, depth history, Python aggregate/TPO/heatmap) | **Shipped (JDdS-backed)** — `GET /api/orderflow/{profile,tpo,tape,depth-map,stream}`; SSE stream for Binance trades + depth wired into Charts page; Python `orderflow/{aggregate,tpo,tape,poc,depth,heatmap,runtime}.py` + TS depth-map twin with parity fixtures; retention/rollup job shipped; persisted `DepthHistorySegment` store shipped (segment writer/reader + lazy ingest in `/api/orderflow/depth-map` + retention ingestion/pruning; round-trip/grid parity tests) |
| Persisted depth-history segment store | **Shipped** — `DepthHistorySegment` Prisma model (symbol, venue, resMs, aligned ts, knownUntil, format `lsdm-json-v1`, payload); `src/lib/orderflow/depth-history.ts` (`segmentSpanMs`, `segmentStart`, `encodeDepthSegment`/`decodeDepthSegment`, `ingestDepthSnapshots` with idempotent merge + truncation metadata, `readDepthHistory`); depth-map route reads segments, lazily ingests raw snapshots when absent, supports `source=snapshots`; retention writes segments before pruning raw snapshots and prunes segments past `ORDERFLOW_DEPTH_HISTORY_DAYS` (default 90); 6 new depth-history tests + updated retention tests |
| Generic layer/pane registry + layout v2 pane tree | **Shipped** — `canvas/registry.ts` (`registerLayer`/`listLayers`/`listPaneLayers`, main-under/main-over/pane placements, matcher/domain hooks); `canvas/builtins.ts` registers footprint, profile, bubbles, liquidations, tool overlays, tool pane, TPO and depth heatmap; renderer invokes registered layers instead of hard-coded calls; `ChartsLayout.paneTree` stores ordered/split surface panes with normalization + flattening; Charts page fetches `/api/orderflow/{profile,tpo,depth-map}` and passes `surfacePanes`/`surfaces` to `CanvasChart` (live prints also compute exact profile/TPO fallback) |
| Built-in orderflow surfaces | **Shipped** — footprint v2 overlay, exact-trade/candle-profile overlay (`VP · trades`/`VP · candles`), TPO pane, depth-heatmap pane, volume-bubbles overlay (`bigTrades` study), liquidation overlay (new `liquidations` study toggle), **Orderflow candles chart type** (delta-coloured body, price-direction outline, buy/sell split strip, automatic footprint clusters + delta label), plus existing DOM/tape dock | 
| Indicator incremental cache + warmup/preview_open runtime | **Shipped** — `cache.ts` keys closed results by `(definitionHash, settingsHash, symbol, timeframe, lastClosedBarTime)`; `incremental.ts` (`IndicatorIncrementalRunner`, `indicatorWarmup`) computes closed history once and runs only `warmup+1` bars per open-bar tick, splicing the preview value into cached closed series; registry definitions carry `warmup` (SMA/EMA/RSI + derived default); engine owns per-indicator runners; cache + incremental tests (16) verify open-tick compute cost and SMA parity |
| Raw-tick retention / rollup job | **Shipped** — `src/lib/orderflow/retention.ts` (`aggregateTradeRollups`, `mergeRollup`, `runOrderflowRetention`) + `scripts/orderflow-retention.ts` + `npm run orderflow:retention` + `OrderflowRollup` Prisma model; dry-run default, batches, cross-batch vwap merge, depth pruning; 5 tests. Venue adapters: Binance/Bybit/OKX/MEXC/Hyperliquid |
| Layout / template UX | **Shipped** — full-layout built-in templates (`orderflow-scalp`, `book-depth`) with studies/paneTree; `templateFromLayout` / `normalizeChartsTemplates`; custom template save/delete in the header Templates menu; `/api/charts/templates` (JDdS `charts_templates_v1`) + localStorage cache; pane reorder/collapse/remove controls (`movePaneNode`/`togglePaneCollapsed`/`removePaneNode`, 22px collapsed panes, Studies rail "Surface panes" list); PNG canvas export + CSV bars export in the header; tests |
| Multi-venue public orderflow adapters | **Shipped** — `src/lib/orderflow/venues.ts`: Binance, Bybit, OKX, MEXC, Hyperliquid public trade/depth adapters (Hyperliquid `recentTrades`/`l2Book` POST) with native ticker resolution; `/api/orderflow/live` and SSE `/api/orderflow/stream` accept `venue=`; Studies rail live venue selector persisted in localStorage; 5 adapter tests |
| Pane drag-reorder polish | **Shipped** — `reorderPaneNodes`/`reorderPaneNodesById` preserve split structure; Surface panes rows are draggable (`dragstart`/`dragover`/`drop`, visual drag state) alongside keyboard ↑/↓ controls; layout tests cover valid/refused permutations |
| Dock tools UI | **Shipped (minimal)** — table/text/readout/unavailable DOM host; canvas dock extensions later |
| AI layout tools (`chart_layout_*`) / preview endpoint | **Shipped** — `chart_tool_preview`, `chart_layout_get`, `chart_layout_update` (queued patch + ack contract applied by the Charts page); `/chart-tools/layout*` and `/{slug}/preview` routes |
| QuantPad-style Python Quant Models (`render.mode: 'python'`, `kind: 'model'`) | **Shipped (2026-12-19)** — `python/harness/chart_tools/{eclipse_quant_sdk,python_runner,model_examples}.py` (reuses `code/execution.py` sandbox + LRU cache + `ctx.backtest` + 5 flagship models); `POST /chart-tools/{slug}/compute`; harness tools `chart_model_{create,run,inspect}` + `CHART_QUANT_COPILOT_GUIDE`; `band`/`regime`/arrow `markers`/`heatmap`/`gauge` in `tool-renderer.ts`; auto-domain in `builtins.ts`; `usePythonModels.ts`; `ChartModelControls` & `ChartModelInspector`; fixed `drawings`/`drawingsPatch` sync & multi-pane forwarding; upgraded `ChartsChatPanel` |

Tests: `src/lib/chart/tools/chart-tools.test.ts` + `src/lib/charts/layout.test.ts`
(19 passed); Python `test_chart_tools.py` (7 passed); `npx tsc --noEmit` clean.

## 0. Summary

The Charts page already has a purpose-built Canvas2D engine, stored-print
footprints, a candle-derived volume profile, a DOM/tape dock, a 17-indicator TS
registry, drawings, templates and JDdS layout persistence. What it does **not**
have is:

1. a composable pane/layer model — the renderer is one fixed pass and the saved
   layout only stores booleans and a `1|2|4` pane count;
2. a complete orderflow data plane — no depth history, no streaming feed, no
   trade-aware indicators, a 4-second Binance poll, and orderflow panels that
   only work where stored prints exist;
3. a scripting/tooling runtime for charts — indicators are closed-form app code
   and every orderflow panel is a fixed component;
4. a way for the AI harness to **create, test, attach and edit chart tools**
   from a plain request (QuantPad-style programmable panes).

The plan has six workstreams:

| # | Workstream | Outcome |
|---|---|---|
| A | Chart engine foundations | Pane tree, layer registry, shared `ChartFrame` context, incremental indicators |
| B | Orderflow data plane | Normalized trades/depth snapshots/depth history/liquidations, streaming, retention, capability gates |
| C | Built-in orderflow surfaces | Footprint v2, profiles/TPO, CVD/delta, volume bubbles, live DOM/tape, depth heatmap, liquidation overlay |
| D | **Chart Tool SDK** | Manifest + declarative display lists + sandboxed JS runtime for overlays, panes, dock tools and studies |
| E | AI harness integration | `chart_*` and `orderflow_*` harness tools, authoring flow, preview/approve, library UI, prompt routing |
| F | Layout, templates, UX polish | Layout v2, AI-arrangeable templates, compare/export/drawing/hotkey upgrades |

The headline feature (the user's ask: *"ask the AI harness to create any tool
or orderflow we want"*) is **D + E**: a versioned Chart Tool package, authored
by the assistant, contract-tested before it can run, rendered by the same chart
engine as built-ins, and attached to the live chart from chat.

---

## 1. Baseline today (evidence, not aspiration)

| Piece | Current implementation | Limit that drives the plan |
|---|---|---|
| Charts page | `src/components/screens/charts/charts-screen.tsx` | Fixed studies booleans, fixed right dock tabs, 4s polling for live Binance data |
| Canvas engine | `src/lib/chart/canvas/{engine,renderer,geometry,scales,time-axis,drawings,theme,volume-profile,footprint}.ts` + `src/components/chart/canvas-chart.tsx` | `renderer.ts` draws a fixed layer order; `CanvasChartProps` has fixed study props (`showProfile`, `showFootprint`); no pane/layer registry |
| Layout | `src/lib/charts/layout.ts`, `layout-store.ts`, `src/app/api/charts/layout/route.ts` (`SystemConfig` key `charts_layout_v1`) | `ChartsLayout` has `studies: {footprint, profile, tpo, bigTrades, dom, tape, heatmap}`, `panes: 1|2|4`, fixed `indicators` |
| Indicators | `src/lib/chart/indicators/` (`classic.ts` 94-indicator pack + `math.ts`/`math-extra.ts` + `registry.ts` 9 originals + 8 market-structure = 111 definitions) | Full recompute per render; input is `PriceBar[]` only; no trade/depth inputs; no user scripting |
| Orderflow data | Prisma `TradeTick`, `DepthSnapshot`; `src/app/api/orderflow/{ingest,capabilities,footprints,trades,depth,live}`; `src/lib/orderflow/{normalize,binance-stream,binance-collector,store,footprints,tape,liquidations}.ts` | Collector is opt-in (`BE_ORDERFLOW_COLLECTOR=1`); live is Binance-only polled every 4s; no depth history; no SSE/WS fan-out |
| Orderflow core | `python/harness/orderflow/{units,footprint,profile}.py` (seed) + `src/lib/chart/orderflow/{units,footprint,profile}.ts` (arithmetic twin) | No aggregate/TPO/POC/depth/heatmap/tape/runtime/router in Python yet |
| Orderflow dock | `charts-orderflow.tsx`, `charts-dom.tsx` | Fixed tab list; DOM/tape built from latest trades + one depth snapshot; depth heatmap is UNAVAILABLE |
| AI harness | `python/harness/ui/tools.py` (`ui_*` compose/engineer), `python/harness/sdk/tools.py` (`sdk_widget_create`), `python/harness/capabilities/` (`capability_*`), plugin kernel | Can compose saved pages/widgets and build Python recipes; nothing knows about chart panes, chart state, or chart tools |
| UX | Header, symbol rail, side draw rail (31 tools), orderflow/studies/options rail, templates | No pane tree/reorder; drawings limited; no compare overlays/export/hotkeys parity; no AI tool entry |

The existing `docs/charting-and-orderflow.md` §4 and §8 already contain the
orderflow data contracts, flowsurface-derived maths and the C0–C5/P0–P6 phase
outline. This plan **builds on** that document; it does not replace it.

---

## 2. Target architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ Terminal › Charts                                                            │
│  Header · Symbol rail · Canvas stack (ChartCanvasEngine v2) · Tools dock     │
│  Pane tree: [ main | indicator panes | tool panes | built-in orderflow ]    │
│  Overlays: drawings, profile, footprint, bubbles, big trades, liquidations    │
└───────────────┬──────────────────────────────────────────────────────────────┘
                │ ChartFrame context (viewport, scales, hit-test, theme, readout)
┌───────────────▼──────────────────────────────────────────────────────────────┐
│ Chart engine v2 (src/lib/chart/canvas)                                       │
│  FrameContext ── LayerRegistry ── PaneRegistry ── IndicatorCache            │
│  Display-list painter (shared primitives)   Hit-test bus   Readout bus       │
│  ChartToolRuntime host (iframe/worker sandbox, snapshot/delta bus)           │
└───────────────┬──────────────────────────────────────────────────────────────┘
                │ REST + SSE/WS
┌───────────────▼──────────────────────────────────────────────────────────────┐
│ Harness (Python)                                                            │
│  orderflow/ engine  ──  /orderflow/* routes + /orderflow/stream (SSE)        │
│  chart_tools/ service: store · validator · contract-test runner · catalog    │
│  routers/chart_tools.py + routers/orderflow.py                               │
│  harness tools: chart_tool_* · chart_layout_* · orderflow_*                  │
│  reuses: analysis sandbox, capability builder lifecycle, UI event bus        │
└───────────────┬──────────────────────────────────────────────────────────────┘
                │ JDdS (Prisma/SQLite) + workspace files
┌───────────────▼──────────────────────────────────────────────────────────────┐
│ TradeTick · DepthSnapshot · DepthHistorySegment · ChartToolDefinition ·      │
│ ChartLayout v2 (SystemConfig) · ChartTemplate · Artifact (exports)           │
└──────────────────────────────────────────────────────────────────────────────┘
```

**Key decision:** built-ins and AI-created tools render through the **same**
pane/layer/display-list contract. A footprint pane, a CVD pane and a
user-requested "delta divergence with big-trade markers" are all registered
tools; there is no second rendering path for custom code.

---

## 3. Workstream A — Chart engine foundations

### A1. `ChartFrame` context (one coordinate truth)

Create `src/lib/chart/canvas/frame.ts`:

```ts
interface ChartFrame {
  width: number; height: number; dpr: number;
  bars: PriceBar[];
  range: { first: number; last: number };          // visible bar indices
  plot: { x: number; y: number; width: number; height: number };
  spacing: number; offset: number;                  // bar-unit viewport
  timeToX(t: number): number | null;
  indexToX(i: number): number;
  xToIndex(x: number): number;
  pane(id: string): PaneGeometry;                   // rect + price y-scale
  priceToY(paneId: string, price: number): number | null;
  yToPrice(paneId: string, y: number): number | null;
  theme: CanvasTheme;
  timeframe: string;
  crosshair: CrosshairSnapshot | null;
  hover: { x: number; y: number; index: number; time: number; paneId: string } | null;
}
```

Every renderer (built-in and tool) receives the same frame. No renderer
recomputes visible ranges or scales; geometry stays in `geometry.ts`/`scales.ts`.

### A2. Pane tree and layer registry

- Replace fixed render order with explicit registries:
  - `src/lib/chart/canvas/registry.ts` — `registerLayer(id, def)`,
    `registerPaneRenderer(kind, def)`, `registerHitTester(fn)`,
    `registerReadoutProvider(fn)`.
  - Layer descriptors: `{ id, title, placement: 'main-under'|'main-over'|'pane'|'dock', dataNeeds, defaultSettings, settingsSchema, render(ctx, frame, state), hitTest?, readout? }`.
  - Built-in IDs become ordinary registrations: `builtin.candles`,
    `builtin.volume`, `builtin.indicator`, `builtin.footprint`,
    `builtin.profile`, `builtin.drawings`, `builtin.live-price`,
    `builtin.cvd`, `builtin.bubbles`, `builtin.big-trades`,
    `builtin.liquidations`, `builtin.depth-heatmap`, `builtin.dom`, `builtin.tape`.
- Pane stack per chart: `ChartPaneSpec[]` (`id`, `kind: 'main'|'volume'|'indicator'|'tool'`, optional `indicatorId`/`toolId`, `height`, `collapsed`, `settings`). Keep `computeLayout` splitter geometry; heights are fractions that normalize to 1.
- The renderer remains pure and single-pass over the visible window, but calls registered layers in order; a missing-data layer draws the honest `UNAVAILABLE` note in its pane/area (never blank, never fabricated).
- Engine API additions: `setPanes`, `setTools(instances)`, `setOverlays`,
  `getFrameSnapshot()` (for hover readout + AI state bridge), `invalidate(paneId?)`.

### A3. Indicator runtime upgrade

- Extend input type beyond `PriceBar[]`:
  `IndicatorComputeInput { bars, trades?, depth?, footprint?, params, timeframe }`.
  `IndicatorDefinition` gains `dataNeeds`, `outputs` metadata (series id/label/kind/pane/format, fixed levels, bands), `warmup`.
- Recompute only when `(definitionHash, settingsHash, symbol, timeframe, lastClosedBarTime)` changes or the open bar's close changes; cache results per instance; move heavy definitions to the same compute worker used by chart tools (or TS worker pool) only if a perf gate shows a need.
- `IndicatorSeries` supports `histogram`, `area`, `dots`, `line` + optional `colorByValue`; per-indicator pane settings persist.
- Add trade/depth-aware built-ins once the data plane lands: `delta`, `cvd`, `buy/sell volume`, `vwap session`, `volume profile` (as a configurable study), `orderflow imbalance`.

### A4. Drawings & chart interaction upgrades

- Drawing tools: add magnet (O/H/L/C close), marquee select, lock/hide per object, text styling, fib extension, channel, measure, long/short position tool; keep market-anchored `{time, price}` and per-symbol storage.
- Chart types: finish Heikin-Ashi, baseline, histogram; optional Renko/range bars later (capability flagged).
- Log/percent/auto y-scale modes per pane; double-click reset; linked crosshair/range across multi-chart panes.
- Compare overlay (`use-compare-data.ts` exists) wired to canvas engine; rebased % lines + legend.

### A5. Performance budgets (must be measured, not assumed)

| Budget | Target |
|---|---|
| Pan/zoom | 60 fps at 5,000 bars, windowed draw only |
| Live tick repaint | ≤ 16 ms/frame, coalesced one rAF per batch |
| Footprint | ≤ 20k cells drawn; coalesce sub-pixel rows; hide text < 5 px |
| Tool frame | worker compute ≤ 8 ms median, ≤ 50 ms p99; stale frames dropped |
| Indicator recompute | only on closed bar/settings change; no full recompute on palette/resize |
| Boot | cached layout paints before network; skeletons per pane |

Tests: `frame.test.ts` (coordinate invariants), `registry.test.ts`
(layer/pane ordering), `engine-math` existing suite extended, indicator cache
tests.

---

## 4. Workstream B — Unified orderflow data plane

### B1. Data model (additive Prisma)

Existing: `TradeTick`, `DepthSnapshot`. Add:

```prisma
model DepthHistorySegment {
  id          Int      @id @default(autoincrement())
  symbol      String
  venue       String
  ts          DateTime              // segment start (bucket aligned)
  bucketMs    Int                   // 1000 | 10000 | 60000
  priceStep   Float                 // instrument tick / price step
  knownUntil  DateTime
  format      String   @default("lsdm") // compact delta-encoded book history
  payload     Bytes                 // segment: key book + per-bucket cells + trades
  @@unique([symbol, venue, bucketMs, ts])
  @@index([symbol, venue, bucketMs, ts])
}

model OrderflowRollup {
  id        Int      @id @default(autoincrement())
  symbol    String
  venue     String
  ts        DateTime
  bucketMs  Int
  buyQty    Float
  sellQty   Float
  count     Int
  vwap      Float
  high      Float
  low       Float
  @@unique([symbol, venue, bucketMs, ts])
  @@index([symbol, venue, ts])
}

model ChartToolRecord {
  id         String   @id                  // slug
  version    String                        // semver
  ownerId    String?                       // per-profile tool
  manifest   String                        // JSON (validated)
  source     String                        // declarative JSON or worker source
  status     String                        // draft | tested | active | disabled | retired
  scope      String                        // workspace | global
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt
  @@unique([id, version])
}
```

Rules:

- **Crypto-first, capability-gated.** Binance/Bybit/OKX/Hyperliquid/MEXC public
  feeds; equities/futures only when a connected provider can supply real trades
  and depth (otherwise `capabilities` returns false + named reason).
- **Retention explicit.** Raw `TradeTick` 7 days default; `OrderflowRollup`
  forever; `DepthHistorySegment` 30 days configurable; pruning job in scripts.
- **Derived is labelled.** Footprint/profile built from rollups when raw ticks
  are pruned must carry `derived: true`; never silently presented as prints.
- **One truth.** Python `orderflow/` computes canonical buckets; the TS twin in
  `src/lib/chart/orderflow/` stays fixture-identical and is only a client
  preview/optimistic path. The browser renders payloads from `/orderflow/*`.

### B2. Python orderflow package completion

Extend `python/harness/orderflow/` (as specified in `charting-and-orderflow.md` §4.3):

| File | Role |
|---|---|
| `models.py` | Trade, DepthLevel, BucketSpec, Footprint, Profile, TpoProfile, HeatmapGrid |
| `aggregate.py` | time/tick bucket assignment; trade→bucket; candle fallback |
| `footprint.py` | cells (buy/sell), delta, POC, imbalance, scaling, max cluster |
| `profile.py` | visible/session/anchored volume profile, value area, VAH/VAL, HVN/LVN |
| `tpo.py` | TPO letters, initial balance, single prints |
| `poc.py` | naked POC lifecycle |
| `depth.py` | book snapshot normalization + RLE/delta segment writer + `depth_at(time)` |
| `heatmap.py` | time×price grid builder, visible-window percentile normalization, downsampling |
| `tape.py` | big-trade filter, tape window, multi-trade aggregation |
| `runtime.py` | capability resolution (`trades`, `depth`, `depth_history`, `liquidations`, `derived`) + honest refusals |
| `router.py` | FastAPI routes below + SSE stream |

### B3. HTTP contract (Next front door proxies Python)

```
GET  /api/orderflow/capabilities?symbol=&market=&venue=
GET  /api/orderflow/footprints?symbol=&venue=&timeframe=&from=&to=&priceStep=
GET  /api/orderflow/profile?symbol=&venue=&from=&to=&mode=visible|session|anchored&anchor=
GET  /api/orderflow/tpo?symbol=&venue=&sessionStart=&initialBalanceMin=
GET  /api/orderflow/depth?symbol=&venue=                      (latest snapshot)
GET  /api/orderflow/depth-map?symbol=&venue=&res=&from=&to=    (LSDM-style binary or downsampled grid)
GET  /api/orderflow/tape?symbol=&venue=&limit=&minNotional=
GET  /api/orderflow/liquidations?symbol=&venue=&from=
GET  /api/orderflow/stream?symbol=&market=                     (SSE: trade, depth, bar? events)
POST /api/orderflow/ingest (operator)                          (backfill job)
```

Every response carries `{ source, venue, retrievedAt, freshness, derived, coverage, reason? }`.
SSE frames are upserts by `(bucket, price)` / snapshot sequence; client replaces
last bucket, never duplicates.

### B4. Live stream / subscription manager

- One server-side `OrderflowSubscriptionManager` per `(venue, symbol)` fans a
  single upstream WS (Binance trades + depth + forceOrder; Bybit/OKX/... adapters
  later) to N SSE subscribers; heartbeat + reconnect with sequence resume.
- Replace the 4-second `/api/orderflow/live` poll in `charts-screen.tsx` with
  `/api/orderflow/stream`; keep the REST snapshot as first paint/fallback.
- Depth history writer: every update bucket (1s/10s/60s) appends to the RLE
  segment store; heatmap endpoint reconstructs a window grid with known/unknown
  columns.
- Rate/cost guards: bounded subscribers, per-symbol buffer caps, drop-oldest
  policy for tape, backpressure signal in status bar (`stale` amber).

### B5. Honest capability gates

Expand `OrderflowCapability`: `{ trades, depth, depthHistory, liquidations, derived, freshness, venue, reason }`.
UI uses it to enable/disable tools, and every tool runtime receives it so it
can render `UNAVAILABLE: <reason>` instead of a blank. **No fabricated rows.**

Tests: Python parity fixtures vs `src/lib/chart/orderflow/*` (same numbers),
segment round-trip, SSE resume, capability refusal for equities, privacy/no-key
behaviour.

---

## 5. Workstream C — Built-in orderflow surfaces

These become registry entries (`builtin.*`) usable as panes/overlays, and serve
as reference implementations for the Chart Tool SDK.

| Surface | Placement | Data | Notes |
|---|---|---|---|
| Footprint v2 | main pane overlay + optional pane | trades (or rollups, marked `derived`) | cluster modes (bid×ask, delta, total), diagonal imbalance, POC/NPOC per column, scaling blend (visible/own), density rules |
| Volume profile | overlay (left/right/edge) | bars (approximate, labelled) or trades (exact) | visible/session/anchored modes, POC/VAH/VAL/HVN/LVN; derived badge when from candles |
| TPO | pane/overlay | trades or bars | 30-min or configurable periods, letters, initial balance, single prints |
| CVD / delta | pane | trades | per-bar buy−sell, cumulative line, divergence flag optional |
| Volume bubbles | overlay | trades | circle radius ∝ notional at time/price, buy/sell colour, threshold config |
| Big trades / block prints | overlay + dock list | trades | notional threshold, tap to focus |
| DOM ladder | dock (right) | latest depth + trades | price grouping, auto-center, volume-at-price columns, imbalance bar; read-only (trading actions separate surface) |
| Time & sales | dock | trade stream | windowed, pause/buffer, speed/colour by aggressor, filters |
| Depth heatmap | pane/overlay | depth history | Canvas `ImageData` time×price grid, dark/light LUT, unknown grey, POC-ish bright bands |
| Liquidation overlay | overlay + dock | liquidations stream | markers at time/price, size scaling, long/short colour |
| Orderflow stats strip | dock/legend | all | delta, cumulative delta, session VWAP, volume, buy/sell ratio with provenance |

Template additions: `Orderflow Scalp` (footprint + CVD + DOM/tape),
`Book & Depth` (depth heatmap + DOM + tape), `Profiles` (session profile + TPO
+ volume bubbles).

---

## 6. Workstream D — Chart Tool SDK (AI-created tools)

### D1. What a Chart Tool is

A **Chart Tool** is a versioned package that adds one of four things to the
chart:

| `kind` | Renders in | Example request |
|---|---|---|
| `overlay` | main price pane, above/below candles | "show volume bubbles over 1M notional", "mark liquidity sweeps" |
| `pane` | auxiliary pane sharing the x-axis | "3-minute CVD divergence pane", "3D order book surface" (rendered as 2D projection or embedded WebGL surface), "delta histogram" |
| `dock` | right-hand panel (declarative UI) | "DOM ladder with imbalance colouring", "top 10 big prints table with filters", "session orderflow summary" |
| `study` | indicator definition (series) usable by panes/charts/agent | "funding-adjusted basis oscillator" |

A tool is **data + a manifest + a small renderer**. It has stable id
`chart.<slug>`, semver, params schema, data needs, provenance rules, and tests.

### D2. Package layout

Workspace (gitignored, automatically reloaded):

```
.black-eclipse/chart-tools/<slug>/<version>/
  chart-tool.json        # manifest (validated, extra=forbid)
  tool.json | tool.js    # declarative spec OR sandboxed JS compute/render
  test_chart_tool.json   # fixture inputs + expected invariants
  README.md
```

Promoted global tools live under
`python/harness/generated/chart_tools/<slug>/<version>/` only via explicit
operator promotion (same rule as capabilities). Records are mirrored in
`ChartToolRecord` for listing/version/rollback and served through
`/api/chart-tools`.

### D3. Manifest contract (`chart-tool.json`)

```json
{
  "id": "cvd-divergence",
  "name": "CVD divergence",
  "version": "1.0.0",
  "kind": "pane",
  "description": "Cumulative volume delta with price/CVD divergence markers.",
  "params": {
    "lookback": { "type": "int", "default": 3, "min": 1, "max": 50 },
    "threshold": { "type": "float", "default": 0.6, "min": 0.1, "max": 1 }
  },
  "dataNeeds": ["bars", "trades"],
  "capabilities": ["trades"],
  "render": { "mode": "declarative", "paneHeight": 0.22 },
  "settingsSchema": { "color": "#22c55e", "showMarkers": true },
  "limits": { "timeoutMs": 2000, "maxPoints": 5000, "maxCells": 20000 },
  "tests": { "fixture": "test_chart_tool.json", "mustHandleUnavailable": true }
}
```

Allowed `dataNeeds` (host supplies only what is declared):
`bars`, `quote`, `trades`, `footprint`, `profile`, `depthSnapshot`,
`depthHistory`, `liquidations`, `rollup`.

Closed permissions: tools are **read-only**. No network, no filesystem, no
secrets, no order placement. A tool needing external data must ask the harness
via an existing provider — not from its renderer.

### D4. Two execution modes

**Mode 1 — declarative (default, auto-activatable after contract test).**
The AI writes a JSON `tool.json` with:

- `compute`: bounded expression/transform over input arrays using a closed
  function allowlist (rolling mean/sum/min/max/std, shift, diff, ema, ratio,
  condition, cross, cumsum, abs, clip, log, sqrt, rank, percentile). This is a
  new small TS evaluator (or reuse/extend
  `python/harness/graph_runtime/formula.py` semantics; the canonical evaluation
  can run in Python via the analysis sandbox and be cached by input hash).
- `draw`: a template of display-list primitives bound to computed series
  (`line`, `histogram`, `bars`, `candles`, `cells`, `heatmap`, `text`, `rule`,
  `zone`, `markers`, `table`, `gauge`, `legend`, `readout`).

This covers most requests with zero arbitrary code: "CVD pane", "imbalance
histogram", "volume bubbles", "session summary table", "delta divergence
markers". Tool package `tool.json` is plain data and safe.

**Mode 2 — sandboxed runtime (for interactive/arbitrary tools, explicit
preview + Apply).**
The AI writes `tool.js` exporting:

```js
export function compute(snapshot, params, prev) { ... return state; }
export function draw(state, frame, params) { ... return displayList; }
export function onHover?(state, hit, frame) { ... return readout[]; }
export function onClick?(state, hit, frame) { ... return actions[]; }
```

Execution sandbox (reusing the proven isolation pattern):

- Runs in a sandboxed hidden `<iframe sandbox="allow-scripts">` (no
  `allow-same-origin`) served with CSP
  `default-src 'none'; script-src 'unsafe-inline'` — no DOM access to the app,
  no network/fetch/WebSocket, no storage, no cookies.
- Host ↔ sandbox via `postMessage` only; structured-clone/transferable typed
  arrays; monotonic `{id, requestId}`; stale responses dropped.
- Deterministic: `Date.now`/`Math.random` replaced with frame time / seeded RNG
  provided by host so output is reproducible and testable.
- Hard limits enforced by manifest + host watchdog: timeout (default 2 s on
  data change, 50 ms on hover/frame callback), max output points/cells/string
  length; repeated breaches disable the tool with a recorded reason.
- All output is **display-list commands** validated by schema before painting
  — a tool can never execute canvas ops directly, touch React, or read app
  state beyond its snapshot.

### D5. Display-list protocol (shared by declarative and sandboxed)

`src/lib/chart/tools/display-list.ts` — closed vocabulary rendered by the
canvas engine using the `ChartFrame` scales/theme:

```ts
type DisplayList = { commands: DrawCommand[]; readout?: ReadoutItem[] };

type DrawCommand =
  | { t: 'line'; series: SeriesRef | number[]; pane?: string; color?: string; width?: number; style?: 'solid'|'dashed'|'dotted'; label?: string }
  | { t: 'histogram'; values: number[]; pane?: string; color?: string; upColor?: string; downColor?: string; baseline?: number }
  | { t: 'bars'; values: number[]; ... }
  | { t: 'cells'; cells: Array<{ time: number; price: number; buy?: number; sell?: number; text?: string; bg?: string; fg?: string }>; decimals?: number }
  | { t: 'heatmap'; grid: ArrayBuffer; rows: number; cols: number; from: number; res: number; lo: number; hi: number; dark?: boolean; legend?: boolean }
  | { t: 'markers'; points: Array<{ time: number; price: number; side?: 'up'|'down'|'neutral'; size?: number; label?: string; glyph?: string }> }
  | { t: 'rule'; price?: number; time?: number; color?: string; label?: string; style?: 'solid'|'dashed'|'dotted' }
  | { t: 'zone'; time1: number; time2: number; price1: number; price2: number; fill?: string; stroke?: string; label?: string }
  | { t: 'text'; time?: number; price?: number; x?: number; y?: number; text: string; color?: string; align?: 'left'|'center'|'right'; font?: 'mono'|'sans'|'bold'; size?: number }
  | { t: 'table'; anchor: 'pane'|'corner'; columns: string[]; rows: (string|number)[][]; title?: string }
  | { t: 'gauge'; value: number; min: number; max: number; label?: string; format?: string }
  | { t: 'legend'; items: Array<{ label: string; value?: string; color?: string }> };
```

Renderer helpers in the engine respect density rules (text hides when cell too
small, coalesce sub-pixel rows, clip to pane, respect DPR snapping). Dock tools
use a sibling declarative UI tree (`table`, `list`, `stat`, `badge`, `bar`,
`button` → host-dispatched action `setParam`/`selectSymbol`/`focusTime`), reusing
the workspace generic widget renderer where possible.

### D6. Host runtime & data bus

New `src/lib/chart/tools/`:

- `manifest.ts` — TS mirror of Python manifest validation + JSON schema.
- `catalog.ts` — built-in and loaded tools registry (`listChartTools`, subscribe).
- `runtime.ts` — per-instance sandbox lifecycle; snapshot builder; delta
  application; compute scheduling; output cache keyed by
  `(toolHash, paramsHash, dataVersion, frameKey)`; `destroy()`.
- `data-bus.ts` — single per-page subscription to `/api/orderflow/stream` +
  price bars + quote; builds snapshots from capabilities, provenance and
  visible window; sends full snapshot on identity/window change and deltas
  (`bar`, `tick`, `trade`, `depth`) otherwise; bounded buffers.
- `render-display-list.ts` — Canvas painter for all display-list commands,
  shared by built-in layers and tools.
- `store.ts` — CRUD client for `/api/chart-tools` + local cache.

Host snapshot shape (stable contract):

```ts
interface ChartToolSnapshot {
  identity: { symbol: string; market: string; venue?: string; timeframe: string };
  params: Record<string, unknown>;
  settings: Record<string, unknown>;
  capabilities: { trades: boolean; depth: boolean; depthHistory: boolean; liquidations: boolean; derived?: boolean };
  provenance: { source: string; retrievedAt: string; freshness: 'live'|'delayed'|'stale'|'historical'|'unavailable'; reason?: string };
  bars: Array<{ time: number; open: number; high: number; low: number; close: number; volume?: number }>;
  trades?: Array<{ ts: number; price: number; qty: number; side: 'buy'|'sell' }>;
  footprint?: { bucketMs: number; step: number; columns: Array<{ time: number; levels: Array<{ price: number; buy: number; sell: number }>; poc?: number; delta?: number }> };
  depth?: { bids: Array<{ price: number; qty: number }>; asks: Array<{ price: number; qty: number }>; ts: number };
  depthHistory?: { res: number; from: number; to: number; rows: number; cols: number; grid: ArrayBuffer; knownUntil: number };
  liquidations?: Array<{ ts: number; price: number; qty: number; side: 'long'|'short' }>;
  visible: { from: number; to: number; count: number };
  selection?: { time?: number; price?: number };
}
```

Frame/geometry is NOT sent to sandbox; the sandbox returns time/price-based
commands and the host maps them through `ChartFrame` — so zoom/pan never
recomputes tool data, only re-paints the cached display list.

### D7. Tool lifecycle

```
draft ──validate──▶ tested ──activate──▶ active ──disable──▶ disabled
                      │                    │
                      └── (bad test)       └── version rollback/retire
```

- **Validate**: manifest schema, closed primitive/expression check, resource
  limits, permissions.
- **Contract test**: run against a fixture (real or synthetic bars/trades/
  depth) **and** an `unavailable` fixture (capabilities false → tool must
  emit an explicit unavailable message, no fake data). Test runs in the
  sandbox/analysis sandbox; output schema validated. Declarative tools pass →
  auto-activate in the user's workspace (same rule as pure capability recipes).
  Sandboxed JS tools stop at `tested` and require an explicit Apply/preview
  confirmation (or a trust-mode setting), matching UI engineering's preview
  pattern.
- **Attach**: adding a tool instance to the chart layout is a layout mutation
  (persisted); attach validates the tool is active and its capabilities have a
  chance to be met (if not, attaches but renders named unavailable).
- **Versioning**: edits create a new version; old layout references pin
  `{slug, version}` or follow latest via a preference; rollback restores a
  tested version; delete retires (files remain for audit).

### D8. Harness service & storage

New `python/harness/chart_tools/`:

| File | Responsibility |
|---|---|
| `manifest.py` | `ChartToolManifest` Pydantic model with `extra=forbid`; closed kinds, params schema, dataNeeds, caps, limits |
| `validator.py` | static checks: declarative expression allowlist; sandbox JS banned tokens/AST checks (no eval/Function/import/require/fetch/WebSocket/importScripts/document/window/parent/top/localStorage); size caps |
| `runtime.py` | contract-test runner against fixture + unavailable case (reuse `code/execution.py::run_analysis` for Python compute; JS test runs in Node subprocess or the same JS sandbox if available; store deterministic result) |
| `store.py` | `ChartToolRecord` CRUD, versions, status, audit via existing SDK audit store |
| `service.py` | create/update/preview/activate/rollback/retire/list + catalog merge with built-in pane kinds |
| `examples.py` | built-in example templates (CVD pane, volume bubble overlay, imbalance dock) to copy from |
| `tools.py` | harness tool definitions + handlers |
| `bootstrap.py` | install/register routes + tools |
| `routers/chart_tools.py` | `/api/chart-tools/*` proxy/front-door routes |

Front-door routes:

```
GET    /api/chart-tools?market=&symbol=          -> active tools + catalog + capabilities summary
GET    /api/chart-tools/{id}                     -> manifest + source (for editor/inspect)
POST   /api/chart-tools                          -> create draft (validate only)
POST   /api/chart-tools/{id}/test                -> run contract test, return result
POST   /api/chart-tools/{id}/activate            -> activate tested version (approval rules)
POST   /api/chart-tools/{id}/rollback|retire
DELETE /api/chart-tools/{id}
POST   /api/chart-tools/{id}/preview             -> run fixture with supplied sample data
GET    /api/chart-state                          -> current Charts page context (published by page)
```

The Charts page publishes a compact state snapshot to
`/api/charts/state` (or the existing UI event/observation bus) whenever symbol,
timeframe, layout, visible range or active tools change: `{symbol, market,
timeframe, chartType, indicators, tools, panes, capabilities, visibleRange,
selectedTool}`. The harness reads it with `chart_get_state`.

---

## 7. Workstream E — AI harness integration

### E1. New harness tools (one registry, same pattern as `ui_*`/`sdk_*`)

| Tool | Purpose |
|---|---|
| `chart_get_state` | Current Charts page context + capability summary |
| `chart_tool_catalog` | Built-in pane/layer kinds, data needs vocabulary, display-list primitives, expression functions, example tools |
| `chart_tool_create` | Create a draft tool from manifest + declarative spec or sandboxed JS; runs validation + contract test |
| `chart_tool_get` | Read manifest/source/status/versions (inspect/edit) |
| `chart_tool_update` | New version draft from patch/source; re-test |
| `chart_tool_preview` | Render against current symbol/window (or fixture) and return summary/PNG evidence; attaches as temporary preview |
| `chart_tool_activate` | Activate tested version (declarative: auto after test; JS: explicit confirm/trust gated) |
| `chart_tool_attach` | Add tool instance to chart layout: `{id, kind/placement: overlay|pane|dock, index?, params, settings}` |
| `chart_tool_detach` | Remove/disable instance |
| `chart_tool_list` / `chart_tool_delete` | Manage user tools |
| `chart_layout_get` / `chart_layout_update` | Read/patch layout (symbol, timeframe, indicators, panes, tools, templates) |
| `chart_template_save` / `chart_template_apply` | Named templates including tools |
| `orderflow_capabilities` | What the symbol/venue truly has (trades/depth/history/liquidations) |
| `orderflow_footprints` / `orderflow_profile` / `orderflow_tpo` | Canonical orderflow query results (provenance-tagged) |
| `orderflow_heatmap` / `orderflow_tape` / `orderflow_liquidations` | Depth history / prints / liquidations queries |
| `orderflow_big_trades` / `orderflow_stats` | Large prints and session summary |

All are registered on the one Python `ToolRegistry`, included in the tool
allowlist for the default agent (as `ui_*`/`sdk_*` are), and documented in the
tool-registry manifest. They are read/compose-level (`permission="read"`,
`risk="low"` for queries/declarative create; `risk="medium"` for sandboxed JS
activation depending on trust mode).

### E2. Authoring flow (what happens on a user request)

Example: *"Create a 3-minute CVD divergence pane with big-trade markers and add
it to my BTC chart."*

1. Model calls `chart_get_state` → BTCUSDT, 1m, capabilities
   `{trades:true, depth:true,...}`.
2. Calls `chart_tool_catalog` → picks `kind:'pane'`, `dataNeeds:['bars','trades']`,
   primitives `line/histogram/markers/readout`, example `cvd`.
3. Calls `chart_tool_create` with manifest + declarative `tool.json`
   (compute: bar delta, cumulative sum, divergence condition; draw: line,
   histogram, markers, readout). Python validates, runs the contract test on a
   fixture (includes unavailable case), stores draft → tested.
4. Declarative tool auto-activates; model calls `chart_tool_attach` with
   `{placement:'pane', params:{lookback:3}}` and `chart_layout_update` if needed.
5. Chart Tool runtime receives the tool definition via
   `/api/chart-tools` broadcast/WS/page poll, mounts a pane, paints the display
   list. The model replies with what it built + how to tweak it (params appear
   in the pane settings).
6. If the request needs arbitrary interaction/code ("a draggable anchored
   depth-profile tool"), model creates `tool.js` mode; test passes but activation
   stops for preview: user sees an inline preview card with **Apply / Edit /
   Discard**; applying activates and attaches. Trust mode can allow auto-apply
   of pure, read-only JS tools if the user opted in.

Edit flow ("make the markers teal and use 5 minutes"): model calls
`chart_tool_get`, writes a new version via `chart_tool_update`, test passes,
`chart_tool_attach` updates instance params/settings.

### E3. Prompt / routing integration

- Add a Chart Tools section to `python/harness/prompt_guides.py` (discovered
  tools + catalog) and a classification rule in UI/response mode:
  chart/tool/pane/orderflow requests route to `chart_*` first, then
  `ui_*`/`sdk_*` for saved pages, then `capability_*` for Python-only recipes.
- The Charts page "Create tool" button pre-fills a chat prompt with current
  chart context and focuses the composer (same pattern as UI engineering).
- The assistant sees a compact chart state summary in its runtime context
  (symbol/timeframe/capabilities/active tools) so it can answer "what's on my
  chart?" without calling tools.
- Tool library shows built-in + My Chart Tools + "Ready-made from Eclipse"
  examples; each card: name, kind badge, description, status, preview, Attach,
  Edit source, Delete, version history.

### E4. Reuse of existing harness machinery (do not build parallel systems)

- **UI Engineering / SDK:** chart tools register in the UI component catalog as
  `chart.<slug>` with placement `charts` and also become composable widgets for
  saved dashboards/pages via `sdk_widget_*`/`ui_add_widget` (a dashboard can
  embed a snapshot of a chart tool).
- **Capability builder:** a tool's `study`/compute recipe can be verified with
  the same `verifier.py`/analysis sandbox and lifecycle (draft→tested→active).
- **Approval/trust/audit:** reuse `security` + SDK audit; record tool
  create/update/activate/attach actions.
- **UI bridge:** reuse `/api/ui/events` (or extend) for reactive attach without
  reload; optimistic layout update + persisted layout v2.

---

## 8. Workstream F — Layout v2, templates, UX polish

### F1. `ChartsLayout` v2

```ts
interface ChartsLayoutV2 {
  version: 2;
  symbol: string; market: string; timeframe: Timeframe; chartType: ChartType;
  paneCount: 1 | 2 | 4;                       // page grid (kept)
  panes: ChartPaneSpec[];                     // per-chart stack (main first)
  overlays: ChartToolInstance[];              // main-pane tool/built-in overlays
  dock: { active: string; tools: ChartToolInstance[] };
  indicators: ChartIndicatorConfig[];         // kept for compatibility
  tools: Array<{ slug: string; version: string; settings?: object }>; // installed/active
  templateId: string | null;
}
interface ChartPaneSpec {
  id: string;
  kind: 'main' | 'volume' | 'indicator' | 'tool';
  indicatorId?: string;
  toolId?: string;
  height: number; collapsed?: boolean;
  settings?: Record<string, unknown>;
}
interface ChartToolInstance {
  instanceId: string; toolId: string; params: Record<string, unknown>;
  settings?: Record<string, unknown>; visible?: boolean;
}
```

- `normalizeChartsLayout` migrates v1 → v2 deterministically: `footprint` →
  builtin footprint overlay/pane; `profile` → builtin profile overlay; `tpo`,
  `dom`, `tape`, `bigTrades`, `heatmap` → built-in dock/pane instances; old
  unknown fields dropped safely. Corrupt payload never overwrites the stored
  copy (existing rule).
- Persistence: `SystemConfig` key `charts_layout_v2` + localStorage cache; keep
  reading `charts_layout_v1` once for migration.
- Templates become full layout documents (minus symbol binding) including
  tool instances, built-ins, indicators, pane heights; AI can create/apply them.

### F2. UX polish

- Pane header controls: collapse, reorder (up/down drag), settings gear, close,
  add tool (`+ Add pane/tool`).
- Front-facing "Tools" button in header and right rail; tool search.
- Keyboard hotkeys: timeframes `1-9`, zoom `+ - 0`, live `L`, next/prev pane,
  `Esc`, `Delete`, `?` sheet; tool shortcut hints.
- Compare overlay UI, export PNG/CSV, snapshot to Artifact Center.
- Status bar honesty: source, venue, freshness (`live|delayed|stale|historical|unavailable`), derived flag, last tick, bar countdown, active tool count.
- Keep frosted-glass system for dock/dialogs; chart canvas stays opaque for
  candle contrast (per `charting-and-orderflow.md` §8.10).

---

## 9. Phases, work breakdown and exit tests

Each phase is independently shippable behind existing capabilities; no dead
controls.

### Phase 1 — Engine foundations + layout v2 (A1–A3, F1)
- Files: `canvas/frame.ts`, `canvas/registry.ts`, `canvas/renderer.ts` refactor
  into registered layers; `canvas/engine.ts` pane API; `CanvasChart` props to
  `panes`/`tools`; `charts/layout.ts` v2 + migration; `charts-screen.tsx` consumes pane list; indicator cache in `indicators/registry.ts` + `engine.ts`.
- Exit: existing chart pixel/behavior parity (snapshots/tests), all tests pass;
  v1 saved layouts migrate; adding a pane/layer via registry works without
  touching renderer; indicator recompute skipped on palette/resize.

### Phase 2 — Orderflow data plane (B1–B5)
- Python `orderflow/` completion, `routers/orderflow.py`, Prisma models +
  migration, `src/app/api/orderflow/*` proxies, subscription manager, retention
  job, adapters (Binance first, then Bybit/OKX/Hyperliquid/MEXC), capability
  expansion, SSE stream wired into Charts page (replace 4s poll).
- Exit: 24h BTCUSDT ticks + depth segments; live DOM/tape updates over SSE;
  footprint/profile endpoints match TS/Python fixtures; missing depth/equities
  return named reasons; stale/derived provenance visible.

### Phase 3 — Built-in orderflow surfaces (C)
- Register built-ins in layer/pane registry; implement/upgrade footprint v2,
  profiles/TPO, CVD/delta, bubbles, big trades, DOM/tape, depth heatmap,
  liquidations overlay, stats strip; templates.
- Exit: each surface renders from real data within budgets; unavailable states
  tested; footprint/profile numbers match Python engine on fixture; heatmap
  60fps at 250×120 cells.

### Phase 4 — Chart Tool SDK (D1–D8)
- TS: `lib/chart/tools/{manifest,catalog,runtime,data-bus,display-list,render-display-list,store}.ts`; Python: `harness/chart_tools/*`, routes; sandbox
  iframe + CSP; persistence `ChartToolRecord`; tool library/editor UI; params
  panel; attach/detach; versioning.
- Exit: a hand-authored declarative tool and a sandboxed JS tool load, validate,
  contract-test, attach, render, reload, and honour unavailable/missing data;
  sandbox blocked from network/DOM/storage by tests; limits disable bad tools.

### Phase 5 — AI harness integration (E)
- Harness tools, prompt guide/route, approval/preview cards, `chart_get_state`
  bridge, examples, catalog/SDK integration, assistant context injection.
- Exit: from chat, the assistant creates + attaches (a) a declarative CVD pane,
  (b) a JS interactive tool with preview Apply, (c) a dock table from live
  prints; source can be inspected/edited/rolled back; an equity symbol shows
  the honest unavailable reason; delete removes it from layout.

### Phase 6 — Polish, performance, docs (F2 + hardening)
- Pane drag/reorder, compare/export/snapshot, hotkeys, accessibility; perf
  pass; documentation updates (`charting-and-orderflow.md`, `chart-engine.md` or
  a new chart-tools doc, NAVIGATION, CHANGELOG); ADR for layout v2 + tool SDK
  (security/sandbox decision belongs in `skills/ARCHITECT.md` ADR series).

---

## 10. Risks, decisions and guardrails

| Risk / freedom | Mitigation / rule |
|---|---|
| Tool sandbox escape / exfiltration | iframe `sandbox="allow-scripts"` without same-origin + strict CSP (`default-src 'none'`); no network APIs; display-list-only output; static validation; audit; preview approval for JS; host watchdog/limits |
| Tool fabricates data | Snapshot carries capabilities/provenance; contract test requires an unavailable fixture; tool output is display list only and host paints `UNAVAILABLE` when capability missing; no raw numbers from model in renderer |
| Overloading chart frame | Compute off main thread (sandbox/worker); cache display list by `(toolHash, paramsHash, dataVersion)`; geometry re-map only on zoom/pan; budgets + drop stale outputs |
| Two sources of orderflow math diverge | Python canonical, TS twin fixture-tested; browsers render server `/orderflow/*` payloads; client preview only |
| Storage growth | retention rules (raw 7d, rollups forever, depth 30d), segment delta compression, bounded quotas |
| Breaking saved charts | v1→v2 normalizer with fixtures; never overwrite corrupt payload; feature flags for rollout |
| AI asks for impossible data (equities trades) | capability gate returns reason; tool can still attach showing `UNAVAILABLE: venue streams no trade prints`; agent must say so |
| Arbitrary JS in model output | declarative-first; JS only via preview/Apply or explicit trust mode; closed CSP tokens; no trading/network/secrets permissions |

**Decisions required before Phase 4 lands (to be recorded as ADRs):**

1. D1: Sandbox substrate — sandboxed iframe with CSP (recommended) vs
   same-origin Worker with shadowed globals.
2. D2: Declarative-first activation rule — auto-activate tested declarative
   tools; gate JS tools behind preview/Apply (recommended) vs global trust mode.
3. D3: Where authoring evaluation lives — TS evaluator in browser vs Python
   canonical compute via analysis sandbox (recommended: closed TS evaluator for
   arrays + Python for heavy recipes, shared fixtures).
4. D4: Layout storage key migration (`charts_layout_v1` → `v2`) and whether
   templates are JDdS rows or workspace files (recommended: SystemConfig
   `charts_templates_v2` + local cache).
5. D5: Scope of read-only tools (no order placement in chart tools v1).

---

## 11. File map (new and touched)

New (TS):
`src/lib/chart/canvas/frame.ts`, `registry.ts`;
`src/lib/chart/tools/{manifest,catalog,data-bus,runtime,display-list,render-display-list,store,expression}.ts`;
`src/components/screens/charts/chart-tools-panel.tsx`, `chart-tool-card.tsx`,
`chart-tool-editor.tsx`, `chart-pane-header.tsx`;
`src/app/api/chart-tools/**`, `src/app/api/charts/state/route.ts`,
`src/app/api/orderflow/{stream,profile,tpo,tape,liquidations,depth-map}/route.ts`.

New (Python):
`python/harness/orderflow/{models,aggregate,tpo,poc,depth,heatmap,tape,runtime,router}.py`;
`python/harness/chart_tools/{__init__,manifest,validator,runtime,store,service,examples,tools,bootstrap}.py`;
`python/harness/routers/chart_tools.py`;
`python/tests/test_orderflow_*.py`, `test_chart_tools_*.py`.

Touched:
`src/lib/chart/canvas/{engine,renderer,geometry,scales}.ts`,
`src/components/chart/canvas-chart.tsx`,
`src/components/screens/charts/{charts-screen,charts-orderflow,charts-dom,charts-rails,charts-header}.tsx`,
`src/lib/charts/{layout,layout-store}.ts`, `src/lib/chart/indicators/registry.ts`,
`src/lib/chart/types.ts`, `src/lib/chart/orderflow/*`, `src/lib/orderflow/*`,
`src/app/api/orderflow/*`, `src/app/api/charts/layout/route.ts`,
`prisma/schema.prisma`, `python/harness/orderflow/*`,
`python/harness/{service,boot,agents,prompt_guides,main}.py`,
`python/harness/ui/{catalog,tools}.py` (catalog entries), `src/lib/icons.ts`,
`docs/charting-and-orderflow.md` (link/status), this plan, `docs/CHANGELOG.md`.

Tests to add/extend: `canvas/frame.test.ts`, `registry.test.ts`, layout v2
migration, indicator cache, orderflow parity fixtures (TS/Python), SSE
resume/subscription manager, chart tool manifest/validator/runtime/sandbox
refusal cases, contract test unavailable path, harness `chart_*` tool tests,
Charts UI render/attach/unavailable tests, perf benchmarks.
