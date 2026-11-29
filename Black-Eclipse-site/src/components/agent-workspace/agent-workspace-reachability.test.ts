import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { en } from '@/lib/i18n/dictionaries/en';

// The desktop Agent Workspace right rail was removed on 2026-11-28. The same
// component is still the PHONE bottom sheet, so these guards assert the current
// mount points instead of the retired desktop column.

function readShell(): string {
  const here = fileURLToPath(new URL('../screens/stock-chat.tsx', import.meta.url));
  return readFileSync(here, 'utf8');
}
function readTopBar(): string {
  const here = fileURLToPath(new URL('../layout/top-bar.tsx', import.meta.url));
  return readFileSync(here, 'utf8');
}

describe('Agent Workspace reachability', () => {
  it('is not mounted as a desktop rail', () => {
    expect(readShell()).not.toContain('<AgentWorkspace');
  });

  it('is still mounted in the phone bottom sheet', () => {
    const here = fileURLToPath(new URL('../layout/mobile-dock-host.tsx', import.meta.url));
    const mobile = readFileSync(here, 'utf8');
    expect(mobile).toContain('components/agent-workspace/workspace');
    expect(mobile).toContain('<AgentWorkspace');
  });

  it('keeps a phone toggle (hidden on desktop)', () => {
    expect(readTopBar()).toContain('AgentWorkspaceToggle');
  });

  it('feeds from the ONE existing chat stream (no second bus)', () => {
    const here = fileURLToPath(new URL('../../lib/agent/registry.ts', import.meta.url));
    const registry = readFileSync(here, 'utf8');
    expect(registry).toContain('ingestHarnessFrame');
  });

  it('scrolls the panel body so stacked context data is never clipped', () => {
    const here = fileURLToPath(new URL('./workspace.tsx', import.meta.url));
    const src = readFileSync(here, 'utf8');
    expect(src).toContain('overflow-y-auto');
  });
});

describe('Agent Workspace copy', () => {
  const KEYS = [
    'workspace.title',
    'workspace.empty',
    'workspace.panel.output',
    'workspace.panel.changes',
    'workspace.panel.permissions',
    'workspace.panel.history',
    'workspace.permission.approve',
    'workspace.permission.deny',
    'workspace.notAvailable',
  ] as const;

  it('declares every core label', () => {
    for (const key of KEYS) expect(en[key], key).toBeTruthy();
  });

  it('never names a mechanism in the user-facing labels', () => {
    const denylist = ['chain-of-thought', 'sandbox', 'worktree', 'argv', 'stderr'];
    for (const key of KEYS) {
      const text = (en[key] ?? '').toLowerCase();
      for (const word of denylist) expect(text, `${key} leaks ${word}`).not.toContain(word);
    }
  });
});
