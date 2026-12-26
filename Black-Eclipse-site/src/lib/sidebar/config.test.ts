import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSidebarConfig, loadSidebarConfig, saveSidebarConfig, shortcutTab, DEFAULT_SIDEBAR_SECTIONS, SIDEBAR_CONFIG_KEY, navGroupsFor, modeForTab, NAV_GROUPS, PANEL_MODES, isNavGroup, groupSidebarSections, sectionInNavMode, type NavGroup } from './config';

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  vi.stubGlobal('window', {});
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  });
});

describe('defaultSidebarConfig', () => {
  it('assigns unique F1..F12 in canonical section order', () => {
    const config = defaultSidebarConfig();
    expect(config.shortcutVersion).toBe(4);
    expect(config.shortcutsCustomized).toBe(false);
    // 12 shortcut slots exist; sections past the 12th get no default. This is
    // the explicit expected list â€” not a count derived from the source under
    // test â€” so adding/removing a section fails here on purpose.
    expect(config.sections.map((s) => s.shortcut)).toEqual([
      'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', '', '', '', '', '', ''
    ]);
    expect(config.sections.map((s) => s.id)).toEqual(DEFAULT_SIDEBAR_SECTIONS.map((s) => s.id));
  });
});

describe('persistence round-trip', () => {
  it('stamps shortcutVersion 4 on save and keeps an explicit custom key', () => {
    const config = defaultSidebarConfig();
    // Mirrors the Settings path: assigning a key marks the config customized.
    config.shortcutsCustomized = true;
    config.sections[2].shortcut = 'F11';
    saveSidebarConfig(config);
    const raw = JSON.parse(memory.get(SIDEBAR_CONFIG_KEY)!);
    expect(raw.shortcutVersion).toBe(4);
    const loaded = loadSidebarConfig();
    expect(loaded.sections[2].shortcut).toBe('F11');
    expect(loaded.shortcutsCustomized).toBe(true);
  });
});

