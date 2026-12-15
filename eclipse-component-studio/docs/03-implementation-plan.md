# 03 — Practical Implementation Plan

**Status:** Design record. The Phase 0/1 MVP has since been built under
`eclipse-component-studio/` — see [IMPLEMENTATION.md](IMPLEMENTATION.md) for what
shipped, verification evidence, and deviations from this plan.
**Companion docs:** [Research](01-research.md) · [Eclipse UI profile](02-eclipse-ui-profile.md) · [Handoff example](04-opencode-handoff-example.md)

## 1. Product definition

Eclipse Component Studio is a **standalone desktop design inspector and source-handoff
editor** for Black Eclipse:

1. Point it at an Eclipse checkout.
2. It indexes the UI source read-only and renders real Eclipse components/screens in
   an isolated, sandboxed preview.
3. Click any element on the canvas or in the layers tree. The right panel exposes
   design properties with live preview.
4. Review the affected scope, guardrail warnings, and resulting source change.
5. Copy an OpenCode-ready handoff (or diff/snippet) and implement it in the real
   repository through OpenCode.

### In scope

- Component browser and layers tree (screens → components → DOM elements).
- Selection-to-source mapping with explicit scope (this usage / component definition /
  token).
- Property inspector: dimensions, min/max, padding, margin, gap/spacing, typography,
  text color, backgrounds, borders, radius, shadows, alignment, flex/grid alignment,
  opacity, overflow, and state/breakpoint variants for those properties.
- Live preview with undo/redo, dark/light theme toggle, viewport widths, and forced
  interactive states.
- Token-aware edits and Eclipse design-system guardrails.
- Deterministic code generation for React/Next.js + Tailwind v4 + existing Eclipse
  conventions, delivered as an OpenCode handoff bundle.
- Read-only guarantee, source fingerprinting, staleness detection, preview fixtures,
  and re-indexing after OpenCode applies changes.

### Explicitly not in the MVP

- Free-form canvas drawing, pen tools, auto-layout creation, or draggable absolute
  positioning.
- Page building from scratch, adding new widgets/screens, or drag-reordering JSX.
- Editing business logic, data sources, chart data, API calls, or backend behavior.
- .NET/Windows UI, mobile, or non-web surfaces.
- Auto-applying changes into the Eclipse repository, git commits/branches/PRs, or
  running workflows inside Eclipse.
- Full-fidelity rendering of every screen with live backend data.

Those are not rejected forever; they are deferred so the first release can be honest
and reliable. Structure editing, variant defaults, and a full-app preview adapter are
Phase 3 candidates (§11).

## 2. Key architectural decisions

| # | Decision | Choice | Rejected alternative | Why |
| --- | --- | --- | --- | --- |
| A1 | Separate app boundary | `eclipse-component-studio/` folder, own package/tests/docs; reads Eclipse repo | Modifying Eclipse to host a Studio mode | User requirement; avoids shipping design tooling into Eclipse |
| A2 | Shell | Tauri 2 + Node 22 sidecar | Electron | Lower memory; Tauri 2 already proven in the repo; Windows/WebView2 first |
| A3 | Preview | Vite fixture harness importing real Eclipse source from a sandbox copy | Boot Eclipse's Next dev server | Fast, deterministic, no Python/JDDS/DB; avoids Next graph that can OOM on 16 GB |
| A4 | Source mapping | Compile-time anchors in preview + static TypeScript/CSS index | React fiber `_debugSource` | React 19 removed the old debug field; compile-time is reliable and testable |
| A5 | Edit representation | Semantic `DesignEdit` list, compiled to preview and source separately | Edit Tailwind strings directly from UI | One source of truth for preview and codegen; testable parity |
| A6 | Preview application | Swap resolved utility classes/tokens/text in the sandbox DOM and compile new CSS with Tailwind's compiler | Inject hand-written CSS overrides | Preview reflects real Tailwind cascade/conflicts/breakpoints; fewer preview-vs-code mismatches |
| A7 | Codegen | Deterministic AST edits (`ts-morph`/Babel) + guardrails; no LLM in the compile path | LLM generates new component code | Repeatable, clean, reviewable, and grounded in existing source |
| A8 | Write policy | Never write to the Eclipse repo; clipboard handoff only | Apply patches in place | Matches OpenCode workflow and the separate-app constraint |
| A9 | Persistence | Studio app-data only, keyed by project hash + source fingerprint | `.ecs/` config inside Eclipse repo | Zero footprint in Eclipse; no untracked files |
| A10 | Platform order | Windows first (WebView2), portable architecture for macOS/Linux later | Cross-platform pixel parity from day one | The primary Eclipse desktop target is Windows; de-risks WebView differences |

## 3. System architecture

```mermaid
flowchart LR
  subgraph Desktop["ECS Desktop (Tauri 2)"]
    UI["Studio UI<br/>React 19 + Vite + Tailwind v4<br/>Base UI, Zustand, CodeMirror 6"]
    Shell["Tauri shell<br/>window, dialogs, sidecar supervision"]
  end

  subgraph Engine["Local Engine (Node 22 sidecar)"]
    API["Loopback API + WS<br/>127.0.0.1, random port, run token"]
    IDX["Project Indexer<br/>ts-morph, PostCSS, token extractor"]
    CAT["Catalog + Design Pack<br/>Eclipse recipes, guardrails, scenarios"]
    EDIT["Edit Session<br/>DesignEdit IR, undo/redo, scope"]
    PREV["Preview Orchestrator<br/>sandbox, Vite server, override compiler"]
    CODEGEN["Handoff Compiler<br/>AST edits, guardrails, diff, Markdown"]
  end

  subgraph Sandbox["Disposable Sandbox (app-data)"]
    SRC["Byte-for-byte copy of needed Eclipse source<br/>+ read-only node_modules link"]
    HARNESS["Generated Vite harness<br/>anchors, shims, fixtures, scenarios"]
    FRAME["Preview iframe (per device/theme)<br/>real components + globals.css"]
  end

  REPO[("Eclipse checkout<br/>READ-ONLY")]
  DATA[("ECS app-data<br/>index, sessions, fixtures, cache")]
  CLIP["Clipboard → OpenCode"]

  UI <-->|"HTTP/WS + token"| API
  Shell --> Engine
  Engine --> API
  API --> IDX & EDIT & PREV & CODEGEN
  CAT --> IDX & CODEGEN & PREV
  IDX -. "read only" .-> REPO
  PREV --> SANDBOX
  PREV --> HARNESS
  HARNESS --> FRAME
  FRAME <-->|"validated postMessage"| UI
  IDX --> DATA
  EDIT --> DATA
  CODEGEN --> UI
  UI --> CLIP
```

### 3.1 Process model

- **Tauri shell (Rust):** native window, file picker, spawning/restarting the Node
  engine, app menu, kill-on-exit. No filesystem or code logic beyond what Tauri's
  dialog needs.
