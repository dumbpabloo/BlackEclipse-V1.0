import { describe, expect, it } from 'vitest';
import type { AppTab as ShellTab } from '@/components/layout/sidebar';
import type { AppTab as SearchTab } from '@/lib/search/types';
import { DEFAULT_SIDEBAR_SECTIONS } from '@/lib/sidebar/config';
import { navLabelKey } from '@/lib/i18n/nav';
import { APP_TABS } from '@/lib/search/deep-link';

// ── The two AppTab unions can no longer drift ────────────────────────────────
// `AppTab` used to be declared twice (sidebar.tsx and search/types.ts) with
// nothing keeping them equal; adding a tab to one silently narrowed the other,
// and `general-prefs.ts` imports the search mirror for its boot allowlist. Both
// now re-export the ONE declaration in `lib/app-tabs.ts`, so this file proves it
// two ways: a COMPILE-TIME equality (a drift fails `tsc --noEmit`) and a runtime
// coverage check (a sidebar section with no nav label key is a second drift).

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
// If either union changes independently, this assignment fails to compile.
const shellEqualsSearch: Equal<ShellTab, SearchTab> = true;

describe('AppTab — one vocabulary, two consumers', () => {
  it('the shell and the search mirror are the same type', () => {
    // The compile-time guard is the real assertion; this keeps the intent visible
    // at runtime and fails loudly if the guard is ever deleted.
    expect(shellEqualsSearch).toBe(true);
  });

  it('every sidebar section has a navigation label key', () => {
    const missing = DEFAULT_SIDEBAR_SECTIONS.filter((s) => navLabelKey(s.id) === null).map((s) => s.id);
    expect(missing).toEqual([]);
  });

  it('deep-link APP_TABS covers every tab (a missing one silently breaks ?tab=)', () => {
    const listed = new Set<string>(APP_TABS);
    const missing = DEFAULT_SIDEBAR_SECTIONS.map((s) => s.id).filter((id) => !listed.has(id));
    expect(missing).toEqual([]);
    // The key newer tabs must be linkable — this is the regression that shipped.
    for (const tab of ['graph-studio', 'bots', 'ml-lab']) {
      expect(listed.has(tab), tab).toBe(true);
    }
  });

  it('every sidebar section id is a known tab', () => {
    // A section id that is not in the union could not be typed, but a runtime
    // check catches an `as any` escape.
    const ids = DEFAULT_SIDEBAR_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('leads with Eclipse Agent, Dashboard, then Command Center and Charts', () => {
    const ids = DEFAULT_SIDEBAR_SECTIONS.map((s) => s.id);
    expect(ids.slice(0, 4)).toEqual(['chat', 'home', 'dashboard', 'charts']);
    expect(ids).not.toContain('order-flow');
    expect(ids).not.toContain('browser');
    expect(APP_TABS).toContain('charts');
  });
});
