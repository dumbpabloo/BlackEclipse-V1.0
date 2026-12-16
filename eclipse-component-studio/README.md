# Eclipse Component Studio

**A standalone visual component library and source-handoff editor for Black Eclipse UI.**

Open an Eclipse checkout, browse every component as a card in a page-level gallery,
open any card in a live editor, change its design properties with instant preview,
then copy a production-ready OpenCode handoff. Studio reads the checkout
**read-only** and never writes to it.

> **Status:** gallery redesign implemented and verified against the real
> `Black-Eclipse-site` checkout on 2026-12-14.

![Eclipse Component Studio — Library gallery](docs/screenshots/library-gallery.png)

## Quick start

Requirements: Node 22+, pnpm, and a Black Eclipse checkout that already has
`node_modules` installed. Node 22 is what Eclipse itself requires.

```powershell
cd eclipse-component-studio
pnpm install
pnpm dev
```

Open **http://127.0.0.1:4318**. The default view is the **Library** gallery.

### Open it from the desktop

If a shortcut was not created yet, install it once:

```powershell
pnpm desktop:shortcut
```

This creates **Eclipse Component Studio** on your Desktop and in the Start menu.
Double-click it: the hidden VBS launcher starts only the local services that are
not already running (engine 4317, preview 4319, UI 4318 when using the debug
shell) through `scripts/run-hidden.vbs` with hidden windows, and opens the Studio
window immediately. **No terminal/console window appears** — the release shell
gets `ECS_SERVICES_MANAGED=1`, so it does not spawn duplicate services. Nothing
needs to be typed.

While Studio is open, its Eclipse mark **spins** in the system tray and on the
window/taskbar button: 24 pre-rendered frames rotating at ~22 fps (45 ms/frame),
using the same dark rounded-square tile, inner ring, lime arc and dot as the
static app icon (`scripts/make-spin-icons.mjs` → `src-tauri/icons/spin/`). The
loading/boot screen shows **one** spinning `BrandMark` (no second spinner logo).
Windows does not allow a taskbar button icon to run an arbitrary animation by
itself, so the app updates the window icon and the tray icon from the desktop
shell. Right-click the tray icon for **Open** / **Quit**; closing the window
keeps the tray icon active.

`pnpm dev` starts three local processes:

| Process | Address | Purpose |
| --- | --- | --- |
| Studio UI (Vite) | `http://127.0.0.1:4318` | Sidebar, Library/Scenarios/Design system pages, editor shell, inspector, changes drawer |
| Local engine (Node 22) | `http://127.0.0.1:4317` | Read-only indexer, catalog metadata, edit sessions, Tailwind preview compiler, handoff generator, thumbnail cache |
| Preview harness (Vite) | `http://127.0.0.1:4319` | Renders real Eclipse components with preview-only source anchors; also used by the thumbnail worker |

By default the engine opens `../Black-Eclipse-site`. Use the project-open action
or `POST /api/project/open {"root":"C:\\path\\to\\checkout"}` for another
location; the engine also accepts a repository root containing
`Black-Eclipse-site/`.

Other commands:

```powershell
pnpm test          # unit/integration tests, including the real Eclipse checkout
pnpm typecheck     # tsc --noEmit
pnpm verify        # browser E2E against running dev servers (see Verification)
pnpm build         # production UI into dist/
pnpm start         # build if needed, then serve UI + engine on 4317 and preview on 4319
pnpm desktop:dev   # Tauri 2 desktop window (starts pnpm dev as its beforeDevCommand)
pnpm desktop:build # Tauri release build (see Desktop shell notes)
```

## What is built

### Library — every component on the page

The default view is a real UI-system gallery, not a sidebar list:

- **Persistent sidebar (248 px, collapsible):** flat brand mark + wordmark,
  search with `Ctrl K`, primary navigation (**Library**, **Scenarios**, **Design
  system**), categories with live counts, a compact "Editing: Button" block when
  a session exists, and read-only checkout status. It never lists the 854
  components.
- **Page toolbar:** `Library · N of 854`, Section filter, Source filter
  (`cva variants`, `Auto props`, `Open contract`), Sort (`Most used`, `Name A–Z`,
  `Category`), and a truthful thumbnail status chip.
- **3-column card grid** at desktop (2 columns under `xl`, 1 under `md`), 16 px
  gaps. **All 854 filtered components are rendered on the page** (no paginated
  "Load more" step); cards use CSS containment (`content-visibility`) and native
  lazy images so only on-screen previews fetch while native find/scroll reaches
  everything.
