# 05 — Gallery Redesign Plan (Reference: affectUI Library Page)

**Status:** Implemented (2026-12-14). The gallery shell, sidebar navigation,
page-level card grid, filters/search, cached Playwright thumbnails, Library →
Editor transition, Layers popover, Design system page, stories for six primitives
and the 39-check browser verification are now built. See
[IMPLEMENTATION.md §8](IMPLEMENTATION.md#8-gallery-redesign--shipped-2026-12-14)
for what shipped and any differences from this plan.
**Date:** 2026-12-14

## 1. The request, restated as non-negotiables

1. **No grid / pattern / spectrum / glow in any background.** Flat neutral
   surfaces only. Glass blur can still be checked with the explicit checkerboard
   toggle, never as the default backdrop.
2. **Components are shown on the page, not in the sidebar.** The current
   Components tab is a text list in a 272 px rail. It must become a real
   page-level gallery — component previews as cards in the main content area.
3. **Match the reference's information architecture and density**, not its
   brand: dark app chrome, a narrow left navigation sidebar, a quiet filter row,
   and a 3-column grid of component cards with a visual preview, name,
   description and actions.
4. Clicking a card opens the component in the editor (live preview + inspector)
   so the existing editing and OpenCode handoff loop stays intact.
5. Do not copy affectUI's brand or business chrome (`affectUI`, pink gradient,
   `Get Pro`, `Log In`, GitHub star count, `Pricing`, fake `187` or `2 styles`).

## 2. What the reference image actually does

Read from the supplied 1480 × 740 screenshot, region by region.

### 2.1 Global frame

- Two columns: a **≈ 240 px left sidebar** and a fluid main area. The sidebar
  is a flat near-black column; the main area is a slightly lighter charcoal.
- No page title above the grid. The main area opens directly with a filter/action
  row and then the card grid. This keeps the focus on the content.
- No background patterns, grids, gradients or glows. Depth comes from three
  neutral surface steps (sidebar → page → card) and 1 px hairlines.

### 2.2 Left sidebar (navigation, not a component list)

Top to bottom:

1. Brand row: small flat mark + `affectUI` wordmark, collapse icon on the right.
2. Search field: icon, `Search…`, and a `⌘ K` keycap on the right.
3. Primary navigation: `Library` (active, lighter pill with white text),
   `Docs ›`, `Design System ›`, `Pricing`. Icons sit in one fixed 20 px column;
   labels align on one line.
4. A divider, then two filter groups: `Style  Clean ⌄` and `Components  187 ⌄`.
5. Under `Components` the reference shows a long alphabetical list of component
   names with a small colored glyph at the right (`Agent Activity Log`, `Agent
   Board`, …). **This is the part the user explicitly rejects for ECS:** a
   component should be represented by its visual card on the page, not by a
   text row in the sidebar. The useful part is the section/category tree, not
   the per-component list.

### 2.3 Main filter / action row

- Left: `＋ New 35` (pink accent), `Section  All ⌄`, `Style  Clean ⌄`.
- Right: dark/light toggle (sun + moon), GitHub star pill (`1.5k`), a pink
  gradient `Get Pro` button, and `Log In`.
- Height ≈ 64 px, no heavy border; it reads as one quiet toolbar above the
  grid.

### 2.4 Card grid

- Three equal columns, 16–20 px gutters, page padding ≈ 24 px. Cards continue
  below the fold (scroll).
- Each card is a rounded dark rectangle (≈ 12 px radius, 1 px subtle border,
  slightly raised over the page).
- **Card anatomy, top to bottom:**
  1. **Preview stage** occupies the top ~65 % of the card. It has its own
     slightly different dark surface and rounded corners, with the component
     rendered centered inside at a comfortable inset. Top-left: small book/icon
     affordance. Top-right: a muted pill such as `2 styles`.
  2. **Title** (≈ 15 px, white, medium/semibold) on the left.
  3. **Description** (≈ 12 px, muted, single line with ellipsis) under the title.
  4. **Copy action**: a circular ghost icon button at the meta row's right edge.
