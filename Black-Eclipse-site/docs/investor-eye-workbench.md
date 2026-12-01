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

### 1.9 Which layers matter to an investor

GEV's 34 layers are not equally investable. The useful split:

| GEV layer group | Economic signal | Eclipse today | Verdict |
| --- | --- | --- | --- |
| vessels / ports / chokepoints | freight rates, supply-chain delay | **IMF PortWatch daily chokepoints + top ports**, `maritime.ts` + `MaritimePanel`; **optional live AIS sample** via AISStream | **closed**: daily AIS-derived transit baseline, 7d vs prior 7d, status, industries; live positions are an explicit opt-in sample |
| flights / military | airspace closure, defence activity | `conflict` / `military` events | partial: event-level is enough for now |
| earthquakes / fires / cyclones / weather | physical supply and demand shocks | `weather`, `fires` plus event layers | copy the hazard taxonomy; add cyclone tracks later |
| datacenters / dams / submarine cables | capex, utilities, telecom resilience | **OSM/ODbL datacenters + dams** and a **curated, non-NC cable trunk catalogue**, `infrastructure-data.ts`, `cables-data.ts` + `InfrastructurePanel` | **closed**: datacenters, dams and major cable systems added with attribution |
| satellites / launches | space/defence capex | launch events only | low priority for portfolios |
| CCTV / ALPR / radio | local activity, not a priced exposure | none | **do not copy** — privacy and noise |
| awareness / nearby roster | concentration around a subject | focus radius + exposure table | **copied, improved** |
| analyst query fields | screen entities by measured fields | exposure table sort/filter | **copied, improved** for countries |
| world clock / coverage marks | replay and event timing | window presets + timeline ticks | partial: add a true event-time scrubber later |

This table is the practical answer to “what can we copy?”: copy the **layer
contract, query model, provenance and command surface**; add the **physical
infrastructure layers** that connect to cash flows; skip the surveillance
theatre.

### 1.10 What the redesign deliberately keeps from Eclipse

- The existing source registry, governance catalog and `NormalizedEvent`
  contract.
- The existing `MarketObservation` path (JDDS indices) and portfolio engine.
- The existing ECharts 2D/3D adapter, dossiers, alerts, graph, country API and
  research panels (the rail links into them rather than duplicating).
- The frosted-glass design system and `TabBar` (one visual language).

### 1.11 Visual and interaction system

The shipped GEV screenshots (`docs/media/site/hero.webp`,
`docs/media/site/satellites.webp`, `docs/media/site/cockpit.webp`) show a
consistent console grammar, not a dashboard:

| Element | GEV treatment | Eclipse translation |
| --- | --- | --- |
| Map | full-bleed globe / imagery, never a framed card | full-bleed ECharts surface, no page padding |
| Primary chrome | vertical icon rails at both edges | `HudIconRail` left (layers/heat/surface) and right (brief/exposure/deep/sources) |
| Panels | floating translucent panels over the map, one per side | `HudPanel` glass drawers at left/right |
| Layer control | grouped rows with counts and toggles | `LayerStack` groups, search, solo, presets |
| Telemetry | tiny mono caps at corners, live clock/status | brand bar + UTC clock + critical/high + coords |
| Bottom console | command dock with locations/voice/presets | `CommandDock` with window/scope/actions |
| HUD | reticle, corner brackets, scanlines, edge ticks | `HudOverlay` |
| Type | 7–10px mono caps; numbers are tabular | same, with Eclipse's lime primary and cyan map |

The first rebuild was still a dashboard: rounded cards, a map inset with
padding, and a right column that squeezed the map. The screenshots in
`docs/media/investor-eye-hud-*.jpg` are the corrected surface: the map is the
page, chrome floats, and the only permanent card-like surfaces are the two
side panels and the bottom dock.

### 1.12 Data sources added by the workbench

| Layer | Provider | Terms / attribution | Refresh |
| --- | --- | --- | --- |
| Maritime chokepoints + top ports | IMF PortWatch (ArcGIS Feature Services) | UN Global Platform; IMF PortWatch; IMF terms | daily provider, 30-min server cache |
| Live vessel sample (optional) | AISStream WebSocket | AISStream terms; operator key stored in the Settings vault | 45-s cache, 12-s sample window |
| Satellites | CelesTrak GP (TLEs) | CelesTrak public GP data; SGP4 propagation via satellite.js | 2-hour server cache; browser recomputes every 15 s |
| Live aircraft | OpenSky Network (ADS-B) | OpenSky Network terms; sampled, not radar | 5-minute server cache |
| Recent imagery | NASA GIBS / VIIRS true colour | NASA GIBS, public domain | 1-hour cache, ~2-day composite |
| Globe surface | NASA VIIRS City Lights + Blue Marble relief | NASA / GIBS, public domain | bundled pre-composited (dim/standard/bright) |
| Datacenters | OpenStreetMap extract | © OpenStreetMap contributors, ODbL 1.0 | bundled static subset |
| Hydro dams | OpenStreetMap / Open Infrastructure Map | © OpenStreetMap contributors, ODbL 1.0; Open Infrastructure Map | bundled static subset |
| Submarine cables | Curated public landing records | Facts only, authored here; **no TeleGeography geometry** | bundled static subset |

