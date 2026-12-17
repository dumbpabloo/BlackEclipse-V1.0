---
title: Charts, orderflow and tools — complete inventory and gap register
status: Current
last-verified: 2026-12-16
---

# Charts, orderflow and tools — complete inventory

This is the exhaustive checklist behind the charts work. It lists every chart
type, indicator, drawing tool, orderflow surface, data product and assistant
tool found in the two reference products, then states exactly what Black
Eclipse has and what is still missing.

Sources:
- **LSE Terminal** — cloned source at `londonstrategicedge/lse-terminal`
  (commit `445fa13a1aa28228a279b0d076a0bdfac4a9ef5a`), `frontend/src`,
  `lse_terminal/ui/static`, `lse_terminal/indicators`, `guide.md`.
- **QuantPad** — public product/data/API pages (`quantpad.ai`,
  `quantpad.ai/live`, `/data`, `/data/depth`, `/llms/external-data.md`).
- **Black Eclipse** — `Black-Eclipse-site/src/lib/chart`,
  `src/lib/orderflow`, `src/components/screens/charts`, `python/harness/orderflow`.

---

## 1. Chart engine shapes

| Area | LSE Terminal | QuantPad | Black Eclipse today |
|---|---|---|---|
| Main renderer | Custom React canvas (`ProChart.tsx` 9.5k lines + pure renderers) | Web app custom | Custom Canvas2D (`canvas/{renderer,engine,registry,surfaces}`) |
| Chart types | Candles, Bars (drawn as candles in build), Line, Area; Renko exists in engine/types | Candles, Footprint, Volume bubbles | Candles, OHLC, Line, Area, **Orderflow candles** (delta body + footprint clusters), **Renko** (derived bricks) |
| Timeframes | tick, 1s, 30s, 1m, 5m, 15m, 30m, 1h, 4h, 1d, 1w (engine knows 5s/10s/15s/2m/3m/10m/2h/1M too); imported files native or coarser | Seconds/minutes/hour/day/year plus raw trades/quotes | 1m, 3m, 5m, 15m, 30m, 1H, 2H, 4H, 1D, 1W, 1M — **no tick / second / 30s** |
| Layout | 10 grid presets up to 8 panes + per-pane symbol/timeframe + sync symbol/interval/crosshair/time; separate OS windows | Arbitrary pane layout; each pane any tool/Monitor; resizable, saved layouts | Grid 1/2/4 + resizable vertical pane tree; sync flags; pane reorder/collapse/remove; horizontal split not implemented |
| Indicators | ~100 frontend-native (list §2) + 103 Python engine + 13 Pine files + safe Python subset + formula DSL | Built by agent/code | **94 classic indicators shipped** (classic.ts + math.ts + math-extra.ts; full LSE ~100 frontend catalogue) + 9 native originals + 8 market-structure layers; Chart Tools SDK (declarative expression + sandboxed JS) can add overlays/panes/dock tools; no full Pine/Python indicator runtime in chart |
| Drawings | **33 tools** (list §3) | Limited | **11 tools** (`trendline, ray, horizontal, vertical, rectangle, fibonacci, text, arrow, measure, long-position, short-position`) |
| Chart interaction | Wheel zoom at cursor, pan, double-click reset, Y-axis scale/offset, free mode, pinch/touch, compare? live lines, bid/ask, bar countdown, positions SL/TP draggable | Drag/zoom, crosshair, panes | Wheel zoom at cursor, pan, double-click reset, touch, crosshair, live price, positions SL/TP, pane splitters |
| Appearance | Candle body/border/wick colours, background/opacity, grid colour/opacity/density, scroll sensitivity, axis label/line, ticker colours, crosshair colour/bg, timezone (local/UTC/10 zones), alert colours, events, SL/TP colours | Minimal | Palette-driven theme/colours; no full per-chart settings dialog parity yet; no alert lines settings |
| Templates | Save/apply symbol+tf+type+indicators+params+appearance; immutable chart links embedding Pine/chart-python source | Saved layouts; agent-built tools saved into layout | Full-layout templates (`orderflow-scalp`, `book-depth`), custom save/delete, paneTree/tools/studies; `/api/charts/templates`; no URL chart links |
| Export | Not prominent | Not listed | PNG canvas + CSV bars |