describe('v1 migration', () => {
  it('adopts v2 function defaults for an untouched v1 default-order save', () => {
    const untouched = {
      sections: [
        { id: 'dashboard', enabled: true, shortcut: '' },
        { id: 'market-workspace', enabled: true, shortcut: '' },
        { id: 'chat', enabled: true, shortcut: '' },
        { id: 'discovery', enabled: true, shortcut: '' },
        { id: 'portfolio', enabled: true, shortcut: '' },
        { id: 'journal', enabled: true, shortcut: '' },
        { id: 'news', enabled: true, shortcut: '' },
        { id: 'heatmap', enabled: true, shortcut: '' },
        { id: 'economics', enabled: true, shortcut: '' },
        { id: 'alerts', enabled: true, shortcut: '' },
      ],
    };
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify(untouched));
    // The untouched v1 legacy-order save adopts the current function defaults
    // (only the first 12 get F1..F12). This is the explicit expected list, so a
    // change to the canonical section count fails here.
    expect(loadSidebarConfig().sections.map((s) => s.shortcut)).toEqual([
      'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', '', '', '', '', '', ''
    ]);
  });

  it('adopts v2 defaults for an untouched current-order v1 save', () => {
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify({ sections: DEFAULT_SIDEBAR_SECTIONS.map((s) => ({ id: s.id, enabled: true, shortcut: '' })) }));
    expect(loadSidebarConfig().sections[0].shortcut).toBe('F1');
  });

  it('preserves explicit shortcuts and None through the v1â†’v2 upgrade', () => {
    const custom = {
      sections: [
        { id: 'chat', enabled: true, shortcut: 'F3' },
        { id: 'dashboard', enabled: true, shortcut: '' },
        { id: 'alerts', enabled: true, shortcut: 'F12' },
        { id: 'journal', enabled: false, shortcut: 'F7' },
        { id: 'news', enabled: true, shortcut: '' },
        { id: 'heatmap', enabled: true, shortcut: '' },
        { id: 'economics', enabled: true, shortcut: '' },
        { id: 'discovery', enabled: true, shortcut: '' },
        { id: 'portfolio', enabled: true, shortcut: '' },
        { id: 'market-workspace', enabled: true, shortcut: '' },
      ],
    };
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify(custom));
    const loaded = loadSidebarConfig();
    const byId = new Map(loaded.sections.map((s) => [s.id, s]));
    expect(byId.get('chat')!.shortcut).toBe('F3');
    expect(byId.get('alerts')!.shortcut).toBe('F12');
    expect(byId.get('journal')!.shortcut).toBe('F7');
    expect(byId.get('journal')!.enabled).toBe(false);
    expect(byId.get('dashboard')!.shortcut).toBe('');
    expect(byId.get('investor-eye')!.shortcut).toBe('');
  });

  it('preserves a customized order untouched by the migration', () => {
    const reordered = {
      sections: [
        { id: 'alerts', enabled: true, shortcut: 'F1' },
        { id: 'chat', enabled: true, shortcut: '' },
        { id: 'dashboard', enabled: true, shortcut: '' },
        { id: 'market-workspace', enabled: true, shortcut: '' },
        { id: 'discovery', enabled: true, shortcut: '' },
        { id: 'portfolio', enabled: true, shortcut: '' },
        { id: 'journal', enabled: true, shortcut: '' },
        { id: 'news', enabled: true, shortcut: '' },
        { id: 'heatmap', enabled: true, shortcut: '' },
        { id: 'economics', enabled: true, shortcut: '' },
        { id: 'investor-eye', enabled: true, shortcut: '' },
      ],
    };
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify(reordered));
    const loaded = loadSidebarConfig();
    expect(loaded.sections[0]).toEqual({ id: 'alerts', enabled: true, shortcut: 'F1' });
    expect(loaded.shortcutVersion).toBe(4);
  });

  it('drops unknown and invalid entries instead of crashing', () => {
    const messy = {
      sections: [
        { id: 'retired-tab', enabled: true, shortcut: 'F5' },
        { id: 'chat', enabled: true, shortcut: 'F99' },
        { id: 'dashboard', enabled: true, shortcut: 'F2' },
      ],
    };
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify(messy));
    const loaded = loadSidebarConfig();
    expect(loaded.sections.slice(0, 3).map((s) => s.id)).toEqual(['chat', 'dashboard', 'home']);
    const byId = new Map(loaded.sections.map((s) => [s.id, s]));
    expect(byId.get('dashboard')!.shortcut).toBe('F2');
    expect(loaded.sections).toHaveLength(DEFAULT_SIDEBAR_SECTIONS.length);
  });

  it('appends newly shipped sections for a stored order that predates them', () => {
    const legacy = {
      shortcutVersion: 2,
      sections: DEFAULT_SIDEBAR_SECTIONS
        .filter((section) => section.id !== 'home' && section.id !== 'charts')
        .map((section, index) => ({
          id: section.id,
          enabled: true,
          shortcut: index < 12 ? `F${index + 1}` : '',
        })),
    };
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify(legacy));
    const loaded = loadSidebarConfig();
    const ids = loaded.sections.map((s) => s.id);
    expect(ids).toContain('home');
    expect(ids).toContain('charts');
    expect(ids).toHaveLength(DEFAULT_SIDEBAR_SECTIONS.length);
  });

  it('repairs a drifted default scheme so the menu reads F1..F12 in order', () => {
    // A pre-Dashboard-order save whose keys were shifted by one: slot 0 blank,
    // slots 1..12 carrying F1..F12. The user never customized anything.
    const drifted = {
      shortcutVersion: 2,
      sections: DEFAULT_SIDEBAR_SECTIONS.map((section, index) => ({
        id: section.id,
        enabled: true,
        shortcut: index >= 1 && index <= 12 ? `F${index}` : '',
      })),
    };
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify(drifted));
    const loaded = loadSidebarConfig();
    expect(loaded.sections.map((s) => s.shortcut)).toEqual([
      'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', '', '', '', '', '', ''
    ]);
    expect(loaded.shortcutsCustomized).toBe(false);
  });

  it('keeps the first binding and clears duplicate keys', () => {
    const duplicated = {
      shortcutVersion: 2,
      sections: [
        { id: 'chat', enabled: true, shortcut: 'F3' },
        { id: 'dashboard', enabled: true, shortcut: 'F3' },
      ],
    };
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify(duplicated));
    const loaded = loadSidebarConfig();
    const byId = new Map(loaded.sections.map((s) => [s.id, s]));
    expect(byId.get('chat')!.shortcut).toBe('F3');
    expect(byId.get('dashboard')!.shortcut).toBe('');
  });

  it('re-numbers the default scheme after an order change', () => {
    // A v3 default config with an item moved: keys follow the order, not the tab.
    const reordered = defaultSidebarConfig();
    const [first] = reordered.sections.splice(0, 1);
    reordered.sections.splice(3, 0, first);
    saveSidebarConfig(reordered);
    const loaded = loadSidebarConfig();
    expect(loaded.sections.slice(0, 4).map((s) => s.id)).toEqual(['home', 'dashboard', 'charts', 'chat']);
    expect(loaded.sections.slice(0, 4).map((s) => s.shortcut)).toEqual(['F1', 'F2', 'F3', 'F4']);
  });

  it('falls back to defaults on corrupted JSON', () => {
    memory.set(SIDEBAR_CONFIG_KEY, '{not json');
    const loaded = loadSidebarConfig();
    expect(loaded.shortcutVersion).toBe(4);
    expect(loaded.sections[0].shortcut).toBe('F1');
  });

  it('keeps a v2 save exactly as stored', () => {
    const v2 = { shortcutVersion: 2, sections: [{ id: 'chat', enabled: false, shortcut: 'F1' }] };
    memory.set(SIDEBAR_CONFIG_KEY, JSON.stringify(v2));
    const loaded = loadSidebarConfig();
    expect(loaded.sections[0]).toEqual({ id: 'chat', enabled: false, shortcut: 'F1' });
    expect(loaded.sections[1].id).toBe('home');
    expect(loaded.sections[2].id).toBe('dashboard');
    expect(loaded.sections[3].id).toBe('charts');
  });
});

