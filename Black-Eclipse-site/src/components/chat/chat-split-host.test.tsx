import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { ChatSplitHost } from './chat-split-host';
import { normalizeSplit, type SplitKind } from '@/lib/desktop/split-layout';

const panes = [
  { tabId: 'a', title: 'Chat A' },
  { tabId: 'b', title: 'Chat B' },
  { tabId: 'c', title: 'Chat C' },
  { tabId: 'd', title: 'Chat D' },
];

function html(kind: SplitKind, ids: string[]): string {
  return renderToStaticMarkup(
    <ChatSplitHost
      split={normalizeSplit(kind, ids, ids[0])}
      panes={panes.filter((pane) => ids.includes(pane.tabId))}
      renderPane={(pane) => <div data-testid={`pane-${pane.tabId}`}>{pane.title}</div>}
      onResize={() => {}}
    />,
  );
}

describe('ChatSplitHost', () => {
  it('renders one section per pane and a draggable splitter', () => {
    const out = html('columns', ['a', 'b']);
    expect(out.match(/data-pane-tab=/g)).toHaveLength(2);
    expect(out).toContain('role="separator"');
  });

  it('stretches every pane section so its chat surface fills the slot', () => {
    // Regression: without flex-1 + h-full the section sized to its content and
    // the pane overflowed or collapsed instead of filling the split.
    const out = html('columns', ['a', 'b']);
    const section = (id: string) =>
      out.match(new RegExp(`data-pane-tab="${id}" class="([^"]*)"`))?.[1] ?? '';
    for (const id of ['a', 'b']) {
      expect(section(id)).toContain('flex-1');
      expect(section(id)).toContain('h-full');
      expect(section(id)).toContain('w-full');
    }
  });

  it('lays out rows with one splitter and grid with up to four panes', () => {
    const rows = html('rows', ['a', 'b']);
    expect(rows.match(/role="separator"/g)).toHaveLength(1);
    const grid = html('grid', ['a', 'b', 'c', 'd']);
    expect(grid.match(/data-pane-tab=/g)).toHaveLength(4);
    // Four panes fill both rows, so no cell spans the whole bottom row.
    expect(grid).not.toContain('col-span-2');
  });

  it('lets a third grid pane span the bottom row instead of leaving a dead cell', () => {
    const out = html('grid', ['a', 'b', 'c']);
    expect(out).toContain('col-span-2');
  });
});