- **Card anatomy:** a 16:10 preview stage with a real rendered thumbnail, kind
  marker top-left, truthful badge top-right (`cva 6×8` from the actual cva groups,
  or `auto props`), component name, one-line description, source path, usage
  count, and a circular **copy import** button. The whole card opens the editor.
- **Search ranks exact names first**, then prefix/substring, then file path.
  Duplicate names from different files remain separate cards (`StatTile` from
  `agent-workspace/ui.tsx`, `dashboard/home-primitives.tsx`, etc.).
- **Categories:** UI primitives, Layout & chrome, Dashboard & cards, **Charts**,
  **Machine Learning Charts**, **Quant Charts**, **Python Chart Types**,
  Charts & data, Chat/bots & responses, Other screens, Other components. Counts
  come from the live index. **Charts** is a dedicated filter for chart rendering
  components: ECharts/Plotly/Python chat charts (`EclipseChart`, `PlotlyChart`,
  `PythonChart`, `ResponseChart`, `ResponseFinancialChart`), journal/backtest
  charts, terminal canvas/chart panes and dashboard spark/donut primitives.
  **Machine Learning Charts** lists all 15 Python-drawable ML charts: the 9
  Python ML Figure Kit figures (`python/harness/ml/figures.py`: predicted vs
  actual, residuals, residual distribution, metric by fold, feature importance,
  target distribution, confusion matrix, ROC curve, calibration curve) plus
  PR curve, lift/gain, threshold sweep, learning curve, box plot and Q-Q plot as
  Python scene specs. **Quant Charts** lists all 12 Python Quant Figure Kit
  figures (`python/harness/quant/visuals.py`). **Python Chart Types** lists the
  14 Python chart engine kinds (`python/harness/charts/spec.py`: line, area,
  bar, stackedBar, pie, donut, scatter, histogram, heatmap, candlestick,
  waterfall, radar, gauge, treemap). **Python Scene Marks** lists all 25 Python
  scene mark primitives (`python/harness/charts/scene.py`: line, area, bar,
  scatter, band, rule, label, box, violin, histogram, errorbar, heatmap, pie,
  donut, candlestick, waterfall, ridge, stem, treemap, sunburst, funnel, sankey,
  scatter3d, surface, regression). **Plotly Chart Types** lists all 135 Plotly
  chart recipes (`python/harness/charts/plotly_catalog.py`), across the 12
  Plotly groups; the Python chart card total is **201** (15 + 12 + 14 + 25 +
  135). Each card opens the real `ResponseChart`/Plotly surface with a labelled
  Python-compatible preview fixture. Tables, orderflow panels and full chart
  screens stay in Charts & data.
- **Descriptions** are curated for common Eclipse primitives and fall back to a
  quiet, truthful "Name — kind in path" line. No generated marketing claims.

### Real thumbnails from the real preview harness

854 cards cannot each own a live iframe, and hand-drawn mock previews would lie.
The gallery uses cached screenshots of the actual harness:

1. `GET /api/thumbnail?file=…&name=…` (or `?scenario=…`) renders the component
   through the preview harness at 560 × 350 @2x. A small pool of persistent
   Playwright Chromium "batch" pages boots the harness once and then dynamically
   imports/mounts each component in place (`preview/thumb-batch.tsx`,
   `window.__ecsThumbBatch`) instead of navigating a fresh page for every card.
2. Result images are cached in app data by `THUMB_VERSION | component file/name |
   source-file hash | prop-hint hash` and served as immutable PNGs. Editing one
   Eclipse file only invalidates that component's preview; repeat requests take
   ~7–20 ms. Unsupported components are **negative-cached** too, so their 409
   fallback is just as fast after the first attempt.
3. One gentle background worker walks the whole catalogue after the UI boots
   (keeping the other slots free for visible on-demand requests) so the first
   full pass fills the cache once and later launches are instant.
4. **Python charts have their own scenarios and fixtures.** `shared/ml-charts.ts`
   mirrors `FIGURE_CATALOG` from `python/harness/ml/figures.py`,
   `shared/python-charts.ts` covers the Quant figures, chart kinds and 25 scene
   marks, and `shared/plotly-charts.ts` covers all 135 Plotly chart recipes.
   `preview/ml-chart-scenarios.tsx` mounts each one through the real
   `ResponseChart`/`PlotlyChart` surface, and the harness shim converts every
   scene mark (`line`, `area`, `bar`, `scatter`, `band`, `rule`, `label`, `box`,
   `violin`, `histogram`, `errorbar`, `heatmap`, `pie`, `donut`, `candlestick`,
   `waterfall`, `ridge`, `stem`, `treemap`, `sunburst`, `funnel`, `sankey`,
   `scatter3d`, `surface`, `regression`, and the extended Plotly primitives:
   `icicle`, `funnelarea`, `venn`, `density`, `ecdf`, `histogram2d`, `contour`,
   `hexbin`, `splom`, `parcoords`, `gantt`, `streamgraph`, `image`,
   `isosurface`, `volume`, `choropleth`, `scattergeo`, `densitymap`, `quiver`,
   `barpolar`, `parcats`, `chord`, `network`, `carpet`, `ternary`, `mesh3d`,
   `kpi`) into live Plotly traces. The Scenarios page now has 206 scenarios.