- **Node engine (TypeScript, bundled as a Tauri sidecar):** one long-lived process per
  Studio window. Owns all project access, indexing, sandbox creation, Vite server,
  edit sessions, and code generation. Binds only to `127.0.0.1` on an ephemeral port,
  requires a random per-run bearer token supplied by the shell, validates `Origin`,
  and closes when Studio exits.
- **Studio UI:** static SPA served by Tauri. It has no direct filesystem access. It
  talks to the engine API for project/index/preview/codegen and to each preview iframe
  through a narrow `postMessage` bridge.
- **Preview:** one Vite server per open project; one iframe per device/theme view.
  Each iframe is loaded from the loopback preview origin (different origin from the
  Studio UI). The iframe receives only relative anchor IDs and render instructions, not
  filesystem paths or engine tokens.
- **OpenCode:** external. ECS never spawns it in the MVP.

### 3.2 Why a Node engine instead of Rust for the core

Parsing TypeScript/JSX, applying `cn()`/CVA-aware AST edits, compiling Tailwind v4
candidates, and running Vite are all first-class in Node. Rebuilding them in Rust
would add months and duplicate the TypeScript compiler's behavior. Tauri stays a thin,
low-memory shell; the engine is the only part that needs Node 22, which Eclipse already
requires.

### 3.3 App-data layout

```text
<EcsAppData>/
  settings.json
  projects/<projectHash>/
    profile.json                 # stack, versions, fingerprint, indexed paths
    index/                       # serialized component/token/source index + version
    sandboxes/<fingerprint>/     # disposable copied source + harness + Vite cache
    sessions/<sessionId>.json    # DesignEdits, labels, saved review state
    fixtures/<scenarioId>.json   # user fixtures; labelled preview-only
  logs/
```

Nothing is written inside the Eclipse checkout. The sandbox's `node_modules` is a
read-only directory link/junction to Eclipse's existing install; ECS never runs
`npm install` in Eclipse. If `node_modules` is missing, preview refuses with an
actionable message instead of installing on the user's behalf.

Source files inside the sandbox are **copies** (not hardlinks), so a bug in preview
code cannot mutate Eclipse through a shared inode. The copy includes the minimum
needed for rendering: `src/`, `public/` assets needed by UI, `package.json`,
`tsconfig.json`, CSS/config files. It excludes `.git`, `node_modules`, `.next*`,
`jdds.db`, `.black-eclipse`, `.env*`, `python/`, `scripts/`, `desktop/`, and other
non-UI trees by default.

## 4. Core data contracts

These are planning-level shapes, not final code. They will live in a shared
`contracts` module with zod validation at every process/message boundary.

```ts
type SourceFingerprint = {
  baseRevision: string;        // git SHA if available
  dirtyDigest: string;         // hash of relevant tracked/untracked source + configs
  indexVersion: string;        // indexer/design-pack schema version
  indexedAt: string;
};

type SourceAnchor = {
  id: string;                  // stable hash of file + enclosing component + structural JSX path
  file: string;                // repo-relative, e.g. src/components/ui/button.tsx
  jsxTag: string;              // Button, button, div, ...
  componentName: string | null;
  range: { start: number; end: number; line: number; column: number };
  classNameExpr: 'literal' | 'cn' | 'cva-variant' | 'cva-base' | 'expression' | 'none' | 'style-object';
  fingerprint: string;         // normalized JSX subtree hash for staleness checks
  dynamicReason?: string;      // why automatic rewrite is unsupported
};

type EditableTarget = {
  anchor: SourceAnchor;
  ownerChain: string[];        // e.g. DashboardCard > Card > div
  scopes: Array<'usage' | 'definition' | 'token'>;
  impact: { files: number; usages: number; onScreen: number; dynamic: boolean };
  styleSources: Array<{
    kind: 'tailwind' | 'glass-recipe' | 'cva-base' | 'cva-variant' | 'inline-style' | 'css-class';
    name?: string;             // glass-card, variant name, CSS class
    editable: boolean;
  }>;
};

type SemanticProperty =
  | 'width' | 'height' | 'minWidth' | 'maxWidth' | 'padding' | 'paddingX' | 'paddingY'
  | 'margin' | 'marginX' | 'marginY' | 'gap' | 'fontSize' | 'fontWeight' | 'lineHeight'
  | 'letterSpacing' | 'fontFamily' | 'textAlign' | 'color' | 'backgroundColor'
  | 'backgroundImage' | 'borderWidth' | 'borderColor' | 'borderStyle' | 'borderRadius'
  | 'boxShadow' | 'opacity' | 'overflow' | 'display' | 'flexDirection' | 'alignItems'
  | 'justifyContent' | 'alignSelf' | 'flexWrap' | 'gridTemplateColumns' | 'gridTemplateRows';

type DesignEdit = {
  id: string;
  targetId: string;            // anchor + scope instance
  scope: 'usage' | 'definition' | 'token';
  property: SemanticProperty | 'surfaceRecipe' | 'textContent' | 'tokenValue';
  value: { kind: 'scale' | 'arbitrary' | 'token' | 'raw'; value: string | number; unit?: string };
  variant?: { state?: 'hover' | 'focus-visible' | 'active' | 'disabled' | 'aria-invalid';
              breakpoint?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
              theme?: 'dark' | 'light' };
  remove?: boolean;
  createdAt: string;
};

type ChangeSet = {
  sessionId: string;
  fingerprintAtBuild: SourceFingerprint;
  edits: DesignEdit[];
  targets: Array<{
    file: string;
    anchorId: string;
    summary: string;           // "padding-x 10px -> 16px"
    before: string;
    after: string;
    occurrences: number;
    guardrailWarnings: GuardrailIssue[];
  }>;
  sourceEdits: Array<
    | { kind: 'class-list'; file: string; range: Range; before: string; after: string; site: string }
    | { kind: 'token'; file: string; selectorPath: string; before: string; after: string }
    | { kind: 'inline-style'; file: string; property: string; before: string; after: string }
    | { kind: 'text'; file: string; range: Range; before: string; after: string }
  >;
  status: 'ready' | 'needs-review' | 'blocked' | 'stale';
};
```

Scope rules:

- **usage** — edit the call-site/JSX attribute for this occurrence. Allowed only when
  the element maps to a direct JSX usage with an editable `className`/style/text, not
  inside a collection loop with shared source, and when the component forwards
  `className`/`style` (or the edit is on the host element itself).
- **definition** — edit the component's own class/style/variant literal. Affects all
  callers that do not override the property. Default for shared primitives.
- **token** — edit a named design token. Affects everything that references it; impact
  count is computed from the index.

When the user selects a native `<button>` that is the rendered output of a `<Button>`
component, the layers tree exposes the chain (`Button (call site)` → `Button
(ui/button.tsx)` → Base UI `button`). Canvas click selects the visible host; the
breadcrumb lets the user step up to the component usage/definition. This avoids
accidentally editing the wrong layer.

## 5. Project indexer and component inspection

### 5.1 Static index (runs before preview)

Inputs: Eclipse checkout read-only. Built with ts-morph/TypeScript compiler API and
PostCSS, in worker threads, cached by fingerprint.