---

## 2. Indicators — complete list from LSE Terminal

### 2.1 Frontend-native indicator catalog (~100 entries)

A/D Line · Acceleration Bands · ADX · Alligator · ALMA · APO · Aroon · ATR ·
Awesome Oscillator · Balance of Power · BB %B · BB Width · Bollinger Bands ·
Camarilla Pivots · CCI · Chaikin Volatility · Chande Kroll Stop · Chandelier
Exit · Choppiness Index · CMF · CMO · Connors RSI · Coppock Curve ·
Correlation · DEMA · DeMark Pivots · Donchian Channels · DPO · Ease of
Movement · Elder Ray · Envelopes · Fibonacci Retracement · Fisher Transform ·
Force Index · Fractals · Gator Oscillator · Historical Volatility · HMA ·
Ichimoku Cloud · KAMA · Keltner Channels · Klinger Volume · KST · Linear
Regression · LR Slope · LSMA · MACD · Mass Index · McGinley Dynamic ·
Median Price · MFI · Momentum · Moving Averages · NATR · Net Volume · NVI ·
OBV · Parabolic SAR · PFE · Pivot Points · PPO · Price Channel · Psychological
Line · PVI · PVO · PVT · Qstick · Rel Volatility Index · Relative Vigor ·
ROC · RSI · R-Squared · Schaff Trend Cycle · SMI · SMMA · Squeeze Momentum ·
Standard Deviation · Stochastic · Stochastic RSI · Supertrend · T3 · TEMA ·
TRIX · True Range · TSI · Twiggs Money Flow · Typical Price · Ulcer Index ·
Ultimate Oscillator · VHF · Volume · Volume Oscillator · Volume Profile ·
Volume SMA · Vortex · VROC · VWAP · VWMA · Weighted Close · Williams %R ·
WMA · Zig Zag · ZLEMA.

### 2.2 Python engine indicators (103 files, exact filenames in `lse_terminal/indicators/`)

`acc_bands, adl, adx, alligator, alma, ao, apo, aroon, atr, bb_percent,
bb_width, bollinger, bop, camarilla, cci, chaikin_vol, chandelier,
chande_kroll, choppiness, cmf, cmo, connors_rsi, coppock, dema, demark,
donchian, dpo, elder_ray, ema, envelopes, eom, fib_retracement, fisher,
force_index, fractals, gator, hist_vol, hma, ichimoku, kama, keltner,
klinger, kst, lin_reg, lr_slope, lsma, macd, mass_index, mcginley,
median_price, mfi, momentum, natr, net_volume, nvi, obv, pfe, pivots, ppo,
price_channel, psar, psych_line, pvi, pvo, pvt, qstick, roc, rsi, rvi, rvol,
r_squared, sma, smi, smma, squeeze, stc, stddev, stochastic, stoch_rsi,
supertrend, t3, tema, trix, true_range, tsi, twiggs_mf, typical_price, ulcer,
uo, vhf, volume, volume_osc, volume_sma, vortex, vroc, vwap, vwma,
weighted_close, willr, wma, woodie, zigzag, zlema`

### 2.3 Bundled Pine Script files (13)

`adaptive_ma_pack, cci_zones, ema_ribbon, hma_wma_cross, klinger_oscillator,
kst_signal, obv_trend, order_blocks, rsi_bands, sma_ribbon, trend_strength,
tsi_signal, zscore_pane`

### 2.4 Black Eclipse indicator gap vs LSE

- Missing the ~90 indicators in §2.1 not in the 9 classic TS definitions
  (SMA/EMA/WMA/RSI/MACD/ATR/Bollinger/VWAP/OBV).