5. **Chart previews render real charts from labelled fixtures.** `preview/chart-stories.tsx`
   mounts the real chart components with synthetic preview data (always marked
   "Preview fixture"), `preview/shims/harness-charts.ts` and
   `preview/shims/subscription-manager.ts` replace the network-backed chart
   engine/market-data hooks inside the isolated preview document, and the preview
   Vite server serves the real vendored Plotly library at
   `/api/harness/charts/plotly` so Plotly chat charts draw live. Thumbnail capture
   waits for the chart surface (ECharts canvas, Plotly plot controls, chart image
   or canvas) to paint before taking the screenshot.
4. Scenario modules are loaded only on the scenario route, and CJS
   `use-sync-external-store` imports inside Base UI are aliased to React 19 ESM
   shims (`preview/shims/`) so primitives like Select/Dropdown/Dialog can render
   in the preview instead of failing on module loading.
5. Components that still need providers or real app data come back as
   `409 {status:"unavailable"}` and the card shows a designed fallback tile with
   a monogram, name/file, and "Needs app context" hint instead of a fake image.
   Opening the card shows the exact error boundary message. Measured on the real
   checkout (2026-12-14): **583 of 854** cards render a real component preview;
   271 are context/data-dependent fallback tiles. A full cold pass of the 545
   uncached previews took 66 s with 4 pages (≈0.5 s/render); warm cache is ~7–20 ms.
6. If Chromium is unavailable, `/api/health` reports `thumbnailMode:
   "unavailable"`; the Library shows a source-tile notice and opening cards still
   works live in the WebView.

Curated sample compositions (`preview/workbench.tsx`) make the highest-traffic
primitives look like real product vignettes: Button variant/size rows, the Input
form with disabled state, Label, Skeleton, TabBar tiers and HomeCard, plus
open-state Base UI compositions for Tabs/Tooltip/Select/Dropdown/Dialog/Sheet
parts that require their provider root. Prop seeding was also hardened: nullable
primitives, alias-or-string unions, array element kinds, positive boolean flags,
formatter/translator callbacks and string-ish unknown props. All of these render
the **actual imported Eclipse components**, so every element is still anchored and
editable.

### Opening and editing a component

Clicking a card opens the **editor view** (not an inline expansion):

- Editor bar: `← Library` (or `← Scenarios`), component/scenario name, kind badge,
  source path, **Layers (N)** popover, theme, width, fit, Inspect/Interact,
  checkerboard, undo/redo, Changes, Review & copy.
- The module is imported on demand from its real Eclipse path through Vite
  (`/@fs/...`); TypeScript prop types seed readable props (`label`, `value`,
  `tone`, `items`, callbacks, children, enums). Seeded props are shown under the
  stage for auto previews.
- Clicking a rendered element resolves its real source: literal `className`,
  literal arguments in `cn()`/`clsx`, or cva base / selected variant / selected
  size literals. Dynamic expressions are shown as **Not editable** with the exact
  reason.
- **Layers** is a popover from the editor bar (not a sidebar tab) and lists every
  anchored element on the canvas.
- **Back** returns to Library/Scenarios while keeping the session in memory: the
  card shows `N edits`, reopening the same card restores the edited component and
  preview without reloading the module, and opening a different target with
  pending edits asks before discarding them.
- **Reload preview** reloads the current component (new cache-busted iframe and
  session) or scenario and shows the latest Eclipse source; it no longer falls
  into a missing-scenario route for component sessions.

### Proper element names

Layers, the selection tag in the preview, the Inspector header and the Changes
target list use human-readable element names instead of raw utility-class
strings:

- Priority: `data-slot` (`select-trigger` → **Select Trigger**, `card-header` →
  **Card Header**) → custom JSX component name (`Button`, `CardHeader`,
  `StatTile`) → semantic class (`glass-card` → **Glass Card**, `glass-card-subtle`
  → **Glass Card Subtle**, `tab-bar-*` → **Tab Bar**) → `aria-label`/`title` →
  ARIA role (`menuitem` → **Menu Item**) → semantic HTML tag mapping (`button` →
  **Button**, `h4` → **Heading 4**, `table` → **Table**, `td` → **Cell**) →
  enclosing component prefix for generic hosts (`Markdown Container`,
  `StatTile Text`).
- The Babel preview anchor plugin stamps `data-ecs-component` plus
  `data-ecs-owner` on Eclipse JSX (preview-only attributes, never written to
  source). The Inspector badge uses the real rendered DOM tag (`button`, `td`,
  `div`) and shows the owning component as a separate badge when it differs from
  the element name.
- Example Layers from the real Button showcase: `Button | Run analysis`,
  `Button | Review`, `Button | Save draft`; DataTableBlock: `Container`,
  `Heading 4`, `Glass Card Subtle`, `Table`, `Cell`; Markdown: `Markdown
  Container`, `Text` — never `div.flex.items-center` or `label[label]`.

### Loading performance (2026-12-15 QA)

- **Desktop shortcut opens the window immediately without a terminal.**
  `scripts/launch-window.mjs` starts preview/engine services through the hidden
  `scripts/run-hidden.vbs` helper (SW_HIDE, waits only for the tiny helper to
  launch each service, then exits), marks the release shell with
  `ECS_SERVICES_MANAGED=1` so it does not spawn duplicates, and opens the Tauri
  window right away. The embedded UI shows its BootScreen (single spinning
  `BrandMark`) and `bootstrap()` retries the engine/catalog every 300 ms (~18 s
  budget) while indexing completes. Measured cold shortcut launch: window
  appeared in **~0.23 s** (previously ~5.1 s waiting for engine health); only the
  Tauri window is visible on the desktop — no `cmd`/`node`/`wscript` console
  window. Library was interactive once indexing finished.
- **Preview module-graph prefetch:** `engine/module-prefetch.ts` walks emitted
  Vite import graphs over loopback HTTP and warms the preview transform cache
  without spawning a browser. `POST /api/prefetch` queues hovered/focused cards
  and components clicked from Library (high priority); engine startup also warms
  the top 16 popular component files in the background (low priority). Complex
  components that previously took ~1.8 s on first open now mount in ~0.2–0.9 s
  (`DataTableBlock` ~222 ms after hover; `Markdown` ~764–937 ms cold; `Label`
  ~285 ms).
- **Preview boot trimmed:** the preview harness no longer wraps routes in
  `React.StrictMode` (halves dev effect/dynamic-import work), and `initRuntime`
  announces `ecs:ready` only after the component's first painted stage (or
  explicit error) instead of racing the module import. Release launcher starts
  preview Vite without `--force`, reusing the optimized dependency cache.
- **Reindex + live catalog refresh:** engine watches `Black-Eclipse-site/src`
  (debounced 900 ms, `ECS_WATCH_SOURCE=0` disables) and quietly re-indexes on
  source changes. Studio polls `/api/project` every 2.5 s (and on focus) and
  refreshes catalog/components/index when the fingerprint changes; card image
  URLs carry the new fingerprint so changed thumbnails refetch. Vite HMR already
  reloads the open preview when its source module changes.
- **Edits always stay in order:** session mutations (`selectTarget`, `editActive`,
  `applyStyleEdits`, undo/redo/reset) are serialized through one promise chain
  and stale responses are ignored if the session id changed, so rapid inspector
  edits cannot overwrite each other with out-of-order responses.

### Inspector — the design controls

The Design tab writes Tailwind v4 utilities at **Base**, **hover**, **md**,
**dark**, or **md:hover**:

- **Spacing:** padding all / X / Y / top / right / bottom / left; margin all /
  X / Y / top / right / bottom / left; gap all / X / Y.
- **Dimensions:** width, height, min-width, min-height, max-width, max-height
  (px or keyword).
- **Typography:** size, weight, family (UI sans, heading, mono, serif),
  line-height (ratio, px or keyword), letter-spacing (px/em or keyword), case,
  wrap, alignment, text color, italic/not-italic, text decoration
  (underline/line-through/overline/none).
- **Fill & glass:** background token or custom color, background image/gradient
  field, and quick gradient presets (Lime wash, Blue wash, Graphite, None), plus
  glass recipe hints. Gradients compile as real `bg-[image:…]` utilities.
- **Border & radius:** width, style (solid, dashed, dotted, double, none,
  hidden), border color, radius all + top/right/bottom/left corners. Radius
  tokens are derived from Eclipse's `--radius`, not generic defaults.
