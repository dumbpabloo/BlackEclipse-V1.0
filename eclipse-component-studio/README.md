# Eclipse Component Studio — Planning Package

**Status:** Planning complete; implementation has **not** started.
**Date:** 2026-12-14
**Scope of this folder:** research and implementation planning only. No application code.

Eclipse Component Studio (ECS) is a standalone desktop design inspector/editor for
Black Eclipse's UI. It opens an Eclipse checkout, renders real Eclipse components
from that checkout, lets you select any element and change its design properties
with live feedback, and produces a copy-ready handoff for OpenCode. It never edits
the Eclipse repository itself.

## Documents

| Document | What it answers |
| --- | --- |
| [01-research.md](docs/01-research.md) | What already exists, what is worth reusing, and what gap ECS fills |
| [02-eclipse-ui-profile.md](docs/02-eclipse-ui-profile.md) | What ECS must understand about Eclipse's actual UI system and conventions |
| [03-implementation-plan.md](docs/03-implementation-plan.md) | Architecture, inspection, editing, live preview, code generation, workflow, phases, tests, risks |
| [04-opencode-handoff-example.md](docs/04-opencode-handoff-example.md) | What the generated OpenCode handoff is intended to look like |

## Recommendation in one page

**Build ECS as a slim, purpose-built editor rather than forking Onlook, Feega, or
Puck.** Those tools validate the interaction model, but none of them understand
Eclipse's frosted-glass recipes, theme tokens, `cn()`/CVA component patterns, or
the requirement to hand off source-fingerprinted changes to OpenCode without
touching Eclipse.

The proposed shape:

- **Desktop shell:** Tauri 2 (reuses the stack Eclipse Desktop already proves and
  is far lighter than Electron). Windows/WebView2 first; other platforms can
  follow.
- **Editor UI:** React 19 + Vite + TypeScript + Tailwind CSS v4 + Base UI +
  Zustand + CodeMirror 6, styled with Eclipse's own dark-glass language.
- **Local engine:** Node 22 sidecar. It indexes the Eclipse checkout read-only,
  owns edit sessions, compiles preview CSS and generates source patches. It
  listens on loopback with an ephemeral port and a per-run token.
- **Preview:** an isolated Vite **fixture harness** that imports the real Eclipse
  components and `globals.css` from a disposable sandbox copy. No Next.js server,
  Python runtime, database, or backend is started. Selected screens and components
  render with clearly labelled preview fixtures.
- **Inspection:** compile-time source anchors injected only into the sandbox
  harness, resolved against a static TypeScript/CSS index. No production build
  changes, no reliance on React internals, no `data-ecs-*` attributes in generated
  code.
- **Edit model:** a semantic `DesignEdit` list compiled twice — once to live
  preview, once to an AST patch. Visual changes are previewed by swapping the
  element's resolved utility classes (plus token variables / text where relevant),
  not by layering approximate inline CSS over the page.
- **Code generation:** deterministic `ts-morph`/Babel edits using Eclipse
  conventions, checked by an Eclipse guardrail engine, emitted as OpenCode
  Markdown + optional unified diff. No LLM is in the core compile path.
- **Integration:** copy → paste into OpenCode → OpenCode applies → user runs the
  normal checks → Studio re-indexes. Optionally a read-only MCP surface can expose
  the current selection/handoff later.
- **Hard guarantee:** ECS opens the Eclipse repository read-only. It writes only
  to its own app-data directory. There is no "apply to repo" button in scope.

## Decisions I recommend (and will proceed with unless overridden)

| # | Decision | Recommendation | Why |
| --- | --- | --- | --- |
| D1 | Desktop shell | Tauri 2, Windows first | Low memory, Rust/JS stack already in the repo; preview consistency via WebView2 on the primary platform |
| D2 | MVP preview | Isolated Vite fixture harness importing real Eclipse source | Fast, controlled, no Python/DB/Next graph; full Next-app adapter is a later phase |
| D3 | Write policy | Clipboard handoff only; never write the Eclipse repo | Matches "copy and paste into OpenCode" and the separate-app requirement |
| D4 | MVP edit scope | Styles, tokens, and literal copy; structure/variant-default edits later | Covers the requested design panel without pretending to be a page builder |
| D5 | Code generation | Deterministic AST compiler; LLM optional and never authoritative | Clean, repeatable output that OpenCode and tests can verify |

## First step after approval

Run a **Phase 0 feasibility spike** (3–5 days): render five real Eclipse
components in a Vite fixture harness (`Button`, `Card`, `TabBar`, a glass tier,
and one chart/table widget), select them via compile-time anchors, change a
Tailwind property live, generate a `cn()`/CVA-aware patch, and prove the Eclipse
checkout's hashes are unchanged. Exit criteria are in
[03-implementation-plan.md §11](docs/03-implementation-plan.md#11-delivery-phases-and-exit-gates).

## Documentation rule for this folder

This folder is outside `Black-Eclipse-site/`. ECS has its own docs because it is
a separate application. When implementation starts, it should live under
`eclipse-component-studio/` with its own `docs/`, tests, and changelog; Eclipse's
canonical docs remain untouched except for a pointer to the separate application.