- The previews are **composed vignettes**, not raw default components: a chat
  composer, a loader, a badge label, an avatar list, a breadcrumb run card, a
  support triage card, an email preference panel, a research-agent row, a
  first-run setup card. Each communicates what the component is *for*.
- Density is calm: muted copy, no bright badges on every card, no colored
  borders, no glow. Color lives inside the previews themselves.

### 2.5 Typography, spacing and color

- One UI sans family; regular/medium weights; hierarchy from size and color
  rather than heavy weights. Sentence case throughout.
- Neutral graphite ramp; a single brand accent (pink in affectUI). Borders are
  low-contrast hairlines. Radii: controls ≈ 8 px, cards ≈ 12 px, preview stage
  ≈ 8–10 px.
- Icons are line icons from one set, aligned in fixed columns.

## 3. Gap analysis: current Studio vs the target

| Area | Current | Problem | Target |
| --- | --- | --- | --- |
| Landing view | Opens directly into `Glass Atelier` with the editor stage | User never sees the catalogue as a page; it feels like a single-component tool | Land on **Library**, a gallery page of components; editor opens only after choosing a card or scenario |
| Component discovery | `Components` tab inside the 272 px left rail: 854 text rows | Components are "shown in the sidebar", not on the page | Paginated/virtualized **gallery cards** in the main area; sidebar holds navigation and categories only |
| Card content | None | No visual first impression | Preview thumbnail, name, description, truthful metadata, copy-import + open actions |
| Sidebar | Tabs (Screens / Components / Layers / Tokens) + long component list | Navigation, catalog and editor panels are mixed in one rail | One persistent navigation sidebar: brand, search, Library, Scenarios, Design system (tokens), category list, footer status. Editor-specific `Layers` lives in the editor view, not the sidebar |
| Filtering | One search box + horizontal category chips inside sidebar | Hidden and cramped | Page-level toolbar: section, source/style, sort, result count; sidebar categories stay in sync |
| Background | Flat after today's fix (was grid/glow) | Fixed | Flat neutral everywhere; no grid, no gradient, no glow; checkerboard remains an explicit toggle |
| Thumbnails | None; one live iframe at a time | Cannot show 854 components at once | Cached, lazily generated screenshots from the real preview harness + live editor on click |
| Descriptions | None | Cards need a one-line purpose | Curated descriptions for key primitives + JSDoc/comment extraction + honest fallback |
| Editor entry/exit | `loadComponent` swaps the stage in place; no "back to library" | Hard to browse, then edit, then browse again | Explicit `Library → Editor` transition with a Back to Library control; edits stay in the session and are restored on return |
| Scenarios | 5 curated scenes listed in the sidebar `Screens` tab | Mixed with catalogue rows, looks like a second sidebar | `Scenarios` nav item opens a gallery of 5 curated scenario cards using the same card system |

## 4. Target information architecture

```text
Eclipse Component Studio (persistent left sidebar, 240 px)
├── Brand + collapse
├── Search (⌘K)
├── Library            ← default page: all 854 components as cards
├── Scenarios          ← 5 curated multi-component scenes as cards
├── Design system      ← tokens + glass recipes (absorbed Tokens tab)
├── Categories         ← UI primitives, Layout, Dashboard, Charts & tables,
│                         Chat & bots, Screens, Other (filter Library)
└── Footer status      ← read-only checkout, fingerprint, index time

Main area, view = Library
├── Toolbar: "All components 854" · Section ▾ · Source ▾ · Sort ▾ · result count
│            right: dark/light toggle · Read-only chip · thumbnail mode indicator
├── Curated strip (optional, dismissible): 3 scenario cards "Open Glass Atelier" etc.
└── 3-column card grid → click card → view = Editor

Main area, view = Editor
├── Editor top bar: ← Library · component name · scenario/component badge
│                   theme · width · fit · Inspect/Interact · checker · undo/redo · Changes · Review & copy
├── Canvas stage (flat background) + Layers popover/drawer
└── Inspector (right, 338 px) + Changes drawer
```