The PortWatch endpoint is keyless and proxied by `/api/investor-eye/maritime`.
It is a daily AIS-derived baseline, not live vessel positions; the panel states
that caveat and never fills missing days. The proxy fetches daily rows in small
id chunks ordered by `ObjectId DESC`, trims to the 40-day window locally, and
falls back to narrow per-id queries only for ids a chunk missed. Its `where`
clause uses lowercase `date '…'`, `returnGeometry=false` and `%20` encoding
because ArcGIS rejects `+`, uppercase `DATE` and `orderByFields=date`
(misleadingly as `Invalid URL`). The provider still intermittently rejects valid
queries; those ids are reported as missing and the pane falls back to labelled
event pressure instead of estimating flow.

Live AIS is **opt-in**. AISStream requires a free key, stored like every other
credential in Settings → Investor Eye (encrypted vault, env var wins). The
route samples 12 boxes around the tracked chokepoints for 12 seconds, dedupes by
MMSI and returns a bounded snapshot. It is labelled as a sample — never a
census, never for navigation.

Submarine cables are authored facts (system name, RFS year, landings), because
TeleGeography's map is CC BY-NC-SA and cannot be bundled. Routes are approximate
trunks between public landing cities; branches and survey geometry are omitted.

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
┌ brand · LIVE · UTC clock · events · critical/high · command · views ─────┐
│  ║                                                              ║       │
│  ║  DATA LAYERS                                     INTELLIGENCE ║       │
│  ║  search · presets · groups · solo      MAP        Brief/Exposure║      │
│  ║  heat · names · field                 full bleed  Selection/Deep║      │
│  ║                                      HUD reticle  Sources      ║      │
│  ║                                                              ║       │
├──╨────────────────── bottom command dock ──────────────────────╨───────┤
│  WINDOW histogram       SCOPE country/radius        COMMAND/GLOBE/HEAT  │
└────────────────────────────────────────────────────────────────────────┘
```

- The map is the page. There is no outer card, no page padding, no scrolling
  content column.
- Both side panels float over the map and are opened from vertical icon rails.
  At viewport widths below 1180px, opening one side retires the other so the
  map never collapses to a sliver.
- The bottom dock is one console strip: window + real event histogram, focus
  scope, command/projection/heat.
- `⌘K` reaches every action without hunting through chrome.
- Full-map mode hides both rails and the dock; `Esc` exits.

![Investor Eye — full-bleed HUD map](media/investor-eye-hud-map.jpg)

![Investor Eye — Brief panel over the map](media/investor-eye-hud-brief.jpg)

### 4.2 New or rewritten modules

| File | Responsibility |
| --- | --- |
| `src/lib/investor-eye/exposure.ts` | pure exposure rows, ranked signals (with provider-copy dedupe), channel scenarios, country weights, radius/ring maths |
| `src/lib/investor-eye/exposure.test.ts` | 12 cases: aggregation, honesty, ranking, dedupe, scenarios, weights, radius |
| `src/components/investor-eye/hud-chrome.tsx` | full-bleed HUD overlay, reticle/brackets/ticks, vertical icon rails, floating panel frame |
| `src/components/investor-eye/command-dock.tsx` | window + histogram + scope + command/projection/heat console |
| `src/lib/investor-eye/maritime.ts` | PortWatch types, status thresholds, map layer contract |
| `src/lib/investor-eye/ais.ts` | optional live-AIS sample types, status labels, map layer |
| `src/components/investor-eye/maritime-panel.tsx` | chokepoint/port flow table + live-AIS strip + nearby-event pressure |
| `src/app/api/investor-eye/maritime/route.ts` | keyless PortWatch proxy, normalization, 30-min cache |
| `src/app/api/investor-eye/ais/route.ts` | optional AISStream sample proxy, key from the encrypted vault |
| `src/lib/investor-eye/infrastructure-data.ts` | curated ODbL datacenter + dam catalogue |
| `src/lib/investor-eye/cables-data.ts` | curated submarine-cable systems, landings and dateline-safe segments |
| `src/lib/investor-eye/satellites.ts` | CelesTrak TLE types, SGP4 ground sub-points, satellite map layer |
| `src/app/api/investor-eye/satellites/route.ts` | keyless CelesTrak group proxy, 2-hour cache |
| `src/lib/investor-eye/flights.ts` | OpenSky aircraft types and map layer |
| `src/app/api/investor-eye/flights/route.ts` | keyless OpenSky global sample, 5-minute cache |
| `src/app/api/investor-eye/imagery/route.ts` | NASA GIBS VIIRS true-colour regional snapshot |
| `src/lib/investor-eye/ask-map.ts` | deterministic Ask-the-Map intent parser over observed rows |
| `src/lib/investor-eye/ask-ai.ts` | AI prompt, scoped event selection and citation validator |
| `src/app/api/investor-eye/ask/route.ts` | read-only LLM analyst over server-built event context |
| `src/components/investor-eye/space-panel.tsx` | satellites, aircraft, recent imagery and globe exposure |
| `src/components/investor-eye/ask-map.tsx` | Ask-the-Map overlay |
| `src/components/investor-eye/infrastructure-panel.tsx` | infrastructure + cable capex context in Deep |
| `src/components/investor-eye/layer-stack.tsx` | searchable layer panel, group solo, presets, names/field, heat and economic metric |
| `src/components/investor-eye/analysis-rail.tsx` | Brief / Exposure / Selection / Deep / Sources panel body |
| `src/components/investor-eye/signal-board.tsx` | ranked, explainable event list |
| `src/components/investor-eye/exposure-table.tsx` | sortable/filterable country exposure table |
| `src/components/investor-eye/scenario-board.tsx` | six observed channel scenarios with evidence and caveat |
| `src/components/investor-eye/command-palette.tsx` | ⌘K actions over layers, countries, events, view and scope |
| `src/components/investor-eye/investor-eye.tsx` | HUD wiring, scoped state, panels, hover readout, keyboard |
| `src/components/investor-eye/world-map.tsx` | now accepts `skin` (glow/black) and `onHoverCountry` for HUD readouts |

### 4.3 Features

**Decision Brief.** Signals lead, then six channel scenarios, then the window
read. Each signal explains its rank with observed reasons (severity, independent
sources, portfolio overlap, channel, country). Near-duplicate provider copies
are collapsed into one signal. Each scenario states its matched count, top
affected countries, portfolio overlap, and the same caveat: observed pressure
only. The highest-ranked signal also floats on the map as a one-click dossier
card when the layer panel is closed.

**Exposure workbench.** Every country with events, a market print or a portfolio
weight becomes a row: event count, high/critical count, corroborated count,
observed market move, portfolio weight, and a composite score whose weights are
printed in the table footer. Sort by composite/events/severity/portfolio/move;
filter by country, region or channel. Clicking a row scopes the map.

**Deep dive.** The panels that used to sit below the fold keep a home: risk
dimensions, alerts, transmission chains, portfolio sector/intersection exposure,
cited AI conflict research, and the relationship graph. They are one icon away
instead of lengthening the page.

**Maritime flows.** IMF PortWatch daily AIS baselines for the 28 tracked
chokepoints and the largest ports. The Maritime pane shows latest daily transit
calls, 7-day average, change vs the prior 7 days, annual vessel context, dominant
industries, and nearby observed event count within 500 km. Status is
`CONSTRICTED / WATCH / SURGING / NORMAL` from the observed change, never a
forecast. The map layer uses the same nodes. Source: UN Global Platform; IMF
PortWatch. If the provider returns only a subset of daily rows, the pane shows
flow where observed and labels the rest `EVENT <severity>` from nearby events;
missing flow is never filled in or estimated.

**Live AIS (optional).** A separate strip above the flow table can sample live
vessel positions through AISStream. It is off until the operator adds a free key
in Settings → Investor Eye; the key lives in the same encrypted vault as every
other provider. The server opens a 12-second subscription over 12 boxes around
the tracked chokepoints, dedupes by MMSI, and returns at most 800 vessels. The
strip states the count, the fastest movers and their navigational status, and
labels the result as a sample, not a census. No key → the strip is a one-line
Settings link; a key but no replies → an honest empty result.

**Strategic infrastructure and cables.** A curated ODbL subset of OpenStreetMap
datacenter sites (one named site per 4° cell) and major hydro dams (>=20 MW, top
120 by nameplate output). Map layers plus a Deep-pane summary of datacenter
operators and the largest hydro assets. Submarine cables are a separate curated
catalogue of ~30 major systems and ~70 landing cities, with approximate trunk
routes split at the antimeridian so the map never draws the long way round. This
is regional capex context, not a site survey; attribution stays on the panel.
TeleGeography geometry is deliberately not used because it is NonCommercial.

**Pure black surface.** The shipped map has no blue tint and no glow. The 2D
country fill is `#0b0d10` with a neutral hairline border; the globe is a
monochrome NASA composite of the VIIRS Earth-at-Night city lights and a darkened
Blue Marble relief (public domain, `public/geo/earth-night*.jpg`). The relief is
what makes continents readable without turning the planet into a grey ball; the
ocean stays black. Three pre-baked exposures — **DIM / STANDARD / BRIGHT** — are
selectable in Space & Air, with STANDARD the default; BRIGHT is a modest lift for dark displays, DIM for bright rooms. An atmosphere shell and
bloom remain off; the globe auto-rotates slowly and stops for 8 s after
interaction.