- Structure registry has 8: swing highs/lows, BOS, CHOCH, order blocks, FVG,
  liquidity, sessions, opening range — not the same as LSE's indicator list.
- No first-class "write Python indicator in editor → chart" pipeline in
  Black Eclipse Charts yet (Chart Tools compute expressions + sandbox are a
  subset, and the `study` tool kind is not yet painted in the indicator
  registry).
- No Pine Script runtime / TradingView-compatible study execution.
- No per-indicator warmup UI or indicator settings surface parity (cache +
  warmup runtime exists behind the engine).

---

## 3. Drawing tools — LSE 33 tools vs Black Eclipse 11

LSE full list:
`trend, trendRay, parallelChannel, line, horizontal, horizontalRay,
straightArrow, vertical, text, fibonacci, fibExtension, rectangle, square,
circle, oval, triangle, freeTriangle, parallelogram, octagon, diamond,
pentagon, hexagon, star, cross, arrowBlock, wedge, heart, brush, highlighter,
arrow, long, short, measure`

Black Eclipse: `trendline` (LSE trend/line), `ray` (trendRay), `horizontal`,
`horizontal-ray`, `vertical`, `rectangle`, `square`, `circle`, `oval`,
`triangle`, `free-triangle`, `parallelogram`, `octagon`, `diamond`, `pentagon`,
`hexagon`, `star`, `cross`, `arrow-block`, `wedge`, `heart`, `parallel-channel`,
`fibonacci`, `fib-extension`, `brush`, `highlighter`, `text`, `arrow`
(straightArrow/arrow), `measure`, `long-position`, `short-position`.

Shipped 2026-12-16: all 31 registry tools above (full LSE 33-tool mapping), each
with corner-anchored geometry, hit-testing, translation, persistence and a
vertical side draw rail on the Charts page. Still missing: magnet, marquee
multi-select, and a full drawing-style settings popover.

---

## 4. LSE Terminal orderflow & microstructure — complete inventory

### 4.1 Order book (`exchange-book.js` + `exchange-book-state.js`)

- Level tabs: **Level 1** (best bid/ask), **Level 2** (aggregated price
  quantity), **Level 3 — Order flow** (individual resting orders).
- L1: best bid, best ask, spread.
- L2: bid/ask price tables with quantity, order count, depth-fill bars.
- L3: top-5 ask/bid ladder, per-price order count and quantity, click price to
  inspect queue; Orders-at-price queue inspector (individual Order ID +
  quantity, queue priority ordering, Show more); live order activity table
  (Add/Cancel/Modify/Fill/Trade, side, order id, price, size before→after,
  order count, nanosecond UTC timestamp, paged 24 rows/page, pause/freeze,
  Newer/Older, range counter).
- Whole-book vs observed-since-open distinction and wording; snapshot
  reset/restate, epoch/sequence gap detection and resubscribe.
- Practice/simulated Level 3 mode; source selector; resizable rail.
- Personal **Rithmic** book via `/api/market-data/rithmic/book`.
- Exchange sources: LSE Nasdaq (`XNAS.ITCH`) and CME (`GLBX.MDP3`) via
  `/api/depth/{market}/stream`, levels 1–3, plan-gated.

### 4.2 `ExchangeBook` engine capabilities

- Integer nanodollar prices (BigInt), `BookActivity` ring 16,384 changes,
  `BookTape` typed-array capacity 1,048,576 events with before/after order
  state.
- MBO actions A/M/C/F/T/R, priority queue, staged atomic snapshots.
- `replay()`: walk tape backwards to reconstruct every past state, compute
  largest 1-second mid move, before/after top-5 books, per-second adds/pulls/
  fills/trades, decisive price improvements, trade-vs-pull attribution,
  assistant-readable replay text.

### 4.3 Level 3 rail (`app.js` l3*)

