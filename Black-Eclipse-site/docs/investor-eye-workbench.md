---
status: Current
last-verified: 2026-11-30
owner: investor-eye
---

# Investor Eye — God's Eye View REA and geospatial investment workbench

This document does two jobs:

1. records a **reverse-engineering analysis (REA)** of
   [`bilawalsidhu/gods-eye-view`](https://github.com/bilawalsidhu/gods-eye-view)
   at commit `2f73560` (v0.3.0, MIT), and
2. specifies the **Investor Eye workbench** that replaces the previous
   map-plus-stacked-cards page.

The analysis is source-first: the repository is complete source, so ordinary
repository tools are the correct evidence type (REA's native/binary path is not
needed). Runtime claims about GEV are limited to what its source and docs state;
the hosted app was not executed as part of this pass.

---

## 1. What God's Eye View actually is

GEV is not a map widget. It is a **geospatial sensor-fusion console** built as a
Vue 3 + Pinia + Vite application around Cesium, with a Node server for provider
proxying and an MCP server for agents.

| Layer | Evidence |
| --- | --- |
| Vue 3.5 + Pinia + Vite 6 + Cesium 1.124, Node ≥24 | `package.json` (dependencies / engines) |
| 4,406 source files, 191 server files, 1,450 unit tests | file count of `src/`, `server/` |
| 34 first-class data layers (flights, vessels, satellites, quakes, fires, weather, CCTV, ALPR, radio, cables, datacenters, dams, awareness…) | `src/voice/layerManifest.js` `VOICE_LAYER_MANIFEST` |
| Provider proxies + local MCP server | `server/providers/*`, `server/mcp/{server,plugin,stdio}.js` |
| Keyless-first sources; optional Google/Cesium/OpenAI keys | `README.md` Quick Start; `docs/APPLICATION.md` |
| Photo-real globe, cockpit, sensor skins, voice, share links | `README.md` feature table; `docs/*` |

The architecture separates four constructors — scene, controls, data, tools —
and owns teardown in reverse order (`docs/APPLICATION.md` §Lifecycle). That is
worth copying at the module-boundary level: a geospatial surface should have one
lifecycle owner and one input dispatcher, not per-widget listeners.

### 1.1 The layer contract

Every layer is a module with `init/enable/disable/update/destroy`, stats, and an
**analyst record accessor**. The infrastructure export documents the contract
explicitly (`docs/INFRASTRUCTURE-LAYERS.md`):

- disable retains data, clears selection/listeners;
- destroy aborts fetches and discards late results;
- a layer never creates its own viewer/store/overlay host;
- features carry provenance/selection metadata as `meta`.

This is the right shape for Eclipse too: a layer should be a data + behaviour
descriptor, and rendering should be a separate adapter. Investor Eye already
has a lighter version of this (`MapLayer` in
`src/lib/investor-eye/types.ts`), but it lacks lifecycle, per-layer stats and
per-layer freshness.

### 1.2 The analyst query engine

`src/data/analystEngine.js` answers questions over **records already loaded in
the layers** — count/filter/rank flights, ships, satellites, fires, quakes. Its
important properties:

- the engine is pure and surface-free; voice/panels consume the returned
  `items` with stable `{layerKey, id}` identities
  (`src/data/analystEngine.js:1-18`);
- spatial scopes are first-class: `view`, `region`, `radius`, `anywhere`,
  `area`, `drawn`, `annotation` (`:71-79`);
- field types and units are declared per layer, so “above 10,000 ft” and “within
  150 km of Houston” are validated, not guessed (`:146-240`);
- **follow-up memory**: “which of those is closest?” re-queries the previous
  result set (`followUp: true`) instead of re-scanning the world (`:700-760`);
- no fetching inside the engine; a region resolver is injected.

The investment translation is direct and stronger: *“which of my holdings are
within 500 km of a critical energy event, ranked by portfolio weight?”* is the
same query shape with a different record vocabulary.

### 1.3 The World Packet

`src/agent/worldPacket.js` builds a **model-free**, bounded snapshot of the
current view for voice/agents: camera pose, active style, tracked entities,
enabled layer rows, each layer’s count/error/feed state/source/last update, and
a `feedProvenance` envelope (`:96-167`). Disabled layers are excluded so a
model’s context budget stays bounded.

This is the single best idea to copy for an investment agent: give the agent a
**state packet** (what the user is looking at, what is loaded, how fresh it is)
before it answers, instead of letting it free-associate over a prompt. It is
also the seam that prevents an agent from narrating a stale feed as live.

### 1.4 Feed-state honesty

`src/data/layerSnapshot.js` defines one vocabulary —
`nominal | loading | degraded | stale | partial | fallback | unavailable` — and
a worst-state reducer (`:27-123`). A disabled layer is `off`, not `nominal`. A
key-blocked layer is `unavailable`, not zero. A layer with a zero count can be
honestly `nominal`.

Investor Eye already has a provenance enum (`LIVE/DELAYED/CACHED/...`) and
`SourceStatus`; what it lacks is per-layer feed state on the map surface. The
workbench surfaces source state in the Sources pane and keeps the global status
chip honest, but a future pass should adopt the full GEV vocabulary per layer.

### 1.5 One command surface (omnibar)

`src/ui/omnibarIntent.js` parses a single line into an ordered plan: clear map,
camera moves, panel open/close, layer on/off, style, HUD, radio, cockpit, follow
entity, then a place. Examples in its header: “noir and cctv near austin, north
up”. The ordering matters: move the camera first, load layers for the new view,
follow last (`:1-10`).

The transferable pattern is **one text/command surface with a visible plan**,
not a chatbot bolted onto a toolbar. Eclipse's workbench adds ⌘K with the same
spirit but a deterministic action list (no model on the command path).

### 1.6 Shareable state as a codec

`src/data/layerState.js` encodes layer visibility and options into a compact,
versioned token with reserved short codes and bounded untrusted input
(`:14-37`). The comments are unusually explicit about forward compatibility:
an absent token keeps its historical meaning so old links never silently change
meaning (`:112-136`).

The lesson for Eclipse: saved views and shared map states must be **versioned
and validated**, and an old saved view must never resurrect a retired layer or
a stale observation. Investor Eye's `SavedView` already stores view state only;
the workbench keeps that rule.

### 1.7 MCP and agent access

`server/mcp/*` serves a local, loopback-only MCP endpoint (`plugin.js:1-8`,
`:62-98`) over a tool catalog of 40 queries: earthquakes, fires, aircraft,
vessels, satellite passes, CCTV, ALPR, radio, places, routes, weather, imagery,
cables, infrastructure, regional briefs (`src/tools/index.js:86-127`). Tools
return `{ summary, data }`, support area/limit schemas, and declare error codes
(`src/tools/catalog.js:18-138`).

For Eclipse, the analogous surface already exists in the Python harness. The
REA recommendation is not “add another MCP server”; it is to expose the
**workbench state + exposure query as tools** so an agent can answer “what is my
energy exposure doing?” with the same data the page shows.

### 1.8 UI language

GEV's design tokens are a dark sci-fi console: near-black background, cyan
accent, Inter + JetBrains Mono, 16px panels, 150/300ms cubic-bezier motion,
global focus-visible rings (`src/ui/styles/foundation.css:6-44`). Its lessons
that survive translation to Eclipse:

- persistent side rails with one panel open at a time (`docs/UI-OWNERSHIP.md`);
- never bury the primary surface under a stack of cards;
- keyboard focus is a global state;
- dense labels are uppercase, small, tracked; numbers are mono;
- floating surfaces are portaled so frost/positioning works.

What does **not** transfer: the cockpit/HUD/sensor-skin theatre, the 3D globe as
the default, and 34 layers on by default. An investor needs a small, ranked
answer surface, not a spy satellite simulator.

---

## 2. Gap analysis: why GEV cannot be copied wholesale

A repository-wide search for `portfolio|investment|stock price|equity` across
`src/` and `server/` returns **0 matches**. GEV is an OSINT/observation console:
it knows where a ship is, not what the user owns or what the ship is worth.

| Question an investor asks | GEV capability | Gap Eclipse must fill |
| --- | --- | --- |
| Where is my exposure? | none | holdings → country/sector weights; exposure table |
| What matters now? | severity/density + analyst counts | severity × relevance × corroboration × recency × portfolio overlap |
| What is connected? | entity context + nearby roster | event → country → channel → asset → observed price |
| What if this channel moves? | weather/scenario overlays, no finance scenarios | deterministic channel scenarios with matched events, affected countries, portfolio overlap |
| How fresh is this? | excellent feed-state vocabulary | per-layer state + source provenance on the workbench |
| Can I return to this view? | share-link codec + saved scenes | saved views + scope radius + layer/window/projection |

Eclipse already has the event vocabulary, source governance, market
observations, portfolio engine, graph and dossier. The redesign therefore
**reuses** those and adds the missing decision layer rather than forking a
second data stack.

---

## 3. What to copy / improve (ranked)

| # | GEV pattern | Copy | Improve for Eclipse | Where it landed |
| --- | --- | --- | --- | --- |
| 1 | Map is the primary surface, controls are persistent | yes | shrink chrome; put layer control in a vertical rail, not a chip strip | `layer-stack.tsx`, page layout |
| 2 | One command surface | yes | deterministic actions only; no model on the query path | `command-palette.tsx` |
| 3 | Layer manifest with typed query fields | yes | add `asset/country/channel` records and per-layer feed state | future; current `exposure.ts` |
| 4 | World Packet | yes | include holdings, scope radius, selected event, saved-view id | future agent packet |
| 5 | Feed-state honesty | yes | per-layer chips + “retained/partial” counts on map | `analysis-rail` Sources, map readout |
| 6 | Follow-up query memory | yes | “which of those hits my portfolio hardest?” | future; `buildSignalBoard` is the first ranking slice |
| 7 | Versioned share codec | yes | saved views already view-only; add radius/heat/rails | `store.ts` persisted fields |
| 8 | Agent tools over live state | yes | reuse Python harness tools; do not add a second agent loop | future |
| 9 | Sensor/cockpit theatre | no | would bury the decision and cost GPU | explicitly not copied |
| 10 | 34 layers on by default | no | rank layers by investment relevance; portfolio/economy first | `LayerStack` grouping |

### What we deliberately did not copy

- **Cesium / 3D globe as the default.** Investor Eye already has a lazy
  `echarts-gl` globe and a flat ECharts map; the map adapter is the right
  boundary. Adding Cesium would duplicate the engine, hurt startup and violate
  the repo's dependency rule.
- **Voice/realtime as a requirement.** The command palette gives discoverability
  and keyboard speed without a microphone, model key or latency.
- **The full 34-layer catalog.** Investment layers are a subset; the layer
  stack still exposes all existing Investor Eye layers, with group solo and
  search so density is controllable.
- **GEV data.** Its sources have their own licences/terms. Eclipse keeps its
  governed source catalog and attribution; the REA copied patterns, not data.

---

## 4. The redesigned page

### 4.1 Layout

```
┌──────────────────────────────────────────────────────────────────────┐
│ Investor Eye · Workbench   status · ⌘K · saved views · rails · refresh│
├──────────────┬───────────────────────────────────────┬───────────────┤
│ LAYERS       │                                       │ ANALYSIS      │
│ search       │              WORLD MAP                │ Brief         │
│ groups+solo  │   top-left readout · top-right view   │ Exposure      │
│ per-layer    │   bottom scope + coverage + counts    │ Selection     │
│ heat slider  │                                       │ Sources       │
│              ├───────────────────────────────────────┤               │
│              │ TIMELINE · window · severity ticks    │               │
└──────────────┴───────────────────────────────────────┴───────────────┘
```

- The page is `h-full` and **does not scroll**. Each rail scrolls internally;
  the map keeps the centre. This fixes the old “answer below the fold” failure
  recorded in `docs/investor-eye-architecture.md` §5d.
- Both rails are collapsible and persisted; `⌘K` can toggle them.
- On narrow windows the rails still render (desktop-first product per
  `AGENTS.md`); the map has a `min-h-[340px]` floor.

### 4.2 New or rewritten modules

| File | Responsibility |
| --- | --- |
| `src/lib/investor-eye/exposure.ts` | pure exposure rows, ranked signals, channel scenarios, country weights, radius/ring maths |
| `src/lib/investor-eye/exposure.test.ts` | 11 cases: aggregation, honesty, ranking, scenarios, weights, radius |
| `src/components/investor-eye/layer-stack.tsx` | searchable vertical layer rail, group solo, all/none, heat-intensity control |
| `src/components/investor-eye/analysis-rail.tsx` | Brief / Exposure / Selection / Sources tabs; scope controls |
| `src/components/investor-eye/signal-board.tsx` | ranked, explainable event list |
| `src/components/investor-eye/exposure-table.tsx` | sortable/filterable country exposure table |
| `src/components/investor-eye/scenario-board.tsx` | six observed channel scenarios with evidence and caveat |
| `src/components/investor-eye/command-palette.tsx` | ⌘K actions over layers, countries, events, view and scope |
| `src/components/investor-eye/investor-eye.tsx` | workbench wiring, scoped state, refresh, keyboard |

### 4.3 Features

**Decision Brief.** Window read, six ranked signals and six channel scenarios.
Each signal explains its rank with observed reasons (severity, independent
sources, portfolio overlap, channel, country). Each scenario states its matched
count, top affected countries, portfolio overlap, and the same caveat: observed
pressure only.

**Exposure workbench.** Every country with events, a market print or a portfolio
weight becomes a row: event count, high/critical count, corroborated count,
observed market move, portfolio weight, and a composite score whose weights are
printed in the table footer. Sort by composite/events/severity/portfolio/move;
filter by country, region or channel. Clicking a row scopes the map.

**Focus radius.** Select a country, then choose OFF / 250 / 500 / 1,000 / 2,000
km or drag the slider. The map draws a real geodesic ring (great-circle
destination points with normalized longitude), the event layers are read from
events inside the ring, and every panel recomputes from that same filtered set.
The scope chip on the map states country, radius and event count, so the panel
and the map cannot disagree.

**Layer control.** Search, group solo, all/none, per-layer availability, and a
heatmap intensity multiplier. The heat multiplier changes the brush only; the
tooltip still reports the observed weight.

**Command palette.** `⌘K`/`Ctrl+K` searches layers, time windows, all 190+
countries, events, projection, labels/stars, heat intensity, rails, full page,
refresh, clear and save-view. Arrow/Enter/Escape work; it is portaled to
`document.body` for real frost.

**Saved views.** Existing view-only presets remain; radius, heat scale and rail
visibility are now persisted workstation state. Saved views still never store
observations, so applying one cannot resurrect stale data.

**Keyboard.** `S` or `⌘K` opens commands; `R` refreshes; `J/K`/arrows step the
event feed; `Escape` clears selection (dossier and full page own Escape first).

### 4.4 Provenance rules preserved

- No fabricated observations. A country with no events but a portfolio weight
  appears with `eventCount: 0` and `No events in this window`; its market move
  is `null`/`—`, not 0%.
- A quiet channel is `quiet`; an unavailable feed is `unavailable`.
- The composite score is labelled descriptive, with its four inputs printed.
- Scenario cards always carry the “not a probability / not advice” caveat.
- `analysis-rail` Sources shows the real `SourceStatus` list and source health,
  including throttled vs error.

---

## 5. Verification

At the time of writing:

- `npx tsc --noEmit` → clean.
- `npx vitest run src/lib/investor-eye` → 35 files, 487 tests passed.
- `src/lib/investor-eye/exposure.test.ts` adds 11 cases for the new engine.
- `src/lib/investor-eye/map-echarts.test.ts` adds a focus-ring series case.

The desktop window must still be rebuilt to serve the change
(`npm run desktop:refresh` or `desktop:live`); editing `src/` does not change an
already-pinned running window.

---

## 6. Evidence ledger

| Claim | Evidence |
| --- | --- |
| GEV is Vue/Cesium/Pinia/Vite | `gods-eye-view/package.json` |
| 34 layers | `src/voice/layerManifest.js` (34 entries) |
| Analyst engine is pure, scoped, follow-up aware | `src/data/analystEngine.js:1-79, 700-760` |
| World Packet is bounded and provenance-stamped | `src/agent/worldPacket.js:96-167` |
| Feed states are one vocabulary with worst-state reducer | `src/data/layerSnapshot.js:27-123` |
| One-line command planning | `src/ui/omnibarIntent.js:1-10` |
| Versioned layer-state codec | `src/data/layerState.js:14-37, 112-136` |
| MCP tool catalog | `src/tools/index.js:86-127`, `src/tools/catalog.js:18-138` |
| GEV has no investment model | repository search for `portfolio|investment|stock price|equity` → 0 matches |
| UI tokens/style | `src/ui/styles/foundation.css:6-44`; `docs/UI-OWNERSHIP.md` |
| Eclipse event/market/portfolio primitives already exist | `src/lib/investor-eye/{types,analytics,state}.ts`, `src/lib/dashboard/portfolio-store.ts` |

### Limitations

- GEV runtime behaviour (WebGL rendering, live feed cadence) was not executed;
  the analysis is static source + docs. No claim is made about its current hosted
  availability or API quotas.
- Eclipse's redesign was verified by unit tests and `tsc`; a screenshot-level
  pass requires the desktop window rebuild noted above.
- The exposure composite is a product decision, not a validated factor model.
  It is deliberately transparent and labelled descriptive; it should not be
  presented as alpha or as a risk forecast.