describe('shortcutTab', () => {
  it('returns the first enabled section bound to the key code', () => {
    const config = defaultSidebarConfig();
    expect(shortcutTab(config, 'F1')).toBe('chat');
    // Every default shortcut now maps to a section; an unassigned code is null.
    expect(shortcutTab(config, 'F11')).not.toBeNull();
    expect(shortcutTab(config, '')).toBeNull();
    const disabled = { ...config, sections: config.sections.map((s) => (s.id === 'chat' ? { ...s, enabled: false } : s)) };
    expect(shortcutTab(disabled, 'F1')).toBeNull();
  });
});

describe('nav groups (Terminal / Agentic)', () => {
  it('splits market tools into Terminal and the agent surfaces into Agentic', () => {
    const byId = new Map(DEFAULT_SIDEBAR_SECTIONS.map((s) => [s.id, s]));
    expect(navGroupsFor(byId.get('dashboard')!)).toEqual(['terminal']);
    expect(navGroupsFor(byId.get('skills')!)).toEqual(['agentic']);
    expect(navGroupsFor(byId.get('memory')!)).toEqual(['agentic']);
  });

  it('lists ChatBot in both modes', () => {
    const chat = DEFAULT_SIDEBAR_SECTIONS.find((s) => s.id === 'chat')!;
    expect(navGroupsFor(chat)).toEqual(['terminal', 'agentic']);
  });

  it('maps a tab to its mode but never forces a switch for shared ChatBot', () => {
    expect(modeForTab('news')).toBe('terminal');
    expect(modeForTab('skills')).toBe('agentic');
    expect(modeForTab('memory')).toBe('agentic');
    expect(modeForTab('chat')).toBeNull();
  });

  it('keeps ChatBot, Skills, Eclipse Memory and Artifacts in the Agentic menu', () => {
    const agentic = DEFAULT_SIDEBAR_SECTIONS.filter((s) => navGroupsFor(s).includes('agentic')).map((s) => s.id);
    expect(agentic[0]).toBe('chat');
    expect(agentic.sort()).toEqual(['artifacts', 'chat', 'memory', 'skills']);
  });

  it('graph mode uses Overview as its one page, plus Tables', () => {
    const graph = DEFAULT_SIDEBAR_SECTIONS.find((s) => s.id === 'overview')!;
    expect(navGroupsFor(graph)).toEqual(['graph']);
    expect(modeForTab('overview')).toBe('graph');
    // The old `graph-studio` page is retired; Overview hosts the workspace.
    expect(DEFAULT_SIDEBAR_SECTIONS.some((s) => s.id === 'graph-studio')).toBe(false);
    const agentic = DEFAULT_SIDEBAR_SECTIONS.filter((s) => navGroupsFor(s).includes('agentic')).map((s) => s.id);
    expect(agentic).not.toContain('overview');
    const graphMode = DEFAULT_SIDEBAR_SECTIONS.filter((s) => navGroupsFor(s).includes('graph')).map((s) => s.id);
    expect(graphMode.sort()).toEqual(['overview', 'tables']);
  });

  it('NAV_GROUPS is the ONE mode list (persistence + panels read it)', () => {
    // Every group a section declares, plus the panel-only modes, must be listed.
    const used = new Set<string>();
    for (const section of DEFAULT_SIDEBAR_SECTIONS) {
      for (const group of navGroupsFor(section)) used.add(group);
    }
    expect([...used].filter((g) => !NAV_GROUPS.includes(g as never))).toEqual([]);
    for (const mode of PANEL_MODES) expect(NAV_GROUPS).toContain(mode);
    // And the validator accepts each of them (a dropped mode broke persistence).
    for (const mode of NAV_GROUPS) expect(isNavGroup(mode), mode).toBe(true);
    expect(isNavGroup('nope')).toBe(false);
    expect(isNavGroup(null)).toBe(false);
  });

  it('treats Bots as its own mode with no static nav section', () => {
    expect(modeForTab('bots')).toBe('bots');
    expect(DEFAULT_SIDEBAR_SECTIONS.some((s) => s.id === 'bots')).toBe(false);
  });
});

