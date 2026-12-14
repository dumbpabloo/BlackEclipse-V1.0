---
title: Chat split view
status: Current
last-verified: 2026-12-13
owner: Desktop shell
scope: desktop tabs, pane layout, per-pane chat state
---

# Chat split view

Eclipse can show **1, 2 or up to 4 chats at once** inside one desktop window.
This is a *view* over the existing tabs, not a second chat implementation.

## The model

> **Tab = a document. Pane = a viewport onto a tab.**

- `src/lib/desktop/tabs.ts` still owns the tab instances (`page`, `mode`,
  `conversationId`).
- `src/lib/desktop/split-layout.ts` owns the pure layout rules: split, focus,
  assign, remove, reconcile and restore.
- `src/lib/desktop/tab-store.ts` is the one external store both the tab strip
  (`components/layout/desktop-tab-bar.tsx`) and the SPA shell
  (`components/screens/stock-chat.tsx`) read.
- `src/components/chat/chat-pane.tsx` is the extracted, self-contained chat
  surface. Each pane owns its own conversation-scoped hooks:
  `useAgentRun`, `useSession`, `useMessageQueue`, `useProjectBinding`,
  `useContextPicker`, quote/fork actions, goal watch and composer state.
- `src/components/chat/chat-split-host.tsx` turns the layout into a CSS grid
  and draws the resize splitters.

The shell still owns the transcript list and the ONE harness turn pipeline
(`addMessageToChat`, `runAgent`, delegation). Panes call into it through
callbacks, so a split chat runs the same code path as a single chat.

## Using it

- `Ctrl/Cmd-click` a tab to add it to the split selection; `Shift-click` selects
  a range (optional — the menu works on the tab you right-clicked).
- **Right-click a tab** and choose **Split right**, **Split down** or
  **Grid (up to 4)**. There is no always-visible split button.
- With no selection, the right-clicked tab is split with the next chat tab; if
  there is only one chat tab, a fresh chat is created for the second pane.
- Click a pane (or its tab) to focus it. Only the focused pane answers the `/`
  composer shortcut and owns the Agent Workspace projection.
- `×` in a pane header removes it from the split (its tab stays open).
  `⤢` shows that chat alone.
- Clicking a non-chat tab leaves split view; clicking a chat tab that is not a
  pane opens it in the focused pane.

## Invariants

- **Chat only.** Non-chat screens use global stores and are not safe to mount
  twice; `reconcileSplit` demotes any non-chat pane. A navigation away from Chat
  exits split.
- **No duplicate conversation in two panes.** Selecting a conversation that is
  already visible focuses its pane.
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
- Layout: `be_desktop_split_v1` (`kind`, `panes`, `focused`, `ratios`).
- Stored panes whose tab disappeared (or is no longer a chat) are pruned at
  boot; a layout with fewer than two live panes becomes `single`.

## Testing

- Pure layout rules: `src/lib/desktop/split-layout.test.ts`.
- Pane host structure/sizing: `src/components/chat/chat-split-host.test.tsx`.
- Tab rules: `src/lib/desktop/tabs.test.ts`.
- Manual desktop pass: split columns/rows/grid, stream in A while sending in B,
  independent queues/attachments/approvals, focus switching, close pane,
  unsplit, relaunch restore.
