---
title: Chat split view
status: Current
last-verified: 2026-01-02
owner: Desktop shell
scope: desktop tabs, pane layout, per-pane chat state
---

# Chat split view

Eclipse can show **1 or more chats at once** inside one desktop window, with any
pane splittable on any side. This is a *view* over the existing tabs, not a
second chat implementation.

## The model

> **Tab = a document. Pane = a viewport onto a tab.**

- `src/lib/desktop/tabs.ts` owns the tab instances (`page`, `mode`,
  `conversationId`).
- `src/lib/desktop/split-layout.ts` owns the pure **binary pane tree**:
  `LayoutNode = leaf(tabId) | split(axis, [child, child], [size0, size1])`.
  It owns split-from-side, move, assign, remove, per-divider resize, reconcile
  and v1→v2 stored-layout migration.
- `src/lib/desktop/tab-store.ts` is the one external store both the tab strip
  (`components/layout/desktop-tab-bar.tsx`) and the SPA shell
  (`components/screens/stock-chat.tsx`) read. It also exposes the drop actions
  (move tab, open conversation, open project chat, split with conversation).
- `src/lib/desktop/drag-session.ts` + `split-drop.ts` are the shared drag
  session (tab strip and sidebar history/projects) and pure drop-zone geometry
  (edges split, center opens in the pane).
- `src/components/chat/split-drop-overlay.tsx` paints the drop preview.
- `src/components/chat/chat-pane.tsx` is the extracted, self-contained chat
  surface. Each pane owns its own conversation-scoped hooks:
  `useAgentRun`, `useSession`, `useMessageQueue`, `useProjectBinding`,
  `useContextPicker`, quote/fork actions, goal watch and composer state.
- `src/components/chat/chat-split-host.tsx` renders the tree recursively as
  nested flex rows/columns and draws one resize splitter per split node.

The shell still owns the transcript list and the ONE harness turn pipeline
(`addMessageToChat`, `runAgent`, delegation). Panes call into it through
callbacks, so a split chat runs the same code path as a single chat.

## Using it

- **Drag a tab** onto a chat pane: hover its left/right/top/bottom quarter to
  split that pane on that side (a preview rectangle shows where it will land),
  or its center to move the tab into that pane's view. Dropping back on the tab
  strip's outer edges reorders tabs. Escape cancels the drag.
- **Drag a tab (or sidebar chat/project) onto another tab in the tab strip**:
  the middle of the target tab previews splitting with it — left half of the
  tab splits left, right half splits right — and dropping creates the split.
- **Drag a conversation from the sidebar history** onto a pane edge to split a
  new pane showing it, or onto the pane center to open it there. Dragging a
  conversation onto a project row still assigns it to that project.
- **Drag a project** from the sidebar onto a pane edge/center to open a new
  chat scoped to that project in a split pane (or that pane).
- **Right-click a tab** → **Split right**, **Split down**, **Grid**, or use
  **Split with…** to pick which other chat tab (or a new chat) goes on the
  side. Ctrl/Cmd-click / Shift-click multi-select still fills the partner.
- Click a pane (or its tab) to focus it. Only the focused pane answers the `/`
  composer shortcut and owns the Agent Workspace projection.
- Drag any divider to resize; each split node keeps its own ratio.
- `×` in a pane header removes it from the split (its tab stays open).
  `⤢` shows that chat alone.
- Clicking a non-chat tab leaves split view; clicking a chat tab that is not a
  pane opens it in the focused pane.

## Invariants

- **Chat only.** Non-chat screens use global stores and are not safe to mount
  twice; `reconcileSplit` demotes any non-chat pane and drops of non-chat tabs
  are refused. A navigation away from Chat exits split.
- **No duplicate tab or conversation in two panes.** A tab is a single leaf;
  dropping/selecting an already-visible conversation focuses its pane.
- **Bindings are per tab.** A pane that creates a conversation binds its tab;
  the store persists that binding (so a relaunch restores the same panes).
- **Focus is explicit.** `useAgentRun({ focus })` only calls
  `runManager.focus()` for the focused pane, so background streams cannot steal
  the workspace projection.
- **Queues are per conversation.** A pane drains only its own queued prompts,
  so its session controller flushes the right attachments.
- **Runs survive view changes.** Closing a pane or leaving split never cancels a
  live run; the run manager stays keyed by conversation.

## Persistence

- Tabs: `be_desktop_tabs_v2` (+ `_active`).
- Layout: `be_desktop_split_v2` (`{ version: 2, root, focused }`); legacy
  `be_desktop_split_v1` (`kind`/`panes`/`ratios`) is still read once and
  migrated into the tree.
- Stored panes whose tab disappeared (or is no longer a chat) are pruned at
  boot; a layout with fewer than two live panes becomes `single`.

## Testing

- Pure layout rules: `src/lib/desktop/split-layout.test.ts`.
- Drop-zone geometry: `src/lib/desktop/split-drop.test.ts`.
- Pane host structure/sizing: `src/components/chat/chat-split-host.test.tsx`.
- Tab rules: `src/lib/desktop/tabs.test.ts`.
- Manual desktop pass: drag tabs/chats/projects to each pane edge and center,
  nested split, resize every divider, stream in A while sending in B,
  independent queues/attachments/approvals, focus switching, close pane,
  unsplit, relaunch restore.