- The sidebar is **one component** shared by Library, Scenarios, Design system
  and Editor. It never lists 854 components.
- In the editor, Layers moves to a small drop-down/popover invoked from the
  editor bar (or a narrow secondary panel), so the sidebar keeps its navigation
  role.
- The current `TopBar` splits into a `LibraryToolbar` and the existing
  `EditorTopBar` (today's `TopBar.tsx` with a Back button and the Layers
  trigger added).

## 5. Target visual system (unslop, derived from the reference)

- **Direction:** precise, quiet, instrument-like; the one rich moment is the
  preview stage inside each card. Chrome stays graphite with a single terminal
  lime accent marking selection and the primary action.
- **Backgrounds:** `#08090b` sidebar, `#0b0c0e` page, `#14161a` card, `#0d0f11`
  preview stage. No CSS gradients, no grid patterns, no colored shadows, no
  glow. Light theme uses equivalent neutral steps.
- **Borders:** 1 px `rgba(255,255,255,0.07)` on cards, `0.05` on preview stage.
  Selected/active rows use a surface step + hairline, not a colored border glow.
- **Radii:** 8 px buttons/inputs, 10 px preview stage, 12 px cards, 16 px
  drawer/dialogs. Nested rules respected.
- **Spacing:** 4 px grid. Sidebar padding 16 px, rows 32–36 px. Toolbar height
  56 px, page padding 24 px, grid gap 16 px, card padding 12–14 px.
- **Type:** existing Segoe UI / system UI stack, mono for paths and figures.
  Card title 13 px/600 (rare emphasis), description 11.5 px muted, meta 10–11 px
  muted. No uppercase tracked labels. No text below 10 px in the Studio chrome.
- **Icons:** Phosphor line icons, 16 px in sidebar, one column, text-role color.
  Flat lime mark and flat lime ring icon (already updated).
- **Motion:** 150–180 ms color/opacity only. No looping shimmer; thumbnail
  placeholders are static blocks. One fade-and-rise on view change at most.
- **Card actions:** the whole card is a button/link. A quiet circular ghost
  button bottom-right copies the import path (`import { Button } from
  "@/components/ui/button"`). No fake bookmark/favorite state, no "Get Pro".

### Card anatomy spec

| Part | Spec |
| --- | --- |
| Card | width 100 % of column, radius 12, surface `#14161a`, border hairline, hover surface step `#181b20`, focus-visible 2 px lime outline |
| Preview stage | 16:10 ratio, margin 10 px, radius 10, flat surface `#0d0f11`, overflow hidden; thumbnail `object-fit: contain`, padding 16 px |
| Top-left affordance | small category dot + kind (Primitive / Screen / Scenario / Layout) at 10.5 px muted — replaces the decorative bookmark icon |
| Top-right badge | truthful metadata only: `cva 6×8` if variant groups exist, `auto props` if props were inferred, `scenario` for curated scenes; hidden when there is nothing true to say |
| Title | component name, truncate, 13 px/600 |
| Description | one line, clamp 1, 11.5 px muted; fallback to `path · UI primitive` |
| Meta row | source file path (mono, 10 px, truncate) + copy-import icon button |
| Fallback tile | neutral preview with component name in mono and one muted line "Needs app context — open to inspect"; no fake illustration |

## 6. Gallery rendering architecture (the solid part)

### 6.1 Why not 854 live iframes

Each live preview needs the Eclipse CSS, React tree and source transforms.
Mounting even 12 iframes per page would multiply memory and compile work and
would make scrolling fragile. The reference's cards are static previews with a
live editor behind the click; ECS should do exactly that.

### 6.2 Chosen approach: cached real screenshots + live editor on click

