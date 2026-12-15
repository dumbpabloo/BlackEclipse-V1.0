# Implementation Status — Eclipse Component Studio MVP

**Date:** 2026-12-14
**Scope:** Phase 0/1 MVP built under `eclipse-component-studio/`, separate from Black Eclipse.
**Eclipse checkout:** `Black-Eclipse-site/` read-only, verified at base revision `48a37802` plus the existing working tree.

> **Superseding note (2026-12-14):** the gallery redesign is now implemented.
> Where earlier sections below describe the old sidebar "Components tab" or the
> old test/verify counts, **§8 and §10 are authoritative**: Library is the default
> page, the sidebar is navigation only, all 854 cards render on the page with
> batch-rendered real previews, tests are 7 files / 51 tests, and `pnpm verify`
> is 39/39.

## 1. What shipped

| Area | Status | Where |
| --- | --- | --- |
| Read-only project indexer (TSX, cva, tokens, glass recipes, usage counts) | Done | `engine/indexer.ts`, `engine/css-profile.ts` |
| Source anchor → JSX target resolution (`literal`, `cn()` literal args, cva base/variant/size, dynamic refusal) | Done | `engine/source.ts` |
| Eclipse-aware utility compiler (spacing/radius scales from `globals.css`, conflict groups, axis preservation) | Done | `engine/class-engine.ts`, `engine/scales.ts` |
| Tailwind v4 preview CSS compiler against Eclipse's real `globals.css` | Done | `engine/tailwind-compile.ts` |
| Guardrail engine (glass, typography, motion, tokens) | Done | `engine/guardrails.ts` |
| Deterministic codegen, diffs and OpenCode handoff Markdown | Done | `engine/codegen.ts` |
| Sessions, undo/redo/reset, preview instructions | Done | `engine/session.ts` |
| Loopback HTTP engine + static production UI serving | Done | `engine/server.ts` |
| Vite preview harness importing real Eclipse components + compile-time anchor Babel plugin | Done | `preview/` |
| Runtime selection overlay, layers, computed-style probe, theme/width/checker, mode bridge | Done | `preview/runtime.ts` |
| Five real-component preview scenarios | Done | `preview/scenarios.tsx` |
| All-components UI-system browser (854 exports, 7 groups, category chips, ranked search, source paths) | Done | `src/components/LeftRail.tsx` |
| Live auto-preview of any indexed export via on-demand Vite `/@fs/` import, error boundary, empty-render note, blocked preview network | Done | `preview/workbench.tsx`, `preview/main.tsx` |
| Prop inference from TypeScript interfaces/literal types/intersections for seeded preview props | Done | `engine/component-props.ts`, `engine/indexer.ts` |
| Studio UI: top bar, screens/components/layers/tokens rail, canvas, inspector, changes drawer, onboarding, discard confirmation | Done | `src/` |
| Expanded inspector: per-side padding/margin, max dimensions, font family/line-height/letter-spacing/case/wrap, border style + per-corner radius, grid columns | Done | `src/components/Inspector.tsx`, `engine/scales.ts`, `engine/class-engine.ts` |
| Style tools: shadow builder (preset + custom parts), text shadow/blur/backdrop blur, background image presets, position/offsets/z-index/object fit, italic/decoration, and CSS copy/paste style transfer (batch edits API) | Done | `src/components/{Inspector,ShadowEditor,StyleTransfer}.tsx`, `src/styles-css.ts`, `src/store.ts`, `engine/{scales,class-engine,session,server}.ts`, `preview/runtime.ts`, `shared/types.ts` |
| Unslop/UI pass: neutral monochrome backdrop and canvas (no color glows/gradients/spectrum wash), crisp 2px selection outline, flat brand/icon, sentence-case labels, quieter chrome | Done | `preview/preview.css`, `preview/runtime.ts`, `src/styles.css`, `src/App.tsx`, `src/components/TopBar.tsx`, `src-tauri/icons/` |
| OpenCode handoff copy to clipboard + unified diff tab | Done | `src/components/ChangesDrawer.tsx` |
| Unit/integration tests + browser E2E verification | Done | `tests/`, `scripts/verify.mjs` |
| Tauri 2 shell | Done (source shell; see §4 for packaging limits) | `src-tauri/` |
| Self-contained installer bundling Node/preview | Not shipped | deferred |
| Global token editing from the inspector, structure/variant-default edits, full-app Next preview, chart adapter depth | Not shipped | deferred (plan Phase 2/3) |

## 2. How the pieces work

### Index and source mapping

1. The engine walks `src/**/*.{tsx,jsx}` once, counting capitalized JSX usages and
   collecting component facts for `src/components/**`. It parses `globals.css` for
   semantic colors, `--spacing`, `--radius`, and the six glass recipes.
2. The preview Vite config imports Eclipse's `src` via the `@` alias and writes a
   gitignored `.ecs-entry.css` that imports Eclipse's `globals.css` and adds
   Eclipse's `src` as a Tailwind `@source`.
3. A preview-only Babel plugin stamps `data-ecs-source="src/...:line:column"` on
   JSX elements in Eclipse files. For components that forward unknown props (Base
   UI `ButtonPrimitive`, `Card`), the attribute reaches the rendered DOM; for
   components that do not, the runtime walks up to the nearest anchored ancestor.
4. On click/layer selection the runtime posts `{anchor, instanceId, original
   classes, tag, ecsContext, computed}` to the Studio. The engine parses the file
   with the TypeScript compiler API, finds the JSX element at that line/column,
   and resolves the editable site.

### All-components UI-system browser

- The Components tab reads the index's 854 exported definitions (deduped by
  `file::name` so same-named components in different files stay separate) and
  groups them: UI primitives, Layout & chrome, Dashboard & cards, Charts & data,
  Chat/bots & responses, Other screens, Other components. Search ranks exact
  name first, then prefix/substring, then file path; category chips filter.
- `requestComponent` opens a session keyed `component:<file>#<name>` and points
  the iframe at the real module through Vite's `/@fs/<abs checkout>/<file>` URL.
  For Tauri, the API base stays on loopback; the preview is always the loopback
  harness origin.
- `inferComponentProps` parses the component's first parameter type:
  - resolves type literals, local interfaces/type aliases and intersections;
    treats `ComponentProps`/`HTMLAttributes`/`VariantProps` as open contracts;
  - classifies `string`, `number`, `boolean`, `node`, string-literal `enum`,
    `array`, `function`, `unknown`;
  - the workbench seeds readable values (`children`, `title`, `label`, `value`,
    enum preference, tab `items`, select `options`, callbacks → no-op) and adds
    children for DOM wrappers, while skipping form-control children;
  - seeded props are displayed under the stage, labelled "auto preview".
- `PreviewBoundary` catches render errors and explains that the component needs
  props/context; a mounted-but-empty result shows a note instead of a fake UI.
  `window.fetch` is patched in the preview entry to reject API, cross-origin and
  engine-port requests.

### Edit application

- `applyEditsToSites` removes conflicting utilities only at the matching variant
  context. Editing one axis of an all-sides utility converts the remaining axis
  (`md:p-5` + padding-x → `md:py-5` + `md:px-*`).
- For cva targets the selected variant/size literal is authoritative: if it owns
  the property, only that literal changes; the shared base is edited only when no
  selected variant/size site owns the property.
