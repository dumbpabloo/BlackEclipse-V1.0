import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import type { ActivityItem, TurnChange } from '@/lib/agent/response-model';

import { ActivityFeed } from './activity-feed';

const activities: ActivityItem[] = [
  { id: 'call_1', kind: 'tool', name: 'write_file', label: 'Wrote', detail: 'src/app.ts', status: 'completed' },
  { id: 'call_2', kind: 'tool', name: 'code_edit', label: 'Editing', detail: 'src/app.ts', status: 'completed' },
];

const changes: TurnChange[] = [
  {
    path: 'src/app.ts',
    change: 'modified',
    additions: 1,
    deletions: 1,
    diff: '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;',
    toolCallIds: ['call_2'],
  },
];

function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, '');
}

describe('ActivityFeed — counts', () => {
  it('shows each group own size and counts actions, not model steps', () => {
    const item = (id: string, name: string): ActivityItem => ({
      id, kind: 'tool', name, label: name, status: 'completed',
    });
    const interleaved: ActivityItem[] = [
      item('s1', 'tool_search'),
      item('i1', 'tool_invoke'),
      item('s2', 'tool_search'),
      item('i2', 'tool_invoke'),
      item('i3', 'tool_invoke'),
      item('i4', 'tool_invoke'),
    ];
    const text = textOf(renderToStaticMarkup(<ActivityFeed activities={interleaved} status="completed" />));

    // 6 activity items, but they are actions (tool calls), not model steps.
    expect(text).toContain('6 actions');
    expect(text).not.toContain('6 steps');

    // Each Actions group prints its own length (1 then 3), not the run total.
    expect(text).toMatch(/Actions1/);
    expect(text).toMatch(/Actions3/);
  });
});

describe('ActivityFeed — live visibility', () => {
  it('shows every action while the run is working (no 3-row fold)', () => {
    // Regression: live turns folded all but the newest three rows behind
    // "N earlier actions", so a slow run looked stuck on "3 steps".
    const many: ActivityItem[] = Array.from({ length: 6 }, (_, i) => ({
      id: `call_${i}`,
      kind: 'tool',
      name: 'tool_invoke',
      label: `Step ${i + 1}`,
      status: i === 5 ? 'running' : 'completed',
    }));
    const text = textOf(renderToStaticMarkup(<ActivityFeed activities={many} status="tool_running" />));

    for (let i = 1; i <= 6; i += 1) expect(text).toContain(`Step ${i}`);
    expect(text).not.toMatch(/earlier action/);
  });
});

describe('ActivityFeed — layout', () => {
  it('spans the transcript column and carries no measure cap', () => {
    // A 74ch cap here detached each tool name from its duration and left the
    // pane's width unused (see components/chat/chat-layout.ts).
    const html = renderToStaticMarkup(<ActivityFeed activities={activities} status="completed" />);
    expect(html.startsWith('<div class="w-full')).toBe(true);
    expect(html).not.toContain('max-w-[74ch]');
  });
});

describe('ActivityFeed — change ownership', () => {
  it('attaches a change to the tool call that made it, not the read before it', () => {
    const html = renderToStaticMarkup(<ActivityFeed activities={activities} changes={changes} status="completed" />);
    const text = textOf(html);
    expect(text).toContain('const a = 1;');
    expect(text).toContain('const a = 2;');
    // One diff, not two: only the edit row owns it.
    expect(html.match(/data-slot="activity-diff"/g) ?? []).toHaveLength(1);
  });

  it('matches a legacy change by path across slash direction and ./ prefix', () => {
    const legacy: TurnChange[] = [{ ...changes[0], toolCallIds: undefined }];
    const winActivities: ActivityItem[] = [
      { ...activities[1], detail: './src\\app.ts' },
    ];
    const html = renderToStaticMarkup(
      <ActivityFeed activities={winActivities} changes={legacy} status="completed" />,
    );
    expect(html.match(/data-slot="activity-diff"/g) ?? []).toHaveLength(1);
    expect(textOf(html)).toContain('const a = 2;');
  });
});