- `/api/mbo/status` contract map (`ESZ6`, `NQZ6`, etc.).
- `/api/mbo/events` 4 s window polled every 2 s (~5 s delayed).
- Rolling **60 s** net stacking heatmap by price (NEW − DELETE), nice-step
  bucketed price zones, centred on last quote (8 zones each side), side
  dominance colours, net size labels.
- Compact **tape**: last 25 events, newest first, ms time, glyph
  `+ / − / ~`, size, price, buy/sell colour.
- Only for recorded futures contracts and keys with MBO plan.

### 4.4 Depth map behind candles (`depthMapSource.ts`, `depthMap.ts`, LSDM)

- Binary `LSDM` v1: header (res, segmentSeconds, priceScale, knownUntil) +
  segments (key book + cell deltas + trade groups), uvarint/svarint.
- Column resolution 1 s (≤1 h), 10 s (≤10 h), 60 s (beyond, kept ~1 day).
- Draws resting liquidity behind candles, dark/light colour ramp, unknown
  buckets stamped grey (never empty), tail refresh by resolution.
- Status text on the Depth map button (resolution, known-until, errors).

### 4.5 Options board

- **Chain** view: Calls/Puts around strike spine, Last/Vol/Prem/IV/Delta,
  Greeks toggle, expiry selector, strikes Auto/16/30/60/All, 15 s auto-refresh.
- **Flow** view: prints stream, call/put filter, minimum premium filters
  ($10k/$50k/$100k/$250k/$1M), flash on new prints, heavier large prints.
- Analytics: put/call volume + premium, total premium, ATM IV, IV smile, ATM
  IV term structure, volume by strike, payoff at expiry per contract.

### 4.6 Other LSE data/market surfaces

- Watchlist with collapsible categories, logos, live price, spread, favorites,
  per-source lists, search, pinned rows; persistent sources.
- Screener: 100 rows/page; columns groups Overview / Performance / Technicals /
  Fundamentals / Options / Positioning / Events; sort/filter; profile card;
  Open chart jump; 30 s refresh.
- News globe + wire; Economic calendar; country indicators; bond yields
  curves (today vs 1m vs 1y); central banks; National statistics.
- Data visualisation (20 chart forms, palette, export SVG/PNG); notebooks;
  21 quant models (GARCH, Kalman, HMM, LSTM, autoencoder, etc.).
- Backtesting: Python strategy IDE, backtest, walk-forward, Monte Carlo,
  bar replay manual trading, ML training; broker ticket/account dock;
  order proposals never auto-executed.
- Data: LSE Global Markets/CME/Nasdaq, Databento, Massive, connected brokers,
  custom provider adapter; CSV/TSV/TXT/Parquet/Feather/Excel/JSON imports to
  data library; sample datasets.

### 4.7 LSE assistant/Toolbox

- Managed models, personal API endpoints, user own agent CLIs (Claude Code/
  Codex), `/` skills, Tools (Python/Pine custom indicators), Pinned answers,
  Packs/shelf, order proposals, dashboard JS widgets in sealed frame reading
  price/data/files only, chart creation/updates from chat, run_backtest,
  walk-forward, Monte Carlo, get_candles, list_datasets, positions/account
  access, multi-window control, screen capture before turns.

---

## 5. QuantPad — complete public feature list

### 5.1 Data
- CME futures: 16 years bars/trades/quotes, 30 days depth; 40+ markets across
  CME/CBOT/NYMEX/COMEX (equity index, rates, metals, energy, FX, grains,
  crypto); trades with nanosecond timestamps + aggressor side; quotes with
  bid/ask size; `mbp-10` 10-level book (price/size/order count), definition/
  statistics/status schemas.
- US equities: 8 years bars, 12 months trades/quotes, 30 days depth
  (`mbp-10`, XNAS.ITCH); options OPRA 13 years bars/trades/quotes (no depth);
  futures options 16 years.
