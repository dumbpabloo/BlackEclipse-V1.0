# 02 — Eclipse UI Profile (What ECS Must Understand)

**Snapshot date:** 2026-12-14
**Checkout:** repository HEAD `1dbc885f` plus existing uncommitted work in the
working tree. This document records what the planning work observed; it is not a
second source of truth. The code wins, and ECS re-derives the profile at index
time.

## 1. Stack facts that constrain the design

From `Black-Eclipse-site/package.json` and `next.config.ts`:

- Next.js 15.5.29, React 19.1.0, TypeScript 5, Tailwind CSS v4 (`^4`, installed
  4.3.0), `@tailwindcss/postcss`, `tw-animate-css`, `shadcn/tailwind.css`.
- UI primitives use `@base-ui/react` 1.5.x, `class-variance-authority` 0.7.x,
  `clsx`, and `tailwind-merge` 3.6.x.
- Client state uses Zustand 5 and Immer.
- Charts use ECharts 6 plus `echarts-gl`; flow canvas uses `@xyflow/react` 12;
  code editing uses Monaco; icons come through `@phosphor-icons/react` and
  `@/lib/icons`.
- Desktop is Tauri 2 (WebView2 on Windows). The app is desktop-only; there is no
  website server lane.
- The production/Next build graph is huge. `next.config.ts` comments record that
  a webpack compile of the graph exceeded a 15 GB live heap and OOM'd on a 16 GB
  host, which is why the supported build runs on Turbopack. A preview design that
  boots the whole Next graph by default would be fragile on this machine.

## 2. Size and shape of the component surface

Measured by read-only scan on 2026-12-14:

| Measure | Count | Implication |
| --- | --- | --- |
| `.tsx` files under `src/components/` | 646 | Cannot hand-curate everything; need static indexing. |
| Files under `src/components/ui/` | 23 | A small shared primitive layer exists and is the best first catalog. |
| Files under `src/components/screens/` | 299 | Most UI is screen-specific and bespoke. Catalog-only editing is insufficient. |
| Files referencing glass classes (`glass-card`, `glass-drawer`, `glass-button`, etc.) | 375 | Glass is the dominant surface language. |
| Files calling `cn(...)` | 424 | `cn()` is the norm; codegen must understand it. |
| Files containing `data-slot=` | 16 | `data-slot` is useful but not universal; anchors must come from the compiler. |

Screen directories range from `dashboard`, `portfolio`, `chat`, `workbench`,
`charts`, `ui`/`ui-builder`, `graph-studio`, `order-flow`, `bots`, `settings`,
etc. ECS must support both **registry-style widgets** and **raw screen JSX**.

## 3. Theme and design tokens: two cooperating sources

### A. `src/lib/theme/tokens.ts` — the product's customization model

`EclipseTheme` is the single source of truth for user customization. Relevant
fields:

- colors: `primary`, `accent`, `background`, `surface`, `border`, `text`,
  `bullish`, `bearish`, plus optional derived `secondary`, `muted`,
  `mutedForeground`, `accentSurface`;
- typography: `fontUi`, `fontHeading`, `fontMono`, `fontScale`;
- shape/density: `radius` (rem), `density` (`compact | comfortable | spacious`);
- glass: `{ enabled, blur, opacity, tint }`;
- sidebar: `{ tint, opacity, blur }`;
- shadow (`none | soft | medium | dramatic`), background treatment, scheme
  (`dark | light`), glow, animations.

Defaults include dark primary `#b4ff42`, background `#000000`, surface `#0f0f0f`,
text `#f4f4f5`, bearish `#ff3e3e`, radius `0.6`, glass `{ enabled: true, blur:
18, opacity: 0.55, tint: '#121214' }`, sidebar `{ tint: '#1a1a1e', opacity:
0.55, blur: 34 }`. `store.ts` applies flattened tokens as inline CSS custom
properties on `<html>`; with no customization, `globals.css` values apply.

**ECS implication:** editing `primary` in the inspector is not necessarily just a
class change. ECS must identify whether a color comes from a utility/token
reference or a literal, and for token edits show which source owns the value
(TS defaults, a preset, or the CSS block). A token edit is global-impact scope.