**Space & Air.** The finance-appropriate half of God's Eye's orbital layer:
- **Satellites** — public CelesTrak TLEs for stations, GPS, weather, science,
  GEO comms and a Starlink sample. The browser propagates them with SGP4 every
  15 s; the map colours by category and the Space & Air pane lists overhead
  assets with altitude/velocity. Positions are approximate and labelled so.
- **Flights** — an OpenSky ADS-B sample (5-minute cache), rendered as a plane
  glyph with callsign, altitude, speed and heading. It is a sample, not radar.
- **Recent imagery** — a NASA GIBS VIIRS true-colour crop around the selected
  country, with the imagery date and a "clouds are part of the image" caveat.

**Ask the Map.** Two modes share one overlay:
- **MAP** — deterministic natural-language answers over data already on the
  workbench. It enables the layers and highlights the countries it used and
  prints the observed counts behind every sentence. No model, no forecast.
- **AI ANALYST** — an on-demand LLM answer for open-ended conflict questions.
  The server reloads the scoped events itself, ranks at most 30, and runs the
  shared read-only agent (the same tools as the dossier explainer). The model
  must separate OBSERVED from BACKGROUND/INFERENCE, cite `[E#]` records, and say
  what is missing. Citations are resolved back to real event ids; invented
  references are dropped. The answer is labelled **AI · not verified**, with
  clickable event chips. No provider → a 503 and an inline Settings link; the
  MAP mode keeps working.