- Continuous series `ES.v.0` (volume roll), `ES.c.0` (calendar),
  `ES.n.0` (open interest), `ES.FUT` whole chain; reconcile SEC EDGAR, FRED.
- CME CME Globex data inside app only; external API/MCP limited to US
  stocks/options preview/streaming.
- Near-exchange Chicago relay (~2 ms); historical full depth.

### 5.2 Charts / orderflow panes
- Candles, **Footprint** (bid/ask volume per price inside each bar), **Volume
  bubbles** (large prints at trade time).
- **Book**: full order book — every resting order at every price, auto-center,
  settings, open as table.
- **Tape** (time & sales): every print, optional open as table.
- **Liquidity heatmap** from full MBO book through time (live).
- **Monitors**: user/agent-programmed panes — gauges, tables, 3D views,
  controls fed by live book + tape, arbitrary layout.
- **3D order-book surface** with tape speed underneath.
- **Book imbalance Monitor**, custom order-flow widgets.
- Agent builds/shortens/sped-up tools, writes code, attaches tool to layout;
  everything in a project is programmable via Python/notebooks/backtests.
- Orderflow at entries, P&L by regime, overnight vs regular, options research
  workflows.
- MCP server for ChatGPT/Claude/Grok/Cursor/any MCP app.

---

## 6. Black Eclipse — current actual inventory

### 6.1 Chart engine
- `ChartCanvasEngine` + `ProChart`-style pure renderer, registered layer/pane
  stack (`registry.ts`, `builtins.ts`, `surfaces.ts`), layout v2, pane tree
  (vertical splits, reorder/collapse/remove, drag reorder), pane surface panes
  (tool, TPO, depth heatmap), main overlays (footprint, exact/candle profile,
  bubbles, liquidations, tool overlays).
- Chart types: candlestick, OHLC, line, area, **Orderflow candles** (body
  coloured by delta, split strip, auto footprint clusters, delta label).
- Timeframes: 1m, 3m, 5m, 15m, 30m, 1H, 2H, 4H, 1D, 1W, 1M — all 11 now shown
  in the Charts header (was 7).
- Indicators: **81 definitions** — 9 original natives + **64 classic indicators**
  (`src/lib/chart/indicators/classic.ts`, math in `math.ts`): DEMA, TEMA, HMA,
  ZLEMA, KAMA, LSMA, ALMA, SMMA, VWMA, Donchian, Keltner, Supertrend,
  Parabolic SAR, Ichimoku, Pivot Points, Fib Retracement, ADX, CCI, Williams
  %R, Stochastic, Stochastic RSI, MFI, Momentum, ROC, CMO, TRIX, PPO, PVO,
  Ultimate Oscillator, Awesome Oscillator, CMF, A/D Line, Force Index, Ease of
  Movement, Vortex, Aroon, Choppiness, VHF, BB %B, BB Width, Mass Index, Std
  Dev, True Range, Volume Oscillator, VROC, Fisher Transform, DPO, Coppock,
  BOP, Elder Ray, APO, RVI, KST, PFE, R², Chaikin Volatility, Net Volume, NVI,
  PVI, PVT, Typical/Median/Weighted Close, Volume SMA; plus 8 market-structure
  layers; LRU cache keyed by definition/settings/symbol/timeframe/lastClosedBarTime;
  incremental warmup/preview_open runtime; Chart Tool SDK expression functions.
- Drawings: **31 tools** (full LSE coverage) + vertical side rail on the Charts page.
- Templates: built-ins clean/trend/momentum/volatility/orderflow-scalp/
  book-depth + custom templates saved to `/api/charts/templates`; PNG/CSV
  export; theme palettes; chart state publishing for harness.

### 6.2 Orderflow built today
- **Orderflow dock** (right rail): tabs Tape, Ladder, TPO, Big, Values, Liq,
  Depth; DOM ladder with Vol/Bids/Sold/Price/Bought/Asks + Vol/Delta/Range/
  Spread footer; Tape list; TPO table; Big prints; Value area; Liquidation
  summary.
