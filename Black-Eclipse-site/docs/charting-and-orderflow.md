---
title: Charting & orderflow — what Eclipse has, what flowsurface proves, and how we build it
status: Current
last-verified: 2026-12-19
---

# Charting & orderflow

**Who this is for:** anyone adding charting or orderflow to Eclipse — the price
chart, footprints, volume profile, TPO, DOM/ladder, time & sales, the depth
heatmap, the indicator runtime, or the data that feeds them.

**The one rule:** a chart shows what the data says. A level, a delta, a POC or a
profile that the data cannot support is an `UNAVAILABLE` state, never a
plausible-looking bar.

This document is three things at once:

1. an inventory of **Eclipse's charting today**, with the seams a new engine
   must not break;
2. a deep, file-by-file analysis of **flowsurface**
   (<https://github.com/flowsurface-rs/flowsurface>, cloned at `main`,
   2026-11-30), an open-source native orderflow terminal, and **which of its
   methods transfer**;
3. a **build plan** for Eclipse: data contracts, renderer, engine placement,
   phases, and the licence boundary that decides what may be copied and what
   must be re-implemented.

Related: `docs/chart-engine.md` (the Python chat-chart engine),
`docs/charts-improvement-and-ai-tools-plan.md` (pane/layer registry, orderflow
data plane and AI-authored Chart Tool SDK),
`docs/DATA-FLOW.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md` (ADR-050).

---

## 0. Executive summary

Eclipse today has **two** charting paths and neither is an orderflow terminal:

| Path | Renderer | Data | Used for |
|---|---|---|---|
| **Eclipse Chart** (`src/lib/chart/`) | ECharts 6, canvas, `dataZoom` | OHLCV only (`/api/price-history`) | the app's live price chart, workspace panels, company detail |
| **Python chart engine** (`python/harness/charts/`) | Plotly figure (SVG) + matplotlib PNG | any series, incl. named `dataSource` / quant figures | chat answers, quant figure panels |

There is **no trade-level data in the vault**, no footprints, no profiles, no
DOM, no depth history, and no scripting runtime wired into the chart — only a
TypeScript registry of closed-form functions (`src/lib/chart/indicators/registry.ts`,
415 lines, 17 registered definitions) and no user-scripting runtime.

flowsurface proves a specific, coherent design for all of it. The parts worth
copying are not "draw more candles"; they are:

* a **unit-typed market core** (fixed-point `Price`/`Qty`/`PriceStep`, bar
  `Basis` = time or tick) so every number is rounded once, in one place;
* a **bar-relative coordinate system** (`HorizontalWorld`, `XAxis`) where zoom,
  pan, axis ticks, drawings and footprints all share one transform;
* **trade→bucket aggregation** as the single source of truth, with the
  footprint, POC/NPOC, delta, profiles, TPO and the CVD indicator all reading
  the same `KlineTrades`;
* **orderflow panels as first-class pane types** (footprint, historical-DOM
  heatmap, ladder, time & sales) in one resizable pane tree, not separate
  screens;
* an **incremental indicator runtime** with committed vs. working state,
  static warmup planning and a declarative presentation layer;
* **honest degradation** everywhere: missing trades ⇒ no footprint, missing
  depth ⇒ no heatmap, and the legend says which input is missing.

None of that requires Rust or a GPU. The pragmatic Eclipse build is:

* **ECharts for the chart shell** (already the app's renderer), with footprints
  and profiles drawn as **custom series** in the price pane;
* a **new Python `orderflow` package** for trade/depth ingestion, bucketing,
  profiles, TPO and session logic — the same place the app's other engines live
  (`python/harness/quant`, `python/harness/charts`);
* **JDdS tables** for trades and depth snapshots, so orderflow is replayable
  offline and the AI can query it;
* **Native engine indicators** as the indicator language (the Pine runtime was removed 2026-12-01),
  with flowsurface's presentation/warmup ideas applied to it — not a second
  DSL;
* **canvas overlay** for footprint text density, drawings and the heatmap only
  where ECharts stops scaling.

On top of that engine sits a **dedicated Charts page** in Terminal (under the
Agent, above Dashboard): one instrument, a resizable pane tree (price, volume,
indicators, footprint/profile), a studies/orderflow rail, templates and a
honest status bar. It is specified in §8 and is the surface every other chart in
the app inherits its UX from.

Orderflow is a **crypto-first** feature in Eclipse. Binance, Bybit, OKX,
Hyperliquid and MEXC (the adapters flowsurface ships, MIT-licensed) expose
public trades and depth without entitlement. Equities data at that granularity
is either paid or non-existent, so the UI must treat trade-level features as
capability-gated (`trades`, `directional_volume`, `depth`), exactly the way
flowsurface marks indicator inputs (`LANGUAGE.md`, capability gating).

---

## 1. Eclipse charting today (the system we must not break)

### 1.1 The provider seam

`src/lib/chart/types.ts` (503 lines) is the contract every chart surface shares:
`PriceBar`, `Timeframe`, `ChartType`, `ChartState`, `ChartProvider`,
`IndicatorDefinition`, the drawing types, and the market-structure result. The
widget only talks to `ChartProvider`; Eclipse and TradingView are swappable.

`EclipseChartProvider` (`src/lib/chart/providers/eclipse-provider.ts`, 748 lines)
is an ECharts implementation of that contract:

* panes are ECharts grids in one instance — main, volume, indicator panes;
* `dataZoom` start/end percent is persisted across re-renders, and the first
  load shows the last ~90 bars (`defaultZoom`, lines 128-134), TradingView-style;
* crosshair and visible range are published for **linked charts**, with echo
  suppression (`applyingExternal`) and an index→timestamp map (`barTimes`);
* live price is a dashed line + tag with a reserved 54 px right gutter;
* theme is read from `<html class="dark">` at paint time because a canvas cannot
  follow CSS variables (`chartChrome`, lines 41-75), and a `MutationObserver`
  repaints on scheme flips;
* compact mode for small workspace panels.

`ChartWidget` (`src/components/chart/chart-widget.tsx`, 1313 lines) owns the
toolbar, symbol/timeframe/type/provider state, the drawing manager, compare
overlays, the live-quote subscription (deduped through
`DataSubscriptionManager`), and a next-candle countdown that refreshes the
OHLCV exactly after a bar closes.

The Charts page (`charts-pane.tsx` + `charts-screen.tsx`) puts several of these
in resizable panes over an imperative canvas, so one crosshair move doesn't
re-render the page.

### 1.2 The indicator registry

`src/lib/chart/indicators/registry.ts` is a `Map<string, IndicatorDefinition>`
(415 lines). A definition is `{id, name, description, category, inputs[],
calculate(candles, settings)}` returning `IndicatorResult` — series aligned 1:1
to candle index plus optional ECharts `markLine`/`markArea`/`markPoint`.

Shipped: **nine** classic indicators (SMA/EMA/WMA, RSI, MACD, ATR, Bollinger,
VWAP, OBV) and **eight** Black-Eclipse market-structure layers (swings, BOS,
CHOCH, order blocks, FVG, liquidity, sessions, opening range) — 17 registered
definitions in total. The structure layers are computed by
`src/lib/chart/structure/engine.ts` (205 lines) and mapped to marks by
`src/lib/chart/structure/registry.ts`.

Properties, and limits, of this design:

* **full recompute per render** — `calculate()` maps the whole `PriceBar[]`;
* **no incremental state**, so a 5 000-bar chart re-runs every indicator on
  every palette change, resize or new bar;
* **no trade/depth inputs** — the input is a candle, so delta/CVD/footprint
  indicators are not expressible;
* **no user scripting** — every indicator is app code;
* **pane placement is a fraction of height**, not a resizable pane tree
  (`paneHeight: 0.22`).

The isolated Pine runtime was removed on 2026-12-01; its engine, routes, tools
and SDK methods are gone, so there is no external scripting runtime to wire into
the live chart. The native TypeScript registry is the indicator language.

### 1.3 Drawings, annotations, structure

* Drawings: 11 tool types (`src/lib/chart/drawings/tools.ts`), market-anchored
  `ChartPoint {time, price}` (never an index), persisted per symbol in
  localStorage, rendered by `src/components/chart/drawing-overlay.tsx` (203
  lines) over the ECharts canvas using `convertToPixel`/`convertFromPixel`.
* Annotations: persistent, source-or-opinion-gated notes stored by the Python
  runtime (`python/harness/charts/annotations.py`), drawn as ECharts
  `markLine`/`markArea`/`markPoint` (`src/lib/charts/annotations.ts`), with
  comment threads. This is the model to extend for orderflow objects —
  profiles and footprints should be annotatable the same way.

### 1.4 The data path (the real constraint)

```
/api/price-history ──> Yahoo chart (scraper) ──> SWR cache ──> SystemConfig
                   └─> PSX / Stooq / JDdS snapshot fallback
/api/quote         ──> live-quote TTL cache
python/harness/market/gateway.py ──> providers (yahoo, binance, polygon, …)
python/harness/market/streaming.py ──> MarketStreamManager (WS: binance, finnhub, polygon)
```

What exists:

* **OHLCV only** in the vault: `model Candles { symbol, timeframe, ts, o,h,l,c,v }`
  (`prisma/schema.prisma`). No trades, no depth, no ticks.
* The Python gateway already models the orderflow primitives:
  `OrderBookLevel`/`OrderBook` (bids, asks, spread, depths) and `TradeTape`
  (`python/harness/market/models.py`), and `get_orderbook()` / `get_trades()`
  (`gateway.py:619`, `gateway.py:631`) route to providers that declare
  `orderbook`/`trades` capabilities (`providers.py`: binance, polygon,
  hyperliquid, …).
* A **live stream manager** exists (`MarketStreamManager`, `streaming.py`, 539
  lines) with per-provider normalization (`normalize_binance_frame`), resubscribe
  and jittered reconnect. It has no durable sink and no UI consumer today.
* Freshness is a first-class contract: every payload carries
  `observationTime`/`retrievedAt`/`freshness` (`src/lib/chart/observation-freshness.ts`),
  and the header shows "stale" in amber rather than "live".

What is missing for orderflow: a **trade/depth store**, a **bucketing engine**,
a **resampler** (tick bars), and a **renderer**.

---

## 2. flowsurface: anatomy of an orderflow terminal

### 2.1 Shape of the codebase

Cloned at `main` on 2026-11-30. 221 Rust files, **110,672 lines**, four
workspace members:

| Crate | Files | Lines | Role | Licence |
|---|---:|---:|---|---|
| `indicator-engine/` | 26 | 18,536 | `.ind` language: lexer→parser→HIR→runtime | **Apache-2.0** |
| `exchange/` | 30 | 11,784 | venue adapters, WS, REST, units | **MIT** |
| `data/` | 58 | 23,044 | market data, aggregation, chart domains, config, layout | GPL-3.0 |
| `src/` (app) | 106 | 57,219 | iced UI: panes, widgets, screens, modals | GPL-3.0 |

(The exact per-directory split used for this analysis is reproduced in
Appendix A. `data/` and `src/` are GPL — see §6 before copying a line.)

**Provenance.** Cloned `https://github.com/flowsurface-rs/flowsurface.git` at
commit `48ecd310199bda6558248734f3931616bc81816c` (2026-11-29) with
`git clone --depth 1` into a scratch directory, then enumerated every `.rs`
file and line count (the 221/110,672 figures above are measured, not quoted),
read each crate's public types, constants and control flow, and traced the
load-bearing paths named in this document. No binary was run; the application
was not executed, so all behavioural claims are **static** observations of the
source. Where a claim depends on a constant or a function, the file and line are
cited so it can be checked.

Architectural layering, top to bottom:

```
src/screen/dashboard/pane/content/*   pane types (kline, heatmap, ladder, timesales)
src/widget/chart/*                    rendering + interaction (iced canvas / wgpu)
data/src/chart/*                      domains: series, composition, viewport, studies
data/src/aggr/*                       trade→bucket aggregation
indicator-engine/*                    indicator compile + incremental runtime
exchange/*                            venue I/O, unified units
```

The `Content` enum is the pane system: one dashboard holds a **pane tree**
(`data/src/layout/pane.rs`, 249 lines; `layout/presets.rs`) where each leaf is a
`Kline`, `Heatmap`, `Ladder` or `TimeAndSales` panel. Panes are split, resized,
dragged (`src/widget/column_drag.rs`), and persisted.

### 2.2 Units: every price rounded once

`exchange/src/unit/` (829 lines) defines `Price` (i64 ticks), `Qty`, `PriceStep`,
`UnixMs`. This is why the same `round_to_step` produces identical footprint bins
in the renderer, the POC and the indicator engine. Two binning rules exist on
purpose (`data/src/chart/kline/footprint.rs:131-157`):

* `add_trade_to_nearest_bin` — side-agnostic, ties round up. Used for
  footprints/OHLC, because a print is a print;
* `add_trade_to_side_bin` — sells floor, buys ceil. Used for the ladder, where
  the level a market order *aggressed* matters more than arithmetic symmetry.

Eclipse has no unit layer; all values are `number`. A footprint built on floats
will drift across zoom levels and disagree with the POC. The plan therefore
introduces a **tick-indexed integer price** in the orderflow package
(`priceToTicks(price, tickSize)`) and derives every bin from it.

### 2.3 The bar-relative coordinate system

`data/src/chart/kline/viewport.rs` (427 lines) is the piece most charting
products get wrong.

* `HorizontalWorld { spacing, offset }` — pixels per bar and a bar offset from
  the newest bar. `visible_window()` returns the first/last **unit** and the
  fractional right edge (lines 68-83).
* `WorldAxis { spacing, translation }` converts world↔screen
  (`world_to_screen`, `screen_to_world`, `screen_to_logical_index`).
* Zoom is **exponential around the cursor**
  (`zoom_around_screen`, lines 118-137): new spacing =
  `spacing · e^(delta/ZOOM_SENSITIVITY)` with `ZOOM_SENSITIVITY = 30`
  (`data/src/chart/axis.rs:11`), clamped to
  `[MIN_HORIZONTAL_SPACING_PX = 2, MAX_HORIZONTAL_SPACING_PX = 360]`
  (`DEFAULT = 5`). It then solves the new offset so the bar under the cursor
  stays under the cursor. There is no "zoom step" list and no snap.
  The wheel delta is normalised (`Pixels/40`, `delta = scroll/2`), and the
  anchor is the cursor when it is over the x-axis zone, else the latest bar if
  it is on screen (`widget/chart/kline/interaction/navigation.rs:14-70`,
  `298-315`).
* `XAxis` is either `Time { timeframe, anchor }` or `Tick { anchor }`. A bar's
  coordinate is `(bucket_start - anchor) / step` (time) or `anchor - index`
  (tick). Negative units mean history, positive means the future padding. This
  makes **right-hand space for the live bar free**, and makes tick bars and time
  bars share every downstream algorithm.
* `BarUnitWindow` maps global bar indices ↔ units
  (`index_range`, `output_range`) with `partition_point` — O(log n) windowing
  without copying the series.
* Y scale is `PanelYValueRange` + `YUnitRange`; `PrimaryViewportState` is
  `Auto` or `Manual { range }` with `disable()/set_range()/reset()/toggle()`
  (lines 449-503) — the exact state machine a "scroll to autoscale / drag the
  axis / double-click to reset" interaction needs.

Axis tick selection (`data/src/chart/ticks/x.rs`, 815 lines) is equally
transferable: per-timeframe candidate step tables (`M1_TIME_STEPS`,
`HOURLY_TIME_STEPS`, …), an `intraday_stride()` that thins a step to a multiple
of itself so labels stay ~10 characters apart *and* still divide the local day
(so a DST day doesn't produce alternating gaps), and `pick_closest()` which
scores each candidate by rendered pixel spacing against `width / budget`. The Y
counterpart (`ticks/y.rs`, 450 lines) does the same for price with a
`Y_LABEL_DENSITY`.

**What to copy:** the maths, not the Rust. Eclipse's ECharts `dataZoom` is a
percent window; it cannot express "N bars at 5 px, anchored at the live edge".
A footprint or profile needs the bar-unit transform to place text and bars. The
plan adopts `HorizontalWorld`/`XAxis` as a small TypeScript module
(`src/lib/chart/viewport.ts`) and drives ECharts from it on `dataZoom` events.

### 2.4 Aggregation: one bucket, many readers

`data/src/aggr/time.rs` (327 lines) is `TimeSeries<D: DataPoint>` with
`datapoints: BTreeMap<UnixMs, D>`.

* `insert_klines_report` distinguishes **tail append** from out-of-order
  rebuild (`OrderedChange::Tail { from } | Rebuild`, lines 26-29, 105-153), so a
  live bar update doesn't rebuild indicators over the whole history.
* `missing_kline_range` scans for holes with a 1,000,000 bucket cap — the
  integrity check that lets the UI say "there is a gap" instead of drawing
  through it.
* `insert_trades_existing_buckets_report` groups a trade buffer into per-bucket
  runs (`chunk_by` on `floor_to(interval)`), recomputes **only affected** POCs,
  and returns `previous_poc_prices` so naked-POC state can be repaired
  incrementally (lines 200-241).
* `suggest_trade_fetch_range` finds the last empty bucket, then the last trade
  before it and the first trade after it, and returns the exact fetch window —
  this is how "backfill what's visible" stays bounded.
* `change_tick_size` regroups every bucket from retained **exact-price**
  trades rather than re-downloading (`footprint.regroup`, lines 159-170).

`data/src/chart/kline/footprint.rs` (280 lines) is the orderflow core:

```rust
KlineTrades {
  trades: FxHashMap<Price, GroupedTrades>,   // binned
  exact_trades: FxHashMap<Price, GroupedTrades>, // retention for regrouping
  poc: Option<PointOfControl>,
}
GroupedTrades { buy_qty, sell_qty, buy_count, sell_count, first_time, last_time }
```

Derived on demand: `total_qty`, `delta_qty`, `max_cluster_qty(kind)`. POC is
"highest total volume, ties to the higher price" (`calculate_poc`, lines 203-228).

`ClusterKind` is the display taxonomy: `BidAsk`, `VolumeProfile`, `DeltaProfile`,
`Table`. `ClusterScaling` is `VisibleRange | Datapoint | Hybrid{weight}` —
i.e. whether a cell's bar length is normalised to the visible maximum, the
candle's own maximum, or a blend (`effective_qty`, lines 288-307). This one enum
is why flowsurface footprints look right at every zoom: without it, a quiet
candle next to a climax candle disappears entirely.

POC status (`poc.rs`, 239 lines) tracks **naked POC** lines: a POC becomes
`Naked` when the next profile opens without trading through it, and `Filled{at}`
when a later bar's range covers it. `NakedPocIndex` is price→bars and
`poc_lines_by_end` is end→bars, so both "which naked POCs did this bar fill" and
"which lines extend to the right edge" are O(log n). This is a genuinely
differentiating feature and cheap to port.

### 2.5 Candlestick composition: layers, not a fixed chart

`data/src/chart/kline/composition.rs` (1,774 lines) is a small scene graph:

* `PanelId::{Main, Aux(uuid)}` — auxiliary panes are stable UUIDs derived from
  the indicator id and slot (`stable_hash`), so persistence survives reloads.
* `LayerId(u32)`, `PanelPresentation::{Plot, Table}`, `LayerPurpose::{Plot,
  TableBinding}`.
* `MarkKind`: `Candle | Bar(BarMode) | Line | StepLine | Area | Point | Cross |
  Segment | HorizontalLevel`, with compatibility tables
  (`supports_mark(data_kind, mark)`, `resolve_mark_for_data_kind`) that **repair**
  an impossible mark to the data's default instead of drawing nothing.
* `LayerDataKind`: `Ohlc | Scalar | Histogram | Range`.
* `PanelScaleMode`: `Absolute | FitVisible | FitVisibleIncludeZero |
  Logarithmic | PercentFromBase` — including per-series percent rebasing.

The renderer (`src/widget/chart/kline/presentation.rs`, 1,784 lines) resolves
each indicator output into `ResolvedIndicatorLayer` with a status:

```
Available | Loading | Fallback { selected, effective, required_input }
| IndicatorUnavailable { message } | PresentationUnavailable { message }
```

A missing input (say, trades for a delta indicator) doesn't blank the pane: the
mark **falls back** to a drawable one and the legend says which input is
missing. That is the honesty pattern Eclipse already uses for data freshness —
reuse it here.

### 2.6 Painting and footprint legibility

`src/widget/chart/kline/painting/marks.rs` (2,028 lines) + `footprint.rs`
(1,287 lines) contain the numbers that make dense orderflow readable:

| Rule | Constant |
|---|---|
| Footprint text hidden below this character width | `FOOTPRINT_TEXT_MIN_WIDTH_CHARS = 4` |
| Smallest footprint text | `FOOTPRINT_TEXT_MIN_SIZE_PX = 5.0` |
| Text size step as rows shrink | `FOOTPRINT_TEXT_SIZE_STEP_PX = 1.0` |
| Text insets | 2 px horizontal, 1 px vertical |
| Table text minimum column / row | 48 px / 9 px |
| Dashed / dotted strokes | `[8,5]` / `[1,4]` |
| Price rows coalesced when a tick is sub-pixel | `coalesce_price_rows` (`PixelRows`) |

Footprint rows are drawn **per price**, with the bar length normalised by the
active `ClusterScaling`; BidAsk splits the cell into sell (left) / buy (right)
halves; VolumeProfile draws one bar; DeltaProfile draws a signed bar from the
cell centre; Table draws two numbers.

More precisely, `FootprintColumnLayout` (`footprint.rs:289-335`) reserves
`spacing − 4 px`, optional imbalance lanes of `8%` width clamped to 1–3 px when
the column is ≥ 12 px wide, `2%` gaps clamped to 0.5–1.5 px, and splits the rest
50/50 into sell/buy. Bid/ask bars grow `qty/max` with a minimum of one row
height; sell is right-aligned in its lane, buy left-aligned; alpha is 1.0 when
numbers are shown and 0.25 when they are not.

Imbalance is **diagonal**, not adjacent (`footprint.rs:206-265`): a sell cell is
flagged when `sell(price) > buy(price + 1 tick)·(100+threshold)/100`, a buy cell
when `buy(price) > sell(price − 1 tick)·…`, strict `>`, with `ignore_zeros`
(default true). `threshold_percent` defaults to 200 (`data/.../kline.rs:78`).

When a tick is sub-pixel at both domain ends, exact rows are replaced by
**coalesced pixel rows** (`PixelRows`, `footprint.rs:24-135`): a dense array of
`(buy,sell)` buckets at `1/devicePixelRatio` logical px, tracked by a touched
list. Coalesced rows draw **no text and no imbalance lanes** — the honest
degradation instead of unreadable glyphs.

Candle geometry is deliberate (`marks.rs:2076-2104`): for `2.5 ≤ spacing ≤ 4`
the body is `floor(3·ratio)` physical px; otherwise
`body = floor(spacing·coeff·ratio)` with
`coeff = 1 − 0.2·atan(max(spacing,4)−4)/(π/2)`, clamped to
`[1, floor(spacing·ratio)]`; the wick is `floor(ratio)` and body parity is
adjusted to match. Wick alpha is 0.85. A sub-pixel bar is **dropped**, never
smeared (`max_x − min_x < min_size`). Lines are snapped to the physical grid
(`snap_indicator_line_points`), odd-width strokes centred on half-pixels, and
spans forced to at least one physical pixel (`painting.rs:384-562`) so a 1 px
stroke never disappears on a HiDPI screen.

### 2.7 Interaction: one gesture state machine

`src/widget/chart/kline/interaction.rs` (602 lines) + `navigation.rs` (306):

* `CursorTarget` is the hit-test result: `Plot(i)`, `Splitter(i)`, `YAxis(i)`,
  `PanelXAxis(i)`, `BottomXAxis`, `PanelControl`, `CornerControl`, `Legend`,
  `Drawing`, `StudyObject`, `Outside`, plus `ActiveDrag/ActivePan`.
* `DragAction` unifies splitter drag, y-axis scale drag, x-axis scale drag, pan,
  marquee, drawing edit and study-object drag. Each declares
  `active_outside_bounds()`, `cursor_appearance()` and
  `selection_disposition()` — so a drag that leaves the pane keeps working and
  only the right gestures clear the selection.
* `SceneActivity::{Idle, Pan, Drag}` throttles expensive recomputation: while
  panning, only overlays rebuild; the full rebuild is **debounced 250 ms**
  after input (heatmap: `REBUILD_DEBOUNCE_MS = 250`, `view.rs`).
* Rendering is explicitly scheduled (`RenderScheduler`, `painting.rs`) so input
  never queues more than one redraw per frame: `RenderRequest`
  `None < Interaction < All`, full redraws capped at `33,333 µs` (~30 Hz), and
  hover-only changes repaint just the two interaction layers + chrome.
* A press becomes a drag only after `DRAG_THRESHOLD_PX = 5.0` Manhattan
  distance (`interaction.rs:276-465`). Double-click on the y-axis resets the
  Y viewport; double-click on the x-axis restores `spacing = 5, offset = 0`
  (`navigation.rs:95-119`). Wheel zoom is clamped to ±6 notches per event; drag
  scale is `0.1/px` on y and `0.0333/px` on x.
* **Autoscroll to live is implicit**, not a flag: the window is
  `data_max_x + offset`, so with `offset = 0` new bars push the view forward,
  and panning writes a non-zero offset (`viewport.rs:68-83`).
* Y scaling cycles `Absolute → Logarithmic → PercentFromBase` from a corner
  control, with `A` toggling autoscale. Log engages only when both autoscaled
  ends are > 0; percent anchors on the first visible close and pads the domain
  by 5%; autoscale pads by `ceil(span·5/100)` (or `value/200` for a flat
  series) plus half a footprint tick, and extra rows
  `ceil(4·span/height)` when footprints are visible (`scene/domain.rs`).

**What to copy:** the *taxonomy*, not the code. Our `DrawingController`
currently owns pointer handling; footprint text hit-testing, pane splitters and
axis drags will fight it unless there is one gesture arbiter.

### 2.8 Studies: TPO, volume profile, big trades

`data/src/chart/kline/studies.rs` (673 lines) + `studies/tpo.rs` (1,022) +
`studies/volume_profile.rs` (596) + `studies/big_trades.rs` (152):

* **Two sources, one pane.** A pane uses either *candle-based* (lower-timeframe
  klines) or *trade-based* studies — never both. Candle-based profiles spread a
  candle's volume evenly across its high/low and infer side from
  `close >= open`; the source timeframe is `1m` up to a 2h chart, `3m` up to
  4h, `5m` up to 12h, and `15m` above that (README). The README and UI say it is
  an approximation; trade-based uses prints and is marked as the precise source.
* **TPO** anchors are UTC; the initial balance is the first hour from the
  profile start (first hour of the week/month for weekly/monthly); letters are
  30-minute periods by default (`DEFAULT_TPO_LETTER_PERIOD=M30`, labels `A–Z
  a–z`), value area is `ceil(total·70/100)` expanded outward from the POC row
  with ties to the nearer side (clamped `MIN/MAX_TPO_VALUE_AREA_PERCENT`);
  single prints are tracked; profile start/end can be edited (split/merge/move,
  hit band `TPO_BOUNDARY_HIT_PX = 7`, snapped to the chart timeframe).
* **Volume profile** supports visible-range, recurring (per session/day/week,
  `VolumeProfileSchedule`, minimum interval `4×` the chart basis), and anchored
  distributions. The visible-range profile is cached on
  `(sourceRevision, ticker, basis, earliest, latest, tickSize)`; default width
  is 20% of the plot (5–100%), bars are `total/max_qty`, sell/positive split
  within the row, pixel-coalesced like footprints.
* **Big trades** filters on **quote-currency notional** (not base qty). Cells
  merge `ceil(16/spacing)` columns and coarsen rows until each is ≥ 16 px; each
  cell keeps its largest trade as the ring anchor; radius
  `0.25·cell_w` (min `0.5·cell_h`) clamped 3–24 px, optionally
  `sqrt(notional/max)` mapped over `0.4 + 0.6n`, capped at 2,048 groups sorted
  by notional.

The lesson: profiles are **derived views over trades**, not data. Store trades
once; recompute profiles for the visible range.

### 2.9 Historical DOM heatmap (the hardest panel)

Two stores plus a GPU ring:

* `HistoricalDepth` = `BTreeMap<Price, Vec<OrderRun>>`, `OrderRun { start,
  until, qty, is_bid }`. Ingestion (`insert_latest_depth`) rejects stale
  snapshots, floors to the aggregation bucket and reports `Gap`. `update_price_level`
  extends the last run in place when side and qty are unchanged; a qty change
  truncates and pushes. **Run-length encoding is the memory strategy**: a stable
  book costs one run per level, not one row per snapshot.
* Trades are bucketed separately (`TimeSeries<HeatmapDataPoint>` with
  `grouped_trades: Box<[GroupedTrade]>` sorted by `(side, price)` so a datapoint
  is one compact vector).
* `GridRing` (`scene/depth_grid.rs`) is the GPU-facing grid: `bid/ask: Vec<u32>`
  of `tex_w × tex_h`, `GRID_HORIZON_BUCKETS = 4800`, `GRID_TEX_H = 2048`,
  `tex_w = next_power_of_two(horizon)` (8192), plus block maxima for
  downsampling. Quantities are scaled to `u32` by `1/min_qty`. Columns are ring
  buffers (`(latest + rel) & (tex_w-1)`); `advance_and_fill_columns` copies the
  previous column into skipped buckets; `clear_column` then `max`-merge per
  cell, so a bucket holds its latest snapshot, not an average.
* Colour is **linear**, not log: `t = qty/max_depth`, `alpha = 0.01 + t·0.98`,
  with `max_depth` normalised to the **visible window** (cached, throttled to
  100 ms while interacting). Bid/ask use `success/danger.strong`.
* Uploads are dirty-column batches, falling back to a full upload past
  `tex_w/32 = 256` dirty columns. CPU history is pruned to `tex_w × aggr`.
* Overlays: depth profile bars (≤160 px), volume strip (10% height), volume
  profile (10% width), trades as instanced circles whose radius maps
  `qty/max_qty` to 1.5–25 px, and a crosshair tooltip sampling a 3×4
  neighbourhood.

**Eclipse does not need wgpu for v1.** A 200-column × 120-row canvas heatmap is
16k cells — trivially drawable with `fillRect` on a `Canvas2D` at 60 fps, and the
same RLE store serves a lower-resolution canvas first. The important copyable
decisions are: RLE depth, per-bucket latest snapshot, visible-window
normalisation, and the debounced rebuild.

### 2.10 Ladder and time & sales

* Ladder (`data/src/panel/ladder.rs`, 378; `content/ladder.rs`, 823): five
  columns `[bidQty][sellQty][price][buyQty][askQty]`, 16 px rows, price column
  sized from monospace advance `0.62`, bar alpha 0.20 (depth) / 0.30 (trades),
  scaled to the **visible** max. Grouping is a full rebuild per snapshot (cheap
  at ladder size). `ChaseTracker` is a three-state machine
  (Idle→Chasing→Fading) that draws the best-price trail as a 2 px line + 4 px
  disc, alpha `1 − 1/(1+n)` over consecutive same-direction moves, fading by
  `base/(1+steps)`, reset below `0.15`, with a 200 ms gap reset. Trade retention
  is 8 minutes, pruning with 10% slack.
* Time & sales (`data/src/panel/timesales.rs`, 282; `content/timesales.rs`,
  680): a `VecDeque<TapeTrade>` of 120 s, one row per print (no grouping),
  notional-based filtering when multiple tickers are merged, a stacked
  buy/sell bar (Compact 8 px / Full 18 px) with count/volume/average-size
  modes, pause-on-scroll that diverts new prints into a buffer and rebuilds on
  return, and `merge_into` for multi-ticker ordered merge.
* Repaint pacing is per content: 250 ms for kline, **100 ms for ladder and
  tape**, every frame for the heatmap.

### 2.11 The indicator engine (Apache-2.0 — the one component we may vendor)

`indicator-engine/` is a complete little language:

* `language(1)` header; `indicator(...)` metadata (id, `max_bars_back`,
  `sourceable`, `optional_trades`, `bases`); `display(view/attachment)`;
  `format(precision/axis_labels/…)`.
* Statements: bindings, `state`/`var`, `:=`, destructuring, `if/else`,
  `while`, `for`, `break/continue/return`; `series[n]` history indexing.
* Intrinsics (`intrinsic.rs:280-515`): `ta.sma|ema|rma|rsi|vwma|highest|lowest|
  pivothigh|pivotlow|cum|stdev|dev|highestbars|lowestbars|tr|avwap|
  previous_when`, `math.*`, `nz/na/coalesce/select`, `str.tostring`,
  `color.*`, `array.*`, `record.*`. `select`/`coalesce` lower to lazy HIR nodes.
* **TA scheduling validation**: a stateful intrinsic inside a loop, a
  bar-dependent branch or a short-circuit is a compile error — "stateful TA must
  execute once per bar".
* Compile pipeline: lexer → AST → HIR (arena, typed) → post-passes
  (history-source validation, recursion rejection, `max_bars_back` clamp, input
  validation, default style/layer generation, presentation validation,
  `resolve_fixed_expressions` for compile-time-known window lengths).
* Execution: `CommittedState` + `WorkingState`; `evaluate_frame` resets working
  from committed by **Arc clone (copy-on-write)**, seeds series slots from the
  frame, executes, materialises `Na` for every declared output, and only
  `commit`s on a closed bar. `preview_open` runs the same path with
  `previewing=true` and never commits. So an open bar is always transactional.
* **Warmup planning**: `warmup_bars` statically sums history offsets and window
  lengths (`max(history) + Σ(window+preceding)`, capped at 5,000), and
  `anchor_start` resolves the UTC anchor for anchored VWAP. The host can
  prefetch exactly what is needed.
* **Resource metering**: every expression charges work; copies, scans, string
  bytes and collection elements are weighted. `untrusted()` limits: 250k work,
  depth 64, 16 MiB heap, 25k elements, 4k output items, 64 KiB strings;
  breach ⇒ the instance quarantines itself permanently.
* Output binding is by **string id**; the compiler emits the presentation
  (`channel → pane/data_kind/mark/axis`) and validates mark↔data-kind
  compatibility, so the renderer never infers a mark from data.

**This is the strongest candidate for direct reuse.** It is Apache-2.0, it is a
library (no UI), and its pane/layer/warmup/metering model is exactly what
Eclipse's registry lacks. Two integration options are costed in §4.6.

### 2.12 Market data plumbing (MIT adapter crate)

* `exchange/src/adapter/` — one module per venue (`binance`, `bybit`,
  `hyperliquid`, `okex`, `mexc`) with `fetch.rs` (REST history, symbol metadata,
  open interest) and `stream.rs` (WS multiplexing, subscription diffing,
  reconnect). There is **no `dyn` adapter**: `AdapterHandles` holds five
  `Option<Handle>` fields and every call is a `match` on `Venue`
  (`adapter/client.rs:20-26, 98-129`) — adding a venue is a compile-checked
  edit, not a plugin registration.
* **Fixed point everywhere.** `Price` is `i64` at `ATOMIC_SCALE = 11`
  (`unit/price.rs:7-15`); `Qty` is `i64` at `QTY_SCALE = 8`
  (`unit/qty.rs:41-49`); `PriceStep` sits on the same scale. Rounding is integer
  half-away-from-zero in `u64` so saturation cannot overflow. `Kline::new`
  rounds O/H/L/C to the min tick; order-book levels do too. `Ticker` is
  **56 inline bytes** (`[u8;28]` + venue + display), `Copy + Hash`, no heap.
  Inverse perps normalise quantity to quote units with `contract_size`
  (`qty.rs:227-317`).
* **One serialized REST worker per venue** (`adapter/http.rs:299-489`): an
  mpsc(128) command queue with `oneshot` replies, and the rate limiter inside
  the worker task so it needs no mutex. `FixedWindowBucket` +
  `DynamicBucket` prefer the server-reported weight: Binance spot 6000 / perps
  2400 per 60 s with a 3% buffer and exit on 429 **and** 418; Bybit 600/5 s;
  OKX 20/2 s; Hyperliquid 1200/60 s; MEXC 10/2 s.
* **One socket per stream chunk, not per venue**: up to 100 trade tickers or
  100 kline streams per socket; depth gets one socket per ticker
  (`adapter/client.rs:16-17`, `screen/dashboard.rs:1170-1205`). Events go to a
  bounded 512 channel and `try_send` failures are **dropped on purpose** —
  market data must never back-pressure the socket.
* **Reconnect** is `500 ms` doubling to `30 s`, ±25% jitter, reset only on a
  real payload (`ws.rs:937-968`); timeouts are TLS 10 s / WS 15 s / TCP 10 s;
  silence timeouts are venue-specific (Binance 45 s spot, 240 s perp).
* **Batching**: an adapter tick of `33,333 µs` collapses every trade per ticker
  into one event; `MAX_DRAIN_PER_TICK = 256` bounds catch-up so a burst cannot
  starve the tick (`ws.rs:42, 146, 997-1022`).
* `data/src/chart/kline/fetch_plan.rs` (297 lines) turns a visible window +
  history requirements into batched REST ranges. `DEFAULT_FETCH_BARS = 500`;
  the base span is `max(500, visible + warmup)`, comparisons `max(500, visible)`.
  Pages stream into the UI as they land rather than being collected first
  (`connector/fetcher.rs:468-556`); klines paginate by `next_from` with a
  hard error if the cursor stalls or overshoots; trade pages advance to
  `last_ts + 1` with a 400k row cap.
* Historical trades come from three modes (README): **Off**, **Exchange**
  (Binance `data.binance.vision` daily archives, disk-cached, + paginated REST),
  **Server** (`GET /trades.arrow` from a DuckDB collector). This is the pattern
  Eclipse needs: **archive first, REST to fill the gap, live WS on top**.

### 2.13 Persistence and layout (what a terminal must remember)

* One JSON file, `saved-state.json`, written **atomically** (temp file,
  `sync_all`, rename); a parse failure renames it to `*_old.json` and boots
  defaults (`data/src/lib.rs:38-147`).
* `State` holds the layout manager, theme (built-in name or a serialised custom
  palette), window, timezone, sidebar, scale factor (clamped 0.8–1.5), audio,
  network, quote-currency mode, metadata cache and boot settings; the whole
  struct is `#[serde(default)]` so unknown/missing fields degrade instead of
  failing (`config/state.rs`).
* Layout is a recursive `Pane::Split { axis, ratio, a, b }` tree with
  `KlineChart | ShaderHeatmap | TimeAndSales | Ladder | Starter` leaves and link
  groups `A–I`. Migration is structural: anything that fails to parse becomes a
  `Starter` pane while salvaging the link group (`layout/dashboard.rs:56-85`).
* Pane presets are a `Library` of `ChartPreset` with UUID ids, unique names
  (≤ 20 chars), and explicit create/rename/delete commands.
* Secrets never hit disk: the server auth token is `#[serde(skip)]`, proxy auth
  is stripped by `for_persistence`, and both live in the OS keychain.
* Market metadata has its own cache file with **per-venue** `last_updated` (one
  bad venue cannot mask another), 24 h max age, an in-flight set, and
  "fresh wins, cache only if not older" ingestion; corrupt caches are
  quarantined (`metadata.rs:12-215, 290-300`).

### 2.14 Drawings and legend (fewer tools, deeper behaviour)

flowsurface ships **six** tools — Cursor, Trendline, Horizontal line, Vertical
line, Box, Measure — against our eleven. The difference is behavioural:

* every object stores **market anchors** `(panel_id, DrawingX::Time|Tick,
  YUnit)`, resolved through the scene each frame (`data/.../drawing.rs:101-158`),
  so it is zoom/scale invariant and survives a tick-size change;
* **magnet** snaps y to the nearest of O/H/L/C for candle-like marks and to the
  close for line marks at the bar under the cursor, enabled per-tool or with Cmd
  (`drawing.rs:260-301`); 
* hit testing is handles first (8 px radius), then the body at a 7 px tolerance,
  with handle priority over body; trendline segments are clipped to the plot and
  boxes normalise either drag direction (`drawing.rs:355-409, 699-760`);
* Cmd+drag is a **marquee** that selects intersecting drawings on release.

The legend is equally specific: 12 px text, 7.68 px character width, 18 px rows;
`SYMBOL O … H … L … C … ±x.xx%` in the candle colour with dimmed field labels,
values following the hovered bar (or the latest when "always visible"), hidden
rows at alpha 0.45, and comparison rows rebased to the first visible close
(`chrome/legend.rs:839-1015`). Axis badges are pre-rendered per timer-length
variant so a ticking countdown never triggers a layout pass.

### 2.15 What NOT to copy (and why)

An honest analysis has to say where flowsurface's choices fit a native,
single-user iced terminal and do not fit Eclipse:

* **The GPL boundary.** The strongest reason not to port the app crate: it is
  GPL-3.0. Any line-for-line translation is a derivative work. Everything in
  §2 must be treated as a description of behaviour, then implemented
  independently.
* **`dyn`-less venue dispatch.** Five `Option<Handle>` fields and `match Venue`
  everywhere means a venue cannot be added by a plugin or by the user's MCP
  server. Eclipse's provider registry (capability strings, `MarketDataGateway`)
  is the better seam — keep it and add an orderflow capability to it.
* **Global mutable display unit.** `Qty` display unit is a process-global
  `AtomicU8` (`unit/qty.rs:23-35`). In a window with several charts of different
  instruments that is a footgun; per-instrument configuration is safer.
* **Drop-on-full market data.** Correct for a live terminal (`try_send` drops),
  wrong for Eclipse: ticks must reach the vault. Our collector needs a bounded
  queue with a **durable spill** (SQLite batch insert) and an explicit
  `droppedTicks` counter in the payload, never silent loss.
* **Full ladder regrouping per snapshot.** `regroup_from_raw` rebuilds the whole
  book every depth update; fine for 50 levels at 100 ms, not for a heatmap. We
  use RLE for history and rebuild only the visible ladder.
* **A ~134 MB GPU ring per heatmap pane.** `8192 × 2048 × 2 sides × 4 bytes`
  is a native app's budget, not a desktop app that also runs a Python agent.
  Eclipse's Canvas2D grid is bounded (≤ 250 × 250 cells) and normalises per
  visible window; the RLE store keeps the full history on the Python side.
* **Immediate-mode scene rebuild.** iced rebuilds a retained scene from the
  domain on revision changes; React + ECharts should instead memoise the
  `custom` series data by `(dataRevision, viewport, tickSize)` and replace only
  the arrays. Both achieve "one redraw per frame"; ours must also not
  reallocate 30k cell objects per frame.
* **Candle-based profiles without a loud label.** flowsurface documents the
  approximation in the README, but a chart screenshot travels without the
  README. Eclipse must put `derived from candle aggregates` in the legend and
  mark the object `isDerived` on the wire (the same rule as `dataStatus`
  elsewhere).
* **Tick bars as a first-class basis everywhere.** `Basis::Tick` is threaded
  through viewports, axes, persistence and studies, and some paths still
  `unimplemented!()` (`heatmap.rs:129-132`). We should ship time bars + tick
  aggregation in the engine, but expose tick **bars** only after the data
  pipeline can build them server-side without gaps.

---

## 3. Capability matrix — flowsurface vs. Eclipse

| Capability | flowsurface | Eclipse today | Gap to close |
|---|---|---|---|
| Candles/OHLC/line/area | ✅ | ✅ ECharts | — |
| Bar-relative viewport (px/bar, exp zoom, tick bars) | ✅ | ❌ percent `dataZoom` | new `viewport.ts`, drive ECharts |
| Time-axis tick algorithm | ✅ | ECharts default | port `ticks/x` rules |
| Indicator panes (resizable tree) | ✅ | ✅ fixed grids | pane tree + height state |
| Scriptable indicators | ✅ `.ind` | ❌ (Pine removed 2026-12-01) | native registry with warmup/preview |
| Trade input (delta/CVD) | ✅ | ❌ | trade store + capability gate |
| Footprint clusters | ✅ 4 kinds, 3 scaling | ❌ | Python bucketer + custom series |
| POC / naked POC | ✅ | ❌ | profile engine |
| Volume profile (session/anchor/visible) | ✅ | ❌ | profile engine |
| TPO / initial balance | ✅ | ❌ | profile engine |
| Big trades (notional) | ✅ | ❌ | tape engine |
| Historical DOM heatmap | ✅ GPU | ❌ | RLE store + Canvas2D |
| Ladder / DOM | ✅ | ❌ | panel |
| Time & sales | ✅ | ❌ | panel |
| Multi-ticker merge | ✅ | ❌ | merge helper |
| Linked crosshair/range | ❌ | ✅ | keep |
| Drawing tools | ✅ | ✅ | add orderflow anchors |
| Themes/palettes | ✅ | ✅ | keep |
| Persistence (layouts/presets) | ✅ | ⚠️ localStorage | JDdS-backed profiles |

---

## 4. The Eclipse build

### 4.1 Principles

1. **One data truth.** Trades and depth are stored once, in JDdS, and every
   derived object (footprint, profile, delta, heatmap cell) is a pure function
   of them. No panel computes its own bins.
2. **The engine is Python.** Aggregation, profiles, TPO, session logic and
   indicator evaluation live in `python/harness/` next to `quant/` and
   `charts/`. The browser renders and interacts; it does not re-derive numbers.
3. **ECharts stays the shell.** Candles, lines, volume, panes and zoom remain
   ECharts. Footprints/profiles are **custom series** in the price grid;
   the heatmap is a dedicated Canvas2D surface; the ladder and tape are DOM
   lists (they are text, not graphics).
4. **Capability gates, not guesses.** A panel declares the inputs it needs
   (`trades`, `depth`, `directional_volume`). Missing input renders the legend's
   `UNAVAILABLE` reason, exactly like `indicator_input_available_at` in
   flowsurface and our own freshness contract.
5. **Truthful tick sizes.** Prices are integers in ticks for every derived
   value; the float price is for display.

**Decision record.** This plan changes the data model (trade/depth storage) and
puts a new engine beside `quant/` and `charts/`, so it needs an ADR before P0
lands. ADR-050 governs the *chat* chart engine and does not cover a live
orderflow terminal; the ADR should state the engine placement, the JDdS
retention policy, the capability gates and the licence boundary in §6.

### 4.2 Data model (new, additive)

```
prisma/schema.prisma   (appended — one schema file is the repo's convention)

model TradeTick {
  id        Int      @id @default(autoincrement())
  symbol    String
  venue     String   // binance | bybit | okx | hyperliquid | mexc | …
  ts        DateTime // exchange trade time
  price     Float
  qty       Float
  side      String   // buy | sell  (taker side)
  tradeId   String?  // venue id for dedupe
  @@index([symbol, venue, ts])
  @@index([venue, symbol, tradeId])
}

model DepthSnapshot {
  id        Int      @id @default(autoincrement())
  symbol    String
  venue     String
  ts        DateTime
  bids      String   // JSON [[price, qty], …] capped at N levels
  asks      String
  @@index([symbol, venue, ts])
}

// Orderflow annotations reuse the existing ChartAnnotation store (symbol +
// timeframe, source-or-opinion); no second note model is added.
```

Rules:

* **Crypto-first.** Equities keep the daily/intraday OHLCV path. A symbol with no
  `TradeTick` rows simply has the orderflow capability off.
* **Retention is explicit.** `TradeTick` grows fast (a liquid perp prints
  thousands of trades per minute). Ship a retention policy (`N` days by venue,
  default 7) and a roll-up job: per-minute aggregates (`buyQty`, `sellQty`,
  `count`, `vwap`, `high`, `low`) kept forever, raw ticks pruned. Footprints
  older than the raw window render from minute aggregates with a `derived`
  badge — never silently as if they were prints.
* **Depth is sampled, not stored per update.** One snapshot per aggregation
  bucket (the RLE store in `HistoricalDepth` is a *view* rebuilt from samples;
  we don't need to persist the runs).

### 4.3 Python package `python/harness/orderflow/`

```
models.py       Trade, DepthLevel, BucketSpec, Footprint, Profile, TpoProfile
units.py        PriceTicks (int), PriceStep, qty scaling, round/floor/ceil by side
aggregate.py    TimeBucket + TickBucket; trade→bucket; kline→bucket (candle path)
footprint.py    binned clusters, delta, POC, imbalance, ClusterScaling
profile.py      visible-range / session / anchored volume profile, value area
tpo.py          TPO rows, letters, initial balance, single prints
poc.py          naked-POC tracker (price→bars, end→bars)
depth.py        RLE order-book history, depth-at(time), per-bucket latest
heatmap.py      grid builder + visible-window normalisation
tape.py         big-trade filter (notional), time & sales windows, multi-merge
runtime.py      capability resolution + honest refusals
router.py       FastAPI routes (below)
```

**Reference implementation already in the tree.**
`src/lib/chart/orderflow/` (`units.ts`, `footprint.ts`, `profile.ts`, 21 unit
tests in `orderflow.test.ts`) is the TypeScript twin of the arithmetic above:
tick-safe rounding, nearest-vs-side binning, footprint columns with POC/delta
and per-kind maxima, cluster scaling, diagonal imbalance, volume profile with
value area, and the naked-POC lifecycle. It is deliberately pure and
framework-free so the Python port can be tested against the same fixtures —
**the Python engine and the browser must produce identical numbers**, and that
module is the executable definition of "identical".

Every function is pure and takes explicit `tick_size`, `bucket_ms` and side
rules — the three inputs that decide whether two panels agree.

### 4.4 HTTP contract (front door)

```
GET  /orderflow/capabilities?symbol=&venue=       -> { trades, depth, granularity }
GET  /orderflow/footprints?symbol=&venue=&tf=&from=&to=&priceStep=&source=trades|klines
     -> { buckets:[{ts, levels:[{price, buy, sell, buyCount, sellCount}],
                    poc, delta, maxCluster}], session, derived }
GET  /orderflow/profile?symbol=&venue=&from=&to=&mode=visible|session|anchored&anchor=
     -> { levels:[{price, buy, sell}], poc, valueArea:{low,high,vah,val}, source }
GET  /orderflow/tpo?symbol=&venue=&sessionStart=&initialBalanceMin=
GET  /orderflow/depth?symbol=&venue=&from=&to=&bucketMs=&priceStep=
GET  /orderflow/heatmap?…&maxCols=&maxRows=        -> downsampled grid + maxima
GET  /orderflow/tape?symbol=&venue=&limit=&minNotional=
POST /orderflow/ingest (operator)                  -> backfill job
```

The browser never receives a raw trade stream for charting; it receives
**buckets**. Live updates arrive over the existing SSE/WS pattern with the last
bucket replaced, not appended twice: the client applies `upsert` by `(bucket,
price)`.

### 4.5 Renderer plan

**Price pane.** Keep ECharts. Add:

* a **custom series** (`type: 'custom'`) per footprint column set: `renderItem`
  draws cell rectangles and returns `{type:'text'}` children for values, using
  `api.coord([ts, price])` so pan/zoom is free. Text is emitted only when the
  computed cell height ≥ `FOOTPRINT_TEXT_MIN_SIZE_PX` and width ≥ 4 characters
  — the density rule from §2.6;
* profile overlays as `custom` series anchored to the right/left edge or a
  session range;
* POC/NPOC as `markLine` with end-capped styling; imbalance as cell
  background/border;
* drawings unchanged (they already use `convertToPixel`).

**Heatmap.** A dedicated `<canvas>` bound to the same bar-unit x-axis as the
chart, painted with `Canvas2D`: one `fillRect` per non-zero cell, colour
`rgba(up/down, alpha)` from a per-cell alpha LUT, visible-window max
normalisation, dirty-column redraw, and device-pixel-ratio scaling. If a
symbol's grid exceeds ~250×250 cells, downsample by `max` before painting (the
flowsurface block-max idea, CPU-side).

**Ladder / tape.** Plain React lists with `content-visibility: auto`,
`transform`-based scroll and a windowed row range. 100 ms repaint cap; pause on
scroll for the tape.

**Panes.** Introduce a `ChartPanes` component: a vertical stack of
`{id, kind, height, collapsed}` with a drag splitter, persisted per chart.
The existing `panes` field in `ChartState` is the seam — extend it with
`kind: 'main'|'volume'|'indicator'|'footprint'|'heatmap'|'ladder'|'tape'`.

### 4.6 Indicator runtime: two options

| Option | What | Cost | Risk |
|---|---|---|---|
| **A. Extend the TS registry** | add trade-aware inputs, incremental cache, warmup | low | re-implements a language eventually |
| **C. Vendor `indicator-engine`** | Apache-2.0 Rust library; expose as a sidecar binary/CLI with JSON I/O | high | a third language in the product |

**Recommendation: A for built-ins.** The Pine runtime was removed on
2026-12-01, so B is no longer available; the native TypeScript registry is the
indicator language. Adopt flowsurface's *engine architecture* on top of it:

* request bars + `warmup` + inputs; run once over warmup+history, then once per
  open bar (`preview_open` semantics);
* map registry outputs to `IndicatorSeries` with an explicit `pane`, `mark`,
  `dataKind`, and `format` — never infer the mark from the values;
* cache by `(definitionHash, inputsHash, symbol, timeframe, lastClosedBarTime)`
  so reopening a chart re-uses the last run;
* meter work (time + output count + series length) and mark a definition
  `quarantined` on breach.

Only if the registry's coverage proves insufficient for trade-aware indicators
should we consider C.

### 4.7 Agent integration

Orderflow is analysis, and Eclipse's differentiator is the agent. New tools on
the one registry (Python):

```
orderflow_capabilities(symbol, venue)
orderflow_footprints(symbol, venue, timeframe, from, to, price_step)
orderflow_profile(symbol, venue, mode, anchor)
orderflow_tpo(symbol, venue, session_start)
orderflow_imbalances(symbol, venue, timeframe, threshold)
orderflow_big_trades(symbol, venue, min_notional)
orderflow_ladder_snapshot(symbol, venue)
```

Every result carries provenance (`source`, `derived`, `coverage`, `gaps`) and is
`isEvidence: false` when it is a computed view (profiles) — consistent with
ADR-H123. A chart block can then name an orderflow object the same way it names
a `dataSource`, so the model never re-types numbers.

### 4.8 Phased plan

| Phase | Scope | Exit test |
|---|---|---|
| **P0 — data** | `TradeTick`/`DepthSnapshot` tables, Binance collector (WS → JDdS), retention/rollup job, capabilities API | 24 h of BTCUSDT ticks; `GET /orderflow/capabilities` says `trades:true`; pruning leaves minute rollups |
| **P1 — footprint v1** | `orderflow/units+aggregate+footprint`, `/footprints`, ECharts custom series, density rules, legend with source/derived badge | BTCUSDT 1m footprint matches an independent count of the same window; text disappears below 5 px; delta sums to buy−sell |
| **P2 — profiles** | visible/session/anchored volume profile, value area, POC/NPOC, TPO, big trades, studies sidebar | POC price equals the max-total-volume level; value area is exactly 70% ± one row; naked POC fills when a later bar covers it |
| **P3 — DOM panels** | depth store + RLE, ladder, time & sales, multi-ticker merge, chase trail | ladder shows the exact book snapshot at t; tape pause buffers and drains without loss |
| **P4 — heatmap** | grid builder, visible-window normalisation, Canvas2D painter, crosshair readout | 200×120 cells at 60 fps; a skipped bucket is carried forward, not blanked |
| **P5 — indicator platform** | native registry wired to the chart, warmup, preview-open, output→layer mapping, cache, metering | an EMA definition renders in a pane and updates the open bar without a full recompute |
| **P6 — polish** | pane tree persistence in JDdS, templates, linked charts, keyboard nav, export | reopen the app: panes, symbols, indicators and drawings restored |

Each phase ships behind a capability check, so a user on a symbol without
trade data never sees a broken orderflow tab.

---

## 5. Algorithms to port verbatim (as maths)

These are small, testable, and independent of any licence:

1. **Exponential cursor-anchored zoom**
   `spacing' = clamp(spacing·e^(Δ/ZOOM_SENSITIVITY))`, then solve offset so the
   cursor's world unit is invariant (`viewport.rs:118-137`).
2. **Visible window from spacing**
   `visible_units = width/spacing`; `right = dataMax + offset`;
   `left = right - visible_units + 1` (`viewport.rs:68-83`).
3. **Tick-axis stride**
   `stride = step·ceil(10·labelCharWidth / (step/span·width))`, rounded up to a
   divisor of the local day; choose the candidate whose rendered spacing is
   closest to `width/budget` (`ticks/x.rs:103-165`).
4. **Nearest-bin vs side-bin rounding** (footprint vs ladder) — §2.2.
5. **POC tie-break**: highest total qty, ties to the higher price
   (`footprint.rs:203-228`).
6. **Naked POC lifecycle**: activate previous profile → `take_touched(low,high)`
   → mark filled at this bar; extend to the right edge otherwise
   (`poc.rs:116-201`).
7. **Cluster scaling blend**: `hybrid = visibleMax·w + ownMax·(1−w)`
   (`footprint.rs:297-306`).
8. **Value area**: expand from the POC to the larger adjacent pair until the
   target percent is reached (TPO/volume profile both).
9. **Heatmap alpha**: `0.01 + (qty/visibleMax)·0.98`, linear; zero ⇒ 0.
10. **Chase trail alpha**: `1 − 1/(1+n)`, fade `base/(1+steps)`, floor 0.15,
    reset on a >200 ms gap.
11. **Warmup**: `max(historyOffset) + Σ(window + preceding)`, cap 5,000.
12. **Retention pruning with slack**: prune when oldest > retention +
    max(retention/10, 5 s), then rebuild aggregates.

---

## 6. Licence boundary — what may be copied

This matters more than any algorithm choice.

| flowsurface component | Licence | May Eclipse copy code? |
|---|---|---|
| Application `src/` | **GPL-3.0-or-later** | **No.** Ideas/maths only; a line-for-line port is a derivative work. |
| `data/` crate | **GPL-3.0-or-later** | **No.** |
| `indicator-engine/` | **Apache-2.0** | **Yes**, with NOTICE/attribution, as a separate program or linked library. |
| `exchange/` | **MIT** | **Yes**, with copyright notice. |
| Bundled `.ind` indicators | GPL (see `data/indicators/LICENSE`) | No (write our own). |
| Indicator catalog | Apache-2.0 | Yes, with attribution. |

Eclipse is MIT (`LICENSE`). Two safe patterns exist in this repo:

* **separate program over files** (an optional sidecar with its own `NOTICE.md`)
  — use this if we ever run GPL/AGPL code;
* **a library we can link** — only for Apache/MIT components.

Therefore: **re-implement the orderflow maths in Python/TypeScript** (it is
arithmetic, not invention), and, if we want a scriptable engine beyond the
native registry, **vendor `indicator-engine` as an Apache-2.0 sidecar** rather
than port flowsurface's `data/` crate.

---

## 7. Open questions

1. **Venue scope.** Crypto-only at first? (Recommended.) If equities are
   required, which provider actually sells prints + depth for the markets we
   list?
2. **Retention.** 7 days of raw ticks is ~5–40 GB for a handful of liquid
   perps; confirm the disk budget before P0.
3. **A scriptable engine** would be a new feature pack; the Pine runtime was
   removed on 2026-12-01, so any future engine must be re-introduced explicitly
   and kept inside a licence boundary (the existing `charts` pack concept keeps
   the core install lean).
4. **Tick bars** need a trade-driven bar builder in the collector, not the
   browser; decide whether tick bars are P1 or later.
5. **Backfill source.** Binance's public archive covers crypto; no equivalent
   exists for the other venues. The collector must say `coverage: live-only`
   for them instead of implying history.

---

## 8. The Charts page (Terminal) and the chart UX overhaul

The orderflow work in §4 is the *engine*. This section is the **surface** the
user actually lives in: a dedicated Charts page in Terminal, placed directly
under the Agent and above Dashboard, that is a charting system rather than a
generic panel with a chart in it.

### 8.1 Product decision and placement

| Decision | Choice |
|---|---|
| Page id | `charts` (new `AppTab`) |
| Label | **Charts** |
| Mode | `terminal` |
| Sidebar position | immediately after `Eclipse Agent`, **before** `Dashboard` |
| Deep link | `?tab=charts` (plus `&symbol=`, `&tf=`, `&layout=`) |
| Icon | `ChartCandlestick` (already in the icon surface) |
| Relationship to existing surfaces | *Charts* = one instrument, deep analysis (panes + orderflow + studies). *Company detail* (`asset-detail-chart.tsx`) keeps its embedded chart. Both use the same upgraded `ChartProvider`, so the UX work lands everywhere. |

Why a new page rather than another panel type: the existing workspace kernel is
a 12-column *board* (charts, news, fundamentals, AI…), and the dashboard is a
*snapshot*. Neither is a place to sit on one symbol for an hour with footprints,
profiles and three indicator panes. The Charts page is that place.

**Do not fork the chart.** The page composes the same `ChartWidget` /
`EclipseChartProvider` the rest of the app uses. The page owns layout, symbol
context, the studies rail and persistence; the provider owns the plot, panes,
viewport, readout and drawings.

### 8.2 Page anatomy

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Charts   [BTCUSDT ▾]   [1m 5m 15m 1H 4H 1D]   [Candles ▾]  [Indicators]  [⋯] │ 44 px
├───────────┬──────────────────────────────────────────────────┬───────────────┤
│ SYMBOLS   │  legend: BTCUSDT  O 67,120.5  H 67,480.0  L …    │  STUDIES      │
│ search    │  ┌────────────────────────────────────────────┐  │  ▸ Footprint  │
│ watchlist │  │ price pane — candles + overlays + drawings │  │  ▸ Profile    │
│ recents   │  ├────────────────────────────────────────────┤  │  ▸ TPO        │
│ session   │  │ volume pane                                │  │  ─────────    │
│ stats     │  ├────────────────────────────────────────────┤  │  ORDERFLOW    │
│           │  │ indicator pane (RSI / MACD / CVD …)         │  │  ▸ DOM        │
│ 240 px    │  ├────────────────────────────────────────────┤  │  ▸ Time&Sales │
│ collapsible│ │ footprint / profile pane (when enabled)     │  │  ▸ Depth map  │
├───────────┴──────────────────────────────────────────────────┴───────────────┤
│ source · freshness · last tick · candle countdown · cells · 12:34:56 UTC      │ 24 px
└──────────────────────────────────────────────────────────────────────────────┘
```

* **Left rail (240 px, collapsible)** — symbol search with the shared search
  index (`/api/symbols`), the watchlist (`watchlist-store`), recents, and a
  session strip (last/change/volume/session state). Clicking a symbol keeps the
  layout and switches the instrument.
* **Center** — a vertical **pane tree** (not a flat list): price, volume,
  indicator(s), footprint/profile. Splitters are draggable; a pane can collapse
  to its header. One price pane is mandatory; auxiliary panes are optional and
  capability-gated.
* **Right rail (280 px, collapsible)** — two groups: **Studies** (footprint,
  volume profile, TPO, big trades) and **Orderflow** (DOM, time & sales, depth
  heatmap). Each is a toggle + a settings popover; the rail never covers the
  plot (the old floating panels did).
* **Header (44 px)** — identity, live quote, timeframe, chart type, indicators,
  compare, layout/templates, export, and an overflow menu (settings, shortcuts,
  reset). On narrow windows the rail collapses and the header condenses.
* **Status bar (24 px)** — the honesty strip: source, `freshness`
  (`live|delayed|stale|historical|unavailable`), last update time, next-candle
  countdown, and a `derived` flag when profiles come from candle aggregates.

### 8.3 Existing UX → target UX (with the flowsurface method behind it)

| Area | Today | Target | Method (§) |
|---|---|---|---|
| Zoom/pan | ECharts `dataZoom` percent; zoom snaps to full-range presets | continuous, cursor-anchored, px-per-bar; live edge is a place you can return to | `HorizontalWorld`/`XAxis` (§2.3) |
| Crosshair readout | ECharts tooltip floating over the plot | sticky legend above the pane: `O H L C ±%`, indicator values, delta, volume; hidden when no hover | legend (§2.14) |
| Panes | fixed fractional grids, no splitters | resizable vertical pane tree; collapse, reorder, max-height; pane settings | layout tree (§2.1/§2.5) |
| Y scale | ECharts default + live price line | autoscale / manual drag / log / percent-from-base, double-click reset | Y scales (§2.7) |
| Indicators | full recompute per render; fixed pane heights | incremental cache keyed by `(barTime, settings)`, truthful statuses, pane per indicator | engine (§2.11) |
| Footprint | absent | 4 cluster kinds, 3 scaling modes, diagonal imbalance, POC/NPOC, text-density rules | (§2.4/§2.6) |
| Profiles | absent | visible/session/anchored, value area, 70% rule, TPO/IB | (§2.8) |
| DOM / tape | absent | ladder + time & sales as panes, multi-symbol merge | (§2.10) |
| Drawings | 11 tools, no magnet, no marquee | magnet to O/H/L/C, marquee select, 7 px hit tolerance, market anchors survive tick-size changes | (§2.14) |
| Templates | none | named layouts (symbols, panes, studies, indicators, links), restore on boot | (§2.13) |
| Keyboard | almost none | timeframe/layout/zoom/live-edge/study hotkeys, `?` sheet, `Esc` cancels tool | — |
| Multi-chart | workspace board only | 1 / 2 / 4 split inside the page, with link groups | (§2.1) |
| Empty states | generic italic text | named refusal per missing input (no trades ⇒ "Footprint needs trades"), retry, source | (§2.5) |

**Density rules that make it feel professional** (all copied as numbers, not
code): footprint text hides under 5 px / 4 chars; sub-pixel ticks coalesce and
stop drawing text; bars narrower than 1 physical px are dropped, not smeared;
1 px strokes are snapped to the device pixel grid; the legend follows the
hovered bar and falls back to the latest bar.

### 8.4 New modules and wire-up checklist

The page is new; almost everything else is reused or extended.

| Piece | Path | Action |
|---|---|---|
| Tab vocabulary | `src/lib/app-tabs.ts` | add `'charts'` |
| Sidebar entry | `src/lib/sidebar/config.ts` | insert after `chat`, before `home` (`ChartCandlestick`, `terminal`) |
| i18n | `src/lib/i18n/nav.ts`, `dictionaries/navigation.ts` | add `charts` → `nav.charts` |
| Palette | `src/lib/search/registry.ts` (+ `LAUNCHER_ORDER`) | `page-charts`, aliases `chart, charts, terminal, analysis` |
| Deep links | `src/lib/search/deep-link.ts`, `src/lib/app-screens.ts` | accept `tab=charts`, symbol/tf/layout params |
| Shell | `src/components/screens/stock-chat.tsx` | lazy import + keep-alive block (same pattern as the dashboard) |
| Mobile nav | `src/components/layout/mobile-bottom-nav.tsx` | add or intentionally omit (document which) |
| SDK shell | `src/lib/sdk/app-shell-types.ts` | include the tab in the nav union |
| Page | `src/components/screens/charts/charts-screen.tsx` | shell: rails, header, status bar, pane host |
| Chart chrome | `src/components/chart/chart-header.tsx`, `chart-legend.tsx`, `chart-status-bar.tsx`, `pane-splitter.tsx` | extracted from `chart-widget.tsx` so every surface shares them |
| Pane model | `src/lib/chart/panes.ts` | `PaneNode` tree, split/collapse/insert, stable ids, min-size rules |
| Viewport | `src/lib/chart/viewport.ts` | `HorizontalWorld`, `XAxis`, `visibleWindow`, `zoomAround` |
| Layout store | `src/lib/charts/layout-store.ts` + `src/app/api/charts/layout/route.ts` | server-backed `SystemConfig` (`charts_layout_v1`) + localStorage cache |
| Studies state | `src/lib/charts/studies.ts` | footprint/profile/TPO/DOM/tape config + capability gating |
| Existing provider | `src/lib/chart/providers/eclipse-provider.ts` | viewport model, pane API, readout, studies hooks |
| Existing types | `src/lib/chart/types.ts` | extend `ChartPane` kinds, `ChartViewport`, `ChartStudyConfig` |

The guard rails that will fail the build until the wiring is complete:
`src/lib/app-tabs.test.ts` (tab union mirrors), `registry-sync.test.ts`
(every rendered tab has a palette page), and the deep-link tests.

### 8.5 Persistence and templates

```
ChartPageLayout v1
  symbol, market, timeframe, chartType
  panes       PaneNode            // split tree, stable pane ids
  indicators  [{ id, settings }]
  studies     { footprint?, profile?, tpo?, bigTrades?, dom?, tape?, heatmap? }
  links       { symbol, timeframe, crosshair, range }
  drawings    per-symbol (existing storage)
  templateId  string | null
```

* Stored in JDdS `SystemConfig` under `charts_layout_v1` (one row per user
  profile when profiles exist), with a localStorage cache so the page paints
  instantly on boot and syncs in the background — the theme-store pattern.
* **Templates** are the same document with a name and no symbol binding:
  `Scalping (footprint + CVD)`, `Swing (daily + volume profile)`, `Market
  profile (TPO + IB)`, `DOM + tape`. Templates are data; no code per template.
* Corrupt payload → fall back to the default layout and **never overwrite** the
  stored copy (the workspace persistence rule, kept).
* Pane ids derive from the study/indicator id + slot (`stable_hash`-style) so a
  reload restores the same pane, the same as flowsurface's `PanelId::indicator`.

### 8.6 Data and capability rules on the page

* Price/volume/indicators work for every symbol the app can chart today
  (`/api/price-history` + `/api/quote`), unchanged.
* Footprint/profile/TPO/DOM/tape are enabled by
  `GET /orderflow/capabilities` and show a named reason when off:
  `needs trade prints`, `no depth feed for this venue`, `history is live-only`.
* Every payload carries `source`, `retrievedAt`, `freshness`; the status bar
  shows `stale` in amber and `derived` for candle-aggregated profiles.
* No page-level trading actions in v1. The page may link to the bot/trade
  surfaces, but it never places an order.

### 8.7 Performance budgets

| Budget | Target | How |
|---|---|---|
| Pan/zoom | 60 fps at 5,000 bars | render only visible ±50 bars; `dataZoom` → viewport → windowed arrays |
| Live update | ≤ 30 fps repaint | coalesce ticks into one frame; only the last bar's series mutates |
| Crosshair | no page re-render | imperative bus + canvas overlay, as the workspace already does |
| Footprint | ≤ 20k drawn cells | coalesce sub-pixel rows; skip text under 5 px |
| Indicator recompute | only on close/settings | cache `(scriptHash, inputs, symbol, tf, lastClosedBarTime)` |
| Boot | layout paints before data | localStorage layout + skeletons per pane |

### 8.8 Phases

| Phase | Scope | Exit test |
|---|---|---|
| **C0 — Shell** | tab, sidebar order, palette/deep link, page skeleton with header + symbol rail + one `ChartWidget`, status bar | tab renders between Agent and Dashboard; `?tab=charts` opens it; palette + registry-sync tests pass |
| **C1 — Chart UX core** | viewport model, pane tree + splitters, sticky legend, toolbar menus, keyboard map, y-scale modes, live-edge button | wheel zoom keeps the cursor's bar fixed; panes resize; readout follows hover; `Esc` cancels a drawing |
| **C2 — Templates & persistence** | layout doc, JDdS route, localStorage cache, 4 built-in templates, restore on boot | save a layout, restart, reopen: panes/studies/indicators restored; corrupt payload falls back without overwriting |
| **C3 — Orderflow panes** | footprint + profile + TPO panes, studies rail, capability gates (needs P1/P2) | footprint matches the engine's bucket for the same window; a non-crypto symbol shows the named refusal |
| **C4 — Multi-chart & link groups** | 1/2/4 split, per-pane symbol, linked crosshair/range/timeframe | moving the crosshair on chart A moves B; unlinking stops it |
| **C5 — DOM / tape / depth map** (needs P3/P4) + polish | ladder, tape, heatmap panes; drawing magnet/marquee; export PNG; a11y pass | ladder matches a snapshot; marquee selects intersecting drawings; keyboard-only navigation works |

C0 should ship first and independently: it delivers the page and the placement
the user asked for, and every later phase only adds panes and chrome behind it.

### 8.9 What shipped in this change (C0 + most of C1/C2)

| Piece | Status | Evidence |
|---|---|---|
| `charts` tab directly below Command Center | **Shipped** | `app-tabs.ts`, `sidebar/config.ts` (order: Dashboard → Command Center → Charts → Investor Eye), i18n `nav.charts`, palette `page-charts`, deep-link record, SDK nav + migration (`reorderShippedDefault` adopts the new order for prior shipped saves), mobile `MODE_TABS`/`TAB_META`, keep-alive in `stock-chat.tsx` |
| Charts page (header, symbol rail, studies rail, status bar, templates, hotkeys) | **Shipped** | `src/components/screens/charts/{charts-screen,charts-header,charts-rails}.tsx` (+ 7 SSR tests); watchlist rows carry live price/% change; active indicators expose their numeric settings; symbol search merges JDDS with `src/lib/chart/symbol-catalog.ts` and always shows popular/matches/fallback |
| **Native canvas engine** (price/volume/indicator panes, grid/axes, crosshair tags, OHLC legend, live price, wheel zoom at cursor, drag pan, double-click reset, DPR sizing, drawing layer) | **Shipped; the Charts page renders through it** | `src/lib/chart/canvas/{scales,time-axis,geometry,renderer,engine,drawings,theme}.ts` + `src/components/chart/canvas-chart.tsx`; tests: engine math 13, renderer 4, host 3, drawings 5, storage 2 |
| Visible-range **volume profile** (candle approximation, POC/VAH/VAL, `VP · candles` label, Profile toggle) | **Shipped** | `src/lib/chart/canvas/volume-profile.ts` (+ 5 tests); drawn by `renderer.ts`; `studies.profile` persisted in the layout |
| **P0 orderflow storage + ingestion** (`TradeTick`, `DepthSnapshot`; ingest route; capabilities route; opt-in Binance collector) | **Shipped** | Prisma models; `src/app/api/orderflow/{ingest,capabilities}/route.ts`; `src/lib/orderflow/{normalize,binance-stream,binance-collector,store}.ts` (+ 8 tests); `BE_ORDERFLOW_COLLECTOR=1` starts the collector |
| **Footprints from stored prints** (`GET /api/orderflow/footprints` → bucketed columns; canvas clusters with buy/sell cells, POC row, density rules; capability-gated toggle) | **Shipped** | `src/app/api/orderflow/footprints/route.ts`, `src/lib/orderflow/footprints.ts` (+ 6 tests), `src/lib/chart/canvas/footprint.ts`, `renderer.ts` cluster pass, Footprint toggle in the Draw strip |
| Layout document + templates + normalize | **Shipped** | `src/lib/charts/layout.ts` (+ 8 tests incl. the cache) |
| Persistence: localStorage cache + JDdS server copy | **Shipped** | `src/lib/charts/layout-store.ts`, `src/app/api/charts/layout/route.ts` (+ cache tests) |
| Bar-unit viewport (`HorizontalWorld`, exponential cursor zoom, `dataZoom` percent bridge) | **Shipped and wired into `EclipseChartProvider`** | `src/lib/chart/viewport.ts` (+ 9 tests); provider `getViewport`/`setViewport`/`zoomViewport`/`goToLive`/`onViewport`; percent↔world bridge on every `datazoom`, resize keeps px-per-bar, page Live/± controls + `+ - 0 L` hotkeys |
| Resizable panes + draggable splitters (price / volume / indicator stack) | **Shipped in both engines** | ECharts provider `getPaneLayout`/`setPaneHeight`/`onPanesChanged` + `ChartWidget`; canvas engine `setPaneHeight`/`onPanesChanged` + `CanvasChart`; shared clamps/geometry in `src/lib/chart/panes.ts` (+ 5 tests) |
| Python orderflow core (units, footprint, profile, naked POC) | **Shipped as the engine seed** | `python/harness/orderflow/{units,footprint,profile}.py`, `python/tests/test_orderflow_core.py` (12 tests) |
| Horizontal split tree for multi-chart (1/2/4) | **Not yet** (C4) | the vertical pane stack is the C1 layout; a binary split tree lands with multi-chart |
| Orderflow panes (footprint/profile/TPO/DOM/tape/heatmap) | **Not yet** (C3–C5) | needs P0 data (trades/depth) + P1/P2 engine; the rail currently shows the named capability reason |
| Study toggles that draw | **Not yet** | the rail only renders studies when `/orderflow/capabilities` reports them; there are no dead controls |

The page is usable today for price, volume and all 17 registered indicators,
plus templates, watchlist and persistence. Orderflow is gated on the data
engine — exactly the honest boundary the plan set.

### 8.10 The native canvas engine (the rebuild)

The Charts page no longer renders through ECharts. It renders through
`src/lib/chart/canvas/`, a purpose-built Canvas2D engine that owns the pixels:

| File | Role |
|---|---|
| `scales.ts` | price domain (linear/log/percent), nice ticks, precision-aware formatting, padded autoscale |
| `time-axis.ts` | step selection from the visible span + label width, UTC labels, day/month/year major boundaries |
| `geometry.ts` | pane rectangles, right-anchored bar transform, visible-index windowing, device-pixel candle widths |
| `renderer.ts` | one pass: grid, axes, candles/OHLC/line/area, volume, indicator panes, overlays, live price line + tag, crosshair with axis tags, OHLC legend |
| `engine.ts` | data/viewport state, DPR sizing, wheel zoom at cursor, drag pan, double-click reset, hover crosshair, pane heights, drawing tools (create/move/select/delete), viewport/panes/drawings callbacks |
| `drawings.ts` | time↔index interpolation, hit tests (segment/level/box/fib), anchor translation |
| `volume-profile.ts` | visible-range profile from candle volume: buy/sell split by direction, POC, value area → VAH/VAL, labelled derived |
| `footprint.ts` | the footprint wire shape + bucket lookup used by the renderer |
| `theme.ts` | scheme-aware canvas palette from the user's chart palette (transparent surface, app tokens) |
| `../../components/chart/canvas-chart.tsx` | React host: one canvas, ResizeObserver, pane splitters, honest loading/empty states |

Why a canvas engine instead of patching the chart library:

* **Footprints and profiles are cells and text**, which a generic series API
  fights; Canvas2D draws them directly at device pixels.
* **Bar-unit geometry is native here** — px-per-bar, offset, candle widths and
  the visible index window are the engine's own numbers, not a percent window
  derived after the fact.
* **No library on the critical path**: one canvas, one rAF pass, no option diff,
  no hidden retained scene.
* **The design language is ours**: transparent surface, mono labels, pill price
  tags, the frosted card showing through.

Interaction parity shipped in this pass: wheel zoom anchored at the cursor,
drag pan, double-click reset, `+ − 0 L` hotkeys, crosshair with price/time tags,
hovered-bar OHLC legend, live-price line + axis tag, resizable panes, per-pane
price axes, a **visible-range volume profile** (candle-volume approximation,
POC/VAH/VAL, labelled `VP · candles`), **footprint clusters from stored prints**
(bid/ask cells split by side, per-column POC, pixel-row coalescing when a tick is
sub-pixel, text only when the column and row are big enough), and a **drawing
layer** (trend/ray/arrow/level/time/box/fib/measure/note/long & short
position) with hit-test selection,
drag-to-move, Delete to remove and the same per-symbol document the ECharts
chart uses. The right column is a two-mode panel (`charts-orderflow.tsx`): the
**orderflow dock** — taker tape, price ladder (real book snapshot when stored,
otherwise taker volume by price), 30-minute **TPO** with POC and a 70% value
area, **big prints** and a flow summary — plus the indicator/study settings.
Panes read `/api/orderflow/trades` (raw stored prints) and
`/api/orderflow/depth` (latest book snapshot); the depth heatmap stays an
explicit unavailable state until a depth-history store exists. Pure transforms
live in `src/lib/orderflow/tape.ts`.

The crosshair follows the pointer x exactly; drawing anchors interpolate between
bars; panning is clamped so the oldest view is a full screen of history with only
10% future space; zoom is an eased 120 ms animation that keeps the live edge
pinned. The DOM/tape column, draw strip, status bar and rails use the global
frosted-glass system (`glass-card` / `glass-card-subtle`) with rounded 12–14px
corners; only the chart canvas stays opaque for candle contrast.

**Workspace and remaining orderflow surfaces.** The header's `1 / 2 / 4` control
persists `panes` in the layout; panes beyond the first run `ChartPane` with their
own timeframe select and bars subscription while the primary keeps drawings and
the shared zoom controls. The dock's **Values** tab derives POC/VAH/VAL and
HVN/LVN from the same stored prints (`valueArea` in
`src/lib/orderflow/tape.ts`); the **Liq** tab subscribes to Binance's public
futures force-order WebSocket and normalizes events in
`src/lib/orderflow/liquidations.ts`. Both show explicit empty/error states and
never fabricate data.

**Crypto candles.** Binance-listed symbols (`BTC`, `BTCUSDT`, `ETH-USD`) are
resolved by `src/lib/chart/providers/binance-klines.ts` against Binance's public
`/api/v3/klines` before Yahoo, because Yahoo's intraday crypto feed often reports
zero volume. The same series feeds the volume pane, and the source label reads
`binance`. The Charts tab hides the global app header so the terminal owns the
full window.

**Terminal parity with Tradoor.** The right column follows the open-source
Tradoor terminal's public UI (AGPL-3.0; layout reimplemented, no code copied):
a six-column DOM ladder (traded volume, bids, sold, price, bought, asks) with a
Vol/Δ/Range/Spread footer, and a 16px-row time & sales tape underneath
(`src/components/screens/charts/charts-dom.tsx`). For Binance pairs,
`/api/orderflow/live` proxies the public `/api/v3/trades` and `/api/v3/depth`
every four seconds, so the DOM and tape are live without the collector; stored
prints continue to drive equities. The page-scoped `charts-terminal.css` gives
the charts route flat `#0a0b0d` panels, 1px `#1c1f26` separators and square
corners while the rest of Eclipse keeps the frosted system.

**Licence note.** flowsurface's app and `data` crates are GPL-3.0; nothing here
is copied from them. The engine is an independent implementation of the
documented behaviour in §2 (viewport maths, binning, density rules), which is
why the code, tests and file layout look nothing like the Rust.

---

## Appendix A — flowsurface module map (all 221 Rust files)

Grouped by directory; line counts are as cloned. Paths are relative to the
repository root.

### `indicator-engine/` — Apache-2.0 (~18.5k)

| File | Lines | Role |
|---|---:|---|
| `src/lib.rs` | 3,095 | public API, source discovery, limits |
| `src/runtime.rs` | 2,220 | committed/working state, evaluation, metering |
| `src/intrinsic.rs` | 1,771 | built-in function table + signatures |
| `src/warmup.rs` | 738 | static warmup planning |
| `src/types.rs` | 619 | Value/Type/Qualifier, arithmetic, work weights |
| `src/hir.rs` | 300 | arena IR |
| `src/frame.rs` | 362 | input/output frames |
| `src/scene.rs` | 263 | pane target model |
| `src/parser.rs` | 41 | compile entry |
| `src/parser/{lexer,syntax,ast}.rs` | 291 / 372 / 424 | lexer, parser driver, AST + limits |
| `src/parser/syntax/{expressions,statements}.rs` | 881 / 457 | precedence, statement parsing |
| `src/parser/compiler.rs` + `compiler/*` | 101 + 4,406 | HIR lowering, validation, outputs, presentation |
| `src/bin/flowsurface-indicator.rs` | 866 | CLI: new/check/test/catalog |
| `src/diagnostics.rs` | 55 | span-based diagnostics |

### `exchange/` — MIT (~11.7k)

| File | Lines | Role |
|---|---:|---|
| `src/lib.rs` | 642 | Ticker/TickerInfo/Timeframe/Trade/Kline |
| `src/adapter.rs` | 524 | adapter trait + events |
| `src/adapter/client.rs` / `http.rs` | 474 / 431 | REST client, HTTP helpers |
| `src/adapter/ws.rs` | 913 | websocket lifecycle |
| `src/adapter/limiter.rs` | 238 | token bucket |
| `src/adapter/proxy.rs` | 647 | proxies |
| `src/adapter/hub/binance/*` | 1,379 | REST + stream |
| `src/adapter/hub/bybit/*` | 871 | REST + stream |
| `src/adapter/hub/hyperliquid/*` | 1,022 | REST + stream |
| `src/adapter/hub/okex/*` | 818 | REST + stream |
| `src/adapter/hub/mexc/*` | 1,209 | REST + stream |
| `src/depth.rs` | 159 | order book |
| `src/unit/{price,qty,time}.rs` | 364 / 278 / 187 | fixed-point units |
| `src/error.rs` / `serde_util.rs` | 259 / 69 | errors, serde |

### `data/` — GPL (~23.0k)

| Area | Files | Lines | Role |
|---|---:|---:|---|
| `src/chart/kline/**` | 24 | 14,018 | series, composition, footprint, POC, studies, indicators, viewport, fetch plan |
| `src/chart/heatmap*` | 2 | 1,289 | historical DOM store + indicators |
| `src/chart/{axis,value}.rs` + `ticks/` | 5 | ~1,963 | axes, units, tick label selection |
| `src/aggr/*` | 3 | 455 | time/tick aggregation |
| `src/config/*` | 7 | 1,315 | theme, auth, network, timezone, sidebar |
| `src/layout/*` | 3 | 428 | dashboard/pane layout + presets |
| `src/panel/{ladder,timesales}.rs` | 2 | 660 | DOM/tape data models |
| `src/{lib,metadata,stream,util,…}` | 12 | 1,392 | boot, metadata cache, streams |

### `src/` (iced app) — GPL (~57.2k)

| Area | Files | Lines | Role |
|---|---:|---:|---|
| `src/widget/chart/kline*` | 20 | 15,772 | chart widget, scene, painting, marks, footprint, drawing, interaction, legend, studies |
| `src/widget/chart/heatmap*` | 17 | 6,530 | wgpu heatmap: grid, pipelines, camera, axes, overlay |
| `src/screen/dashboard/pane/content/kline*` | 17 | 9,234 | pane state, settings, drawing, layout, studies, profiles, fetch |
| `src/screen/dashboard/pane/content/{heatmap,ladder,timesales}.rs` | 3 | 2,496 | pane content |
| `src/screen/dashboard*` | 5 | 3,800+ | dashboard, pane tree, persistence |
| `src/{modal,connector,screen/sidebar,…}` | 20 | 6,700+ | modals, connectors, ticker table |

The full per-file list is the directory listing of the cloned repo. Every file
was enumerated and measured; the load-bearing files cited above were read in
full, and the remainder were read at the level of their public types,
constants and module role. Nothing in this document is inferred from a
filename alone; behavioural claims carry a file:line citation.

---

## Appendix B — constants worth remembering

| Constant | Value | Where |
|---|---|---|
| Default bar spacing | 5 px | `viewport.rs:11` |
| Min / max bar spacing | 2 / 360 px | `viewport.rs:12-13` |
| Zoom sensitivity | 30 (`spacing·e^(Δ/30)`) | `axis.rs:11` |
| Drag threshold | 5 px Manhattan | `interaction.rs:276` |
| Footprint cell inset | 2 px; column = `spacing − 4` | `footprint.rs:1366, 289-335` |
| Imbalance lane width | 8%, clamped 1–3 px (column ≥ 12 px) | `footprint.rs:289-335` |
| Footprint text min size | 5 px | `footprint.rs:141` |
| Footprint min text width | 4 chars | `footprint.rs:140` |
| Table min column / row | 48 / 9 px | `marks.rs:26-27` |
| Imbalance threshold default | 200% | `kline.rs:78` |
| Visible-profile width default | see `studies.rs` | — |
| Cluster scaling hybrid weight | 0.2 | `footprint.rs:291` |
| Ladder row height | 16 px | `content/ladder.rs:18` |
| Ladder depth/trade bar alpha | 0.20 / 0.30 | `content/ladder.rs:606,638` |
| Ladder trade retention | 8 min | `ladder.rs:15` |
| Tape retention | 120 s | `timesales.rs:11` |
| Tape stacked bar | 8 / 18 px | `timesales.rs:21-22` |
| Chase reset gap | 200 ms, alpha floor 0.15 | `ladder.rs:16,33` |
| Heatmap horizon | 4,800 buckets | `depth_grid.rs:15` |
| Heatmap texture height | 2,048 | `depth_grid.rs:17` |
| Heatmap alpha | 0.01 → 0.99 linear | `uniform.rs:37` |
| Heatmap recenter margin | 25% | `depth_grid.rs:12` |
| Heatmap dirty-column cutoff | 256 columns | `depth_grid.rs:19-22` |
| Heatmap rebuild debounce | 250 ms | `content/heatmap.rs:37` |
| Heatmap normalize throttle | 100 ms | `view.rs:41` |
| Kline / ladder / tape repaint | 250 / 100 / 100 ms | `content.rs:194-200` |
| Indicator max bars back | 50,000 (default 5,000) | `compiler.rs:72` |
| Untrusted work / heap / depth | 250k / 16 MiB / 64 | `runtime.rs:130-168` |
| Warmup cap | 5,000 bars | `warmup.rs` |
| TPO value area | 70% (`ceil(total·70/100)`) | `studies/tpo.rs` |
| TPO letter period | 30 minutes, labels A–Z a–z | `studies/tpo.rs:90,443` |
| Recurring profile min interval | 4× chart basis | `volume_profile.rs:14-22` |
| Big-trade row minimum | 16 px; radius 3–24 px | `studies/big_trades.rs:89-101` |
| Adapter batching tick | 33,333 µs; drain cap 256 | `ws.rs:42,146` |
| WS reconnect | 500 ms → 30 s, ±25% jitter | `ws.rs:937-968` |
| Sockets | ≤100 trade/kline streams per socket | `adapter/client.rs:16-17` |
| REST page default | 500 bars; trade page 400k rows | `fetch_plan.rs:7`, `fetcher.rs:22` |

## 9. Reference teardown: OpenMarket "Titan Charts" (what to copy, what to leave)

This is a **behavioural** study of a shipped third-party terminal
(`openmarket.xyz/chart/<workspace>`). The Titan Charts bundle is proprietary
(no licence grant was found in the page), so nothing here is code to vendor:
copy the *interaction model and the maths*, never the source. It is included
because Titan is the closest production example of the layout, zoom feel and
orderflow data contract Eclipse wants, and because it resolves several open
questions in `§8` with observed values rather than guesses.

### 9.1 Method and evidence boundary

- **Observed (live page, Chrome 158, DPR 1.25):** DOM/canvas inventory, computed
  geometry, the `chart-geometry` layer stack, localStorage keys, the network
  endpoint registry, the publicly served JS bundles
  (`titan-core`, `titan-shared`, `titan-constants`, `chart-engine`, the
  `*orderflow*` utils, the chart worker), and the footprint preview card.
- **Inferred from those bundles:** the zoom/pan maths, renderer z-order, cell
  shading and profile rules, because the code is minified but intact.
- **Unknown:** the live WebSocket frame schema and the server-side aggregation
  internals. A launched-session capture was blocked by a Cloudflare challenge,
  and the in-app tab's sockets pre-dated instrumentation. Treat the wire
  formats below as *client-derived contracts*, not verified server bytes.

### 9.2 The layout (numbers worth matching)

Page chrome: 44 px ticker bar (symbol, `1m/15m/1h` chips, interval, candle
type, layout, market stats, indicators with a slot budget `n/3`, panels), a
53 px left tool rail, a 36 px status footer (undo/redo, chat, market sessions,
date jump, timezone, clock, RTT), and a 30 px time axis under the plot.

The chart itself is **not one canvas**. The main area is a fixed-size stack of
12 `2d` canvases plus one WebGL2 canvas, with DOM chrome on top:

| z | Surface | Role |
|---|---|---|
| 0 | `main-grid` | grid, candles, volume, profiles under the pointer |
| 2 | `heatmap-profile` + `heatmap-text` | orderbook heatmap and its labels |
| 3 | `stats-strip`, `domain-panes`, `docked`, `cards` | profile stats, extra rows, docked panes |
| 5 | `top-layer-shader` (GL) + `top-layer` | glow/liquid effects, crosshair-era overlay |
| 6 | `sections-pane` (DOM) | legend, pane borders, scale sections |
| 7 | `crosshair-container`, tooltip, SVG | hairline crosshair, tooltips, vector overlay |
| side | price-scale canvas + shader | ticks/labels/ticks glow, 81 px wide |
| bottom | time-axis canvas + shader | ticks/labels, 30 px high |

Two consequences drive the Eclipse plan: (a) a repaint can be *scoped* to one
surface (the code has explicit damage/`scene` passes and a `staticStripCache`);
(b) the price scale and time axis are independent draw targets, not part of the
plot canvas. The renderer z-order is explicit and worth copying:
`heatmap 0, grids 10, profileUnderlay 15, profileViewportUnderlay 16,
dockedUnderlay 17, railBadgeSegments 19, candle 20, tpo 30, footprint 40,
shapes 50`.

### 9.3 Zoom, pan and the price axis (the feel)

Viewport state is a **bar-span**, not a pixel spacing: `startKey..endKey` in
index units, with `spacing` derived. Constants from the published settings:
`minBarCount 1`, `maxBarCount 10 000`, `defaultBarCount 2500`,
`candleWidth 0.7`, `xAxisEndPadding 5`, `verticalPadding 0.05-0.08`.

- **Wheel zoom is right-anchored** (`wheelZoomAnchor: "right"`). One wheel
  `deltaY` becomes `e = clamp(delta * s, -0.1, 0.1)` where `s = 0.001`
  (wheel) or `0.0002` (trackpad) times a user `xZoomConstant`. The per-step
  factor is `clamp(1 + e, 0.05, 20)` and steps accumulate multiplicatively into
  one pending scale.
- **The anchor is the cursor fraction** `r = cursorX / width`; the new span is
  `span*scale` with `start' = start - span*scale*r`,
  `end' = end + span*scale*(1-r)`. With the right anchor the live edge stays
  pinned and only the left edge moves.
- **Two apply modes.** `direct` paints the zoom inside the same frame (budget
  16.7 ms); if three of the last four frames overrun, it demotes to `eased`
  (rate ~21.5/s) for the rest of the streak. This is why Titan feels crisp on
  a good GPU and smooth on a weak one; copy the *demotion*, not a fixed ease.
- **Min/max bars clamp.** With the right anchor the effective minimum is 2
  bars; the maximum is 10 000. Zoom-out stops cleanly; there is no rubber-band
  expiry at the live edge.
- **Pan** is a fling model: friction 12, minimum fling 18 px/s, maximum
  3 000 px/s, and only one viewport of scroll past data (`panScrollPastRangeFraction 0`).
  Scrolling with the wheel pans; `Shift`/secondary axis behaves separately.
- **Y is independent.** Auto-scale eases (~20/s), `priceScaleSide: right`,
  dragging the axis pins `fixedLow/fixedHigh` (axis drag resize is enabled),
  and A/L toggles are automotive vs logarithmic. Double-click resets.
- **Pinch** uses `pinchZoomConstant .25` with two-finger pan off.

### 9.4 Orderflow: one bucket shape, several renderers

The client normalises any orderflow series into **buckets of four (or six)
numbers**: `[priceLow, priceHigh, bidVolume, askVolume, bidVol2, askVol2]`
(the last pair optional, used for TPO/second-side metrics). Everything else is
derived: delta, POC, value area, VAH/VAL, VWAP, imbalance flags, stats rows.

**Series families** (indicator ids observed in the worker catalog):
`VOLUME_FOOTPRINT`, `SESSION_VOLUME_PROFILE`, `VISIBLE_RANGE_VOLUME_PROFILE`,
`FIXED_RANGE_VOLUME_PROFILE`, `DEVELOPING_SESSION_PROFILE`, `DELTA_PROFILE`,
`TIME_PRICE_OPPORTUNITY` (TPO), `CVD_BY_SIZE`, `CUMULATIVE_VOLUME_DELTA`,
`ORDERBOOK_HEATMAP` (full-book depth), and the `AGGREGATED_*` variants.

**Footprint display modes:** `stacked-bar`, `split-bar`, `cluster`,
`imbalance-only`, `ladder`, `outline`, `columns` (plus `levels-only`).
Bid is the left cell and ask the right cell; numbers compact to `K/M/B` with at
most one decimal under 100.

**Legibility gate:** footprint text/cells only render when the column is at
least `15 * dpr` px wide; below that the bar falls back to plain candles.
Zooming out therefore *degrades to candles*, it does not smear numbers.
`ghostCandles` optionally draws faint candles behind the cluster.

**Cell shading:** `off | volume | delta | buy | sell`, 2-8 steps (default 4),
custom thresholds and per-side step colours. Imbalance is a separate flag:
ratio default **10%**, minimum volume, `horizontal | vertical` method, and an
optional stacked-imbalance count. `skipZeroValues`, `trimZeroTails` and
`fullNumbers` clean the rows.

**Profiles** add value area (default **70%**) computed by classic expansion
from the POC, VAH/VAL, naked POC tracking, and a stats strip whose rows are
`total, delta, poc, vah, val, vwap, volAbovePoc, volBelowPoc` (OI and
liquidation profiles extend this). Session anchoring is
`Targeted | 1d | custom` (1-90 hours/days, up to four extra windows, UTC/NY/Chicago).
The volume-profile worker infers the price step from recent bars by GCD of
scaled price differences, then folds/collapses cells when the bar height and
grid disagree.

### 9.5 Data path (client-derived)

- Gateway: `wss://api.chart.ore.openmarket.xyz/v2/` and `/v3/` (history and
  subscriptions), live feed `wss://<region>.ws.api.openmarket.xyz/ws` and
  `/nonbook/ws`, REST under `https://openmarket.xyz/api/v1/`.
- Message families observed in the worker: `TRADE`, `TRADE_AGG`,
  `TICKER`/`TICKER_AGG`, `QUOTE`, `BOOK_SNAPSHOT`, `BOOK_CHANGE`,
  `BLOCK_BOOK_SNAPSHOT(_AGG)`, `VOLUME_PROFILE_AGG`, `TPO_AGG`, `CANDLES`.
- Volume-profile frames carry `bucketData`, OHLC, `timestamp`, `barHeight`,
  `gridHeight`, `candleIntervalMs`, `isDelta`, `orderFlowGeneration` and the
  subscription identity. One socket multiplexes subscriptions keyed by
  `(type, exchange, symbol, interval, quote, groupByType, blockSize, maxDepth,
  updateFrequency)`.

### 9.6 Eclipse mapping and the native plan

Eclipse already owns most of the primitives; the gap is the *composition*, not
the maths. Reuse `src/lib/chart/viewport.ts` (spacing model), `canvas/engine.ts`,
`canvas/renderer.ts`, `orderflow/{footprint,profile}.ts`,
`canvas/volume-profile.ts`, `providers/eclipse-provider.ts`,
`subscription-manager.ts`, `screens/charts/*` and the workspace widget contract.

**P0 - layout shell (no new data).**
Rebuild `charts-screen` chrome to the measured geometry (44/53/36/30 px),
split the plot into independent surfaces (plot, orderflow, overlay, scale, time
axis) behind a `ChartSurfaceStack`, and move the legend/scales out of the
single canvas draw. Keep `drawChart` as the base plot painter so nothing
regresses. Add a `ChartLayout` model for pane heights + surface widths.

**P1 - viewport fidelity.**
Promote the viewport to bar-span (`startKey/endKey`) with right-anchored wheel
zoom, the 2..10 000 bar clamp, direct/eased-with-demotion, and the fling pan
model. Keep `spacing` as a derived field for drawings/hit-tests. Add zoom
buttons, reset, scroll-left/right and the `A`/`L` toggles to the same state.

**P2 - orderflow renderer.**
Extend `FootprintFeed` to the six-number bucket wire shape (server and client
agree), add the seven display modes, the 15-px legibility gate, cell shading
(steps/thresholds/per-side colours), imbalance flags, compact numbers, and the
profile stats strip. Add visible-range/session/fixed-range profile variants and
naked-POC tracking on top of `orderflow/profile.ts`.

**P3 - session anchoring + aggregation.**
Add `Targeted | 1d | custom` session windows (the worker in
`python/harness/orderflow/`) and a `VOLUME_PROFILE`/`TPO` aggregation route.
Anchor profiles to the last bar while forming and to the split bar when closed.

**P4 - orderbook heatmap (WebGL2).**
Add a `depth-heatmap` surface fed by `BOOK_SNAPSHOT`/`BLOCK_BOOK_SNAPSHOT_AGG`,
with the same texture/dirty-column discipline Titan uses, a 2D fallback, and
the 4 800-bucket retention. Until the stream exists, render an honest
`UNAVAILABLE` (per `§4.2`) rather than a derived fake.

**P5 - live transport.**
Add a multiplexed subscription client (type-keyed subscribe/unsubscribe,
batched frames, reconnect with backoff) in front of the existing REST
`subscription-manager`, keeping the `LIVE/DELAYED/DEMO/CLOSED/UNAVAILABLE`
taxonomy. Do not bypass the freshness labels.

**P6 - agent + workspace.**
Register the chart/orderflow surfaces as workspace widgets and expose
`chart_*` read tools (footprint, profile, levels, heatmap window) so the agent
can answer orderflow questions from the same verified data.

**Leave out:** Titan's proprietary bundle, its Replay/pine runtime, its
multi-hundred indicator marketplace, and its shader effects. Eclipse's edge is
honest provenance and a small, auditable surface - not feature parity.

### 9.7 Acceptance checks

- Resize from 400 to 1600 px: scale and time axis stay independent, no plot
  reflow, labels never overlap.
- Wheel in/out 40 steps at 16.7 ms budget: no frame > 2x budget after the
  demotion threshold, and the right edge never drifts unless panned.
- Footprint at 14 px/column falls back to candles; at 15 px/column it renders
  numbers, and both agree with the pure `orderflow.test.ts` buckets.
- Profile POC/VAH/VAL match `value-area` fixtures for 68/70/95% and for
  single-price and empty ranges.
- Capability-gated panels show `UNAVAILABLE`, never a synthetic series.

### 9.8 Shipped slice (2026-12-08)

First implementation pass from this plan, landed on the existing canvas engine:

- **Footprint legibility and layout** — `src/lib/chart/canvas/footprint-layout.ts`
  is the new pure decision layer: a 20 CSS px (15 device px) text gate, adaptive
  6-8 px labels, one label per row below 34 px, K/M/B compaction, 2-8 step
  intensity shading, and a ratio + minimum-volume imbalance rule. The registered `builtin.footprint`
  layer (`surfaces.ts`) uses it for `split`, `stacked` and `delta` display modes,
  shades cells by magnitude instead of a flat alpha, marks imbalances on the
  outer edge, and keeps the POC line.
- **Footprint defaults** — turning the study on now fits ~30 columns instead of
  60, so clusters open at a readable width rather than as bars with the numbers
  switched off (`engine.ts` `defaultSpacing`).
- **Footprint readout** — the chart legend (`renderer.ts`) echoes the hovered bar's bid/ask and
  delta (`B … · S … · Δ …`) when the footprint is on.
- **Gesture maths** — `src/lib/chart/canvas/gestures.ts` normalises wheel
  line/page/trackpad deltas into a per-event factor (10% notch, finer trackpad,
  ±10% cap) and implements the inertial fling (friction 12, 18 px/s floor,
  3 000 px/s ceiling). The engine consumes it for wheel zoom and releases a
  fast drag as a glide that stops when it decays or hits the pan clamp.
- **Mode control** — the Charts page shows a Bid | Ask / Stacked / Delta selector
  next to the Footprint study when it is on.
- **Tests** — `footprint-layout.test.ts` (10) and `gestures.test.ts` (9) cover
  the pure rules, and `renderer.test.ts` proves text appears only above the gate
  and that all three modes paint.

Still open from the plan: the multi-surface split (P0), bar-span viewport with
the full 2..10 000 clamp (P1), session profiles/aggregation (P3), the WebGL
depth heatmap (P4) and the multiplexed live transport (P5).
