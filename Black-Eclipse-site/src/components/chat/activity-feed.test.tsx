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

describe('ActivityFeed — change ownership', () => {
  it('attaches a change to the tool call that made it, not the read before it', () => {
    const html = renderToStaticMarkup(<ActivityFeed activities={activities} changes={changes} status="completed" />);
    const text = textOf(html);
    expect(text).toContain('const a = 1;');
    expect(text).toContain('const a = 2;');
    // One diff, not two: only the edit row owns it.
    expect(html.match(/data-slot="activity-diff"/g) ?? []).toHaveLength(1);
  });
});