### B. `src/app/globals.css` — shipped tokens, recipes, and overrides

`globals.css` begins with `@import "tailwindcss"`, `@import "tw-animate-css"`,
and `@import "shadcn/tailwind.css"`. It contains:

- `:root` light values and `.dark` values for `--brand`, `--brand-rgb`,
  `--brand-accent`, `--primary`, `--background`, `--foreground`, `--card`,
  `--muted-foreground`, `--border`, `--chart-1..5`, `--sidebar*`, fonts, radius,
  spacing, shadows, tracking;
- `@theme inline` mapping tokens into Tailwind;
- light-mode overrides via `html:not(.dark) ...`;
- glass theme switches (`html.theme-glass-active`, `html.theme-glass-off`,
  `html.glass-window`);
- accessibility variants (e.g. `.a11y-high-contrast`) and component-specific
  classes.

Values mix hex, `rgb(var(--brand-rgb) / alpha)`, and `oklch()`. ECS's token
parser must normalize across those forms when checking for token matches.

## 4. Frosted glass: the recipe and its hard rules

From `.opencode/skills/black-eclipse-ui/SKILL.md` and `globals.css`:

| Class | Intended use | Key recipe |
| --- | --- | --- |
| `.glass-card` | Default cards, panels, content blocks | tint ≈ card at 0.55 alpha; `backdrop-filter: blur(18px) saturate(1.35)`; drop shadow + inset top/right highlights |
| `.glass-card-subtle` | Small tiles, chips, table headers | tint at 0.40 alpha, similar blur |
| `.glass-card-strong` | Large overlays (modals/dialogs) | tint at 0.85 (reads mostly solid) |
| `.glass-drawer` | Large side drawers | low-opacity gradient tint, `blur(32px) saturate(1.6)` |
| `.glass-tooltip` | Hover popups / small floating tips | tint at 0.50, blur 18/sat 1.35, radius 14, hairline border; must be portaled to `<body>` |
| `.glass-button` | Frosted toolbar buttons | translucent tint + blur, no border |
| `.nav-menu-glass` | Sidebar mode dropdown | sidebar tokens + blur, borderless; follows `.glass-tooltip` so it wins at equal specificity |
| `.tab-bar-glass` / `.tab-bar-subtle` | Tab strips via `TabBar` | same family; don't hand-roll tabs |

Hard rules ECS must encode as guardrails, not just tooltips:

1. Use the standard `backdrop-filter` only. Never emit `-webkit-backdrop-filter`;
   Next's lightningcss minifier can collapse the pair to the unsupported
   `-webkit-` form.
2. Keep the dark tint alpha ≤ ~0.55 for true frost; raising opacity hides the
   blur. Use a higher blur, not a higher alpha.
3. Floating surfaces (drawers, palettes, popovers, tooltips) must be portaled to
   `document.body` when nested under a transformed/filtered/`backdrop-filter`
   ancestor; otherwise the blur samples a scoped/empty backdrop.
4. Never use `animation-fill-mode: forwards`/`both` on an ancestor of a glass
   surface; use `backwards` or animate a sibling. A persisting animation creates
   a backdrop root and silently flattens the frost.
5. Never combine a glass class with `backdrop-blur-*` (double blur).
6. `.glass-card-strong` and `.glass-tooltip` are different tiers: don't use
   `-strong` for tooltips/popovers; don't use the wrong tier for a new surface.
7. Canvas nodes inside React Flow's transformed viewport intentionally use the
   near-opaque `.node-card`, not glass.
8. ECharts tooltips must use translucent tint, `appendTo: 'body'`, and the
   `extraCssText` glass recipe; never `-webkit-backdrop-filter`.

**ECS implication:** the preview iframe must be treated as a real page for glass.
Do not put a transform, filter, or `backdrop-filter` on an ancestor inside the
preview document, and verify frost visually with a high-contrast background.
Adding a glass class or changing its opacity/blur is a guarded edit, not an
ordinary background-color tweak.