1. **Thumbnail worker** (`engine/thumbnails.ts`)
   - Uses Playwright Chromium (already an ECS dependency and used by `verify`).
   - One browser, one page, concurrency 4; idle shutdown after 60 s.
   - Queue is lazy and cancellable. Requests are deduplicated.
   - Loads `${previewBase}/?component=<name>&file=<file>&module=...&thumb=1`.
   - Waits for `data-ecs-thumb-ready` (set by the workbench after the module
     resolves or fails), then screenshots the stage element at 640 × 400,
     device scale 2, into a PNG/WebP.
   - Failures return a `fallback` status (no image); the card renders its fallback
     tile. Nothing is faked.
2. **Cache**
   - App-data: `thumbnails/<indexFingerprint>/<fileHash>--<name>.png`.
   - Keyed by file content hash + component name + preview CSS version, so
     unrelated edits do not invalidate the whole gallery.
   - `GET /api/thumbnail?file=&name=&v=<fingerprint>` returns the cached image
     with `Cache-Control: immutable` or generates it on demand. A separate
     `POST /api/library/warm` pre-renders curated + first 24 components in the
     background after indexing.
3. **Preview route support**
   - `preview/workbench.tsx` accepts `thumb=1`: hides the workbench header and
     seeded-props panel, renders only a fixed-size stage, sets
     `data-ecs-thumb-ready` on the stage when resolved/failed.
   - Thumbnail rendering uses the same auto props and error boundary as the
     editor, so a card and its editor agree.
4. **Curated stories**
   - `preview/stories.tsx` maps a component key (`ui/button.tsx::Button`) to a
     hand-written sample tree: e.g. a Button row with 4 variants; an Input with
     label and helper text; a Badge row; a Card with header and footer; a
     Dropdown trigger + items; a Tabs strip; a small Table; a StatTile grid.
   - Both the thumbnail and the editor can render from a story first; clicking
     inside the editor still resolves each real source anchor.
   - Start with the 5 existing curated scenarios plus stories for the ~20 most
     used primitives, then grow to ~40. Everything else uses auto props.