describe('job-based sidebar groups', () => {
  type GroupMode = Exclude<NavGroup, 'bots'>;
  // A non-bots mode shows its own sections plus the shared ChatBot item
  // (Eclipse Agent leads every non-bots menu).
  const idsForMode = (mode: GroupMode) =>
    DEFAULT_SIDEBAR_SECTIONS
      .filter((s) => sectionInNavMode(s, mode))
      .map((s) => ({ id: s.id }));

  it('shows Eclipse Agent first in Terminal, Agentic and Workflows menus', () => {
    for (const mode of ['terminal', 'agentic', 'graph'] as const) {
      const groups = groupSidebarSections(idsForMode(mode), mode);
      expect(groups[0]?.items[0]?.id, mode).toBe('chat');
    }
    expect(DEFAULT_SIDEBAR_SECTIONS.filter((s) => sectionInNavMode(s, 'bots'))).toEqual([]);
  });

  it('assigns every visible section to exactly one group in every non-bots mode', () => {
    for (const mode of ['terminal', 'agentic', 'graph'] as const) {
      const items = idsForMode(mode);
      const groups = groupSidebarSections(items, mode);
      expect(groups.some((g) => g.id === 'more'), `${mode} has ungrouped sections`).toBe(false);
      const groupedIds = groups.flatMap((g) => g.items.map((i) => i.id));
      expect(groupedIds.slice().sort()).toEqual(items.map((i) => i.id).sort());
      expect(new Set(groupedIds).size).toBe(items.length);
    }
  });

  it('keeps Markets → Research → Operate order and the saved order inside each group', () => {
    const items = ['journal', 'charts', 'alerts', 'home', 'portfolio'].map((id) => ({ id: id as never }));
    const groups = groupSidebarSections(items, 'terminal');
    expect(groups.map((g) => g.id)).toEqual(['markets', 'research', 'operate']);
    // The user's saved order wins inside a group (charts before home, journal before portfolio).
    expect(groups[0].items.map((i) => i.id)).toEqual(['charts', 'home']);
    expect(groups[1].items.map((i) => i.id)).toEqual(['journal', 'portfolio']);
    expect(groups[2].items.map((i) => i.id)).toEqual(['alerts']);
  });

  it('omits empty groups and never drops a future unassigned section', () => {
    const groups = groupSidebarSections(
      [{ id: 'charts' as never }, { id: 'not-grouped' as never }],
      'terminal',
    );
    expect(groups.map((g) => g.id)).toEqual(['markets', 'more']);
    expect(groups[1].items.map((i) => i.id)).toEqual(['not-grouped']);
    // A section that does not belong to the mode still is not dropped; an empty list yields no groups.
    expect(groupSidebarSections([{ id: 'not-grouped' as never }], 'graph').map((g) => g.id)).toEqual(['more']);
    expect(groupSidebarSections([{ id: 'chat' as never }], 'graph').map((g) => g.id)).toEqual(['workspace']);
    expect(groupSidebarSections([], 'graph')).toEqual([]);
  });
});