## 5. Component authoring conventions

### `cn()` is the merge point

`src/lib/utils.ts`:

```ts
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
```

Callers can pass `className` which is merged *last* and wins conflicts. Editing
the caller's `className` is therefore a valid usage-level override when the
component forwards it. Editing the component's own default string affects all
callers that did not override that property.

### `Button`: CVA base + variants + sizes

`src/components/ui/button.tsx` wraps `@base-ui/react/button` and defines
`buttonVariants = cva(base, { variants: { variant: { default, outline, secondary,
ghost, destructive, link }, size: { default, xs, sm, lg, icon, icon-xs,
icon-sm, icon-lg } }, defaultVariants: { variant: 'default', size: 'default' } })`.

The component sets `data-slot="button"` and applies
`cn(buttonVariants({ variant, size, className }))`.

**ECS implication:** selecting a primary `<Button>` in a screen gives three
possible edit sites: the caller's `className` (usage), the `default` variant's
base string in `buttonVariants` (definition), or an outer wrapper. The inspector
must label which one it will edit. Adding `px-4` to a button in a screen should
go to the call site; changing the built-in `h-8` should go to the CVA base or the
relevant size entry.

### `Card`: `data-slot` + subcomponents

`src/components/ui/card.tsx` composes `Card`, `CardHeader`, `CardTitle`,
`CardDescription`, `CardAction`, `CardContent`, `CardFooter`, each with
`data-slot="card*"`, `cn(...)`, and Tailwind utilities. Only 16 files use
`data-slot`; it helps recognize these primitives but cannot be the general
anchor mechanism.

### `TabBar`: shared component with inline state style

`src/components/ui/tab-bar.tsx` is the one tab strip. It has `variant: 'glass' |
'subtle'`, `leading`/`trailing` slots, drag reordering, and an inline active
style built from `rgb(var(--brand-rgb) / 0.20)` and `var(--brand-accent-rgb)`.
It is not a Tailwind-only component.

**ECS implication:** some properties live in a JS `style` object or are derived
from CSS variables. Codegen must be able to target an inline style only when the
value is genuinely dynamic; otherwise it should prefer classes and must not
flatten token-dependent active gradients into hard-coded colors.

### Frosted cards and tiles

Examples in the dashboard use literal class strings such as
`"relative flex min-w-0 flex-col overflow-hidden rounded-3xl glass-card p-4 md:p-5"`.
Those are the easiest and highest-value edit targets: literal Tailwind utilities
plus a custom glass class.

## 6. Typography, iconography, and motion rules

From the UI skill (treated as non-negotiable review rules):

- No whole-pixel interface text below 10px. Denser screens use fewer rows, not
  smaller type.
- No all-caps labels (except the few handled by explicit legacy classes) and no
  wide tracking (`tracking-widest`, `tracking-wider`, arbitrary wide tracking).
  Sentence case. Large display tracking is the only exception.
- `font-serif` is a trap: `--font-serif` resolves to the same system sans stack as
  `--font-sans`; use an explicit vendored display face or leave the default.
- Weight is not hierarchy: 400/500 for body and labels, 600 rare. Page titles use
  `font-medium`, not `font-semibold`/`bold`.
- Icons take the text role, not the accent; page-title icon tiles use
  `text-foreground/70`.
- Motion is named: no `transition-all`; use `transition-colors` or an explicit
  property list. Never animate width/height/top/left. No `hover:scale` on cards or
  buttons.

ECS's guardrail engine should flag these at edit time, with the narrow lawful
exceptions explainable and overridable only with a recorded reason.

## 7. Existing UI-engineering system: adjacent, not the same thing

Eclipse already has a substantial UI-engineering layer:

- `src/lib/ui-engineering/catalog.ts`: `UiComponentSpec` (registry id, display
  name, category, config schema, data sources, actions, layout, ownership) and
  `ComponentCatalog`.
- `widget-def.ts` / `widget-registry.ts`: `WidgetDefinition` contract with
  category, suggested sizes, config fields, data dependencies, and render hook.