- The engine recompiles the target's current classes with `@tailwindcss/node`
  using the real `globals.css`. The Studio pushes that CSS plus
  `ecs:apply-classes` instructions into the iframe, which sets the real `class`
  attribute on the selected runtime instance.
- Guardrails inspect the resulting class list. Errors → blocked; warnings →
  needs-review; clean → ready.
- Codegen builds literal-range replacements, preserves quotes, produces a
  unified diff and assembles the Markdown handoff. The handoff never includes
  preview attributes or fixture data.

## 3. Verification evidence

### Unit and integration tests

Command: `pnpm test` (Vitest 4.1.12).

- `tests/class-engine.test.ts` — 16 tests: scales, radius tokens, colors,
  conflicts, axis preservation, variant stacks, idempotence, invalid input, plus
  per-side spacing, max sizes, line-height, letter-spacing, font family, border
  style, per-corner radius and grid-column utilities.
- `tests/component-props.test.ts` — 5 tests: interface contracts, literal prop
  types, DOM ComponentProps intersections, primitive classification and opaque
  imported contracts.
- `tests/guardrails.test.ts` — 5 tests: double blur, transition-all,
  hover:scale, 9px text, uppercase/tracking/serif/literal brand color, clean set.
- `tests/source-codegen.test.ts` — 7 tests: cn() target, cva variant/size
  targeting, dynamic refusal, base-preservation, quote-preserving handoff,
  blocked handoff, clean state.
- `tests/real-eclipse.test.ts` — 4 tests against `../Black-Eclipse-site`:
  index shape, real HomeCard edit + undo/redo, real Button cva size edit, and a
  SHA-256 read-only audit of `home-primitives.tsx`, `button.tsx` and
  `globals.css`.

Latest run: **5 files passed, 37 tests passed** (index + tests ≈ 8–13 s warm on
the development machine; first cold index can take longer).

### TypeScript

`pnpm typecheck` → `tsc --noEmit -p tsconfig.json` passed with no output.

### Browser E2E

`pnpm verify` (Playwright 1.62.1, Chromium headless, 1480×920, dev servers on
4317/4318/4319). Latest run: **23/23 checks passed**.

```
PASS  Studio loads the real Glass Atelier preview — 33 anchored elements
PASS  Preview uses Eclipse glass-card and Button classes
PASS  Layers tree selects HomeCard via its source anchor — 349–961ms
PASS  Inspector reports cn() literal scope and editability
PASS  Three responsive/radius edits commit through the inspector — first edit → preview 273–536ms
PASS  Live preview swaps real utility classes (no md:p-5, glass kept) — ... glass-card p-4 md:px-[24px] md:py-[20px] rounded-2xl
PASS  Computed preview geometry reflows to 24px / 20px and 17.28px radius — {"paddingLeft":"24px","paddingTop":"20px","borderRadius":"17.28px","glass":"blur(18px) saturate(1.35)","bg":"rgba(18, 18, 20, 0.55)"}
PASS  Glass still reports a real backdrop-filter and translucent tint — blur(18px) saturate(1.35) · rgba(18, 18, 20, 0.55)
PASS  Changes drawer is Ready with 3 edits, 1 file, 0 errors
PASS  Handoff includes exact md replacements and verification commands
PASS  Copy for OpenCode writes the Markdown handoff to the clipboard — 2617 chars
PASS  Switching scenarios with pending edits asks before discarding them
PASS  Button click resolves to ui/button.tsx cva context (default / default) — 285–460ms
PASS  Button height edit previews at 41px — 40.97–41.00px · changes counted=true
PASS  cva edit stays scoped to the matching variant context — other variant height 34.5–34.8px
PASS  Button handoff is Ready and targets the cva size literal
PASS  Clipboard bundle contains the complete cva source replacement for the active scenario — 2745 chars
PASS  Undo reverts the cva edit in preview and history — height back to 34.5–34.8px
PASS  Guardrail blocks 9px interface text before handoff
PASS  Top-bar copy action is disabled while blocked
PASS  Changes drawer explains the block and disables Copy
PASS  Eclipse checkout files are byte-identical after the whole session
PASS  No page errors or console errors in the Studio session
```

The first edit in that run took 273 ms including a Playwright `.press('Enter')`
and polling; later direct API/UI edits settle in roughly 100–300 ms on this
machine. That is within the plan's "≤300 ms to code" target and at the upper end
of the "≤100 ms preview" target when counting browser polling and Tailwind
compilation. It is not a rigorous latency benchmark.

Screenshots captured by the run are checked in under `docs/screenshots/`.

### Production build

`pnpm build` passed: 4,580 modules, `dist/assets/index-DwgUZ0om.js` 318.68 kB
(91.53 kB gzip), CSS 43.31 kB (8.48 kB gzip).

`pnpm start` was then run from a clean stop (preview 4319 + engine/static UI
4317). With `ECS_STUDIO_URL=http://127.0.0.1:4317`, `pnpm verify` passed the
**same 23/23 checks** against the built UI: 33 anchored elements, layer
selection, live class/style reflow, copy handoff, cva scope, undo, guardrail
block, read-only hash audit, zero page/console errors. The first probe at 18 s
got connection-refused while the engine was still indexing, so callers should
wait for `/api/health` before opening the UI (the Studio itself shows the boot
screen and retries).

## 4. Desktop shell (Tauri 2)

- Rust source: `src-tauri/src/lib.rs`, `main.rs`, `build.rs`, `tauri.conf.json`.
- `cargo check --offline` and `cargo build --offline` results are recorded below.
- The shell is configured as a 1480×920 resizable window and a CSP that allows
  only the loopback engine/preview and the dev HMR socket.
- **Packaging limit:** the release binary reuses the Studio source tree and
  `node_modules` through `ECS_STUDIO_DIR` / the compile-time parent path, and
  starts `pnpm exec tsx engine/server.ts` + `pnpm exec vite ... preview` when
  those ports are not already listening. It is not yet a single self-contained
  installer with a bundled Node sidecar. `pnpm start` is the supported no-compiler
  local launch.

Tauri build result:

- `cargo check --offline`: passed (3.3 s warm, no warnings).
- `cargo build --offline`: passed on Windows after 16 m 37 s cold build; produced
  `src-tauri/target/debug/eclipse-component-studio.exe` (12.3 MB).
- The debug executable was launched against the already-running dev services.
  Windows reported the process alive with main window title **"Eclipse Component
  Studio"** and `Responding = True`; a `PrintWindow` capture shows the Studio UI
  and the real Glass Atelier preview rendering inside the Tauri WebView2 window:
  `docs/screenshots/studio-tauri-window.png`. (The capture is clipped on the
  right edge by Windows DPI virtualization in the PowerShell capture process;
  the window itself lays out the full three-pane UI. The first capture taken a
  few seconds after launch showed the preview mid-load, so wait for the
  "Starting real-component preview" overlay to clear.)
- `pnpm desktop:dev` and `pnpm desktop:build` were not run end-to-end because the
  crates.io index was unreachable from this network; cargo was run with
  `--offline` against the cached registry instead. The desktop CLI wrapper uses
  the same cargo build path.

## 5. Deviations from the planning documents

