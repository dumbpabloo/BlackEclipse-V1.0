import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import type { ActivityItem, TurnChange } from '@/lib/agent/response-model';

import { ActivityItemRow } from './activity-item';

const item: ActivityItem = {
  id: 'call_1',
  kind: 'tool',
  name: 'code_edit',
  label: 'Editing',
  detail: 'src/app.ts',
  status: 'completed',
  durationMs: 42,
};

const change: TurnChange = {
  path: 'src/app.ts',
  change: 'modified',
  additions: 1,
  deletions: 1,
  diff: '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;',
  toolCallIds: ['call_1'],
  diagnostics: {
    errors: 1,
    warnings: 0,
    count: 1,
    items: [{ severity: 'error', line: 1, column: 7, message: 'Type error' }],
  },
};

describe('ActivityItemRow — inline change', () => {
  it('opens a file edit with its diff, counts and diagnostics', () => {
    const html = renderToStaticMarkup(<ActivityItemRow item={item} change={change} />);
    // Syntax tokens split the line into spans; compare the text, not the markup.
    const text = html.replace(/<[^>]+>/g, '');
    expect(text).toContain('src/app.ts');
    expect(text).toContain('+1');
    expect(text).toContain('−1');
    expect(text).toContain('const a = 1;'); // the removed line
    expect(text).toContain('const a = 2;'); // the added line
    expect(text).toContain('1 error');
    expect(text).toContain('Type error');
  });

  it('keeps the counts but hides the code when diffs are turned off', () => {
    const html = renderToStaticMarkup(
      <ActivityItemRow item={item} change={change} showDiffs={false} />,
    );
    expect(html).toContain('+1');
    expect(html).toContain('1 error');
    expect(html).not.toContain('const a = 2;');
    expect(html).not.toContain('activity-diff');
  });

  it('renders an ordinary step with no change as a single line', () => {
    const html = renderToStaticMarkup(
      <ActivityItemRow
        item={{ id: 'call_2', kind: 'tool', name: 'read_file', label: 'Reading', detail: 'src/app.ts', status: 'completed' }}
      />,
    );
    expect(html).toContain('src/app.ts');
    expect(html).not.toContain('activity-diff');
  });
});
