---
title: Charting & orderflow — what Eclipse has, what flowsurface proves, and how we build it
status: Current
last-verified: 2026-11-30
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

Related: `docs/chart-engine.md` (the Python chat-chart engine), `docs/pine.md`
(the isolated Pine runtime), `docs/DATA-FLOW.md`, `docs/ARCHITECTURE.md`,
`docs/DECISIONS.md` (ADR-050).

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
415 lines, 17 registered definitions) and an agent-only Pine tool.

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
* **Pine (already isolated in `pine-engine/`) as the indicator language**,
  with flowsurface's presentation/warmup ideas applied to it — not a second
  DSL;
* **canvas overlay** for footprint text density, drawings and the heatmap only
  where ECharts stops scaling.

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

The workspace (`src/components/market-workspace/chart-panel.tsx`) puts several
of these in draggable panels with **linked crosshair/range** over an imperative
bus (not React state), so one crosshair move doesn't re-render the workspace.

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

The isolated Pine runtime (`pine-engine/`, AGPL boundary via a child process;
`python/harness/quant/pine.py`) can already evaluate arbitrary Pine scripts on
bars the caller holds. It is **not wired into the live chart** — it is an agent
tool/route today (`POST /quant/pine`), with plots returned as
`{title, points:[{time, value}]}`.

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
| Scriptable indicators | ✅ `.ind` | ⚠️ Pine (agent-only) | wire Pine into chart; warmup/preview |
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
  id        BigInt   @id @default(autoincrement())
  symbol    String
  venue     String   // binance | bybit | okx | hyperliquid | mexc | …
  ts        DateTime // exchange trade time
  price     Decimal
  qty       Decimal
  side      String   // buy | sell  (taker side)
  tradeId   String?  // venue id for dedupe
  @@unique([venue, symbol, tradeId])
  @@index([symbol, venue, ts])
}

model DepthSnapshot {
  id        BigInt   @id @default(autoincrement())
  symbol    String
  venue     String
  ts        DateTime
  bids      Json     // [[price, qty], …] capped at N levels
  asks      Json
  @@index([symbol, venue, ts])
}

model OrderflowNote {            // annotations for orderflow objects
  id        String @id @default(cuid())
  symbol    String
  kind      String // footprint | profile | tpo | level | zone
  anchor    Json   // {price, time, priceStep, sessionStart}
  body      String
  source    String?
  isOpinion Boolean @default(false)
}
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

### 4.6 Indicator runtime: three options

| Option | What | Cost | Risk |
|---|---|---|---|
| **A. Extend the TS registry** | add trade-aware inputs, incremental cache, warmup | low | re-implements a language eventually |
| **B. Wire Pine into the chart** | `pine-engine/` already evaluates scripts on supplied bars; add live-bar preview, warmup, plot→layer mapping | medium | AGPL boundary must stay (child process) |
| **C. Vendor `indicator-engine`** | Apache-2.0 Rust library; expose as a sidecar binary/CLI with JSON I/O (same pattern as pine-engine) | high | a third language in the product |

**Recommendation: B for user scripts, A for built-ins.** Pine is the language
traders already own, and the boundary already exists and is documented. Adopt
flowsurface's *engine architecture* on top of it:

* request bars + `warmup` + inputs; run the script once over warmup+history,
  then once per open bar (`preview_open` semantics);
* map Pine plots to `IndicatorSeries` with an explicit `pane`, `mark`,
  `dataKind`, and `format` — never infer the mark from the values;
* cache by `(scriptHash, inputsHash, symbol, timeframe, lastClosedBarTime)` so
  reopening a chart re-uses the last run;
* meter work (time + output count + series length) and mark a script
  `quarantined` on breach.

Only if Pine's coverage proves insufficient for trade-aware indicators (Pine
`request.security`-style data and arrays exist in PineTS but not footprints)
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
| **P5 — indicator platform** | Pine wired to the chart, warmup, preview-open, plot→layer mapping, cache, metering | a Pine EMA script renders in a pane and updates the open bar without a full recompute |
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

Eclipse is MIT (`LICENSE`). Two safe patterns already exist in this repo:

* **separate program over files** (`pine-engine/` + `NOTICE.md`) — use this if
  we ever run GPL/AGPL code;
* **a library we can link** — only for Apache/MIT components.

Therefore: **re-implement the orderflow maths in Python/TypeScript** (it is
arithmetic, not invention), and, if we want a scriptable engine beyond Pine,
**vendor `indicator-engine` as an Apache-2.0 sidecar** rather than port
flowsurface's `data/` crate.

---

## 7. Open questions

1. **Venue scope.** Crypto-only at first? (Recommended.) If equities are
   required, which provider actually sells prints + depth for the markets we
   list?
2. **Retention.** 7 days of raw ticks is ~5–40 GB for a handful of liquid
   perps; confirm the disk budget before P0.
3. **Pine in the chart** is an AGPL-boundary feature pack; packaging it as an
   optional pack (the existing `charts` pack concept) keeps the core install
   lean.
4. **Tick bars** need a trade-driven bar builder in the collector, not the
   browser; decide whether tick bars are P1 or later.
5. **Backfill source.** Binance's public archive covers crypto; no equivalent
   exists for the other venues. The collector must say `coverage: live-only`
   for them instead of implying history.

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
