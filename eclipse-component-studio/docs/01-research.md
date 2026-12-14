# 01 — Research: Tools, Libraries, and Architecture Options

**Accessed:** 2026-12-14. This is desk research plus direct inspection of the
Black Eclipse checkout. No benchmarks were run and no tool was installed.

## 1. The problem, stated precisely

ECS is not mainly a drawing tool. Two hard problems have to be solved together:

1. **Map a live DOM element back to the exact source decision that produced it**,
   and know whether a change affects this usage, the component definition, or a
   global token.
2. **Translate a visual edit into Eclipse-idiomatic code** — Tailwind v4
   utilities, `cn()`/CVA structure, theme tokens, and frosted-glass classes —
   without producing generic inline CSS or a second component library.

Everything else (properties panel, undo, screenshots) is comparatively well
understood. The research below therefore weights source mapping, edit scope,
preview architecture, and code generation most heavily.

## 2. Existing products and projects

| Tool | What it is | License / status | What to borrow | What does not fit |
| --- | --- | --- | --- | --- |
| **Feega** | Desktop app, VS Code extension, and `npx` editor. Runs your app, click an element, edit in a design panel, writes Tailwind classes or CSS to source. Supports React, Next.js, Vue, SvelteKit, and Astro. | Apache-2.0. Actively developed. | Closest product model. Compile-time source mapping; matching utility replacement (never `px-4 px-6`); refuse class strings built by expressions; design-token view; impact labels ("used in N places"); "this instance vs everywhere" via Detach; change list with diffs. | Writes directly into the project. Generic across frameworks. Its docs say Next.js tagging requires the default webpack dev server, not Turbopack. No Eclipse glass/token/guardrail knowledge, no OpenCode handoff bundle, no read-only guarantee. Forking brings a large multi-framework surface for little Eclipse-specific reuse. |
| **Onlook** | Open-source visual editor. Current `main` is an Electron desktop app that runs a project in a **git worktree**, shows the running app on a canvas, and lets Claude Code/Codex edit the worktree; v1 was a browser DOM-style editor. Stack: Electron, React 19, React Flow, Zustand, CodeMirror. | Apache-2.0. | Worktree/copy isolation as a safety pattern; Electron stack choices; "run the real app" fidelity goal. | Current product is agent-first, not inspector-first. No deterministic property-to-code compiler. Electron is heavier than needed here. |
| **Piny (Pinegrow)** | Commercial visual editor for client-rendered React on Vite, using Tailwind v4; also works inside Claude Code/Codex. Site lists Next.js as unsupported and the VS Code extension as deprecated. | Proprietary. | Breakpoint/state editing; component tree; "Target this element" for agents; agent-assisted setup. | Vite-only, no Next.js, proprietary, direct source writes. Validates the workflow but cannot be the base. |
| **Puck** | MIT React visual editor embedded into an app. You register components with fields; it edits a JSON data tree and renders it. | MIT. | Component registry/field schema ideas; same-origin iframe viewports; clean separation of editor UI and rendered components. | It edits a data tree, not arbitrary existing JSX. It cannot inspect or restyle a hand-written 646-file component codebase. Wrong abstraction level. |
| **Builder.io Visual Copilot + Mitosis** | Figma design → structured hierarchy → Mitosis compiler → code → fine-tuned LLM refinement. Mitosis compiles one component description to React/Vue/Svelte/etc. | Mitosis MIT; Visual Copilot hosted. | The layered pipeline: deterministic IR/compiler first, model refinement last. Also the idea of using existing components where possible. | Figma→code is a different source of truth. Mitosis is for cross-framework generation, not for patching an existing Next.js codebase. |
| **Storybook + Inspector addon** | Component workshop plus addons that inspect computed CSS and CSS variables of a story. | MIT ecosystem. | Isolated component scenarios; computed-style inspection; explicit states. | Storybook is a dev server for stories and does not generate source patches. Installing it in Eclipse would modify Eclipse. ECS should generate its own harness/scenarios outside the repo. |
| **VisBug (ProjectVisBug)** | Chrome extension for point-click-tinker visual page edits. | Apache-2.0; **archived 2026-09-15**. | Proof that direct manipulation is valuable; overlay/toolbar patterns. | Unmaintained; page-only edits; no source mapping or codegen. Do not depend on it. |
| **React Dev Inspector / code-inspector-plugin / xray** | Compile-time AST plugins inject source-location attributes; an inspector maps clicks to files. xray's README states React 19 removed `fiber._debugSource`, which broke runtime-only locators. | MIT. | Compile-time source attributes are the reliable route. `code-inspector-plugin` covers Vite, webpack, Turbopack, etc. | We need a stable anchor ID plus an AST-resolvable node, not just a file-open action. Also these tools are meant to be installed in the app; ECS must inject them only into its sandbox copy. |
| **Chrome DevTools Protocol (CDP)** | Browser automation/inspection protocol. CSS domain exposes matched styles and `forcePseudoState`; DOM, Overlay, and Page domains expose trees, highlight quads, screenshots. | Open protocol. | Powerful fallback for computed-style truth, forced `:hover`/`:focus`, and overlay geometry in Chromium. | Tauri uses WebView2 on Windows (CDP available with a debug port) but WKWebView/WebKitGTK on other platforms. Do not make the core architecture CDP-dependent. |
| **Agentation** | The visual feedback toolbar already installed in Eclipse's dev dependencies. | MIT. | Annotation UX and agent-facing context. | It creates feedback annotations for an agent; it is not a live design inspector or code generator. Adjacent, not a substitute. |