| Plan | What was built | Why / impact |
| --- | --- | --- |
| Vite harness for a larger scenario set | 5 scenarios covering primitives, glass surfaces, dashboard card, tabs, inputs | Enough to prove the real-source pipeline across literal, `cn()` and cva targets; more scenarios are data/config, not architecture |
| Per-device iframe per theme/width | One iframe at a time, resized/scaled per viewport; theme/backdrop toggles in place | Keeps memory and code small; width breakpoints are real because the iframe's CSS viewport width is the selected width |
| Forced pseudo-state preview CSS | Hover variants are generated and applied; previewing a hover rule requires actually hovering the element | Deferred to keep the first build's preview compiler simple and honest |
| Token editing in the inspector | Tokens are parsed, shown in Tokens tab and used by color controls; global token editing deferred | Token scope needs multi-selector impact/diff UI; not required for component style loop |
| Separate "usage" scope at call sites | Definition scope for literals/`cn()`/cva; call-site anchors work when a component forwards its anchor prop and has a literal class at the caller, otherwise definition is edited | Reports exact site; never guesses. Usage-only detach/override UI is Phase 3 |
| Edits apply to all definition instances live | Preview applies to the selected runtime instance; the generated source edit affects the definition | Avoids wrongly applying one variant's classes to sibling cva variants; reload preview to see all instances |
| Tauri release as fully bundled app | Tauri source shell + Node sidecar started from the source tree | A self-contained installer needs bundling Node, engine and Vite harness; out of MVP scope |
| One active session per project | Each scenario switch starts a fresh session after confirmation | Avoids mixing targets from multiple scenes; multi-scenario handoff is future work |

## 6. Reproduce from clean state

```powershell
cd eclipse-component-studio
pnpm install
pnpm typecheck
pnpm test
pnpm dev
# second terminal:
pnpm verify
```

`pnpm verify` expects the dev servers to be running and requires
`../Black-Eclipse-site` to be a valid checkout with `node_modules`. It writes
screenshots to `docs/screenshots/`.

If Vite preview ever reports `504 (Outdated Optimize Dep)` after Eclipse's
`tsconfig.json` changes underneath it (common while other repo tooling is
active), restart `pnpm dev` or reload the preview: the preview server clears its
dependency cache and the next load recovers.

## 7. Recommended next steps

1. Show a clear read-only "Target preview" checkbox for unsupported WebGL/canvas
   screens and add a sixth scenario for a table and a chart card.
2. Add global token editing with multi-selector impact (Phase 2).
3. Add usage-only overrides/detach for call-site editing.
4. Add per-target "apply to all instances" preview by reloading the iframe from
   the generated scratch source when an edit touches a shared definition.
5. Package the Tauri app with a bundled Node sidecar and the preview harness.

## 8. Gallery redesign — shipped 2026-12-14

### 8.1 What changed

| Area | Before | Now |
| --- | --- | --- |
| Landing view | Auto-opened Glass Atelier in the editor | Default is **Library**, a page-level component gallery; no iframe loads until a card is opened |
| Component discovery | 854 rows in the left rail's Components tab | 3-column card grid on the page (384 px cards at 1480 px), 24 per batch + Load 24 more; sidebar is navigation + categories only |
| Sidebar | Tabs (Screens/Components/Layers/Tokens) + component list | Persistent 248 px sidebar: brand + collapse, search with `Ctrl K`, Library / Scenarios / Design system, categories with counts, compact "Editing" block, read-only footer |
| Cards | None | Preview stage (16:10), kind dot, truthful badge (`cva 6×8` or `auto props`), title, one-line description, source path, usage count, copy-import button; whole card opens the editor |
| Previews | Only one live iframe at a time | Cached real screenshots from the Playwright preview harness, lazy-loaded + background warm queue; fallback source tiles for components needing context |
| Metadata | Name/file/usage only | `description` (curated for common primitives + JSDoc-style fallback), `cvaGroups` (e.g. variant 6 × size 8), inferred prop hints |
| Editor entry/exit | Stage swapped in place; no way back | `← Library` / `← Scenarios`; session retained on Back; card shows `N edits`; reopening restores the live edit without a reload; Layers moved to an editor bar popover |
| Backgrounds | Grid / glow removed earlier; name "Library" new | Flat graphite fields everywhere; thumbnail stage and preview field have no grid or gradient (verified via computed `backgroundImage === 'none'`) |
| Pages | None | Library, Scenarios (5 curated cards), Design system (tokens, scale, 6 glass recipes), Editor |

### 8.2 Key implementation details

- **Frontend split:** `src/App.tsx` renders `Sidebar` plus one of
  `LibraryPage`, `ScenariosPage`, `DesignSystemPage`, `EditorView`.
  `src/library.ts` owns grouping, search ranking, source filtering and sorts.
  `GalleryCard.tsx` owns card anatomy, thumbnail loading/error fallback and
  copy-import. `LayersPanel.tsx` is reused in the editor's Layers popover.
  The old `LeftRail.tsx` was deleted.
- **Store:** `view`, `editorReturnView`, library query/section/source/sort/limit,
  `thumbnailMode`, `layersOpen`, `openComponent`, `backToView`, `updateLibrary`.
  `bootstrap()` no longer starts a scenario. `attachPreviewWindow` and
  `handlePreviewReady` reset the last-sent CSS so a re-opened iframe always
  receives preview CSS.
- **Preview restore race:** dynamic components render after the iframe's ready
  message. The runtime now stores class instructions that target a not-yet-present
  element in `pendingClassByAnchor` and applies them when `emitLayers()` finds
  the anchor — so returning to a Label edit restores `pt-[20px]` without a reload.
- **Thumbnail worker (`engine/thumbnails.ts`):** Playwright Chromium, viewport
  560 × 350 @2x, max 4 concurrent pages, in-flight dedupe, cache under
  `<appData>/thumbnails/<fingerprint>/<hash>.png` keyed by
  `THUMB_VERSION | fingerprint | component-or-scenario`. `getComponent` waits for
  `[data-ecs-thumb-stage][data-ecs-thumb-ready]`; `ready` is captured, `empty` /
  `error` return `409 {status:"unavailable"}`. `warmThumbnails()` pre-renders
  Button, Label, Input, Card, TabBar, HomeCard, Skeleton, StatTile and the five
  scenarios 1.2 s after project open.
- **Preview thumb route:** `?thumb=1` adds `ecs-thumb-doc` (flat stage, no
  Studio chrome), and `workbench.tsx` renders only the stage, sets
  `data-ecs-thumb-stage` / `data-ecs-thumb-ready`, and tracks error-boundary
  failures. Curated stories for Button, Input, Label, Skeleton, TabBar and
  HomeCard render the real imported components in product-like compositions, used
  by both thumbnails and the editor.
- **Server:** `GET /api/thumbnail?file=&name=` or `?scenario=`; health exposes
  `thumbnailMode`; project open schedules the warm queue; SIGINT/SIGTERM closes
  the browser.
- **Description/cva metadata:** `engine/library-meta.ts` holds curated
  descriptions for common primitives and a capitalized "Name — kind in path"
  fallback; indexer attaches cva groups from `findCvaConfigs`.
- **Vite preview:** `optimizeDeps.noDiscovery = true` with React/client/runtime
  prebundled prevents mid-session 504 "Outdated Optimize Dep" during on-demand
  component imports; `preview` starts with `--force` in `pnpm dev`.

### 8.3 Verification

- `pnpm typecheck` — passed.
- `pnpm test` — **6 files, 42 tests passed** (new `tests/library.test.ts` covers
  dedupe/grouping, search ranking, section/source filters, sorting, cva/prop
  badges and import lines).