- `blueprint.ts`: `UiBlueprint` wraps the existing `WorkspaceLayout` tree with
  identity, scope, revisions and strict validation. Blueprint data never executes
  code.
- `src/components/screens/ui-builder/`: navigator, component catalog, structural
  preview, properties inspector, revision history.
- `src/lib/dashboard/registry.tsx` + `generic-widgets.tsx`: registry-based widgets
  rendered through `renderDashboardWidget`.

That system answers "which registered widgets may I place on a page, and how are
they configured?" ECS answers a different question: "for this rendered element in
the real component source, what classes/tokens produced it, how do I change them,
and what source change should OpenCode apply?" ECS can **read** the widget catalog
to enrich its component browser (labels, categories, widget IDs, data sources)
without duplicating or replacing the runtime catalog.

## 8. Preview hazards specific to Eclipse

| Hazard | Why it matters | ECS response |
| --- | --- | --- |
| Server Components and `next/*` imports | A Vite harness cannot run async server components, route handlers, or Next server APIs. | MVP targets `"use client"` and pure presentational components; alias `next/navigation`, `next/link`, `next/image`, `next/dynamic` to harness shims. Flag server-only components as not previewable in the fixture adapter. |
| Heavy data dependencies | Screens fetch `/api/*`, use stores backed by localStorage, WebSockets, or stores hydrated from the backend. | Fixture scenarios seed the stores and intercept `fetch`; all fixture data is labelled `PREVIEW FIXTURE`. Never present fixture values as real market data. |
| ECharts canvas | The chart's bars/lines are pixels inside a `<canvas>`; there is no DOM node per series. | Chart adapter: select the chart card/container normally; expose chart-level controls (container typography/colors; palette tokens; tooltip recipe; legend/grid config) mapped to the ECharts option source. |
| Portaled overlays | Tooltips/dropdowns/dialogs are rendered at `document.body`, often only while open. | Scenario actions can "open" known overlays; the runtime tracks portals and anchors inside them. Floating-surface guardrails apply. |
| `.map()` lists | One JSX node can render dozens of DOM instances; editing it changes all of them. | Impact count; usage-only edits refused inside loops; definition edits show all affected instances. |
| Dynamic classes | Conditional classes, template strings, runtime-computed variants. | AST resolver handles literals, `cn()` literal args, CVA maps; everything else is refused with a source location and explanation. |
| Backdrop roots | Transform/filter on a preview wrapper silently breaks frosted glass. | Each device preview is a separate same-origin-free iframe with a clean document; scaling is applied only to the iframe element from the parent. Pixel-check glass in tests. |
| Next/Turbopack memory | Full app dev/build is heavy and currently OOM-prone under webpack on 16 GB. | Do not boot Next for MVP. Full-app adapter is optional, lazy, single-session, with explicit memory budget. |

## 9. Minimum Eclipse knowledge pack (inputs to ECS)

ECS should ship a versioned **Eclipse Design Pack** containing:

1. **Token recipes/semantics** — which tokens mean primary accent, surface,
   border, muted text, bullish/bearish; which Tailwind utilities use them.
2. **Surface recipes** — the glass tiers, allowed properties, alpha/blur bounds,
   portal/animation rules, and correct tier for each UI role.
3. **Guardrails** — typography, tracking, weight, motion, font-serif, glass,
   tab-building, raw-button rules; each with severity and narrow exceptions.
4. **Component knowledge** — known primitive families (`Button`, `Card`,
   `TabBar`, `Dialog`, `Sheet`, `Select`, `DropdownMenu`, `Input`, charts/tables
   and their adapters) and where their variant/definition source lives.
5. **Scenario templates** — default fixture scenarios for primitives, glass
   tiers, charts, tables, dashboard cards, sidebar and workbench panels.
6. **Mapping hints** — Tailwind utility ↔ semantic property mapping and
   conflict groups, including Eclipse's custom classes.

The pack is code-reviewed in ECS, keyed by Eclipse compatibility, and checked
against the indexed source. If `.glass-card` changes materially, ECS reports
"design pack may be stale" instead of silently enforcing old assumptions.