Outputs:

1. **Project profile** — stack versions, Next app structure, Tailwind entry CSS, theme
   files, `cn` utility, known UI primitives, client vs server components, registry
   widgets (`UiComponentSpec`/`WidgetDefinition`) and their source files.
2. **Design tokens** — CSS custom properties by selector/theme (`:root`, `.dark`,
   `html:not(.dark)`, `@theme inline`, theme attribute classes) and TS `EclipseTheme`
   defaults/presets. Each token records source location, raw value, normalized color
   (hex/RGB/OKLCH), and cross-references.
3. **Surface recipes** — `.glass-card`, `.glass-card-subtle`, `.glass-card-strong`,
   `.glass-drawer`, `.glass-tooltip`, `.glass-button`, `.nav-menu-glass`,
   `.tab-bar-*`, `.node-card` rules and their light/dark/theme overrides, with the
   design pack's constraints. Drift detection compares observed recipe values to the
   pack's expectations.
4. **Components** — exported component declarations, props (especially `className`,
   `style`, variant props), default exports, forwarders of `className`, CVA
   definitions (base, variants, compound variants, default variants), `data-slot`
   values, imports/exports, and importers/usages.
5. **Editable targets** — every JSX element with a class/style/text source, classified
   as literal, `cn()` literal argument(s), CVA base, CVA variant literal, inline style
   object literal, expression/dynamic, or none. Each gets a `SourceAnchor` with a
   structural path and range.
6. **Usage graph** — which components/files render which, and counts. Used for impact
   ("Button used in N files, M places") without claiming exact runtime counts.
7. **Scenario candidates** — primitives and exported widgets that can be rendered
   without server-only dependencies; known screens/panels that can be seeded with
   fixtures. The catalog is browsable by kind (Button, Card, Tab, Input, Dialog,
   Chart, Table, Sidebar, etc.), source group, and screen.

The indexer does not use an LLM and does not execute project code.

### 5.2 Runtime anchors (injected only in the sandbox preview)

A small Babel plugin in the Vite harness adds attributes to JSX *host* elements during
the preview build:

```text
data-ecs-anchor="a17f3c9"      // stable anchor id from the AST structural path
```

- The anchor ID is derived from `file + enclosing component + structural JSX path`
  (tag names and child indices), not only line/column numbers, so ordinary line shifts
  above an element do not break selection.
- The runtime source-data map (anchor → file, line, component, fingerprint) stays in the
  engine; the DOM only carries opaque IDs. Generated code never contains these
  attributes.
- Component usages (`<Button>`) and their rendered host elements (`<button>`) both have
  anchors. Fiber/component-name hints may enrich the layer chain, but source truth is
  the static map, not React internals.
- The same plugin is tested against aliased imports and re-exports. Composite
  components that clone children or render arbitrary `children` (layout wrappers) are
  handled by the static component/usage graph; no attempt is made to rewrite a child
  passed in as a prop from another file.

### 5.3 Runtime inspection

The preview client script attaches to the harness document (not to Eclipse code; it is
a sibling module loaded by the harness entry):

- **Hover/select:** pointer move → nearest or deepest anchored element depending on
  selection mode; Alt-click selects nested elements. Selection overlay is drawn in a
  separate overlay layer inside the preview document (fixed-position, pointer-events
  none), never as an ancestor of the rendered component.
- **Layers tree:** DOM ancestry mapped to anchor IDs and owner chains; portaled nodes
  appear under their semantic parent with a "portal" badge. Virtualized/infinite lists
  show a collapsed "N more" branch; anchor-level editing still applies to the shared
  source node.
- **Style probe:** on selection and after each edit, send classes, computed geometry,
  and a curated computed-style subset. Do not stream all computed properties on every
  pointer move.
- **Canvas-edited widgets:** an element with no host anchor inside a canvas (ECharts)
  resolves to the chart root anchor and opens the chart adapter; native pixels are never
  treated as editable DOM.