- `pnpm verify` — **39/39 checks passed** on the dev UI (4318) and again on the
  production `pnpm start` UI served by the engine (4317, with
  `ECS_STUDIO_URL=http://127.0.0.1:4317`). The production run's first pass hit
  cold-thumbnail timing (37/39); the immediate rerun passed 39/39 once the warm
  cache existed. The script now waits on settled preview state before measuring.
- Verified in the 39 checks: default Library + no iframe; nav-only sidebar;
  3-column grid; flat backgrounds on page, sidebar, canvas and preview; 854/854
  components; Button card metadata; thumbnail PNG + cache hit; loaded card image;
  Label search → card → editor → padding top 20px → Back shows `1 edit` → copy
  import → reopen restores edit → undo; Scenarios cards; Glass Atelier 33 anchors;
  Layers popover HomeCard; responsive/radius reflow; Ready handoff copy; switch
  confirmation; Button cva height 41px vs sibling 34.55px; clipboard bundle; undo;
  guardrail block; hash audit of 4 Eclipse files; zero page errors.
- `pnpm build` — passed: 4,587 modules, **362.26 kB JS / 51.36 kB CSS**
  (100.65 kB / 9.56 kB gzip).
- Tauri: `cargo build --offline` incremental rebuild after the new UI took
  **14.6 s**; the debug executable launched a responding **"Eclipse Component
  Studio"** window showing the new Library gallery in WebView2 (capture:
  `docs/screenshots/studio-tauri-window.png`; DPI-clipped on the right by the
  PowerShell capture process). `pnpm desktop:dev`/`desktop:build` still rely on
  the same cargo path; crates.io was unavailable so `--offline` was used.

### 8.4 Differences from the plan and remaining limits

