import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { ChatSplitHost } from './chat-split-host';
import { normalizeSplit, splitPane, singleLayout, type SplitState } from '@/lib/desktop/split-layout';

function html(layout: SplitState): string {
  return renderToStaticMarkup(
    <ChatSplitHost
      split={layout}
      renderPane={(tabId) => <div data-testid={`pane-${tabId}`}>{tabId}</div>}
      onResize={() => {}}
    />,
  );
}

describe('ChatSplitHost', () => {
  it('renders one section per pane and a draggable splitter', () => {
    const out = html(normalizeSplit('columns', ['a', 'b'], 'a'));
    expect(out.match(/data-pane-tab=/g)).toHaveLength(2);
    expect(out).toContain('role="separator"');
  });

  it('marks only the focused pane so the shell can restore its session', () => {
    const out = html(normalizeSplit('columns', ['a', 'b'], 'b'));
    expect(out.match(/data-pane-focused=""/g)).toHaveLength(1);
    expect(out).toMatch(/data-pane-tab="b"[^>]*data-pane-focused=""/);
  });

  it('stretches every pane section so its chat surface fills the slot', () => {
    // Regression: without flex-1 + h-full the section sized to its content and
    // the pane overflowed or collapsed instead of filling the split.
    const out = html(normalizeSplit('columns', ['a', 'b'], 'a'));
    const section = (id: string) =>
      out.match(new RegExp(`data-pane-tab="${id}"[^>]*class="([^"]*)"`))?.[1] ?? '';
    for (const id of ['a', 'b']) {
      expect(section(id)).toContain('flex-1');
      expect(section(id)).toContain('h-full');
      expect(section(id)).toContain('w-full');
    }
  });

  it('lays out rows with one splitter and grid with up to four panes', () => {
    const rows = html(normalizeSplit('rows', ['a', 'b'], 'a'));
    expect(rows.match(/role="separator"/g)).toHaveLength(1);
    const grid = html(normalizeSplit('grid', ['a', 'b', 'c', 'd'], 'a'));
    expect(grid.match(/data-pane-tab=/g)).toHaveLength(4);
    // Three split nodes (two columns + one row) each get a divider.
    expect(grid.match(/role="separator"/g)).toHaveLength(3);
  });

  it('renders nested splits with a divider per split node', () => {
    let layout = splitPane(singleLayout('a'), 'a', 'right', 'b');
    layout = splitPane(layout, 'b', 'bottom', 'c');
    const out = html(layout);
    expect(out.match(/data-pane-tab=/g)).toHaveLength(3);
    expect(out.match(/role="separator"/g)).toHaveLength(2);
    expect(out).toContain('data-pane-tab="a"');
    expect(out).toContain('data-pane-tab="b"');
    expect(out).toContain('data-pane-tab="c"');
  });
});