- **Effects:** full box-shadow editor — presets (`none`, `2xs`–`2xl`) plus a
  custom builder for X, Y, blur, spread, color, alpha % and inset (emits
  `shadow-[…]`); text-shadow presets (`none`, `xs`–`lg`) or any custom CSS
  value; `filter: blur()` (`blur-*`), backdrop blur (`backdrop-blur-*`), and
  opacity.
- **Layout & alignment:** position (static/relative/absolute/fixed/sticky),
  top/right/bottom/left offsets (`auto`, px, %, negative), z-index (`auto`,
  steps or arbitrary), object-fit, display, flex direction, align items,
  justify, wrap, grid columns, overflow.

Values map against **Eclipse's actual scales** (`--spacing: 0.27rem` → 4.32 px,
`--radius: 0.6rem` → 9.6 px). Editing is axis-aware: `md:p-5` + padding-X 24 px
becomes `md:py-5 md:px-[24px]`; editing both axes yields `md:px-[24px]
md:py-[20px]`. Editing one corner leaves the base radius and other corners alone;
editing all corners replaces the radius family.

Live preview is **not** a CSS overlay: the engine applies the semantic edit, the
class list is compiled with `@tailwindcss/node` against Eclipse's real
`globals.css`, and the iframe swaps its real classes. Returning to a kept session
resends the generated CSS and re-applies pending classes by source anchor once the
dynamic component resolves.

### Copy/paste styles

The Inspector header has **Copy CSS** and **Paste CSS** buttons:

- **Copy CSS** writes the selected element's computed design CSS (padding,
  margin, gaps, typography, colors, background image/color, border, radius,
  box-shadow, text-shadow, opacity, blur/backdrop blur, flex/grid/position/z-index,
  object-fit) to the clipboard. It is plain CSS, usable in any stylesheet or
  copied onto another element in Studio.
- **Paste CSS** reads the clipboard and maps declarations back to semantic
  Tailwind edits on the current element at the selected variant chip
  (Base/hover/md/dark/md:hover). If clipboard read is blocked it opens a paste
  box instead. Handles box shorthands, colors, gradients, shadows, filters,
  opacity decimals, flex/grid values, positioning and more; unsupported
  declarations are reported in the toast instead of silently dropped. Pasted
  styles apply as **one undo step** via `POST /api/session/:id/edits`
  (`SessionManager.applyEdits`), and the toast reports how many declarations
  applied and which were skipped (e.g. `cursor`, per-side border widths).
- Shared pure helpers live in `src/styles-css.ts` (`computedStyleToCss`,
  `cssToEdits`, `parseBoxShadow`, `buildBoxShadow`), covered by
  `tests/styles-css.test.ts`.

### Guardrails and deterministic handoff

- Guardrails block double blur on glass, `transition-all`, `hover:scale` on
  cards/buttons and interface text below 10px; they warn on uppercase, wide
  tracking, `font-serif`, literal brand colors and glass-animation/radius notes.
- Errors block copying. Warnings allow copy and are recorded in the handoff.
- Codegen produces quote-preserving literal replacements, a unified diff and a
  Markdown OpenCode bundle with file paths, source fingerprint, preconditions,
  "do not change" rules and Eclipse verification commands (`npx tsc --noEmit`,
  `npm run test`, `npm run desktop:refresh`).
- No model is in the compile path. Same index + same edits → same output.

### Flat visual system (no grid, no spectrum, no glow)

- Library page `#0b0c0e`, sidebar `#07080a`, cards `#0f1114`, preview stage
  `#0d0f11`; hairlines at 5–7% white. No CSS grid, gradient wash, glow blob or
  rainbow spectrum in any default background.
- The preview document's staging field is flat graphite; the checkerboard toggle
  swaps it for a black/white checker only to verify glass blur.
- Selection is a crisp 2 px lime outline with no glow; label tag is solid lime.
- One accent (Eclipse lime), flat brand mark and flat app icon, sentence-case
  labels, Phosphor line icons in one column, static placeholders (no shimmer).
- Scenarios page reuses the same card grid; Design system page presents tokens,
  scale facts and six glass recipes as page content.

## Architecture