- **Portals/states:** scenario controls can perform documented actions (e.g., "open
  dropdown", "show dialog", "expand row", "hover state") by invoking the scenario's own
  handlers or by setting preview-only state. Forced CSS states use the preview compiler
  (below), not brittle synthetic mouse events.
- **Refresh:** after external file changes (OpenCode writing while Studio is open),
  the indexer re-scans; Vite HMR reloads the harness if the sandbox is refreshed. Anchors
  whose fingerprints no longer match become stale; their edits are no longer presented
  as ready.

### 5.4 Catalog and component browser

The left rail has three modes:

- **Screens** — curated harness scenarios grouped by area: Primitives, Surfaces/Glass,
  Dashboard cards, Tables, Charts, Sidebar/Chrome, Workbench, Dialogs/Dropdowns, Inputs.
  Each scenario is a real React tree built from Eclipse source, not a redraw.
- **Components** — index-backed list with category, file, variants, usage counts, and a
  "preview" action. Registry widgets are enriched from `UiComponentSpec` metadata.
- **Layers** — current scenario tree for precise selection.

A top "Components on screen" strip lets the user jump between every `Button`, `Card`,
`TabBar`, etc., on the current scenario; this is how "browse its components" works
without manually hunting the DOM.

## 6. Visual editor and property inspector

### 6.1 Window layout (Figma-like density, not a clone)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Project ▾   Scenario: Dashboard / Metric card ▾   [Dark|Light]   [1024px ▾] │
│                                              [Selection mode]  [Changes (3)] │
├───────────────┬──────────────────────────────────────────────┬───────────────┤
│ LEFT          │ CANVAS                                       │ RIGHT         │
│ Screens       │  ┌────────────────────────────────────────┐  │ Design | Code │
│ Components    │  │ real Eclipse component in iframe       │  │               │
│ Layers        │  │ blue selection box + labels            │  │ Dimensions    │
│               │  │ spacing handles (optional, later)      │  │ Layout        │
│ Tokens        │  └────────────────────────────────────────┘  │ Typography    │
│               │  breadcrumb: Dashboard > Card > div          │ Fill / Glass  │
│               │  impact: "Card · 9 files · ×2 here"          │ Border/Radius │
│               │                                              │ Effects       │
│               │                                              │ Alignment     │
│               │                                              │ ── Edit at    │
│               │                                              │ Base | md |   │
│               │                                              │ hover | dark  │
├───────────────┴──────────────────────────────────────────────┴───────────────┤
│ Changes drawer: 3 edits · warnings · [Review Code] [Copy for OpenCode]       │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Canvas:** device/viewport selector (e.g., 390 / 768 / 1024 / 1440, plus a custom
  width), zoom to fit/100%, theme toggle, optional side-by-side before/after via a
  second iframe. Each view runs the same scenario in its own iframe. Scene background
  can be switched to a high-contrast checkerboard to verify frost.
- **No transform inside preview documents.** The iframe element itself may be scaled by
  the parent; the preview root never receives `transform`, `filter`, or
  `backdrop-filter`, preserving glass behavior.
- **Inspector:** shows only properties relevant to the selected element; advanced
  properties behind collapsible sections. Each field shows the current source of truth
  (tailwind utility / glass class / token / inline style) and whether it is inherited.
- **Edit context switch:** `Base` plus chips for responsive breakpoints and states
  (`sm md lg xl`, `hover focus active disabled`, `dark`). Selecting a chip changes where
  new edits are written; existing variant classes are shown in context. Changing a
  breakpoint chip also sets the preview width to that breakpoint's minimum so the effect
  is visible, while keeping a separate "free width" mode.
- **Spacing/dimension controls:** numeric inputs with drag-scrub labels, unit selectors
  (px/rem/%), linked sides, min/max, and a box-model diagram. On-canvas padding/margin
  handles are a later enhancement; the first release uses the panel only.
- **Alignment controls:** icon buttons for flex/grid direction, justify, align, wrap,
  gap, and text alignment. Only shown as editable when the selected element is a flex
  or grid container (or when the user explicitly changes display); changing `display`
  from block to flex is a structural-ish change and is highlighted as such.
- **Color controls:** token-first picker. It lists Eclipse semantic tokens (`primary`,
  `accent`, `surface`, `muted-foreground`, `border`, chart colors, bullish/bearish) with
  swatches for the active theme, followed by recent/custom colors. Custom colors are
  allowed but flagged if an equivalent token exists. Alpha is edited explicitly for
  glass/translucency.
- **Glass section:** when the element uses a glass class, the inspector shows the tier
  and derived recipe parameters (tint, blur, opacity) as read-only recipe info, plus
  guardrail-aware controls. Editing one instance's `blur` away from the recipe produces
  an arbitrary utility/class override only with a warning; otherwise the user is
  directed to the token/recipe scope. This avoids 50 slightly different "glass" looks.
- **Typography:** family (project font stacks), size, line-height, weight, letter
  spacing, alignment, case, decoration, truncation. Size presets use Tailwind's scale;
  values below 10px are blocked by default. Tracking/uppercase controls display the
  Eclipse warning inline.
- **Effects:** box-shadow presets (project shadows/tokens) and a structured multi-shadow
  editor, opacity, overflow, transitions (named properties only; `transition-all`
  blocked).
- **Scope selector:** fixed under the breadcrumb: `This usage` / `Component
  definition` / `Token`. Disabled options explain why. Impact chip expands to files and
  source locations. Changing scope re-targets pending edits for that target.
- **Code tab:** live before/after class string, generated snippet/diff, guardrail
  issues, and a plain-language summary. Unsupported edits show a blocked state with the
  reason, not a fake preview.
- **Changes drawer:** each row summarizes `property: old → new`, scope, affected file
  count, and warnings. Clicking shows the exact source line diff. Global undo/redo
  (Ctrl+Z / Ctrl+Shift+Z) operates on the whole session, not per field.
- **Session persistence:** local sessions survive Studio restarts, but are invalidated
  when the fingerprint no longer matches unless the user chooses "review against new
  fingerprint". Stale edits that fail anchor matching are never silently re-applied.

### 6.2 Selecting "any component" in practice

Different element families need different handling:

| Family | Selection | Editable in MVP | Notes |
| --- | --- | --- | --- |
| Tailwind-styled primitives (`Button`, `Card*`, `Input`, `Select`, `TabBar`) | Host DOM or layer; jump to component definition for variant defaults | Classes, typography, colors, dimensions, radius, borders, shadows, alignment | CVA base/variant resolution; usage vs definition |
| Glass cards/tiles/panels | DOM element | Class list utilities; recipe selection; token edits via token scope | Guardrails enforce recipe/tier rules |
| Sidebar / Workbench / layout chrome | DOM element/layer | Sizing, spacing, colors, borders, glass, typography | May be in portaled or fixed elements; scenario frame shows the panel |
| Tables | Table/row/header/cell elements | Classes for wrapper, row density, padding, borders, text; column alignment | Data and row rendering logic untouched |
| Charts (ECharts) | Chart card/container via anchor; chart adapter panel | Container styling, palette/token colors, chart title/legend/grid sizing, tooltip recipe | Sub-series styling limited to exposed adapter options; no pixel editing |
| Dropdowns, menus, dialogs, tooltips | Scenario action opens the overlay; layer list shows portal nodes | Classes/tokens of the overlay and items | Floating-surface and portal guardrails |
| Looped list items | Any item, but anchor is shared | Component definition edits; usage-only refused | Impact shows "all N items"; Phase 3 may add a detach mechanism |
| Elements with class expressions | Layer/selection still works | Read-only for automatic rewrite; copy a "request for OpenCode" with exact anchor and desired style | Never guess where a dynamic class belongs |
| Server components / backend-dependent screens | Catalog can list them | Not renderable in MVP fixture harness | Full-app adapter in Phase 3 |

### 6.3 Core interaction loop

1. User selects an element → UI receives target summary + edits already applied to it.
2. User changes a field → UI appends/replaces a `DesignEdit` in the session.
3. Engine resolves the resulting class list (base/current resolved classes + edit)
   using the class engine and scope, runs guardrails, compiles any new utilities via
   Tailwind, and sends preview instructions.
4. Preview applies classes to the anchor (or instance) and reflows. Selection overlay
   updates via `ResizeObserver`/rAF.
5. Codegen (debounced, e.g. 150–250ms, or on demand) produces the current snippet/diff.
   Preview never waits on codegen or formatting.
6. Failure to compile or apply an edit leaves the previous preview intact and marks the
   edit blocked with a reason.

## 7. Live preview

### 7.1 Sandbox and harness

- **Create sandbox:** copy the UI-relevant Eclipse tree byte-for-byte into
  `sandboxes/<fingerprint>/source`. Link `node_modules` read-only. Generate the harness
  under `sandboxes/<fingerprint>/preview` (not inside the copied `src/`).
- **Vite config (generated by the engine):**
  - React plugin + Babel plugin that stamps anchors only on harness-compiled files.
  - `@` alias → sandbox `src`, so all Eclipse imports resolve unchanged.
  - `next/navigation`, `next/link`, `next/image`, `next/dynamic`, `next/font/*` shims.
  - Tailwind v4 Vite plugin with Eclipse's `src/app/globals.css` as the CSS entry.
  - Public asset directory pointed at the sandbox's public assets.
  - Server bound to `127.0.0.1`; strict FS allowlist; no dependency optimization of
    Eclipse source beyond normal Vite prebundling of third-party packages.
- **Scenarios:** TypeScript/TSX files generated or bundled with ECS, not written into
  Eclipse. Each scenario imports real source components by path and wraps them in the
  minimum providers/stores needed. Example scenario IDs: `primitives/button-variants`,
  `surfaces/glass-tiers`, `dashboard/metric-card`, `tabs/glass`, `overlays/dropdown-
  open`, `charts/equity-card`, `tables/positions`.
- **Fixtures:** typed JSON objects supplied to scenario components. Sources: curated
  defaults, user-authored fixtures in Studio, or imported network captures (Phase 2).
  Every fixture is visibly labelled `PREVIEW FIXTURE` in the Studio chrome. Fixture
  data is never included in generated code unless the user is explicitly editing a
  literal text value that happens to be fixture-backed — in which case the copy is
  editable only if its source is a literal in the component, not a fixture file.
- **Network:** the harness installs a `fetch` wrapper that allows loopback asset
  requests and serves scenario fixtures; all other network calls are rejected and
  logged in a "Preview requests" panel. This prevents a preview from hitting the
  user's broker, APIs, or external sites. No Python harness, JDDS, SQLite, or Tauri
  IPC is reachable from the preview origin.

### 7.2 Preview override compiler

The compiler turns resolved classes and `DesignEdit`s into preview state:

1. **Class resolution.** Start from the live element's resolved class list (which
   includes CVA variants and merged caller classes). For each edit, remove the
   conflicting utility class(es) for that property at the selected variant context and
   insert the generated utility. Use `tailwind-merge` for conflicts plus an explicit
   property→utility-group table for groups it does not fully cover (e.g., separate
   padding sides vs axis utilities, typography coupled properties). Unknown custom
   classes (`glass-card`, `group/card`, Eclipse utilities) are preserved.