- Thumbnails are generated lazily + warmed for 9 components and 5 scenarios; a
  cold gallery still fills in over several seconds (placeholders read "Rendering
  preview"). The plan's first-page warm can be widened later.
- Curated stories exist for 6 primitives, not 25–40. Other components use auto
  props; some render small or return `409`/fallback tiles. All 854 remain listed,
  searchable, filterable and openable.
- Scenarios have their own page and use the same card component rather than a
  mixed curated strip inside Library.
- `Ctrl K` focuses sidebar search; there is no full command palette yet.
- Design system page is read-only (no global token editing).
- Screenshots: `library-gallery.png`, `library-filtered.png`,
  `editor-from-gallery.png`, plus refreshed `studio-homecard-edited.png`,
  `studio-changes-ready.png`, `studio-guardrail-blocked.png`,
  `studio-tauri-window.png`.

## 9. Desktop shortcut and spinning app icon — 2026-12-14

### 9.1 How to open the app

```powershell
cd eclipse-component-studio
pnpm desktop:shortcut
```

`scripts/install-shortcut.ps1` writes **Eclipse Component Studio.lnk** to the
current user's Desktop and Start menu (`Programs`). The shortcut uses
`src-tauri/icons/icon.ico` and points at `scripts/launch-window.mjs` through
`scripts/launch-eclipse-studio.vbs` (hidden `wscript.exe`) when the shortcut is
built before a release executable exists; once
`src-tauri/target/release/eclipse-component-studio.exe` exists, shortcuts point
straight at it.

The launcher (`pnpm desktop:launch`) is idempotent:

1. Uses the release executable if present, otherwise the debug Tauri executable.
2. Starts only the services whose ports are closed: Vite preview `:4319`, the
   engine on `:4317` (`ECS_PREVIEW_URL=http://127.0.0.1:4319`), and the Studio UI
   dev server `:4318` only for the debug shell. Release builds embed the UI
   (`frontendDist: ../dist`) so no 4318 server is needed.
3. Waits for `GET /api/health` (and the UI) before opening the window.
4. In the debug fallback it also requests `/src/main.tsx` and its
   `/node_modules/.vite/deps/*` imports until none return 504, so Vite's
   dependency optimizer finishes before WebView2 navigates to 4318. Without this
   pre-warm a cold launch could show a blank dark window.
5. Logs each step to `scripts/launch.log`.

### 9.2 Spinning icon while open

Windows has no API for an animated taskbar button, so the Tauri shell updates
both the notification-area (system tray) icon and the window/taskbar button icon
from 16 pre-rendered 64×64 PNG frames of the Eclipse mark
(`src-tauri/icons/spin/frame_00.png` … `frame_15.png`, generated by
`node scripts/make-spin-icons.mjs` with Playwright and `include_bytes!`-embedded
in `src-tauri/src/lib.rs`). A background thread changes the frame every 95 ms
(~10.5 fps), so the mark visibly rotates while Studio is open. The tray icon has
an Open / Quit menu and a left click restores the window. The Tauri dependency
enables the `tray-icon` and `image-png` features.

### 9.3 Verification

- `cargo check --offline` and `cargo build --offline` (debug) passed after adding
  the tray/image features.
- Desktop and Start-menu shortcuts created by `pnpm desktop:shortcut`.
- Launching the Desktop shortcut cold (no services running, no Studio process)
  started preview, engine and UI, opened the Tauri window within ~11 s, and the
  engine health endpoint answered with `thumbnailMode: playwright`.
- Window capture shows the spinning mark in the title bar; the window displays
  the Library gallery.
- Release executable: `pnpm verify` on the engine-served production UI passed
  39/39 (see §8.3); the release shell embeds that same `dist/` build via the
  `custom-protocol` Cargo feature (`tauri build` enables it; plain
  `cargo build --release` needs `--features custom-protocol`, otherwise the
  binary still points at devUrl `:4318`).
- Shortcut launch uses the hidden launcher for both release and debug builds so
  the engine/preview are always started and health-checked before the window
  opens; the release window loads the embedded gallery from 4317 and stays alive
  with the spinning title/taskbar/tray mark.

## 10. Show everything + fast previews — 2026-12-14

### 10.1 All 854 cards on the page

- `LibraryPage.tsx` no longer slices to a 24-card batch or renders a "Load 24
  more" button. Every filtered entry renders in the grid immediately; `.gallery-card`
  uses `content-visibility: auto` + `contain-intrinsic-size` in `styles.css`, and
  `<img loading="lazy">` keeps off-screen requests from firing until scrolled near.
  Measured DOM commit of all 854 cards once UI modules are warm: ~30 ms; native
  find/scroll reaches the last card. Header/footer say `854 of 854` / `All 854
  components shown`.

### 10.2 Lightning-fast thumbnail batch pipeline

- **Persistent batch pages:** instead of `page.goto()` per card (which re-booted
  React + CSS + all scenarios every time), the engine keeps up to
  `ECS_THUMB_CONCURRENCY` (default 4) Playwright pages on `preview/?batch=1`.
  `preview/thumb-batch.tsx` exposes `window.__ecsThumbBatch(job)`: it imports the
  requested module (Vite/browser cache reused across jobs), mounts the component
  (or story) in a fresh root, waits for painted anchors (portals included via
  `document.querySelectorAll`), and resolves `ready|empty|error`; the engine then
  captures the full viewport (portals such as dialogs/menus included). A warm
  page renders cached-module components in ~60–300 ms; the first page boot is the
  only heavy step.
- **Fast readiness in the editor/workbench:** fixed 80 ms + 650 ms timers were
  replaced with a double `requestAnimationFrame` settle and a short 140 ms retry
  only for components that paint no anchors on the first frame.
- **Lazy scenarios:** `preview/main.tsx` now dynamically imports
  `preview/scenarios.tsx` only on the scenario route. Component thumbnails and
  the single-component editor no longer download/transform the scenario bundle.
- **ESM shims for Base UI's CJS dependency:** model shims alias
  `use-sync-external-store`, `.../shim`, and `.../with-selector` to
  `use-sync-external-store-shim.ts` / `with-selector.ts` in `preview/shims/`.
  This removed the dominant module-load failure for Select/Dropdown/Dialog/Empty
  state/Chat surfaces.
- **Per-source cache + negative cache:** thumbnail keys are
  `THUMB_VERSION(7) | file | name | source-file SHA-1 | prop-hint SHA-1`, stored
  in `<appData>/thumbnails/v7/<hash>.png`. Editing one Eclipse file only rerenders
  that file's components; unrelated source changes keep the cache. Unavailable
  renders write `<hash>.json` (`{reason}`) and answer 409 instantly on repeat.
- **Gentle full-catalogue warm:** `server.ts` sorts all components by usage and
  a single background worker (2.5 s after project open, 30 ms breather per cold
  render) fills missing previews, leaving 3 page slots for visible on-demand
  requests. Scenarios warm at the start of the same pass. Setting
  `ECS_WARM_THUMBS=0` disables it; `ECS_WARM_WORKERS`/`ECS_THUMB_CONCURRENCY`
  tune it.
- **Cache-busting query:** card URLs include the index fingerprint (`&v=…`) so
  immutable browser caching invalidates when the Eclipse checkout reindexes.
- **Richer seeding / stories:** `engine/component-props.ts` now resolves
  nullable primitives (`number | null | undefined`), alias-or-string unions
  (`Status | string`), array element kinds (`string[]` → `arrayOf:'string'`) and
  keeps object-element arrays with inner literal unions as arrays (fixes
  `columns`). `workbench.tsx` uses positive boolean flags, string-returning
  callbacks, string-ish unknown samples, DOM `anchor` elements, and Base UI
  family stories built from the real sibling exports (Select, DropdownMenu,
  Dialog, Sheet, Tabs, Tooltip) with portal-aware screenshots. Fallback tiles
  now show a monogram + name/file + contextual hint.

### 10.3 Measured results (this machine, v7 cache)

- Full cold pass over 854 components with 4 concurrent slots: **66.3 s** for 545
  uncached renders (avg ~0.49 s each, many with first-time Vite transforms);
  cached repeats ~7–20 ms.
- Coverage after the pass: **583 real previews / 854** (68%), **271 fallback
  tiles** (202 need app context/data; 69 render no anchored elements with seeded
  props — fetch-driven banners, blank lazy chrome, provider-only wrappers).
- Library visible first screen: all three columns show real previews
  (`Button`, `Field`, `Input`, three `StatTile`s, etc.) once warm; all 854 cards
  are in the DOM.
- `pnpm typecheck` passed; `pnpm test` **6 files / 43 tests passed** (new union /
  array-kind inference case); `pnpm verify` **39/39**; `pnpm build` passed —
  **361.92 kB JS / 51.65 kB CSS** (100.64 kB / 9.63 kB gzip). Release desktop exe
  rebuilt with the embedded UI after the change.

### 10.4 Remaining limits

- 271 components depend on providers, live backend data, or app state that the
  read-only preview harness cannot truthfully supply; they show an explicit
  fallback tile and still open in the editor. Auto-props remain illustrative and
  never enter codegen.
- First cold run after a fresh install still spends ~1 minute in the background
  filling 854 previews; on-demand visible cards render first (~0.5–3 s depending
  on Vite transform warmth).

## 11. Complete design controls + copy/paste CSS — 2026-12-15

### 11.1 New properties and engine support

Added 14 semantic design properties to `PropertyKey` / `UTILITY_RULES` /
`class-engine.ts`: `textShadow`, `backgroundImage`, `blur`, `backdropBlur`,
`position`, `top`, `right`, `bottom`, `left`, `zIndex`, `fontStyle`,
`textDecoration`, `objectFit`, and extended `boxShadow` to accept arbitrary CSS
shadow values (`shadow-[…]`). New generator kinds cover gradients
(`bg-[image:…]`), blur presets/lengths (`blur-*`, `backdrop-blur-*`), offsets
(spacing scale, `auto`/`full`/%, negatives), z-index (`auto`, 10-step presets,
arbitrary integers), and exact conflict groups for every new property. Existing
conflicts were hardened: `text-shadow-*` is no longer swallowed by text-color
edits, `bg-[image:…]`/gradient utilities are separated from background colors,
and blur vs backdrop-blur remove independently. Shadow validation rejects text
without two lengths or CSS functions while still allowing presets, CSS shadows
and `var()`/`calc()`.

Preview runtime `computedStyleOf` + `src/types.ts` now compute `textShadow`,
`backgroundImage`, `filter`, `backdropFilter`, `position`, `top/right/bottom/
left`, `zIndex`, `fontStyle`, `textDecoration`, `objectFit` so the inspector and
Copy CSS can reflect the real rendered style.

### 11.2 Inspector UI

- **Effects:** `ShadowEditor.tsx` adds presets (`none`, `2xs`–`2xl`) and a
  custom builder (X, Y, blur, spread, color, alpha %, inset) that emits
  `boxShadow` CSS values live; text-shadow preset select + custom CSS field;
  `Blur` and `Backdrop` fields (filter/backdrop-filter blur); opacity retained.
- **Typography:** font style (italic/not-italic) and text decoration.
- **Fill & glass:** background image/gradient field + Lime/Blue/Graphite/None
  preset chips.
- **Layout:** position, top/right/bottom/left offset fields, z-index,
  object-fit alongside existing display/flex/grid/overflow controls.
- **Target header:** `StyleTransfer.tsx` adds `Copy CSS` and `Paste CSS` buttons
  and a small variant indicator.

### 11.3 Copy/paste mechanism

- `src/styles-css.ts`:
  - `computedStyleToCss` serializes the selected element's computed design style
    to human-readable CSS declarations (skips transparent colors/none effects;
    only emits simple `blur()` backdrop filters so copying a glass recipe's
    internal blur does not create a duplicate-blur guardrail error on paste).
  - `cssToEdits` parses CSS declarations (comments/semicolons/newlines, paren
    and quote aware) into `EditSpec[]` mapped to semantic properties, including
    box shorthands (1–4 values), gradients, shadows, filters, opacity decimal to
    percent, flex/grid value normalization, display none→hidden, etc. Unsupported
    properties return structured `skipped` reasons; empty/inherited values are
    skipped; per-side border widths and non-single filters are reported.
  - `parseBoxShadow`/`buildBoxShadow` handle color/alpha/inset/4 lengths for the
    builder and pasted shadows.
- **Paste button:** reads the clipboard directly; if the browser blocks the
  read it opens a flat modal paste box with a textarea and Apply button.
- **One undo step:** new `POST /api/session/:id/edits` → `SessionManager.applyEdits`
  applies all declarations to the active target, validates once via
  `compileTarget`, snapshots history once with label `apply N styles`, and
  returns one session state. Store method `applyStyleEdits` sends the batch and
  syncs preview. Inspector toast reports applied/skipped counts.
- **Clipboard/modal:** paste styles target the current variant chip
  (Base/hover/md/dark/md:hover), shown next to the buttons.

### 11.4 Verification

- `pnpm typecheck` passed.
- `pnpm test` **7 files / 50 tests passed** — new `tests/styles-css.test.ts`
  (16 tests) covers new utilities, conflict isolation, invalid values, box-shadow
  parse/build, CSS paste mapping/skip behavior, and computed CSS round-trip.
- Manual Playwright against the real dev app (Label target): custom shadow fields
  produced class `shadow-[4px_10px_24px_0px_rgba(0,_0,_0,_0.35)]` with computed
  shadow applied; `Lime wash` produced
  `bg-[image:linear-gradient(135deg,_rgba(163,_255,_74,_0.16),_transparent_62%)]`
  and computed `linear-gradient(...)`; blur `2px`, `relative` + `top: 12px`,
  underline all applied live and computed; Copy CSS returned 23 declaration lines
  including gradient/filter/position/top/decoration; Paste CSS with 9
  declarations (including unsupported `cursor`) applied 8 styles, toast
  `Applied 8 styles · skipped 1 (cursor)`, header `Changes 8`, Undo title
  `Undo apply 8 styles`, and one undo reverted the whole paste. Zero page errors.
- `pnpm verify` still **39/39**.
- `pnpm build` passed — **391.93 kB JS / 55.48 kB CSS** (108.93 / 10.19 kB
  gzip); release Tauri exe rebuilt with the embedded UI.

## 12. QA fixes — names, loading speed, live edit reflection (2026-12-15)

### 12.1 Proper element names

- `preview/babel-anchor-plugin.cjs` now stamps two preview-only attributes on
  Eclipse JSX: `data-ecs-component` on capitalized component usages (Button,
  CardHeader, StatTile…) and `data-ecs-owner` from the enclosing function/
  class name on every JSX element. Neither is ever written to Eclipse source.
- `preview/runtime.ts` `friendlyElementName()` resolves a human label with this
  priority: `data-slot` humanized (`select-trigger` → Select Trigger) →
  `data-ecs-component` → semantic class (`glass-card` → Glass Card,
  `glass-card-subtle` → Glass Card Subtle, `tab-bar-*` → Tab Bar) →
  `aria-label`/`title` → ARIA role map → semantic HTML tag map (`button` →
  Button, `h4` → Heading 4, `td` → Cell, `table` → Table) → `<Owner> Container/
  Text` for generic `div`/`span`/`p`. `layerLabel()` and the selection overlay
  use it; `targetOf()` now sends `displayName`.
- `shared/types.ts` adds `displayName` to `IncomingTarget` and `TargetInfo`;
  `engine/source.ts` stores it and now uses the **rendered DOM tag**
  (`incoming.tag`, e.g. `button`, `td`) for `TargetInfo.tag` instead of the
  source JSX alias (`ButtonPrimitive`), which also improves guardrails
  (`tag === 'button'`).
- Inspector header shows `displayName` + DOM tag badge + owning component badge
  when different; ChangesDrawer target list uses `displayName`; LayersPanel rows
  render name in normal sans type with the text snippet beside it.

### 12.2 Loading speed

- **Desktop launch:** `scripts/launch-window.mjs` opens the release window
  immediately after spawning preview/engine and passes `ECS_SERVICES_MANAGED=1`;
  `src-tauri/src/lib.rs` skips its own `ensure_services()` when that flag is set
  (so no duplicate engine race). `store.bootstrap()` now loops up to 60 attempts
  at 300 ms for transient connection errors, keeping the BootScreen visible
  until health/catalog succeed. Preview Vite in the launcher no longer gets
  `--force`, preserving its optimized React dependency cache. Cold shortcut
  launch: window in **0.23 s** vs ~5.1 s before.
- **Preview boot:** `preview/main.tsx` removed `React.StrictMode` from both
  component and scenario routes; `ComponentWorkbench` accepts `onStageReady`
  and main starts `initRuntime` only once the stage reaches its first painted
  state (or explicit error), so the loading overlay lasts through the real
  module import instead of racing it. This also avoids double dev effects/dynamic
  imports.
- **Module graph prefetch (`engine/module-prefetch.ts`):** a ring of up to 4
  loopback HTTP workers fetches `/@fs/...` module responses from preview Vite,
  parses emitted static/dynamic import specifiers (skipping `/@vite/client`,
  `/@react-refresh`, prebundled `.vite/deps`, non-JS and HTML proxies), and
  recursively warms their transforms. Two priority queues keep user requests
  ahead of background work; high-priority `POST /api/prefetch` is fired on card
  `pointerenter`/`focus` (GalleryCard), inside `loadComponent`, and engine
  warms the top 16 popular files (low priority) 2.5 s after open (built URLs seen
  capped at 8 000 / low 2 600). Failures remove the URL from the seen set for retry.
- **Watcher + catalog live refresh:** `engine/server.ts` watches
  `siteRoot/src` recursively (`fs.watch`, 900 ms debounce, `.ts/.tsx/.js/.jsx/
  .css/.json`). `quietReindex()` re-indexes, resets prefetch, bumps warm tokens
  and refreshes thumbnails/catalog without clearing active sessions. Studio's
  App polls `store.refreshCatalog()` every 2.5 s and on focus/visibilitychange;
  when `/api/project` reports a new fingerprint it reloads `/api/catalog` and
  updates index/components/scenarios, which changes card thumbnail URLs
  (`&v=<fingerprint>`).
- **Reload preview bug fixed:** Canvas previously called `loadScenario` for
  component sessions, producing `?scenario=component:...` → "Preview scenario
  not found". New `store.reloadActive()` reloads the current component through
  `loadComponent` (new `t` cache-busted iframe + fresh session) or the current
  scenario. Verified reload on Markdown returns in 381 ms with no missing route.

### 12.3 Live edit reliability

- Session mutation ordering: `store.ts` now serializes `selectTarget`,
  `editActive`, `applyStyleEdits`, `undo`, `redo`, and `resetActive` through a
  single promise chain (`enqueueSessionTask`) and drops responses whose session
  id no longer matches. This prevents a fast select→edit or rapid multi-field
  edit from having an earlier response overwrite the newer session state /
  preview sync.
- QA checks against the real app: dev Label edits for padding, font size, font
  style, decoration, background token, gradient image, border style, custom
  shadow, text-shadow preset/custom, blur, opacity, position, top and z-index all
  reflected in computed styles (110–130 ms each); rapid padding 18 px + font size
  17 px on Button both landed (`18px` / `17px`, `Changes 2`); production UI
  served by the release engine (`:4317`) reflected a root padding edit `0px →
  22px` on DataTableBlock with zero page errors. `reload preview` verified; source
  edits reload after external changes via Vite HMR + watcher/poll.

### 12.4 Verification

- `pnpm typecheck` passed.
- `pnpm test` **7 files / 50 tests passed**.
- `pnpm verify` **39/39** (selector for the Glass Atelier Layers row updated from
  `section.glass-card` to `Glass Card`).
- `pnpm build` passed — 4,590 modules; **394.16 kB JS / 56.33 kB CSS**
  (109.64 / 10.37 kB gzip); release Tauri exe rebuilt.
- Cold shortcut launch: window appears **~0.23 s**; engine health reachable and
  Library rendered afterwards without duplicates (`ports 4317,4319` only).
- Production QA on release engine UI via Playwright: Library interactive 1.3 s,
  854 cards; DataTableBlock cold open 1.4 s; Layers `Container`, `Heading 4`,
  `Glass Card Subtle`, `Table`, `Cell`; root edit reflected; zero errors.
- Dev cold-open timings after prefetch: Markdown 764–937 ms (was 1805 ms),
  DataTableBlock 222 ms after hover, Button 202 ms, Label 285 ms.

## 13. Terminal-free launch, single spinner logo, proper desktop spinner icon — 2026-12-15

### 13.1 No terminal window on launch

- `scripts/run-hidden.vbs` (new) takes a command + args, quotes them for Windows,
  and calls `WScript.Shell.Run cmd, 0, False` (SW_HIDE), exiting immediately.
- `scripts/launch-window.mjs` `startDetached()` now, on Windows, starts
  `wscript.exe //B //Nologo scripts/run-hidden.vbs <node> <args…>` via
  `spawnSync` (waiting ~70–80 ms for the helper to spawn the hidden service and
  exit) instead of `spawn(..., detached: true)`. The previous detached console
  spawn created a visible console window for the preview/engine node processes.
  A plain unref'd `wscript` child also proved to die before running when the
  launcher exited, hence the brief synchronous wait.
- The Tauri GUI executable is still spawned directly with `windowsHide: true`
  (no SW_HIDE helper, so its window is not hidden). Release env flag
  `ECS_SERVICES_MANAGED=1` prevents duplicate services.
- Verified by launching the Desktop shortcut with services stopped:
  `launch.log` shows `started preview (hidden)` / `started engine (hidden)` /
  `opened eclipse-component-studio.exe`; ports 4317 + 4319 came up; Win32
  `EnumWindows` visible-window scan lists only `Tauri Window | Eclipse Component
  Studio` — no console, node, cmd or wscript windows.

### 13.2 Boot/loading screen shows one spinning logo

- `BrandMark` (`src/components/TopBar.tsx`) gained an optional `spin` prop that
  adds `.brand-mark-spin` (CSS `brand-spin` 1.35 s linear infinite, transform
  origin 50% 50%, defined in `src/styles.css`).
- `BootScreen` (`src/App.tsx`) now renders `<BrandMark spin />` and **removed the
  second `<Spinner size={20} />`**; the loading text sits below one logo.
- Verified by blocking `/api/**` so the production UI stays on BootScreen:
  `{spinMarks: 1, svgs: 1, spinningEls: ["brand-mark-spin"]}` and body text
  `Eclipse Component Studio | Indexing Eclipse UI and starting the real-component
  preview...`.

### 13.3 Proper spinning desktop/taskbar icon

- `scripts/make-spin-icons.mjs` previously rendered a bare transparent lime arc
  on transparent 16 frames (~10 fps), visually different from the static app icon
  and choppy. It now renders **24 frames** at 64×64 matching `icons/icon.png` /
  `icon.ico`: dark `#0b0d10` rounded-square tile with subtle border, inner grey
  ring, lime arc + orbiting dot rotating 15°/frame; stale frame files ≥24 are
  removed.
- `src-tauri/src/lib.rs` embeds all 24 frames (`SPIN_FRAMES: [&[u8]; 24]`) and
  the spinner thread sleeps `45 ms` (~22 fps) updating both tray and window/
  taskbar icon. Release exe rebuilt with the new embedded frames.

### 13.4 Verification

- `pnpm typecheck` passed; `pnpm test` **7 files / 50 tests passed**.
- `pnpm build` passed — 4,590 modules, **394.14 kB JS / 56.49 kB CSS**
  (109.66 / 10.42 kB gzip); release Tauri exe rebuilt (`cargo build --release
  --features custom-protocol`).
- Shortcut cold launch: window opened ~0.2 s after launch request, services
  started hidden, health `{ok:true, projectOpen:true, thumbnailMode:"playwright"}`,
  visible windows only Tauri; BootScreen one spinning BrandMark verified; new
  24-frame spin PNGs inspected (dark tile + inner ring + lime arc/dot).

## 14. Live edit overrides, white Button text, Random mode + Reset all — 2026-12-15

### 14.1 Root cause of hidden edits and white button text

Eclipse's `globals.css` contains a legacy pill rule:
`.btn-pill, button.bg-primary:not(.screener-tab):not(.filter-toggle), a.bg-primary`
and its `.dark` variant with `background`, `color: #ffffff`, `border-radius:
9999px`, `border`, `box-shadow`, `transition` all `!important`. Because every
Tailwind utility is an unprefixed class and the legacy selector is more specific,
it overrode the Base UI `Button` default variant (`bg-primary
text-primary-foreground`, meant to be lime with dark text), producing dark pills
with **white text**. It also swallowed Inspector background/text-color/border/
radius edits on any button using `bg-primary`. Worse, the engine's
`compilePreviewCss` compiles all of Eclipse `globals.css` into the per-session
`#ecs-generated-css` sheet; even if the initial Vite sheet was sanitized, the
first edit reinserted the legacy rule.

### 14.2 Fixes

- `preview/runtime.ts` `sanitizeLegacyEclipseCss()` walks same-origin
  `document.styleSheets` recursively, strips only selector-list entries targeting
  generic `button.bg-primary` / `a.bg-primary` (keeping `.btn-pill` itself), and
  deletes the rule if nothing remains. It runs in `preview/main.tsx boot()`, 60 ms
  later, in `initRuntime()`, and immediately after every `#ecs-generated-css`
  update in `ecs:apply-css`. Preview-only; Eclipse source is untouched.
- `src/styles-css.ts` new `editsToInlineStyle(edits)` converts every base
  (non-variant) `EditSpec` into CSS declarations (`padding-*`, `color`,
  `background-color`, `background-image`, `border-*`, `border-*-radius`,
  `box-shadow` preset via `var(--shadow-*)` or raw CSS, `filter`/`backdrop-filter`
  blur, opacity decimal, position/offsets/z-index, flex/grid, typography, etc.;
  color tokens map to `var(--token)` with `/NN` → `color-mix`, blank edits and
  variant edits skipped).
- `store.syncPreview()` attaches the per-target inline style map to each
  `ecs:apply-classes` instruction; runtime applies them with
  `style.setProperty(prop, value, 'important')`, tracks applied keys per element
  (WeakMap), clears old keys on re-apply, and persists them in
  `pendingClassByAnchor` for restored/reloaded previews. Inline important beats
  any stylesheet important rule, so Inspector changes always show even if future
  global CSS has overrides.
- Button text explanation/fix: after sanitizer, default Button computes
  `background-color: rgb(180, 255, 66)` / `color: oklch(0 0 0)` / `border-radius:
  9.6px`; outline/ghost/secondary still inherit `--foreground` (near-white) in
  dark mode as defined by Eclipse's tokens. If the real Eclipse app still shows
  the legacy white-on-dark pill for buttons, the legacy `button.bg-primary`
  selector in Eclipse `globals.css` must be scoped/removed there; Studio leaves
  Eclipse source read-only.

### 14.3 Random mode and Reset all

- `store.openRandomComponent()` picks a random deduped component from the live
  catalog excluding the current one, notifies, and calls `openComponent()` so the
  existing pending-edit confirmation applies. Wired to a new **Random** item in
  the Sidebar (expanded + collapsed), a **Random** toolbar button in Library,
  and the TopBar shuffle icon in the editor.
- `SessionManager.resetAll()` + `POST /api/session/:id/resetall` clear edits on
  every target in one history step (`reset all edits`); `store.resetAllEdits()`
  is queued through the session mutation chain, syncs preview, and notifies
  success. Wired to the TopBar trash IconButton `Reset all edits in this preview`
  (disabled with zero edits). Per-target Reset stays in the Inspector.

### 14.4 Verification

- `pnpm typecheck` passed; `pnpm test` **7 files / 51 tests passed** (new inline
  `editsToInlineStyle` case in `tests/styles-css.test.ts`).
- Browser QA (dev, real Button story): default Button computed black-on-lime and
  9.6 px radius after sanitizer; Inspector text-color edit → computed
  `rgb(255, 0, 0)` with inline `color: rgb(255, 0, 0) !important`; background
  edit → `rgb(0, 0, 255)` with inline `background-color: rgb(0, 0, 255)
  !important`; second target padding edit → `Changes 3`; **Reset all** click →
  `Changes 0`, inline styles cleared and Button computed back to `oklch(0 0 0)`
  on `rgb(180, 255, 66)`; **Random** click from Sidebar opened a random component
  editor (`RiskWidget · Component editor`, Back button present) with zero page
  errors.
- `pnpm verify` **39/39** after updating its component count assertion to be
  dynamic (`850 of 850` in the concurrently edited checkout) and giving the Glass
  Atelier Layers row a 12 s wait.
- `pnpm build` passed — 4,590 modules, **410.44 kB JS / 56.55 kB CSS**
  (113.24 / 10.46 kB gzip); release Tauri exe rebuilt (`cargo build --release
  --features custom-protocol`).

## 15. Color editing clarity + overlap fixes — 2026-12-15

### 15.1 Color editing

- Root QA finding: token/custom color edits already reached the preview, but the
  old `ColorField` showed only a token `<select>` plus an unlabeled native
  swatch whose displayed hex fell back to `#000000` for `oklch(...)` computed
  colors; there was no visible value or typed-color input, so it was unclear
  which control changed text/background/border color. Nested child elements with
  their own `text-*` utilities also keep their own color when a parent's color is
  edited (select the child via preview or Layers to recolor it).
- Reworked `ColorField` (`Inspector.tsx`):
  - Row 1: label + token select (unchanged semantics).
  - Row 2: native color swatch + visible monospace **CSS color input**
    (`aria-label="<Label> hex value"`), placeholder `#rrggbb / rgb(...) /
    oklch(...)`, plus a `custom` hint. The swatch commits on both `onInput` and
    `onChange` with a `lastSent` ref dedupe; the text field commits on blur/Enter,
    auto-prefixes bare 3/6-digit hex with `#`, validates with `CSS.supports`, and
    resets invalid text to the current hex.
  - `parseToHex` + canvas `fillStyle` fallback resolve `oklch()`/`hsl()`/named
    computed colors to a real hex for the swatch.
- Verified live edits: text `#ff8800` → computed `rgb(255, 136, 0)` with inline
  `color: rgb(255, 136, 0) !important`; background `rgb(10, 20, 30)` → computed
  `rgb(10, 20, 30)`; then token `primary` → computed `rgb(180, 255, 66)` with
  inline `color: var(--primary) !important`.

### 15.2 Overlapping UI fixes

- TopBar (`TopBar.tsx`): changed from `flex` to
  `grid grid-cols-[minmax(0,1fr)_auto_auto]` with a fixed auto-width center group
  and right-aligned right group so controls cannot overlap when the window is
  narrow. Responsive compaction: Back label hidden below 1500 px viewport
  (icon retains `Back to Library` title), width selector + fit button hidden
  below 1320 px (Canvas meta still shows width/scale), 1700 px-only telemetry
  hint; width selector compacted to 124 px with short labels; Layers label still
  visible at 1480 px for tests. Measured pairwise overlap count among visible
  header buttons/selects: **0 at 1480×920 and 0 at 1180×720** (previously
  checkerboard/undo and inspect/interact controls overlapped and `Review & copy`
  clipped).
- Inspector target header: left block `min-w-0 flex-1`, name row
  `flex-wrap gap-1.5` with truncating name span so long display names + tag +
  component + variant badges wrap instead of overflowing into the Editable/
  edits column.
- Layers reliability: `store.setLayersOpen(true)` now posts `ecs:refresh-layers`
  to the preview; runtime `initRuntime` installs a debounced (60 ms)
  `MutationObserver` on `document.body` childList changes to publish fresh
  layers when async scenario/component children mount. `pnpm verify` back to
  39/39 (previous intermittent timeout on the `Glass Card` Layers row during
  asynchronous scenario rendering).

### 15.3 Verification

- `pnpm typecheck` passed; `pnpm test` **7 files / 51 tests passed**;
  `pnpm verify` **39/39**.
- `pnpm build` passed — 4,590 modules, **414.89 kB JS / 57.46 kB CSS**
  (114.59 / 10.59 kB gzip); release Tauri exe rebuilt.

### 15.4 EmptyState screenshot case, edit feedback, reload-safe matching

- The reported EmptyState case was real UX confusion, not a dropped API call:
  the selected `Empty State Container` `div` has no direct text, all visible text
  lives in child elements with their own `text-*` classes, and its border width
  is `0px`; changing the container `Color` to near-white `#f4f4f4` and
  `Border color` to `#3d3d3d` therefore had no visible pixels to change while
  `Changes` showed 2. Fixes:
  - DesignPanel computes descendants from `layers` (next entries with greater
    depth until depth returns) and renders a hint under Typography → Color:
    "Color applies to this element's own text. N nested elements keep their own
    colors — select one to recolor it:" with up to 4 clickable layer chips
    (`selectLayer`). Verified on EmptyState: hint present, selecting via Layers
    and background edit `#223344` → computed `rgb(34, 51, 68)`.
  - Border color: when a borderColor edit exists but effective border width is
    0 (or style none), an amber notice appears with **Add 1px border** (or **Use
    solid**) quick action. Verified `#ff00aa` + click → computed `1px solid
    rgb(255, 0, 170)`.
  - `store.editActive` emits a success toast `Applied <property> → <value>` (with
    variant prefix if non-base), giving immediate confirmation even when a subtle
    color change is visually masked.
- Reload-safe preview matching (intermittent changes after HMR/Back-reopen):
  - `store.syncPreview` now includes `classes: target.info.sourceClasses` on
    `ecs:apply-classes` instructions and matches edited targets by instanceId
    with anchor fallback.
  - `preview/runtime.ts` validates a reused instanceId against the instruction
    anchor (never applies to a stale/colliding id), then resolves elements by
    source anchor + matching original class set (`elementsForAnchor`) and applies
    to all matching identical instances; when not rendered yet it stores
    `{className, style, classes}` in `pendingClassByAnchor` and applies to the
    class-matched elements when they mount (`applyPendingClasses`). This fixes
    repeated-anchor elements (e.g. 12 Button story instances) being missed or
    updated on the wrong instance after a preview document reload.
- Verification: `pnpm typecheck` passed; `pnpm test` **7 files / 51 passed**;
  `pnpm verify` **39/39**; `pnpm build` passed — 4,590 modules,
  **414.89 kB JS / 57.46 kB CSS** (114.59 / 10.59 kB gzip); release Tauri exe
  rebuilt after stopping the running copy.