```text
eclipse-component-studio/
  src/
    App.tsx                 Sidebar + LibraryPage / ScenariosPage / DesignSystemPage / EditorView
    library.ts              groups, filters, search ranking, import/cva/prop helpers
    styles-css.ts           computed CSS copy, paste-CSS mapping, shadow builders
    store.ts                view state, library filters, sessions, preview messaging
    components/
      Sidebar.tsx           persistent navigation, search, categories, editing block
      LibraryPage.tsx       page toolbar, full 3-column card grid, empty state
      GalleryCard.tsx       card anatomy, thumbnail loading/fallback, copy import, ScenarioCard
      ShadowEditor.tsx      box-shadow presets + custom X/Y/blur/spread/color/alpha/inset builder
      StyleTransfer.tsx     Copy CSS / Paste CSS buttons + paste dialog
      ScenariosPage.tsx     curated scenario cards
      DesignSystemPage.tsx  tokens, scale and glass recipes
      EditorView.tsx        editor layout, Layers popover
      TopBar.tsx / Canvas.tsx / Inspector.tsx / LayersPanel.tsx / ChangesDrawer.tsx
  preview/
    main.tsx                scenario / component / thumbnail routes, fetch guard
    workbench.tsx           dynamic import, error boundary, prop seeding, stories, thumb stage
    thumb-batch.tsx         persistent batch page entry (window.__ecsThumbBatch)
    shims/                  next/* and ESM use-sync-external-store shims
    runtime.ts              anchors, selection overlay, computed style, pending class restore
    scenarios.tsx           five curated scenarios
    preview.css             flat preview field, overlay, thumbnail stage
  engine/
    indexer.ts              one-pass TSX scan, cva groups, props, descriptions
    library-meta.ts         curated descriptions + truthful fallback
    thumbnails.ts           persistent Playwright batch pages, source-hash cache, negative cache
    module-prefetch.ts      loopback Vite module-graph transform prefetch queue
    server.ts               API + thumbnail/prefetch endpoints + source watcher + warm queue + static dist
    source.ts / class-engine.ts / guardrails.ts / codegen.ts / session.ts / tailwind-compile.ts
  shared/                   contracts + scenario manifest
  tests/                    7 Vitest files (51 tests)
  scripts/                  dev / start / Playwright verify
  src-tauri/                Tauri 2 desktop shell + flat icons
  docs/                     research, profile, plan, gallery plan, implementation, screenshots
```

### API surface

All endpoints are on `http://127.0.0.1:4317`:

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Engine health, preview URL, `thumbnailMode` |
| GET | `/api/catalog` | Index summary, components (with description, props, cvaGroups), scenarios |
| POST | `/api/project/open` | Re-open / switch checkout (read-only) |
| GET | `/api/thumbnail?file=&name=` or `?scenario=` | Cached real PNG or `409 {status:"unavailable"}` |
| POST | `/api/prefetch` | Queue preview transform-cache warm for `{file}` (high priority) |
| POST | `/api/session` | Start a scenario or `component:<file>#<Name>` session |
| POST | `/api/session/:id/select` | Resolve a preview target via its source anchor |
| POST | `/api/session/:id/edit` | Apply a semantic property edit |
| POST | `/api/session/:id/undo`, `/redo`, `/reset` | History actions |
| GET | `/api/session/:id` | Targets, preview CSS/instructions and handoff |

The preview iframe and Studio exchange only validated `postMessage` payloads;
the preview accepts messages only from Studio origins (4317/4318/Tauri). Preview
`fetch` is patched to reject API, cross-origin and engine-port requests.

## Verification

From `eclipse-component-studio/`:

```powershell
pnpm typecheck
pnpm test
pnpm dev            # terminal 1
pnpm verify         # terminal 2
```

Latest verified run (2026-12-14/15, Windows, Node 22.23.2, real checkout):

- **`pnpm test`:** 7 files, **51 tests passed** — plus new `styles-css.test.ts`
  covering extended utilities (custom shadows/gradients/blur/position/z-index/
  decoration/object-fit), conflict removal, box-shadow parse/build and CSS
  copy/paste round-trips; library grouping/filter/search
  helpers, prop inference, class engine (incl. per-side spacing, corners,
  line-height, tracking, grid columns), guardrails, source/codegen, and real
  Eclipse integration (index, HomeCard `cn()` edit, Button cva scope, read-only
  hash audit).