The deterministic path lives in `ask-map.ts`; the AI bridge and its prompt/
citation validator live in `ask-ai.ts` + `/api/investor-eye/ask`. The API uses
the configured vault provider and adds the gateway's required
`x-opencode-session` header.

**Deliberately not copied.** Public cameras, RF/SDR, cockpit view and transit
tracking are surveillance or gimmick surfaces with no priced exposure. Director
Mode's freehand sketch layer is replaced by the research/dossier and annotation
affordances already in the rail; a finance thesis note does not need a drawing
canvas. MCP remains available through the agent surface rather than a separate
map mode.

**Focus radius.** Select a country, then choose OFF / 250 / 500 / 1,000 / 2,000
km or drag the slider. The map draws a real geodesic ring (great-circle
destination points with normalized longitude), the event layers are read from
events inside the ring, and every panel recomputes from that same filtered set.
The scope dock states country, radius and event count, so the panel and the map
cannot disagree.

**Layer control.** Search, group solo, all/none, per-layer availability, five
one-click investment postures (MACRO / ENERGY / TRADE / RISK / BOOK), a heatmap
intensity multiplier, names/field toggles, and the economic-metric selector.
The heat multiplier changes the brush only; the tooltip still reports the
observed weight.

**Map surface.** `glow` is the lit-planet God's Eye surface and the default;
`black` is the flat terminal look. Country labels are off by default so the
globe stays readable; the hovered/selected country is printed in the HUD with
real coordinates.

**HUD telemetry.** UTC clock, live/cached status, event/critical/high counts,
projection, WGS84, scope and hover coordinates. Every value is real state or
selection; nothing is decorative fake data.

**Command palette.** `⌘K`/`Ctrl+K` searches layers, time windows, all 165
countries, events, projection, labels/stars, heat intensity, rails, full page,
refresh, clear and save-view. Arrow/Enter/Escape work; it is portaled to
`document.body` for real frost.

**Saved views.** Existing view-only presets now also capture the focus country,
radius and heat multiplier. They still never store observations, so applying one
cannot resurrect stale data. Radius, heat scale and rail visibility also persist
as workstation state independently of presets.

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
- `npx vitest run src/lib/investor-eye src/components/investor-eye` → 43
  files, 522 tests passed.