2. **Candidate CSS.** Collect all classes used by the preview plus new candidates and
   compile them with Tailwind v4's `@tailwindcss/node` against the sandbox's
   `globals.css`. Only the delta is injected as a preview `<style>` tag. Candidates are
   always complete class strings (e.g., `md:hover:bg-primary/80`), never fragments.
3. **Apply.** For **definition** scope, apply the new class list to every rendered
   element sharing the anchor; for **usage** scope, only the selected runtime instance;
   for **token** edits, update CSS custom properties on the preview root/theme scope.
   For text edits, update only the text node owned by that anchor.
4. **Forced states.** Tailwind hover/focus variants do not activate without real
   interaction. For "pin hover/focus" preview, the compiler emits state-specific
   preview-only CSS from the same candidate classes using a preview custom variant
   keyed by a `data-ecs-force` marker on the selected wrapper. This CSS exists only in
   the iframe; generated code still contains ordinary `hover:`/`focus-visible:`
   classes. Real pointer interaction remains enabled when not pinned.
5. **Dark/light.** Toggle `html.dark` and theme attributes in the preview document.
   Apply theme-token preview overrides in the correct selector scope. Edits made while
   dark mode is active add `dark:` variants only when the base/dark values actually
   differ; the inspector shows both contexts.
6. **Structural or variant-default changes (Phase 3).** These cannot be represented by
   swapping classes on existing DOM. They are applied to the sandbox source and picked
   up via Vite HMR; HMR failure falls back to an explicit reload, and the edit is marked
   "requires reload".

### 7.3 What "instant" means

Target after an inspector input (to be measured in Phase 0/1):

- field → preview DOM/CSS update: **≤ 100 ms** for class/token edits (excluding
  screenshot encoding and codegen);
- field → updated Code tab: **≤ 300 ms** typical;
- first scenario load: **≤ 5 s** warm, Vite cold start excluded or shown as a progress
  state;
- no full Next rebuild, no page reload for style edits.

### 7.4 Fidelity limits (must be visible in the UI)

- Fixture scenarios are real Eclipse components and real `globals.css`, but not the
  whole running app. Provider state, server-rendered markup, and backend data can differ.
  The studio labels each scenario as "Component preview" and lists any shimmed modules
  (e.g., `next/navigation`).
- ECharts rendering depends on container size and fonts; chart adapter edits should be
  verified against the same viewport in tests.
- If a component can't be imported (server-only, missing fixture, unresolved client
  boundary), the scenario shows an explicit "Not previewable in this adapter" card with
  the reason and a link to the source file. It never falls back to a generic mock UI.

### 7.5 Full-app preview adapter (Phase 3, optional)

If whole-screen fidelity is needed, add a second adapter: copy the checkout to a
sandbox, wrap its Next config (in the sandbox only) with source anchoring, run
`next dev` on a loopback port with the Python/JDDS backends disabled, and serve
fixtures via route interception in the preview client. This adapter is heavy and
explicitly opt-in per project; it is closed when not in use. It is not required for
the core inspector/codegen loop, and it never runs against the live Eclipse checkout.

## 8. Code generation and guardrails

### 8.1 Deterministic edit mapping

For each `DesignEdit`, the compiler:

1. Resolves the target anchor in the original index and verifies its fingerprint.
2. Selects the edit site by scope and expression form:

| Source form | Rule |
| --- | --- |
| `className="literal"` | Replace/add/remove utility in that string literal. Preserve order except for the touched conflict group. |
| `className={cn("literal", cond && "literal", className)}` | If the affected property's existing class is in a literal argument, edit that argument. If adding a new property, append a literal to the `cn()` call (before a trailing `className` argument) unless a variant context says otherwise. |
| CVA config (`cva(base, { variants: {...} })`) | If the old class lives in a variant value, edit that variant value. If it lives in the base, edit the base. New properties go to the base unless the user explicitly edits inside a named variant, in which case they go to that variant. |
| `style={{ ... }}` literal | Allowed only when the property is genuinely dynamic/token-driven or no utility fits; otherwise prefer classes. |
| Template literal / conditional / variable / dynamic expression | Not auto-rewritten. Target is read-only with a precise reason and source location; offer "Copy request for OpenCode" containing the anchor and desired change. |
| Text node / string prop literal | Edit the literal. Text derived from props/constants/data is read-only. |
| Token | Edit the declaration in the owning source block. If the token comes from `EclipseTheme` defaults/presets, target `src/lib/theme/tokens.ts`. If it comes from CSS, target `globals.css` / the defining stylesheet. Multi-theme token changes are grouped as one edit. |

3. Generates the utility class from semantic property + value + variant:
   - exact Tailwind scale value → scale utility (`p-4`, `gap-2`, `rounded-xl`, `text-sm`);
   - exact Eclipse token color → token utility (`bg-primary`, `text-muted-foreground`);
   - off-scale but legitimate value → arbitrary utility (`p-[18px]`, `bg-[#112233]`,
     `shadow-[...]`) and a UI hint showing the nearest token/scale option;
   - property with no Tailwind utility mapping → explicit CSS class? No: first release
     blocks with an explanation; Phase 3 may add `style` fallback when the target already
     uses inline styles.
   - variant prefixes compose in stable order: `dark:` (or breakpoint) then state then
     breakpoint? Follow the project's existing convention as indexed; when none, use
     `dark:` → breakpoint → state order consistently and keep one edited utility's prefix
     stack intact.
4. Applies edits to an in-memory source copy via ts-morph/Babel, one file at a time,
   preserving untouched code and comments. No whole-file reformat by default; optional
   "format snippet" uses the project's style.
5. Re-runs the guardrail engine on the resulting literal/class list (not only what the
   user typed).
6. Produces before/after snippets, unified diff, final class string, and a file-level
   precondition hash.