- **`pnpm typecheck`:** passed.
- **`pnpm verify`:** **39/39 browser checks passed**, including:
  - default view is the Library page with no iframe; sidebar has no component rows;
  - 3-column card grid (384 px cards at 1480 px), 854 of 854 listed, real `cva 6×8`
    / `ui/button.tsx` / description metadata on the Button card;
  - no grid/gradient/glow background on body, main, sidebar, editor canvas or
    preview stage;
  - thumbnail API returns a real PNG for Button (cached ~7–19 ms), and the card
    shows the loaded image; all 854 cards are present in the gallery DOM after
    first paint;
  - search `Label` → exact match first → click card → editor with `Label` and
    `← Library` → click `<label>` → `ui/label.tsx` → padding top `20px` live reflow;
  - Back to Library shows `1 edit` on the card; copy-import gives
    `import { Label } from "@/components/ui/label"`; reopening restores the session
    edit without a reload; undo clears it;
  - Scenarios page shows 5 cards; Glass Atelier opens with 33 anchored elements;
    Layers popover selects HomeCard; md padding-X/Y + radius edits reflow to
    24px / 20px / 17.28px while glass keeps `blur(18px) saturate(1.35)` and a
    translucent tint; Ready handoff copies to clipboard;
  - switching scenario with pending edits asks first; Button cva height 41 px
    previews while sibling stays ~34.5 px; cva handoff copied; undo restores h-8;
    9px text blocks copy with a clear guardrail message;
  - four Eclipse files byte-identical before/after; zero page errors (expected
    thumbnail 409 fallbacks excluded).
- **Design features / copy-paste E2E (manual Playwright, 2026-12-15):** custom
  box shadow fields emit `shadow-[…]` and change computed `box-shadow`; gradient
  preset emits `bg-[image:linear-gradient(…)]`; blur/position/top/decoration
  apply live; Copy CSS writes computed declarations; Paste CSS with 9
  declarations applies 8 semantic edits in one step, reports skipped `cursor`,
  and one Undo (`Undo apply 8 styles`) reverts them all.
- **QA + fixes (2026-12-15):** release cold shortcut launch window **228 ms**
  (previously ~5.1 s); preview Vite without `--force`; `Markdown` cold open
  **764–937 ms** (was ~1805 ms), `DataTableBlock` **222 ms** after hover, `Label`
  open **285 ms**, `Button` open **202 ms**; production UI served by the release
  engine (`:4317`) opened `DataTableBlock` in 1.4 s cold (no hover), edit
  reflected `0px → 22px`, and reported `Container | div | DataTableBlock`;
  friendly Layers names (`Button | Run analysis`, `Glass Card Subtle`,
  `Markdown Container`, `Heading 4`, `Cell`); rapid sequential edits
  (padding 18 px + font size 17 px) both reflected and `Changes 2`; Reload
  preview on a component returned in **381 ms** without a missing-scenario page.
  `pnpm verify` re-run **39/39** after updating its Layers selector to
  `Glass Card`.
- **Polish QA (2026-12-15, later):** hidden-service launch verified on Windows
  via EnumWindows — only the Tauri window is visible after opening the Desktop
  shortcut; preview/engine ports 4317 + 4319 came up hidden. BootScreen DOM has
  exactly **1 SVG** (`brand-mark-spin`, one logo) and no second spinner.
  Spin-frame generator now emits **24 frames** on the dark rounded-square icon
  tile (was 16 transparent arc frames at ~10 fps), played at 45 ms/frame.
