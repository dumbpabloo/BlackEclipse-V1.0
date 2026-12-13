---
title: Workbench (right sidebar)
status: Current
last-verified: 2026-12-13
---

# Workbench (right sidebar)

The Workbench is the shell's **one right-side surface**. It is a real docked
column inside the main column, **below the tab header**, not a floating window
and not a second browser window. It opens from the title-bar `PanelRight`
button or **Ctrl+Alt+B** — there is no separate terminal button; the launcher's
Terminal view and the Ctrl/Cmd + ` chord cover it. The panel carries no card
background: a short half-height hairline on its left edge is what separates it
from the conversation, so chat behind it is not tinted.

## Shape

- Closed by default. `open`, `view`, and `width` persist in
  `localStorage` (`be_workbench_v1`).
- Width 320–760px, resizable from its left edge.
- The launcher is the default view: Review, Terminal, Open File, Browser, Side
  Question, Plugins, then a live **Background Tasks** group. Selecting a tool
  swaps the same pane; the header's back arrow returns to the launcher.
- The Investor Eye full-page view hides it without losing state.

## Code map

| Concern | File |
|---|---|
| Panel state + persistence | `src/lib/workbench/store.ts` |
| Background task aggregator | `src/lib/workbench/background-tasks.ts` |
| Shell column, header, resize, view switch | `src/components/workbench/workbench-sidebar.tsx` |
| Launcher menu + task preview | `src/components/workbench/launcher.tsx` |
| View metadata (labels, icons, order) | `src/components/workbench/views.ts` |
| Review | `review-panel.tsx` (reads `useWorkspaceStore` changes) |
| Terminal | `terminal-panel.tsx` (same xterm/process/port/runtime panels as the bottom dock) |
| Open File | `FilesPanel` from `components/screens/canvas/dock-panels.tsx` |
| Browser | `BrowserPanel` from `components/screens/canvas/browser-panel.tsx` |
| Side Question | `side-question-panel.tsx` (own session; shared run manager + transcript/composer) |
| Plugins | `plugins-panel.tsx` (`listPlugins()`; read-only inventory) |
| Background Tasks | `background-tasks-panel.tsx` |

Mount point: `src/components/screens/stock-chat.tsx` renders
`<WorkbenchSidebar />` inside the main column's content row, so it sits under
`DesktopTabBar`. `lazy-chrome.tsx` owns the dynamic import.

## Invariants

- **One right dock.** The old right-docked terminal column is gone; the
  terminal's `right` placement opens the Workbench Terminal view. Bottom and
  full-page terminal placements still exist as strips/overlays.
- **Review is real data.** It renders the Agent Workspace store, which the chat
  transport feeds globally through `ingestHarnessFrame`; it never re-derives
  diffs.
- **Background tasks are honest.** Sources are the conversation run manager,
  `listGoals()`, and `listJobs()` (jobs whose `lastRun.status === "running"`).
  An unavailable source contributes nothing; the panel shows an empty state,
  never a fabricated row.
- **No second agent loop.** Side Question reuses `useAgentRun`, `ChatHistory`
  and `ChatInput`; only its session id is private (`be_workbench_side_session_v1`).
- **The panel owns presentation only.** It never calls the runtime directly.

## Related docs

- `docs/agent-workspace.md` — the normalized run state Review reads.
- `docs/ARCHITECTURE.md` — shell layout and the global shortcut catalogue.
- `docs/NAVIGATION.md` — where to change the shell, a tab, or a shortcut.