5. **Library metadata**
   - `engine/library-meta.ts`: curated one-line descriptions for key components
     (`Button` → "Primary, outline, ghost and destructive actions with sizes and
     icon variants"), JSDoc/leading-comment extraction for the rest, and a
     fallback that states the file and kind. Never generate marketing claims.
   - Variant metadata comes from `findCvaConfigs` (variant group names and
     counts). Cards show `cva 6×8` rather than a vague "2 styles".
   - Each entry: `key`, `name`, `file`, `line`, `kind`, `group`, `description`,
     `story`, `propsInferred`, `cva` counts, `usageCount`, `editableTargets`,
     `status` (`ready` / `needs-context` / `unknown`).

### 6.3 Rejected alternatives

| Option | Why not |
| --- | --- |
| One iframe per card | Memory, compile time, 854 hidden iframes, scroll jank |
| Hand-drawn mock previews | Violates the "real Eclipse components" rule; drifts immediately |
| All cards live in one iframe | Card chrome, filtering, keyboard access and copy actions would live inside the harness; couples UI to the rendering sandbox |
| No thumbnails (source tiles only) | Does not satisfy "component should be shown on page" |

## 7. Data and API changes

| Endpoint | Change |
| --- | --- |
| `GET /api/library` (new, or `/api/catalog` extended) | Returns metadata + groups + counts + curated/story flags + cva info + description. `components` stays for compatibility. |
| `GET /api/thumbnail?file=&name=&v=` | Returns cached/generated image (`image/png`), or `409` with `{status:"needs-context"}` when the component cannot render. |
| `POST /api/library/warm` | Optional background warm of curated/first-page thumbnails; returns queued count. |
| `GET /api/health` | Adds `thumbnailMode: "playwright" | "unavailable"` so the Library can say "Preview images unavailable — open a card to view live". |

- Engine `ProjectIndex` stores `library: LibraryEntry[]` and a thumbnail worker.
- No change to sessions, edits, codegen, guardrails or the handoff contract.

## 8. State and navigation changes

New store state:

```ts
type AppView = 'library' | 'scenarios' | 'design-system' | 'editor';
view: AppView;                       // default 'library' after bootstrap
libraryQuery: string;                // synced with sidebar search
librarySection: string;              // 'All' | group name
librarySource: 'all' | 'curated' | 'cva' | 'auto-props' | 'open';
librarySort: 'curated' | 'popular' | 'name';
libraryPage: number;                 // 24 cards/page or infinite batches
sidebarCollapsed: boolean;
editorReturnView: 'library' | 'scenarios';
```

Behaviour:

- `bootstrap()` loads catalog + health and lands on **Library**; it does not
  auto-start a scenario session.
- `openComponent(component)` / `openScenario(id)` switch to `view = 'editor'`
  and call the existing `loadComponent` / `requestScenario` (so the
  pending-edits confirmation still works when an editor session is active).
- `backToLibrary()` keeps the current session object in memory so the card can
  show an "edited · 3" marker and "Return to editor" can restore preview state;
  starting a different component with pending edits still prompts.
- If the active view is `editor`, the sidebar highlights the category and shows a
  compact "Editing: Button" row above the footer, not a full list.
- Search shortcut `Ctrl/Cmd+K` focuses the sidebar search; `Esc` clears it.

## 9. Screen-by-screen specification

### 9.1 Library page (default)

- Sidebar as in §4: brand + collapse, search with `Ctrl K` keycap, primary nav
  (`Library` active, `Scenarios`, `Design system`), categories with counts,
  footer read-only status.
- Page toolbar inside main: `Library` (14 px medium) + `854 components` muted;
  right: `Section` select, `Source` select, `Sort` select, theme toggle,
  `Read-only` chip, thumbnail status dot.
- Grid: 3 columns at ≥ 1280 px main width, 2 at 900–1279, 1 below 760. Gap 16 px,
  padding 24 px. 24 cards per batch with "Load more" (or IntersectionObserver
  infinite loading; a visible "Showing 24 of 854" line keeps it honest).
- Card hover/focus: surface step, 1 px border lightens, copy button appears.
  Whole card activates the editor; copy button stops propagation.
- Empty state: "No components match" + clear filters.
- Loading: sidebar skeleton rows + 6 static skeleton cards; no shimmer animation.
- Error: if `/api/library` fails, a quiet inline error with Retry.

### 9.2 Scenarios page

Same sidebar and toolbar (Section/Source disabled or converted to scenario
filters). Shows the 5 curated scenarios as the same cards with a `Scenario`
badge, a larger preview ratio (16:9) and "Open scenario" action.

### 9.3 Design system page

Reuses the current Tokens panel content on the page: semantic color tokens as
swatch rows, `--spacing`/`--radius` facts, and the 6 glass recipes as cards.
No sidebar list of every token.

### 9.4 Editor page

- Editor bar: `← Library` (or `← Scenarios`), component name, kind badge,
  source path, then existing controls (theme, width, fit, Inspect/Interact,
  checker, undo/redo, Changes, Review & copy).
- Layers: a popover/drawer opened from a `Layers (33)` button in the editor
  bar, not a permanent sidebar tab.
- Right inspector and Changes drawer stay as they are. The new controls added
  in the previous pass (per-side padding/margin, max dimensions, full
  typography, border style, per-corner radius, grid columns) remain.
- Canvas background: flat `#0b0c0e`, no grid. The preview stage keeps the flat
  `#08090b` field; checkerboard is an explicit toggle.

## 10. File-by-file change map

| File | Change |
| --- | --- |
| `src/App.tsx` | Render `LibraryPage` / `DesignSystemPage` / `EditorView` by `view`; remove ambient background remnants; keep Changes drawer + toast + confirm dialog global |
| `src/components/LibraryPage.tsx` (new) | Toolbar, filter selects, count, grid, pagination, skeleton/empty/error states |
| `src/components/GalleryCard.tsx` (new) | Card anatomy, thumbnail image with lazy loading/fallback tile, badges, copy-import action, focus/keyboard |
| `src/components/Sidebar.tsx` (new) | Brand, search, nav, categories, footer; replaces the tabbed `LeftRail` |
| `src/components/LeftRail.tsx` | Retire (or keep only Layers popover content moved to `LayersPanel.tsx` and Tokens content moved into `DesignSystemPage`) |
| `src/components/EditorView.tsx` (new) | Editor top bar + Canvas + Inspector + Layers popover |
| `src/components/TopBar.tsx` | Variant for editor: add Back, keep theme/width/mode/undo/changes/copy |
| `src/components/Canvas.tsx` | Flat background; remove grid CSS; add Layers popover trigger if not in editor bar |
| `src/components/Inspector.tsx` | Small copy: "← Library" guidance only if needed; no structural change |
| `src/components/ChangesDrawer.tsx` | Unchanged |
| `src/styles.css` | Remove `.studio-canvas` grid (done); add card/sidebar/preview-stage tokens; no gradients |
| `src/store.ts` | `view`, library filters, open/back actions, bootstrap lands on Library, session preservation, thumbnail mode |
| `src/types.ts` | `AppView`, `LibraryEntry`, `LibrarySource`, thumbnail mode types |
| `engine/library-meta.ts` (new) | Curated descriptions, JSDoc extraction, fallback, cva summary |
| `engine/thumbnails.ts` (new) | Playwright worker, queue, cache, warm, fallback status |
| `engine/indexer.ts` | Build `library` entries with descriptions/story ids/cva counts; keep `components` |
| `engine/server.ts` | `/api/library`, `/api/thumbnail`, `/api/library/warm`; health thumbnail mode |
| `preview/workbench.tsx` | `thumb=1` compact stage, `data-ecs-thumb-ready`, story render path, error status to parent |
| `preview/stories.tsx` (new) | Curated sample trees keyed by component |
| `preview/main.tsx` | Parse thumb/story/useStory params; no network for thumbnails |
| `preview/preview.css` | Flat stage (done); compact thumbnail rules |
| `scripts/verify.mjs` | New gallery checks (below) |
| `docs/*`, `README.md` | Update screenshots, architecture, limitations |

No changes to Eclipse source/runtime.

## 11. Phased delivery

### Phase 1 — Shell, gallery page, real thumbnails (core; ~2 days)

- View state, persistent `Sidebar`, `LibraryPage`, `GalleryCard`,
  `DesignSystemPage`, `ScenariosPage`.
- Becomes the default landing page after bootstrap; editor only on card click.
- Library metadata API + first thumbnails via Playwright worker with cache and
  lazy loading; fallback tiles for failures.
- Remove the 854-row Components panel from the sidebar and remove the canvas
  grid (already removed).
- **Exit gate:** default load shows a 3-column card gallery with real preview
  images for at least 20 components and fallback tiles for failures; search,
  category, source filter and sort work; clicking a card opens its live editor;
  Back returns to Library; no sidebar component list; no grid/glow anywhere.

### Phase 2 — Editor transition + states (~1 day)

- Editor bar Back/Return behavior, session retention, pending-edit confirmation
  between components, Layers popover, "edited" card marker.
- Loading skeletons, empty/error states, keyboard search shortcut, focus styles,
  responsive 3→2→1 columns, theme parity.

### Phase 3 — Rich cards and thumbnail hardening (~1–2 days)

- Curated stories for top ~25–40 primitives used by thumbnails + editor.
- Curated descriptions for primitives and key screens; JSDoc fallback; cva
  `variant×size` badges instead of fake style counts.
- Warm queue on project open; cache invalidation by file hash; idle browser
  shutdown; concurrency limit; `thumbnailMode` fallback.
- Update tests/docs/screenshots.

**Total estimate:** 4–5 working days for the full plan; the core gallery is
usable after Phase 1.

## 12. Test and acceptance plan

Extend `scripts/verify.mjs` and `tests/`:

1. **Unit:** library grouping/meta selection, cva count summary, thumbnail cache
   key stability, JSDoc extraction.
2. **API:** `/api/library` returns 854 entries with groups/counts; `/api/thumbnail`
   returns a PNG for `Label`/`Button` and a structured `needs-context` for an
   unrenderable component; second request is served from cache.
3. **E2E (new default flow):**
   - After opening Studio, the main area is the Library (no iframe editor, no
     auto-loaded scenario).
   - Sidebar shows nav + categories and does **not** contain component rows.
   - The grid renders 3 columns at 1480 × 920 with ≥ 6 cards and real thumbnail
     images loaded for first-party primitives.
   - `document.body` and the preview stage have no grid/gradient background
     (`backgroundImage === 'none'`).
   - Search `Label` narrows to Label first; Section = UI primitives narrows the
     count; Source = cva shows only cva components (e.g. Button).
   - Click Label card → editor opens with `Label · ...`, iframe renders a real
     `<label>`, click it, edit padding top to 20px, preview reflows, Changes = 1,
     Handoff Ready; Back to Library; card shows edited marker; reopen retains
     the edit.
   - Copy-import button copies `import { Label } from "@/components/ui/label"`.
   - Existing 28 checks continue to pass by navigating through Library/Scenarios
     to reach the editor flows.
4. **Visual:** screenshots `library-gallery.png`, `library-filtered.png`,
   `editor-from-gallery.png`; compare composition against the reference:
   sidebar width ~240, toolbar height ~56, 3 columns, card ratio, no glows.
5. **Performance:** warm thumbnail request < 300 ms; cold single thumbnail
   ≤ 3 s; gallery interaction does not block the UI thread; ≤ 4 concurrent
   screenshots; library response < 50 KB after gzip.
6. **Accessibility:** cards are keyboard-focusable, Enter opens, copy button has
   an accessible name, filters have labels, visible focus ring.

## 13. Risks and decisions

| Risk / decision | Recommendation |
| --- | --- |
| Thumbnail generation uses Playwright Chromium (~150 MB download/browser) | Already required for `pnpm verify`; reuse it. Keep a clean fallback when unavailable. Package bundling later. |
| 854 components × cold thumbnails can be slow | Lazy generate only visible cards (24 per batch) + background warm of curated/first page; cache by file hash; cap concurrency at 4. |
| Some components cannot render without providers/data | Thumbnail worker records `needs-context`; card shows an honest fallback tile; editor explains. Never fake a preview. |
| Copying affectUI's pink/Pro/Log In/Pricing would corrupt ECS identity | Keep graphite + Eclipse lime, read-only local tool framing. No marketing chrome or fake counts. |
| Descriptions for 854 components | Curate top primitives; extract JSDoc/comments; fallback to truthful kind/path. Do not generate marketing prose. |
| Removing sidebar Layers/Tokens tabs may surprise existing users | Layers becomes a popover in the editor bar; Tokens becomes the `Design system` page; both remain one click away. |
| Large rewrite risk | Phase 1 behind the view switch; existing editor, engine sessions, codegen, guardrails and handoff stay untouched. |

## 14. Explicitly not copied from the reference

- `affectUI` name/logo and pink gradient brand.
- `Get Pro`, `Log In`, GitHub star count, `Pricing`, `Docs` marketing pages.
- The fake/unknown counts (`New 35`, `187`, `2 styles`); ECS uses live counts
  from its own index and truthful variant metadata.
- The sidebar's long per-component name list — replaced by on-page cards as
  requested.

## 15. Approval ask

Default decisions in this plan:

1. Use cached Playwright-rendered thumbnails for the gallery and keep the live
   iframe only in the editor.
2. Keep Eclipse lime as the single accent; do not adopt affectUI pink.
3. Default landing page becomes **Library**; existing editor opens from a card
   or scenario.
4. Layers moves to an editor popover; Tokens becomes the **Design system** page.

Say "go" (or adjust any of the four) and Phase 1 starts.