- **Live edit override, button text fix, Random + Reset all (2026-12-15):**
  Eclipse's legacy `globals.css` pill rule (`button.bg-primary:not(...)` with
  `!important` background/color/border-radius/box-shadow) was overriding the
  Button component's `bg-primary text-primary-foreground` classes, making default
  buttons render dark with **white text** and swallowing Inspector background /
  text-color edits. The preview runtime now strips the generic
  `button.bg-primary` / `a.bg-primary` parts of that legacy rule from both the
  boot stylesheet and every regenerated preview CSS sheet (preview-only; source
  untouched), and base Inspector edits are mirrored as inline `!important`
  styles via `editsToInlineStyle` so legacy global rules can never hide a change.
  Verified default Button now computes lime bg (`rgb(180, 255, 66)`) + black text
  (`oklch(0 0 0)`); text-color edit → `rgb(255, 0, 0)` with inline
  `color: rgb(255, 0, 0) !important`; after Reset all returns to black-on-lime.
  Added **Random** mode (Sidebar item, Library toolbar button, TopBar shuffle
  icon) that opens a random component respecting pending-edit confirmation, and
  **Reset all edits** (TopBar trash icon + `POST /api/session/:id/resetall`).
  `pnpm test` **7 files / 51 passed**; `pnpm verify` **39/39** (dynamic component
  count + longer Glass Card wait so external checkout edits don't break it).
- **Color editing clarity + layout overlap fixes (2026-12-15):** Inspector
  `ColorField` now has two clear rows — token `<select>` (e.g. `Primary ·
  primary`, `Muted text · muted-foreground`) and a second row with a native
  swatch (commits on both `onInput` and `onChange`) plus an editable **hex/CSS
  color text input** (`#rrggbb`, `rgb(...)`, `hsl(...)`, `oklch(...)`; Enter/blur
  validates with `CSS.supports` and applies). Token computed colors like
  `oklch(…)` resolve to the right swatch hex via canvas. QA verified: typing
  `#ff8800` → computed `rgb(255, 136, 0)` with inline override; typing
  `rgb(10, 20, 30)` background → computed `rgb(10, 20, 30)`; then selecting
  token `primary` → `rgb(180, 255, 66)` (`var(--primary)` inline). Note an
  Inspector edit applies to the selected element; if a nested child defines its
  own `text-*` utility, select that child (preview or Layers) to change its
  color. Layout overlaps fixed: TopBar converted to a 3-column grid with
  responsive compaction (Back label/paths/width/fit hide at narrow widths) and
  0 overlapping header controls measured at both **1480 px and 1180 px**
  viewports; Inspector header badges now wrap instead of overflowing; Layers
  popover always requests fresh layers from runtime plus a debounced
  MutationObserver refresh so dynamic scenario layers stay current (fixes
  intermittent `Glass Card` row misses). `pnpm test` **7 files / 51 passed**;
  `pnpm verify` **39/39**.
- **Guided color edits + reload-safe preview sync (2026-12-15):** After the
  color controls were clarified, QA found the exact EmptyState screenshot case:
  its container has no own text and a 0 px border, while children (`Preview`,
  `ChatInput`, …) set their own `text-*` colors. The Inspector now:
  - shows a **nested-element hint under Color** when the selected element has
    descendants — lists up to 4 child/suggested layer chips that select the child
    directly (verified selecting `Empty State Container` via Layers shows hint;
    editing its background `#223344` → computed `rgb(34, 51, 68)`);
  - shows an amber **"Border width is 0px, so the color is not visible yet"**
    notice after a border-color edit with a one-click **Add 1px border** button
    (verified border color `#ff00aa` + click → `1px solid rgb(255, 0, 170)`);
  - confirms each Inspector change with a bottom toast like
    `Applied text color → #ff0000` / `Applied border width → 1px`.
  - Preview runtime now validates instruction element identity by source anchor
    and original class set (`classes` sent from store) before applying; after an
    HMR/reload resets transient instance ids it rematches by anchor + classes and
    holds pending instructions per anchor (fixes intermittent edits landing on the
    wrong repeated instance or not showing after reload). `pnpm test` **7 files /
    51 passed**; `pnpm verify` **39/39**.
- **`pnpm build`:** passed — 4,590 modules; production UI **414.89 kB JS /
  57.46 kB CSS** (114.59 kB / 10.59 kB gzip); release Tauri exe rebuilt.
- **Production path / Tauri:** see `docs/IMPLEMENTATION.md` §8 for the latest
  engine-served UI run and desktop-window result.

## Known limitations

- All 854 exports are listed, present on the page and clickable. Auto previews
  render **583 of 854** as real screenshots; the remaining 271 need real app
  providers/data (dashboard widgets, charts, chat/response runtimes, fetch-driven
  panels) and show a designed fallback tile instead of a fake preview. Curated
  stories cover Button, Input, Label, Skeleton, TabBar, HomeCard and the Base UI
  families; full-app screen preview is future work.
- A cold cache takes about a minute to fill all 854 previews (on-demand visible
  cards render first, background fills the rest); after that every thumbnail is a
  cache hit. Editing an Eclipse file invalidates only that file's components.
- Auto-seeded props are illustrative only and never enter generated code.
- Only one scenario/component session is active at a time; switching with pending
  edits requires confirmation. There is no multi-target handoff across scenes.
- Token values are listed in Design system and used by color controls, but global
  token editing is not implemented yet.
- Thumbnail generation requires Playwright Chromium; without it the gallery falls
  back to source tiles (the live editor still works).
- Release Tauri packaging still expects the Studio source tree and Node/pnpm on
  the machine; a single self-contained installer is not produced yet.

## Docs

- [01-research.md](docs/01-research.md)
- [02-eclipse-ui-profile.md](docs/02-eclipse-ui-profile.md)
- [03-implementation-plan.md](docs/03-implementation-plan.md)
- [04-opencode-handoff-example.md](docs/04-opencode-handoff-example.md)
- [05-gallery-redesign-plan.md](docs/05-gallery-redesign-plan.md) — reference analysis and plan that this build implements
- [IMPLEMENTATION.md](docs/IMPLEMENTATION.md) — shipped state, deviations, evidence
