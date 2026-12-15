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
Double-click it: the launcher starts only the local services that are not already
running (engine 4317, preview 4319, UI 4318 when using the debug shell), waits for
them to answer, then opens the Studio window. Nothing needs to be typed.

While Studio is open, its Eclipse mark **spins** in the system tray and on the
window/taskbar button (16-frame rotation at ~10 fps). Windows does not allow a
taskbar button icon to run an arbitrary animation by itself, so the app updates
the window icon and the tray icon from the desktop shell. Right-click the tray
icon for **Open** / **Quit**; closing the window keeps the tray icon active.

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
- **Categories:** UI primitives (89), Layout & chrome (68), Dashboard & cards
  (59), Charts & data (30), Chat/bots & responses (207), Other screens (290),
  Other components (111). Counts come from the live index.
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

### Inspector — the design controls

The Design tab writes Tailwind v4 utilities at **Base**, **hover**, **md**,
**dark**, or **md:hover**:

- **Spacing:** padding all / X / Y / top / right / bottom / left; margin all /
  X / Y / top / right / bottom / left; gap all / X / Y.
- **Dimensions:** width, height, min-width, min-height, max-width, max-height
  (px or keyword).
- **Typography:** size, weight, family (UI sans, heading, mono, serif),
  line-height (ratio, px or keyword), letter-spacing (px/em or keyword), case,
  wrap, alignment, text color.
- **Fill & glass:** background token or custom color, with glass recipe hints.
- **Border & radius:** width, style (solid, dashed, dotted, double, none,
  hidden), border color, radius all + top/right/bottom/left corners. Radius
  tokens are derived from Eclipse's `--radius`, not generic defaults.
- **Effects:** shadow, opacity.
- **Layout & alignment:** display, flex direction, align items, justify, wrap,
  grid columns, overflow.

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
    store.ts                view state, library filters, sessions, preview messaging
    components/
      Sidebar.tsx           persistent navigation, search, categories, editing block
      LibraryPage.tsx       page toolbar, 3-column card grid, load more, empty state
      GalleryCard.tsx       card anatomy, thumbnail loading/fallback, copy import, ScenarioCard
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
    server.ts               API + thumbnail endpoints + warm queue + static dist
    source.ts / class-engine.ts / guardrails.ts / codegen.ts / session.ts / tailwind-compile.ts
  shared/                   contracts + scenario manifest
  tests/                    6 Vitest files (43 tests)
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

Latest verified run (2026-12-14, Windows, Node 22.23.2, real checkout):

- **`pnpm test`:** 6 files, **43 tests passed** — library grouping/filter/search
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
- **`pnpm build`:** passed — 4,587 modules; production UI **361.92 kB JS /
  51.65 kB CSS** (100.64 kB / 9.63 kB gzip).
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