### Closest comparison: Feega vs ECS

Feega proves the core loop is practical: click → static source location → rewrite
Tailwind utility → diff. ECS should adopt that loop and then go further where
Eclipse needs it:

| Capability | Feega (general) | ECS (Eclipse-specific) |
| --- | --- | --- |
| Source editing | Writes the project directly | Generates a handoff/diff; never writes Eclipse |
| Next.js | Supports webpack dev; Turbopack not tagged per docs | Fixture harness does not need the Next dev server at all |
| Design system | Reads CSS variables / Tailwind `@theme` | Also understands Eclipse's TS theme tokens, glass recipe tiers, and guardrails |
| Component API | Handles common class attributes | Understands `cn()`, CVA variants, `data-slot`, Base UI wrappers, and caller-vs-definition scope |
| Output | File edits in place | OpenCode Markdown + unified diff + optional snippet, with source fingerprints and verification steps |
| Preview | Your running app | Isolated harness with labelled fixtures; optional full-app adapter later |
| AI | Bring your own agent beside the editor | Same, but optional and outside the deterministic compiler |

**Conclusion:** do not fork Feega or Onlook. Build a narrow ECS engine and UI,
borrowing interaction patterns and, if useful, small MIT building blocks such as
`code-inspector-plugin`. The Eclipse-specific design knowledge and handoff
compiler are the product, not the generic canvas.

## 3. Technical building blocks