- **Orderflow endpoints**: `/api/orderflow/{live,stream,profile,tpo,tape,
  depth-map,capabilities,trades,footprints,depth,ingest}`.
- **Venues**: Binance, Bybit, OKX, MEXC, Hyperliquid public trades/depth
  snapshots, live venue selector persisted in localStorage; SSE stream from
  `/api/orderflow/stream` (trades + depth).
- **Depth history**: `DepthHistorySegment` persisted segments (`lsdm-json-v1`),
  writer/reader, lazy ingest from `DepthSnapshot`, retention writes segments
  before pruning raw snapshots, segment retention window.
- **Trade persistence**: `TradeTick` and `DepthSnapshot` Prisma models +
  opt-in collector for crypto; `OrderflowRollup` retention (7d raw default,
  rollups kept, 30d raw depth default).
- **Orderflow studies/overlays**: footprint clusters (bid/ask cells, POC,
  delta footer, density rules), exact-trade/candle profile, TPO bars, depth
  heatmap grid, volume bubbles, liquidations overlay, CVD/Delta-bars/VB Chart
  Tools examples.
- **Options panel**: Black-Scholes synthetic volatility surface/Greeks/expected
  move/realized vol from chart bars — explicitly derived, not live OPRA chain
  or flow.
- Chart Tool SDK: declarative + sandboxed iframe JS, `/chart-tools` Python
  store/routes, `chart_get_state`, `chart_tool_*`, `chart_layout_*`,
  `chart_tool_preview`, prompt guide, Tools rail with “Create a tool with AI”.

---

### 6.3 Orderflow parity shipped 2026-12-17
- **Demo paper trading DOM**: local paper account with simulated fills at the live book, persisted in localStorage, labelled DEMO PAPER.
- **Free options chain + flow**: Deribit public (crypto) + CBOE delayed (US equities), rendered in the options panel with expiry selector, chain table and option-flow prints.
- **Free L3 queue book**: Coinbase Exchange public level-3 endpoint, normalized per-order queues and L3 tab in the orderflow dock.
- **Monitor pane** (`builtin.monitor`): orderflow readout pane showing profile POC/value area/flow gauge, TPO POC/periods, depth grid shape, big-print and liquidation counts (honest empty state when no data).
- **3D order-book surface pane** (`builtin.orderbook-3d`): pseudo-3D painted depth columns from the depth grid, heat-coloured with a tape-speed strip from print notional; both wired as studies toggles (Monitor / 3D book) and registered pane layers.
- **Live venue persistence**: all supported SSE venues persist trades/depth through a shared deduped buffer + timer; writes flow into existing retention/rollup and depth-history segments.
- **Footprint v3**: imbalance threshold, diagonal imbalance ticks, visible/column scaling, POC highlight, delta footer.
- **Volume profile**: HVN/LVN node markers, naked-POC lines from earlier footprint columns.
- **TPO**: period letters, initial balance band, single prints, value-area/POC.
- **Tape**: pause/freeze, side filter, min-notional tiers, large-print emphasis.
- **Orderflow candles** already shipped (delta body/outline/split strip/auto footprint).

## 7. Complete gap register (what is missing or incomplete)

Ordered by severity; this is the build checklist.

### P0 — Orderflow missing versus LSE/QuantPad
1. **L3 / MBO order book**: individual orders per price, queue priority,
   order IDs, snapshot/restated book, whole-book vs observed state; Rithmic
   book adapter; exchange MBO rail (net stacking + event tape) like LSE.
2. **DOM ladder as a tradeable ladder**: click-to-order, auto-center,
   price grouping, depth bars, imbalance colouring, cumulative size,
   bid/ask spread controls, multi-venue book merge; current DOM is read-only
   summary table.
3. **Live book heatmap**: current depth heatmap only works if raw
   `DepthSnapshot`/segments exist (collector opt-in); live SSE depth is not
   accumulated into history and there is no true live liquidity heatmap
   overlay behind candles. Needs live depth buffer + segment writer.