- Full TypeScript suite → 642 files passed, 5,679 tests passed, 1 skipped
  (`--testTimeout=20000`; the default 5 s budget flakes on the pre-existing
  `size-budget` filesystem walk under full-run load).
- Production build completed and was promoted as `TFkkzzFJvPjslbG129ZPY`;
  the stable window was relaunched.
- `/api/investor-eye/maritime` → `status: ok`, 52 nodes (28 chokepoints + 24
  ports). The daily query was fixed: ArcGIS needs `returnGeometry=false`,
  lowercase `date '…'`, `%20` instead of `+`, and rejects `orderByFields=date`.
  Rows are now fetched in chunked id queries ordered by `ObjectId DESC`, with
  per-id fallback and a 12 s response budget. On the running build the cold
  response was ~18 s, 5/52 flow nodes and 5 provider errors — the provider is
  still intermittently rejecting valid queries, so the panel labels the rest as
  event pressure. No flow is estimated.
- `/api/investor-eye/ais` → `key_required` without a key (Settings link shown),
  `ok` with an operator key, `unavailable` with no replies in the sample window.
- `/api/investor-eye/satellites` → `status: ok`, 233 TLEs (stations, GPS,
  weather, science, GEO and a Starlink sample); the browser propagated 153 live
  sub-points in the desktop window.
- `/api/investor-eye/flights` → `status: ok`, 600 sampled aircraft from 9,965
  airborne states in the OpenSky frame.
- `/api/investor-eye/imagery` → JPEG from NASA GIBS MODIS Terra true colour
  (2–10-day fallback), rendered in the Space & Air pane.
- Ask the Map → deterministic answers over observed rows/weights; enables the
  layers it names and highlights the countries it used.
- Ask AI → live provider check + real answer: `mode: ai`, 30 scoped events,
  5 tool calls, validated citations; prompt rejects invented `[E#]` sources.
- Globe exposure presets → DIM / STANDARD / BRIGHT, default BRIGHT; texture is
  a monochrome night-lights + Blue Marble composite (no blue, no bloom).
- `src/lib/investor-eye/exposure.test.ts` adds 12 cases for the new engine.
- `src/lib/investor-eye/maritime.test.ts` adds 4 cases for PortWatch status
  thresholds, map-layer separation and the ODbL infrastructure catalogue.
- `src/lib/investor-eye/ais.test.ts` adds 4 cases for the live-AIS status
  labels, invalid/out-of-range coordinates, speed severity and the sample caveat.
- `src/lib/investor-eye/cables.test.ts` adds 4 cases for the cable catalogue,
  non-NC attribution, antimeridian splitting and segment naming.
- `src/lib/investor-eye/map-echarts.test.ts` adds focus-ring and heat-intensity
  series cases.
- `src/components/investor-eye/workbench-components.test.tsx` server-renders
  the exposure table, signal board, scenario board, analysis rail and layer rail,
  including their empty states.

The desktop window was rebuilt, promoted as `TFkkzzFJvPjslbG129ZPY` and opened
at the Investor Eye tab via the app's `eclipse:navigate` event (WebView2 CDP).
The captures below are the real desktop webview, not a preview route. The window
keeps its desktop tab strip and minimise/close controls; only the app TopBar
(ticker/search) is hidden on this page.

![Investor Eye — AISStream key card in Settings](media/investor-eye-settings-ais.png)

![Investor Eye — pure black 2D map](media/investor-eye-black-map.png)

![Investor Eye — night-lights globe with satellites, flights and cables](media/investor-eye-globe-desktop.png)

![Investor Eye — dark-Earth globe with exposure presets](media/investor-eye-globe-bright.png)

![Investor Eye — Ask AI conflict answer with citations](media/investor-eye-ask-ai.png)

![Investor Eye — Space & Air pane](media/investor-eye-space-panel.png)

![Investor Eye — Ask the Map answer](media/investor-eye-ask-map.png)

![Investor Eye — live AIS strip and PortWatch flows](media/investor-eye-maritime-ais-desktop.png)

![Investor Eye — submarine cable trunks and datacenter layer](media/investor-eye-cables-desktop.png)

![Investor Eye — actual desktop window](media/investor-eye-maritime-desktop.png)

![Investor Eye — strategic infrastructure layers](media/investor-eye-infrastructure-map.png)

![Investor Eye — Deep pane with risk + infrastructure](media/investor-eye-infrastructure-desktop.png)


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