| Concern | Candidate | Why / caveat |
| --- | --- | --- |
| Desktop shell | **Tauri 2**; Electron as fallback | Eclipse Desktop already uses Tauri 2 + WebView2 on Windows. Tauri is much lighter. Trade-off: WebView engine differs by OS; Windows-first avoids most of that. Electron would give one Chromium and easy CDP at the cost of memory. |
| Editor UI | React 19, Vite, TypeScript | Vite is not in Eclipse's app and stays out of its build. React 19 matches Eclipse. |
| UI primitives | **Base UI** (`@base-ui/react`) + CVA + `tailwind-merge` | Same primitives Eclipse uses; ECS should look like an Eclipse tool, not a generic dashboard. |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`, `@tailwindcss/node`) | Eclipse is on Tailwind 4.3.x. The Node API can compile a known candidate list to CSS, which is what preview needs. Tailwind scans source as plain text, so ECS must emit complete class names, never interpolated fragments. |
| Client state | Zustand + Immer | Same store patterns as Eclipse; suitable for undoable edit sessions. |
| Code view / diff | CodeMirror 6 (`@codemirror/merge`) or Monaco | Monaco is already an Eclipse dependency but is heavier. CodeMirror is lighter and enough for diffs/snippets. |
| Static analysis | **ts-morph** (TypeScript compiler API), Babel parser/traverse where JSX-specific | ts-morph is already present in Eclipse's `node_modules`; good for typed AST navigation and edits. A Babel plugin is still the simplest way to stamp anchors in the preview build. |
| CSS / tokens | PostCSS + `postcss-value-parser`; color parsing in OKLab/OKLCH | Eclipse uses both hex and `oklch()`, plus CSS variables with RGB triplet patterns. Need value normalization for token matching. |
| Class conflict resolution | `tailwind-merge` + project-aware config | Prevents `px-4 px-6` output and resolves conflicts that span utility groups. Must preserve custom classes such as `glass-card`, `group/card`, and Eclipse's custom utilities. |
| Code formatting | Prettier (or ts-morph printer + project style) | Output should read like hand-written Eclipse code. Keep edits minimal so formatting does not create noise. |
| Preview server | Vite programmatic server (`createServer`) | Fast transforms, HMR, aliases, React plugin + Babel anchor plugin, Tailwind Vite plugin. Runs against the sandbox copy. |
| Runtime source anchors | Custom Babel plugin in preview, or `code-inspector-plugin` | Babel plugin is tiny and gives us exactly the anchor shape we need. Evaluate code-inspector-plugin in Phase 0 if it reduces work. |
| Chart / canvas | ECharts is canvas-based | Cannot inspect sub-elements as DOM. Use a chart adapter: select the chart container plus semantic options (title, legend, grid, tooltip recipe, palette), and codegen into chart option files. |
| Test automation | Vitest (unit), Playwright (E2E, screenshot/parity tests) | Eclipse already uses both Vitest and Playwright. Golden screenshot comparison is how we prove "live preview == generated code". |
| Loopback control | Node HTTP/WebSocket server on `127.0.0.1`, random port, per-run token | Tauri sidecar supervision; Studio UI and preview use separate origins and a validated `postMessage` contract. No external network access. |

Version note: versions above are directional. Pin exact versions when
implementation starts; Tailwind in the current Eclipse install resolves to
4.3.0 and Node is 22.23.2.

## 4. What the research implies for the design

1. **Compile-time anchors, not fiber internals.** Libraries report that React 19
   removed the old debug-source fiber field. Anchors must be injected by the
   preview build and resolved against a static AST index. Fiber inspection can
   enrich component names, never be the source of truth.
2. **Preview and codegen must share one IR.** If preview is hand-written CSS and
   codegen is a separate Tailwind string builder, they will drift. One
   `DesignEdit` list should compile to both.
3. **Class edits, not overlay CSS.** Tailwind utilities are global and
   conflict-resolved. Live preview should mutate the element's actual utility
   classes in the sandbox and compile any new classes with Tailwind's compiler.
4. **Scope is a first-class UI concept.** Shared components, CVA variants, and
   `.map()` loops mean "this button" is often ambiguous. Show impact before edit;
   refuse ambiguous usage-only edits instead of guessing.
5. **Dynamic class expressions are a refusal case for automatic rewriting.**
   Feega refuses `cn()`/`clsx()` in its generic Tailwind mode; ECS cannot, because
   Eclipse uses `cn()` in 424 TSX files. We need a project-aware AST resolver for
   `cn()` literals and CVA configs, and an explicit "unsupported" path for the
   rest.
6. **A fixture harness is a feature, not a compromise.** It avoids Eclipse's
   heavy Next/Turbopack graph (the repo's own config notes a webpack compile OOM
   on a 16 GB machine), avoids starting Python/JDDS, and gives deterministic
   states. Full-app fidelity is a later adapter.
7. **Glass must be previewed in a real document.** `backdrop-filter` breaks under
   transformed/filtered/backdrop-root ancestors. The preview must render glass
   inside its own iframe document without a transformed wrapper, and parity
   tests must compare pixels, not only computed CSS.
8. **No model in the compiler.** Visual Copilot shows the value of a deterministic
   compiler with optional AI on top. ECS's output must be repeatable and
   testable; an LLM can later explain or suggest, never silently emit the patch.

## 5. Sources

All accessed 2026-12-14.

- Onlook architecture: https://docs.onlook.com/developers/architecture
- Onlook README / stack: https://github.com/onlook-dev/onlook/blob/main/README.md
- Onlook v1 desktop README: https://github.com/onlook-dev/desktop
- Feega README: https://github.com/andreabuttarelli/feega
- Feega Tailwind rules: https://docs.feega.app/styling/tailwind/
- Feega Next.js limits: https://docs.feega.app/frameworks/nextjs/
- Feega shared vs instance editing: https://docs.feega.app/editing/edit-shared-component-or-one-instance/
- Feega design system/tokens: https://docs.feega.app/editing/design-system/
- Feega AI agents: https://docs.feega.app/more/ai-agents
- Piny: https://getpiny.com/
- Puck editor docs: https://puckeditor.com/docs
- Builder.io Visual Copilot: https://builder.io/blog/figma-to-code-visual-copilot
- Mitosis: https://github.com/BuilderIO/mitosis
- Storybook Inspector addon: https://storybook.js.org/addons/storybook-addon-inspector
- VisBug archive notice: https://github.com/GoogleChromeLabs/ProjectVisBug
- react-dev-inspector compiler plugin docs: https://react-dev-inspector.zthxxx.me/docs/compiler-plugin
- xray (React 19 source mapping rationale): https://github.com/ivanstnsk/xray
- code-inspector: https://github.com/zh-lx/code-inspector
- Chrome DevTools Protocol CSS domain: https://chromedevtools.github.io/devtools-protocol/tot/CSS/
- Tailwind class detection: https://tailwindcss.com/docs/detecting-classes-in-source-files
- Tailwind v4 Node compiler usage (seen in `@tailwindcss/vite` source): https://github.com/tailwindlabs/tailwindcss/tree/main/packages/@tailwindcss-node
- ts-morph: https://ts-morph.com/
- Tauri debugging / WebView2: https://v2.tauri.app/develop/debug/
- Agentation: https://www.agentation.com/ (package present in Eclipse's `package.json`)