4. **Footprint v3**: shipped 2026-12-17 - configurable imbalance ratio (Studies strip Imb 2/3/4:1 cycle), horizontal + diagonal imbalance marks (Diag toggle), per-column or visible-range scaling, POC highlight, delta footer (`analyzeFootprintLevels` + `renderFootprintSurface`). Remaining: footprint-only chart mode.
5. **Tape/T&S parity**: shipped 2026-12-17 - pause/freeze, buy/sell side filter, min-notional tiers ($10k/$100k/$1M), large-print emphasis. Remaining: multi-venue tags and historical scroll-back.
6. **Volume profile parity**: shipped 2026-12-17 - HVN/LVN node markers, naked-POC overlay from footprint columns, VAH/VAL/POC lines, exact vs derived badge, visible/session/anchored window mode selector (`filterProfilePrints` + cycle button in the studies strip). Remaining: value-area percentage input UI.
7. **TPO parity**: shipped 2026-12-17 - period letters (A/B/C...), initial-balance band, single-print markers, value-area/POC lines, period-size selector (15m/30m/1h/2h cycle button). Remaining: session-range split in the dock.
8. **Options chain + flow**: free connectors shipped 2026-12-17 - `lib/orderflow/options-free.ts` normalizes Deribit public option book summaries + last trades (live crypto chain/IV/OI + flow prints) and CBOE public delayed-quotes CDN (US equity chain/Greeks/OI, labelled delayed); `/api/orderflow/options` endpoint; `ChartsOptionsPanel` now fetches and renders the live/delayed chain table, expiry selector and flow prints above the HV-derived analytics (explicit unavailable fallback). Remaining: OPRA realtime feed if a key is supplied.
9. **Live venue persistence**: shipped 2026-12-17 - `/api/orderflow/stream` now buffers and flushes every venue's streamed trades and depth snapshots into `TradeTick`/`DepthSnapshot` via `stream-persist.ts` + `stream-persist-runtime.ts` (deduped across connections/reconnects, default on; `ORDERFLOW_STREAM_PERSIST=0` opts out). Remaining: backfill jobs and explicit collector coverage for every venue.
10. **200ms–2s depth/liquidity history**: no 30-day full L2 depth retention or
    historical depth replay UI; only persisted segment grid when snapshots
    exist.

### P1 — Missing charts/tools from LSE
11. **Indicators**: full LSE ~100 frontend-native catalogue covered (94 classic + 9 original = 103 technical definitions; 111 with structure layers). Remaining: Python-engine parity (103 modules), Pine runtime, and Volume Profile as an indicator (currently the VP surface overlay).
12. **Drawing tools**: all 31 tools shipped 2026-12-16 (full LSE 33-tool mapping); magnet, marquee multi-select, style popover, and side-rail edit toolbar (undo/redo/duplicate/lock/visibility/delete + engine history) shipped 2026-12-17. Remaining: none in the side rail.
13. **Timeframes**: 5s/10s/15s/30s (resampled from Binance 1s) and 2m/10m (resampled from 1m) added 2026-12-17 via `resample-bars.ts` wired into the subscription manager; 1s/1m/3m/5m/15m/30m/1H/2H/4H/1D/1W/1M supported and the header exposes all 18 timeframes. **Renko** chart type added (pure `canvas/renko.ts` brick builder, rendered as packed wick-less bricks; selectable in the chart-type menu). Remaining: raw tick data and imported-file native resolution rules.
14. **Chart layout/settings parity**: full appearance dialog, alert lines &
    notifications, economic-event/ideas toggles, timezone list parity,
    per-chart scroll sensitivity, compare overlays, chart links/shareable URL.
15. **Multi-window/desktop parity**: Black Eclipse desktop exists, but chart
    view split/window state parity and link groups (`symbol/timeframe/
    crosshair/range`) need verification/extension.
