import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { AutomationList, EventList, FileTree, FileTreeRows, FilePreview, RunList } from './dock-panels';
import type { AutomationView } from '@/lib/harness/clients/automation-client';
import type { RunRecord } from '@/lib/harness/types';
import type { WorkspaceFile } from '@/lib/harness/clients/workspace-client';
import { buildFileTree } from '@/lib/canvas/file-tree';

function file(path: string, size = 100): WorkspaceFile {
  return { path, kind: 'file', size, mtime: 0, absolute: `C:/w/${path}` };
}

function run(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run_1',
    agentId: 'eclipse-agent',
    userId: null,
    status: 'completed',
    input: { query: 'Summarise Q3' } as RunRecord['input'],
    output: null,
    error: null,
    modelSteps: 3,
    toolCalls: 2,
    toolErrors: 0,
    promptTokens: 10,
    completionTokens: 20,
    totalTokens: 30,
    provider: 'openai',
    model: 'gpt-5',
    createdAt: '2026-11-29T10:00:00.000Z',
    updatedAt: '2026-11-29T10:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function automation(overrides: Partial<AutomationView> = {}): AutomationView {
  return {
    id: 'aut_1',
    name: 'Morning check',
    description: null,
    version: 1,
    state: 'active',
    trigger: {} as AutomationView['trigger'],
    condition: null,
    action: {} as AutomationView['action'],
    execution: {} as AutomationView['execution'],
    retry: {} as AutomationView['retry'],
    concurrency: {} as AutomationView['concurrency'],
    limits: {} as AutomationView['limits'],
    permissions: {} as AutomationView['permissions'],
    scopeId: null,
    tags: [],
    createdAt: '2026-11-29T10:00:00.000Z',
    updatedAt: '2026-11-29T10:00:00.000Z',
    lastRunAt: null,
    nextRunAt: '2026-11-30T09:00:00.000Z',
    consecutiveFailures: 0,
    breaker: 'closed' as AutomationView['breaker'],
    breakerOpenedAt: null,
    breakerResetBy: null,
    ...overrides,
  } as AutomationView;
}

describe('dock panels', () => {
  it('renders a folder tree with sizes, names and the selected file', () => {
    const html = renderToStaticMarkup(
      <FileTree files={[file('agent.md', 120), file('notes/q3.md', 2048)]} selected="notes/q3.md" />,
    );
    expect(html).toContain('agent.md');
    expect(html).toContain('120 B');
    expect(html).toContain('2.0 KB');
    expect(html).toContain('role="tree"');
    expect(html).toContain('role="treeitem"');
    expect(html).toContain('>notes<');
    expect(html).toContain('>q3.md<');
    expect(html).toContain('aria-expanded="true"');
  });

  it('hides a collapsed directory\'s descendants and reports it collapsed', () => {
    const nodes = buildFileTree([file('agent.md', 120), file('notes/q3.md', 2048)]);
    const html = renderToStaticMarkup(
      <FileTreeRows nodes={nodes} collapsed={new Set(['notes'])} onToggle={() => {}} onOpen={() => {}} />,
    );
    expect(html).toContain('>notes<');
    expect(html).not.toContain('q3.md');
    expect(html).not.toContain('2.0 KB');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('1'); // directory file count
  });

  it('indents nested rows so depth is visible', () => {
    const nodes = buildFileTree([file('data/prices/q3.csv', 10)]);
    const html = renderToStaticMarkup(
      <FileTreeRows nodes={nodes} collapsed={new Set()} onToggle={() => {}} onOpen={() => {}} />,
    );
    expect(html).toContain('padding-left:6px');
    expect(html).toContain('padding-left:18px');
    expect(html).toContain('padding-left:30px');
  });

  it('opens a file for inline editing with Save/Revert and unsaved state', () => {
    const html = renderToStaticMarkup(
      <FilePreview path="notes/plan.md" text="old body" truncated={false} onSave={async () => {}} />,
    );
    expect(html).toContain('aria-label="Edit notes/plan.md"');
    expect(html).toContain('<textarea');
    expect(html).toContain('old body');
    expect(html).toContain('>Save<');
    expect(html).toContain('>Revert<');
    // Nothing is dirty on first render, so both actions are disabled.
    expect(html.match(/disabled=""/g)?.length).toBe(2);
  });

  it('renders a truncated file read-only even when a save handler exists', () => {
    const html = renderToStaticMarkup(
      <FilePreview path="big.csv" text="a,b" truncated onSave={async () => {}} />,
    );
    expect(html).not.toContain('<textarea');
    expect(html).toContain('truncated - read-only');
    expect(html).not.toContain('>Save<');
  });

  it('renders a plain preview when no save handler is supplied', () => {
    const html = renderToStaticMarkup(<FilePreview path="agent.md" text="policy" truncated={false} />);
    expect(html).toContain('<pre');
    expect(html).toContain('policy');
    expect(html).not.toContain('<textarea');
  });

  it('explains an empty file list instead of showing a blank pane', () => {
    const html = renderToStaticMarkup(<FileTree files={[]} />);
    expect(html).toContain('no files yet');
  });

  it('renders a file preview and flags truncation', () => {
    const html = renderToStaticMarkup(
      <FilePreview path="notes/q3.md" text="# Q3\nRevenue grew." truncated />,
    );
    expect(html).toContain('# Q3');
    expect(html).toContain('truncated');
  });

  it('lists runs with an honest status and explains an empty history', () => {
    const withRuns = renderToStaticMarkup(
      <RunList runs={[run(), run({ id: 'run_2', status: 'failed', input: { query: 'Bad run' } as RunRecord['input'] })]} />,
    );
    expect(withRuns).toContain('Summarise Q3');
    expect(withRuns).toContain('Completed');
    expect(withRuns).toContain('Failed');
    expect(withRuns).toContain('3 steps');
    expect(renderToStaticMarkup(<RunList runs={[]} />)).toContain('No runs yet');
  });

  it('renders a transcript as ordered events and prompts for a selection', () => {
    const html = renderToStaticMarkup(
      <EventList events={[
        { id: 'e1', type: 'run.started', seq: 1, at: '2026-11-29T10:00:00Z', data: { agent: 'eclipse-agent' } },
        { id: 'e2', type: 'run.completed', seq: 2, at: '2026-11-29T10:00:01Z' },
      ]} />,
    );
    expect(html).toContain('run.started');
    expect(html).toContain('run.completed');
    expect(html).toContain('eclipse-agent');
    expect(renderToStaticMarkup(<EventList events={[]} />)).toContain('Choose a run');
  });

  it('lists automations with state and next run', () => {
    const html = renderToStaticMarkup(
      <AutomationList automations={[automation(), automation({ id: 'aut_2', name: 'Paused check', state: 'paused', nextRunAt: null })]} />,
    );
    expect(html).toContain('Morning check');
    expect(html).toContain('Active');
    expect(html).toContain('Paused check');
    expect(html).toContain('Paused');
    expect(html).toContain('No next run scheduled');
    expect(renderToStaticMarkup(<AutomationList automations={[]} />)).toContain('No automations yet');
  });
});