The compiler is pure and deterministic: same index + same edits + same design pack →
byte-identical output. It does not call a model.

### 8.2 Conflict and ordering examples

- `p-4` → padding 17px: remove `p-4`, add `p-[17px]`. If `px-3 py-2` existed, remove
  both conflicting axis utilities and emit the new padding set; never leave
  `px-3 py-2 p-[17px]`.
- `text-muted-foreground` → `text-primary`: replace the color utility; do not disturb
  `text-sm` because that is font-size, not color.
- `glass-card` + user adds `backdrop-blur-xl`: guardrail **error** ("double blur:
  glass-card already applies backdrop-filter"); the inspector does not offer `backdrop-
  blur-*` for glass elements without a warning/blocked state.
- Add `transition-all`: guardrail **error**; inspector offers `transition-colors`,
  `transition-[transform,opacity]`, or a custom named list.
- Add `text-[9px]`: guardrail **error** (min 10px interface text).
- Change background on a glass card to a custom opaque hex: warning/error if alpha > 0.55
  for a true frost tier; the UI suggests raising blur instead, or switching to a
  non-glass tier intentionally.
- `hover:bg-primary/80`: preview pins hover via preview-only selector; generated code is
  the ordinary utility.

### 8.3 Eclipse guardrail engine

Guardrails are structured rules with `id`, `severity` (`error` blocks "ready", `warning`
allows copy with acknowledgment, `info`), `appliesTo` (class/property/context), message,
and optional narrow exception. First release rule set:

| Rule | Trigger | Severity |
| --- | --- | --- |
| `glass/no-double-blur` | glass class + `backdrop-blur-*` / `-webkit-backdrop-filter` | error |
| `glass/no-opaque-dark-tint` | editing glass tier opacity above ~0.55 while claiming true frost | error |
| `glass/portal-floating` | adding glass tooltip/dropdown/popover inside a transformed/overflow-hidden/glass container without portal guidance | error for custom CSS; warning for existing component patterns |
| `glass/correct-tier` | tooltip/popover using `glass-card-strong`; large drawer using default card | warning |
| `glass/no-persisting-animation` | animation utility on an ancestor wrapper of glass | warning (error in custom CSS) |
| `type/min-size` | font-size < 10px | error |
| `type/no-wide-tracking` / `type/no-uppercase` | `tracking-wide+`, arbitrary wide tracking, `uppercase` | warning (error in ECS custom rules unless display context) |
| `type/no-font-serif` | `font-serif` on UI text | warning |
| `type/weight-hierarchy` | bold/semibold on page-title-like text | warning |
| `motion/named-only` | `transition-all` | error |
| `motion/no-layout-animation` | animation of width/height/top/left | error |
| `motion/no-hover-scale-surface` | `hover:scale-*` on card/button | error |
| `surface/use-tabs` | hand-rolled tab strip where `TabBar` exists | warning |
| `surface/use-button` | raw `<button>` styled as a primary action when `Button` is available | info/warning (suggestion, not auto-rewrite) |
| `token/prefer-token` | literal color/radius/shadow equal to an existing token | warning + one-click "use token" |
| `code/no-debug-attrs` | output would contain `data-ecs-*` | error (should be impossible) |

Rules are validated against the indexed Eclipse source at startup; drift yields a
profile warning. Overrides require a reason recorded in the handoff. An edit with a
remaining error is `blocked`; warnings make the handoff `needs-review`; only clean edits
are `ready`.

### 8.4 OpenCode handoff format

The primary output is copy-ready Markdown, with secondary tabs for "Unified diff" and
"Minimal snippet". The bundle contains:

1. **Header:** project, base revision, dirty digest, date, and a statement that the
   bundle was generated without modifying the repository.
2. **Summary table:** file, scope, what changes, affected occurrences, warnings.
3. **Ordered per-file changes:** exact file path, source line at index time, before and
   after code blocks, and any new imports (rare; usually none).
4. **Design intent / constraints:** e.g., "use `glass-card`; do not add backdrop blur
   utilities; preserve `TabBar` active gradient driven by brand tokens".
5. **Guardrail acknowledgment:** any warnings the user chose to keep.
6. **Apply instructions for OpenCode:** apply only if each target file still matches
   the "before" snippet; if it drifted, stop and report which file changed instead of
   guessing. Do not add Studio debug attributes. Do not change data/behavior.
7. **Verification for Eclipse:** `npx tsc --noEmit`, `npm run test` (from
   `Black-Eclipse-site/`), plus `npm run desktop:refresh` because a UI change is not
   done until the desktop window serves the rebuilt interface (per repo rules).
8. **One-copy button** for the whole bundle; per-file copy is also available.

The concrete example is in [04-opencode-handoff-example.md](04-opencode-handoff-example.md).
The handoff is intentionally plain Markdown + code fences so it pastes cleanly into
OpenCode without special tooling. A later read-only MCP endpoint can expose the same
bundle, but it is not required.

### 8.5 Staleness and preconditions

- The bundle records the fingerprint it was built from and a per-target normalized
  before-fragment hash.
- On re-index, if a target file's relevant fragment no longer matches, affected edits
  become `stale`; preview and handoff are disabled for those edits until reviewed or
  discarded.
- If unrelated lines shifted, anchor remapping by structural path may recover the target;
  if the enclosing component/class expression changed, it does not guess.
- The handoff includes a "verify before applying" instruction in addition to Studio's
  own check, because OpenCode may read it after the user edits other files.

## 9. Integration workflow with Eclipse and OpenCode

### 9.1 One-time project open

1. Launch ECS → **Open Eclipse project** → choose the `Black-Eclipse-site` folder (or the
   repository root; ECS detects the app folder and asks which is the UI root if needed).
2. ECS validates the profile (Next/React/Tailwind versions, `globals.css`, theme module,
   `package.json`) and shows a "Read-only project" badge.
3. Index progress (files parsed, tokens/recipes found, primitives detected, scenario
   candidates). First index is cached by fingerprint.
4. If `node_modules` is missing, show a blocking notice: run the normal Eclipse install
   first; ECS does not install dependencies.
5. Select a scenario; Vite sandbox starts in the background. Show staged progress:
   copying, linking dependencies, starting harness, compiling scenario.

### 9.2 Editing session

1. Select an element on canvas or via Screens/Components/Layers.
2. Confirm scope and impact in the breadcrumb.
3. Edit in the Design tab; preview updates immediately. Repeat.
4. Use viewport, theme, and state chips to verify responsive/dark/hover behavior.
5. Review warnings, undo/redo, and compare against source (Code tab).

### 9.3 Handoff

1. Open **Changes** → **Review code**; status is Ready, Needs review, or Blocked.
2. **Copy for OpenCode** puts the Markdown bundle on the clipboard.
3. In OpenCode (inside the Eclipse repository), paste and send. The bundle's
   instructions tell OpenCode to check preconditions first, make the minimal edits,
   and run the verification commands.
4. Apply the changes in the real working tree, run the listed checks, refresh the
   desktop, and verify visually in Eclipse.

### 9.4 Returning to Studio

- ECS watches the Eclipse checkout (read-only) and shows "Source changed — re-index".
  After re-index:
  - edits whose targets are unchanged remain valid;
  - edits already present in source can be marked "applied in source";
  - edits whose targets drifted become stale with a diff explanation.
- No automatic writes, git commands, PR creation, or branch management happen in the
  MVP. Those remain OpenCode/git responsibilities.

### 9.5 What the user should expect from generated code

- Small, localized diffs to existing files; no new generic UI components.
- Tailwind v4 classes in the existing string/CVA/`cn()` location, token references
  where they exist, and Eclipse glass classes used correctly.
- No inline CSS unless the target already relies on it for dynamic values.
- No fixture data, debug attributes, preview-only variants, or synthetic wrapper `<div>`s.
- Explicit refusal when the source shape cannot be edited cleanly.

## 10. Security, privacy, and licensing

- **Repository read-only:** all project access is through the engine's read layer; file
  writes are restricted by path validation to the ECS app-data root. Tests assert this
  with before/after file hashes and by making the checkout read-only in a test case.
- **Loopback only:** engine and Vite bind to `127.0.0.1`; random ports; per-run token;
  reject unexpected `Origin`/`Host`; no listening on LAN interfaces.
- **Preview isolation:** cross-origin iframe with a sandbox attribute; strict CSP on
  the preview server; no Tauri global injected into preview; preview cannot read app-data
  or the checkout directly. Validate every `postMessage` with a schema and origin check.
- **No secrets copied:** sandbox excludes `.env*` and database files; any derived cache
  is in ECS app-data and never committed. Logs redact absolute user paths where practical
  and never contain file contents beyond the requested snippet.
- **No automatic package installs/scripts:** ECS uses Eclipse's existing `node_modules`;
  it does not run `postinstall` or arbitrary package scripts. Preview compiles UI source
  only; fixture network calls are blocked outside loopback. Executing the user's own UI
  code is inherent to the product and is disclosed; it runs in the WebView with the
  limits above.
- **Licensing:** prefer MIT/Apache-2.0 dependencies (Tauri, React, Vite, Tailwind,
  ts-morph, Babel, CodeMirror, Base UI, Zustand, Playwright). Feega/Onlook are not
  copied; only ideas and public behaviors are borrowed. Add third-party notices to ECS
  before shipping.

## 11. Delivery phases and exit gates

Estimates assume one experienced full-stack developer with design feedback available;
they are planning ranges, not commitments.

### Phase 0 — Feasibility spike (3–5 days)

**Build only throwaway spike code, then decide.** No product UI.

- Vite harness that imports five real components without editing them: `Button`,
  `Card`, a representative glass card/tile, `TabBar`, and one chart/table widget.
  Render them in dark and light using Eclipse's `globals.css`.
- Babel anchor plugin + a minimal click-select overlay.
- One live edit path (`padding` on a literal class) and one CVA edit path (`height` or
  color on Button default variant) producing a ts-morph patch in a scratch copy.
- Audit that the Eclipse checkout is untouched (hash/mtime + `git status` unchanged
  except pre-existing user changes).

**Exit gate:** 5/5 components render; click mapping resolves to correct file/anchor;
preview reflects both edits; generated patches apply cleanly to a scratch copy and
`npx tsc --noEmit` passes there; glass looks frosted in a pixel screenshot; source repo
audit is clean. If Vite import fails for >1 of the five, fall back to the Next harness
adapter decision before building product UI.

### Phase 1 — MVP editor (2–3 weeks)

- Tauri shell + Node engine skeleton + project open/profile/index cache.
- Indexer for tokens, surface recipes, primitives, anchors, usage counts.
- Curated scenario harness (target 20 scenarios across primitives, glass, tabs, inputs,
  overlays, tables, charts, dashboard cards, sidebar/workbench chrome).
- Inspector: dimensions, spacing, typography, colors/backgrounds, borders/radius,
  shadows, alignment, opacity, overflow; scope selector; breakpoint/state/theme chips.
- Preview override compiler, undo/redo, change list, before/after code view.
- Codegen for literal classes, `cn()` literal args, CVA base/variant, tokens, inline
  style literals, text literals; guardrail engine v1; OpenCode handoff.
- Staleness detection, re-index, session persistence, read-only audit.
- Tests: unit, golden patches, parity screenshots, engine E2E (browser), Tauri smoke.

**Exit gate (MVP acceptance):** all criteria in §12.2 pass on Windows/WebView2.

### Phase 2 — Design-system depth (3–4 weeks)

- Full token editing across `globals.css` selectors and `EclipseTheme` defaults/presets,
  with multi-theme impact and a token browser (colors, fonts, radii, spacing, shadows,
  usage sites).
- "Replace literal with token" suggestions across the indexed UI (opt-in, generates
  handoff edits, never silent).
- More scenario coverage: dashboard, order-flow, portfolio/table views, chart cards,
  sidebar/workbench, dialogs, dropdown menus.
- Chart adapter depth (palette, tooltip recipe, legend/grid config) and table adapter.
- Fixture capture/import (from a user-approved network capture) with clear preview-only
  labeling; preview request log.
- On-canvas padding/margin handles, spacing scrub improvements, multi-select of same-
  definition instances? (only if user testing shows a need).
- Better impact analysis and "affected screens" preview.

**Exit gate:** three representative screens render and edit end-to-end; token edit
propagates; generated changes still pass parity/type checks; no unsupported edit claims
"ready".

### Phase 3 — Structural and fidelity extensions (3–5 weeks, scope to be re-planned)

- Variant default and prop editing with type-aware controls.
- Structure edits (reorder/duplicate/insert existing components) and detach-instance;
  these require reload/HMR in the sandbox and much stricter impact rules.
- Optional full-app Next preview adapter (opt-in, memory-budgeted).
- Optional read-only MCP server exposing selection/change bundle to OpenCode.
- macOS/Linux shell validation and packaging; installer/updater/signing.
- Optional AI assist for refactoring suggestions only; never silently in the patch path.

### Post-MVP ideas (not planned in detail)

- Design snapshots/history across sessions and comparison mode.
- Multi-project workspaces, shared team "design studies" exported as JSON.
- Reverse flow: OpenCode/agent sends a change for Studio to inspect visually.
- Automated accessibility checks and token contrast reports.

## 12. Test strategy and acceptance criteria

### 12.1 Test pyramid

| Layer | What is tested | How |
| --- | --- | --- |
| Unit — class engine | Conflict groups, precedence, custom classes, variant prefix order, scale/token/arbitrary resolution, Tailwind candidate generation | Vitest with table-driven cases from real Eclipse class strings |
| Unit — AST/codegen | Literal, `cn()` literal, CVA base/variant, inline style, text, token edits; untouched code preserved; idempotent formatting; refusals for dynamic expressions | Vitest over fixture source copies |
| Unit — guardrails | Every rule, severity, exception, and drift check | Vitest |
| Unit — anchor/indexer | Anchor stability under line shifts; fingerprint mismatch; token parsing for hex/RGB/OKLCH and theme selectors; usage counts | Vitest with fixture files |
| Golden parity | For a matrix of edits, preview result equals the rendered result after applying the generated patch to a scratch copy | Playwright: screenshot original+override vs patched scenario; pixel diff within threshold; also compare computed styles |
| Fixture cost/coverage | Button, Card, TabBar, glass tiers, Input/Select, Dropdown/Dialog, chart card, table, dashboard card, sidebar/workbench panel, dark/light, 390/768/1440, hover/focus | Playwright E2E on harness |
| Engine E2E | Project open → index → scenario → select → edit → undo → review → handoff → reindex/stale | Vitest/Playwright against a dev engine and a temp checkout copy |
| Desktop smoke | Tauri launches, spawns engine, closes cleanly; clipboard copy works | Windows CI or local scripted smoke |
| Read-only audit | Hash/mtime snapshot of fixture checkout before/after full session | Automated test; also make source read-only in one run |
| Performance | Index time, edit→preview latency, first scenario load, memory after close | Instrumented benchmark script + budgets; record results |

Use a **pinned fixture snapshot** of a small set of real Eclipse files in ECS tests, plus
a live smoke test when the sibling `Black-Eclipse-site` checkout is present. Update the
snapshot deliberately when Eclipse conventions change; never let tests silently read
whatever is in the working tree.

### 12.2 MVP acceptance criteria

1. **Read-only:** after open/index/preview/edit/copy, no file inside the Eclipse checkout
   is created, modified, or deleted; the checkout can be mounted read-only and the full
   session still works (except user-chosen fixture capture).
2. **Real components:** at least 20 scenarios render real Eclipse source in dark and
   light; 5 named components verified in Phase 0 plus Phase 1 coverage.
3. **Inspection:** clicking any anchored element resolves to the correct file, JSX tag,
   component chain, owner/usage scope, and impact counts in tests covering literals,
   `cn()`, CVA variants, nested components, mapped lists, and at least one portal.
4. **Editing:** every property listed in §1 is editable where Tailwind can express it;
   edits preview in ≤100ms (class/token) on the reference machine; global undo/redo
   restores preview and code.
5. **Codegen:** generated handoffs for the golden edit matrix apply cleanly to a scratch
   copy; `npx tsc --noEmit` passes; targeted Eclipse tests pass where relevant; output
   contains no `data-ecs-*`, fixture data, or preview-only variant classes; patch is
   idempotent/deterministic.
6. **Parity:** preview vs patched-render pixel diff is within threshold across the
   matrix, including at least one glass surface and one dark-mode edit.
7. **Guardrails:** all rules in §8.3 ship with tests; blocked edits cannot be copied as
   "ready"; warning overrides are recorded in the handoff.
8. **Staleness:** modifying a target in the checkout after an edit marks it stale and
   prevents a silent ready handoff.
9. **Handoff:** the one-click Markdown bundle is complete, copyable, and its verification
   section names the Eclipse commands (`npx tsc --noEmit`, `npm run test`, and
   `npm run desktop:refresh` for UI changes).
10. **Honesty:** unsupported source shapes show a clear reason; fixture previews are
    labelled; no generic fallback UI is presented as Eclipse.

## 13. Risks and mitigations

| Risk | Likelihood / impact | Mitigation |
| --- | --- | --- |
| Vite cannot import enough real Eclipse components (Next-specific imports, providers, server boundaries) | High / high | Phase 0 spike on five diverse components; shims; scope to client/presentational components; fallback to Next adapter mode with explicit cost |
| Preview vs generated code drift | Medium / high | One IR, preview by actual class swap + Tailwind compile, parity screenshot tests, no hand-written override CSS except forced states |
| Shared component edit surprises (CVA, loops, many usages) | High / high | Scope selector with impact, definition edits default, usage-only refused in loops/dynamic sites, guardrail review |
| Dynamic class expressions common in Eclipse | Medium / high | AST resolvers for `cn()`/CVA; precise refusal for the rest; "request for OpenCode" fallback; grow resolvers based on measured index coverage |
| Glass renders flat in preview | Medium / medium | Isolated iframe documents, no transform/filter inside preview, checkerboard background, pixel tests not just `getComputedStyle` |
| Anchor instability after edits/re-index | Medium / high | Structural path anchors, fingerprints, staleness state, scratch-copy validation; never auto-remap across changed expressions |
| Chart/canvas components not fully editable | Certain / medium | Chart adapter with explicit supported options; honest limits; container/token edits still work |
| Next/Turbopack memory and startup cost | High if full app is used / high | Fixture harness is default; full-app adapter optional and single-instance; never default to Next |
| Performance on 16 GB machine | Medium / medium | One project open at a time; worker threads; cached index; lazy scenarios; single preview iframe by default; budgets and benchmarks |
| Security exposure from running local UI code/preview server | Low–medium / high | Loopback + token + Origin checks, cross-origin sandboxed iframe, strict CSP, no Tauri API in preview, network blocked, no secrets copied |
| Design pack drifts from Eclipse | Medium / medium | Derive tokens/recipes from source at index time; validate pack expectations; report drift; keep pack versioned |
| Scope creep toward a page builder | High / high | Explicit non-goals, phase gates, structure edits deferred; each feature must preserve deterministic patch output |
| Windows WebView2 quirk vs release desktop | Low–medium / medium | ECS preview runs in its own WebView2 document; tests on the same runtime; future cross-platform validation deferred |

## 14. Open decisions and sensible defaults

These do not block planning. Recommended defaults are listed so work can start once
the plan is accepted.

| Question | Default if no override | Impact if changed |
| --- | --- | --- |
| Is the MVP preview scope (real components/screens via fixture harness, not the full running app with backend) acceptable? | Yes, fixture harness first; full app adapter in Phase 3 | If full app is required on day one, Phase 1 grows substantially and needs a Next/preview adapter spike first |
| Tauri vs Electron | Tauri 2, Windows first | Electron would add memory but simplify Chromium/CDP consistency |
| Clipboard-only vs optional apply-to-repo | Clipboard only | An apply mode would need git integration, conflict handling, and new safety design |
| First platform | Windows/WebView2 | Cross-platform from day one adds WKWebView/WebKitGTK preview work |
| Style edits only vs structure in v1 | Style/token/copy only | Structure/variants need HMR-based preview and much stricter impact analysis |
| Where should the separate app live? | `eclipse-component-studio/` at repository root, outside `Black-Eclipse-site/` | A separate repo is also possible; the architecture does not depend on location |

## 15. Immediate next steps after approval

1. Confirm/adjust decisions D1–D5 (§14).
2. Execute the Phase 0 feasibility spike with a strict read-only audit.
3. Review the spike evidence: render coverage, anchor accuracy, class-swap preview,
   generated patch typecheck, glass pixel check, latency.
4. Only then scaffold the product with its own package, docs, tests, and license
   notices.