16. **Screener/watchlist/news/calendar/bonds/central banks** are separate LSE
    tools; not part of current Charts page — decide whether to port.

### P1 — Chart engine/UX
17. Horizontal split tree (current pane tree only vertical).
18. Tool `study` kind rendering in indicator registry / pane pipeline (manifest
    supports `study` but not painted by indicator layer).
19. Custom dashboard/widget integration of chart tools (widgets SDK vs chart
    tool SDK are separate; unify).
20. Orderflow alerts (`price/ladder imbalance/delta/spike`), session stats
    strip, orderflow chart templates market-specific.
21. Full pane settings (per-pane height persistence across reloads is partial;
    collapsed height doesn't affect splitter geometry perfectly).

### P2 — QuantPad-like programmable monitors
22. **Programmable Monitor panes**: gauges, tables, 3D views, interactive
    controls fed by live book/tape; current Chart Tools sandbox returns
    display lists but no interactive controls/3D DOM.
23. **3D order-book surface** + tape speed surface; WebGL/large canvas.
24. **Full-depth MBO order book**, auto-center, order grouping, table view;
    all resting orders not top N.
25. **Agent-built tools attached in layout** — partially shipped via
    `chart_tool_create/attach`; missing Monitors/interactive controls/3D and
    tool persistence across multi-user/project templates.
26. **Venue/data expansion**: Hyperliquid done; add CME/Nasdaq/Databento
    authorized feeds, equities/options/futures adapters, 30-day depth history;
    MCP/SDK data API parity.

### P2 — Data/ops
27. Retention job scheduling/daemon (script exists, not scheduled), snapshot
    compaction/binary payload (currently JSON), backfill jobs per venue.
28. Live trade/depth capture for every supported venue (collector today is
    Binance-specific opt-in).
29. Options data/chain provider, economic/calendar/news integration in charts.
30. Chart PNG/PDF/report export/snapshot to Artifact Center; share links.

---

## 8. Complete prioritised tool list to build

**Orderflow engine / data**
- [ ] L3 MBO book + queue inspector + whole-book handling
- [ ] Rithmic book adapter in Charts orderflow dock
- [ ] Live depth writer/stream → `DepthSnapshot` → `DepthHistorySegment`
- [ ] Full `mbp-10`-style depth feed adapters + historical depth backfill
- [ ] Trade/depth collector for Bybit/OKX/MEXC/Hyperliquid + retention cron
- [ ] Option chain/flow provider + analytics

**Orderflow panes/overlays**
- [ ] Footprint v3 (imbalance, POC/NPOC, scaling modes, settings)
- [ ] Volume profile modes (visible/session/anchored, VAH/VAL/HVN/LVN)
- [ ] TPO letters/IB/single prints
- [ ] Live book heatmap overlay + depth heatmap legend
- [ ] Tape/T&S full pane (filters, pause, speed, big prints)
- [ ] Tradeable DOM ladder (auto-center, grouping, depth bars, order entry)
- [ ] Orderflow candles settings (delta/body/footprint/colour modes)
- [ ] CVD/delta pane with divergence markers and session reset
- [ ] Volume bubbles/liquidations controls + history

**Charts/indicator platform**
- [ ] Port remaining LSE indicators (~90) or Python/Pine runtime in Charts
- [ ] All 33 drawing tools + drawing editor/magnet
- [ ] Tick/second timeframes + Renko
- [ ] Horizontal split tree + pane settings
- [ ] Compare overlay, chart links, alert lines, full appearance settings
- [ ] Wire `study` Chart Tool kind into indicator registry

**Programmable / AI**
- [ ] Monitor SDK (interactive controls, gauges, tables, 3D)
- [ ] 3D order book surface + tape speed
- [ ] Chart widget ↔ dashboard widget unification
- [ ] Agent tool coverage for orderflow queries (`orderflow_*` tools)

This register is the complete “do not miss anything” checklist.
