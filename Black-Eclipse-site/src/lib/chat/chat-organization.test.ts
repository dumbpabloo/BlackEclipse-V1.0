import { describe, expect, it } from 'vitest';
import {
  buildChatHistoryView,
  buildFolderTree,
  collectTags,
  dateBucket,
  filterConversations,
  flattenFolderTree,
  folderSubtreeIds,
  groupConversations,
  groupConversationsByDate,
  groupConversationsByProject,
  inScope,
  loadFolders,
  matchesQuery,
  mergeConversations,
  mostRecentConversation,
  normalizeConversation,
  normalizeConversations,
  normalizeFolders,
  projectSubtreeIds,
  saveConversationsCache,
  saveFolders,
  scoreConversation,
  searchConversations,
  sortConversations,
  wouldCycle,
  wouldProjectCycle,
  type ChatFolder,
  type Conversation,
} from './chat-organization';

function conv(partial: Partial<Conversation> & { id: string }): Conversation {
  return {
    title: partial.id,
    messages: [],
    timestamp: 0,
    ...partial,
    createdAt: partial.createdAt ?? partial.timestamp ?? 0,
  };
}

const memStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
};

describe('normalizeConversation', () => {
  it('drops rows without an id', () => {
    expect(normalizeConversation(null)).toBeNull();
    expect(normalizeConversation({ title: 'x' })).toBeNull();
  });

  it('backfills createdAt and defaults organization fields', () => {
    expect(normalizeConversation({ id: 'a', title: 'A', messages: [], timestamp: 123 })).toEqual({
      id: 'a',
      title: 'A',
      messages: [],
      timestamp: 123,
      createdAt: 123,
      folderId: null,
      color: null,
      pinned: false,
      tags: [],
      archivedAt: null,
      deletedAt: null,
    });
  });

  it('preserves and normalises tags, archive and trash stamps', () => {
    const c = normalizeConversation({
      id: 'a',
      title: 'A',
      messages: [],
      timestamp: 5,
      tags: ['  Earnings ', 'earnings', 'MACRO', 42],
      archivedAt: 10,
      deletedAt: 20,
    });
    expect(c?.tags).toEqual(['earnings', 'macro']);
    expect(c).toMatchObject({ archivedAt: 10, deletedAt: 20 });
  });

  it('filters malformed messages and drops unusable rows', () => {
    expect(normalizeConversation({ id: 'a', messages: [{ id: 'm', role: 'user', content: 'x' }, { nope: true }, 'junk'] })?.messages).toHaveLength(1);
    expect(normalizeConversations([{ id: 'a' }, {}, null, { id: 'b' }])).toHaveLength(2);
    expect(normalizeConversations('nope')).toEqual([]);
  });

  it('keeps the server message count of a metadata-only row', () => {
    expect(normalizeConversation({ id: 'a', messages: [], messageCount: 12 })?.messageCount).toBe(12);
  });
});

describe('scope & tags', () => {
  it('inScope splits active/archived/trash', () => {
    expect(inScope(conv({ id: 'a' }), 'active')).toBe(true);
    expect(inScope(conv({ id: 'a', archivedAt: 1 }), 'active')).toBe(false);
    expect(inScope(conv({ id: 'a', archivedAt: 1 }), 'archived')).toBe(true);
    expect(inScope(conv({ id: 'a', deletedAt: 1 }), 'archived')).toBe(false);
    expect(inScope(conv({ id: 'a', deletedAt: 1 }), 'trash')).toBe(true);
  });

  it('collectTags de-duplicates and sorts', () => {
    expect(collectTags([conv({ id: 'a', tags: ['macro', 'earnings'] }), conv({ id: 'b', tags: ['earnings'] })])).toEqual(['earnings', 'macro']);
  });
});

describe('search', () => {
  const c = conv({
    id: 'a',
    title: 'Tesla earnings',
    messages: [{ id: 'm', role: 'user', content: 'What about Nvidia and its data center revenue?' }],
    tags: ['ev'],
  });

  it('matches title, body and tags case-insensitively', () => {
    expect(matchesQuery(c, 'tesla')).toBe(true);
    expect(matchesQuery(c, 'nvidia')).toBe(true);
    expect(matchesQuery(c, 'ev')).toBe(true);
    expect(matchesQuery(c, 'nothing')).toBe(false);
  });

  it('requires every token (AND semantics)', () => {
    expect(matchesQuery(c, 'tesla nvidia')).toBe(true);
    expect(matchesQuery(c, 'tesla apple')).toBe(false);
  });

  it('ranks title hits above body hits', () => {
    const titleHit = conv({ id: '1', title: 'gold outlook' });
    const bodyHit = conv({ id: '2', title: 'misc', messages: [{ id: 'm', role: 'user', content: 'gold is up' }] });
    const ranked = searchConversations([bodyHit, titleHit], 'gold');
    expect(ranked.map((h) => h.conversation.id)).toEqual(['1', '2']);
  });

  it('produces a body snippet around the match', () => {
    const hit = scoreConversation(c, 'nvidia');
    expect(hit?.snippet).toContain('Nvidia');
  });

  it('empty query matches everything', () => {
    expect(filterConversations([c], '  ')).toEqual([c]);
  });
});

describe('sortConversations', () => {
  const a = conv({ id: 'a', title: 'Bravo', timestamp: 1 });
  const b = conv({ id: 'b', title: 'Alpha', timestamp: 3 });
  const p = conv({ id: 'p', title: 'Zulu', timestamp: 2, pinned: true });

  it('pins first then sorts by recency / alpha / created', () => {
    expect(sortConversations([a, b, p], 'recent').map((c) => c.id)).toEqual(['p', 'b', 'a']);
    expect(sortConversations([a, b], 'alpha').map((c) => c.id)).toEqual(['b', 'a']);
  });
});

describe('folder tree', () => {
  const folders: ChatFolder[] = [
    { id: 'root', name: 'Research', color: '#000', order: 0 },
    { id: 'child', name: 'Energy', color: '#000', parentId: 'root', order: 0 },
    { id: 'root2', name: 'Archive', color: '#000', order: 1 },
  ];

  it('builds and flattens a forest pre-order with depth', () => {
    const flat = flattenFolderTree(buildFolderTree(folders));
    expect(flat.map((n) => [n.folder.id, n.depth])).toEqual([['root', 0], ['child', 1], ['root2', 0]]);
  });

  it('detects cycles', () => {
    expect(wouldCycle(folders, 'root', 'child')).toBe(true);
    expect(wouldCycle(folders, 'child', 'root2')).toBe(false);
  });

  it('treats a cyclic parent as a root rather than losing the folder', () => {
    const cyclic: ChatFolder[] = [
      { id: 'a', name: 'A', color: '#000', parentId: 'b' },
      { id: 'b', name: 'B', color: '#000', parentId: 'a' },
    ];
    const flat = flattenFolderTree(buildFolderTree(cyclic));
    expect(flat.map((n) => n.folder.id).sort()).toEqual(['a', 'b']);
  });

  it('lists a subtree', () => {
    expect(folderSubtreeIds(folders, 'root').sort()).toEqual(['child', 'root']);
  });
});

describe('groupConversations', () => {
  const folders: ChatFolder[] = [
    { id: 'f1', name: 'Research', color: '#000', order: 0 },
    { id: 'f2', name: 'Empty', color: '#000', order: 1 },
  ];

  it('keeps empty folders and nests by depth', () => {
    const groups = groupConversations(
      [conv({ id: 'a', folderId: 'f1' }), conv({ id: 'b', folderId: 'gone' }), conv({ id: 'c' })],
      folders,
    );
    expect(groups.map((g) => [g.folder?.id ?? null, g.depth])).toEqual([['f1', 0], ['f2', 0], [null, 0]]);
    expect(groups[1].conversations).toEqual([]);
    expect(groups[2].conversations.map((c) => c.id)).toEqual(['b', 'c']);
  });
});

describe('mostRecentConversation', () => {
  it('picks the latest last-activity chat, skipping archived/trashed', () => {
    const data = [
      conv({ id: 'first', timestamp: 100 }),
      conv({ id: 'newer', timestamp: 300 }),
      conv({ id: 'archived', timestamp: 999, archivedAt: 1000 }),
      conv({ id: 'trashed', timestamp: 888, deletedAt: 1000 }),
    ];
    expect(mostRecentConversation(data)?.id).toBe('newer');
  });

  it('returns null when nothing is active', () => {
    expect(mostRecentConversation([conv({ id: 'a', archivedAt: 1 })])).toBeNull();
    expect(mostRecentConversation([])).toBeNull();
  });
});

describe('date grouping', () => {
  const DAY = 86_400_000;
  const now = new Date(2026, 0, 15, 12, 0, 0).getTime(); // Thu 15 Jan 2026, noon

  it('buckets by whole calendar days from now', () => {
    expect(dateBucket(now, now)).toBe('today');
    expect(dateBucket(now - 3 * 60 * 60 * 1000, now)).toBe('today');
    expect(dateBucket(now - DAY, now)).toBe('yesterday');
    expect(dateBucket(now - 4 * DAY, now)).toBe('week');
    expect(dateBucket(now - 14 * DAY, now)).toBe('month');
    expect(dateBucket(now - 90 * DAY, now)).toBe('older');
    expect(dateBucket(now + DAY, now)).toBe('today'); // future reads as today
  });

  it('groups in fixed order and drops empty buckets', () => {
    const groups = groupConversationsByDate(
      [
        conv({ id: 'a', timestamp: now }),
        conv({ id: 'b', timestamp: now - DAY }),
        conv({ id: 'c', timestamp: now - 20 * DAY }),
      ],
      now,
    );
    expect(groups.map((g) => g.bucket)).toEqual(['today', 'yesterday', 'month']);
    expect(groups[0].folder).toBeNull();
    expect(groups[1].conversations.map((c) => c.id)).toEqual(['b']);
  });

  it('buildChatHistoryView groups by date when asked, keeping pinned separate', () => {
    const realNow = Date.now();
    const data = [
      conv({ id: 'p', pinned: true, timestamp: realNow }),
      conv({ id: 'a', timestamp: realNow }),
      conv({ id: 'b', timestamp: realNow - 20 * DAY }),
    ];
    const view = buildChatHistoryView(data, [], { groupBy: 'date', sort: 'recent' });
    expect(view.pinned.map((c) => c.id)).toEqual(['p']);
    expect(view.groups.every((g) => g.folder === null && g.bucket)).toBe(true);
    expect(view.groups.map((g) => g.bucket)).toEqual(['today', 'month']);
  });
});

describe('buildChatHistoryView', () => {
  const folders: ChatFolder[] = [{ id: 'f1', name: 'Research', color: '#000' }];

  it('splits pinned out of folder groups', () => {
    const view = buildChatHistoryView([conv({ id: 'a', folderId: 'f1' }), conv({ id: 'p', pinned: true })], folders);
    expect(view.pinned.map((c) => c.id)).toEqual(['p']);
    expect(view.groups[0].conversations.map((c) => c.id)).toEqual(['a']);
  });

  it('flattens into a single group while searching', () => {
    const view = buildChatHistoryView(
      [conv({ id: 'a', title: 'alpha', folderId: 'f1' }), conv({ id: 'b', title: 'beta' })],
      folders,
      { query: 'beta' },
    );
    expect(view.pinned).toEqual([]);
    expect(view.groups).toHaveLength(1);
    expect(view.groups[0].folder).toBeNull();
    expect(view.groups[0].conversations.map((c) => c.id)).toEqual(['b']);
  });

  it('flattens archive/trash scope and filters by tag', () => {
    const data = [conv({ id: 'x', archivedAt: 1, tags: ['macro'] }), conv({ id: 'y' })];
    const archived = buildChatHistoryView(data, folders, { scope: 'archived' });
    expect(archived.groups[0].conversations.map((c) => c.id)).toEqual(['x']);
    const tagged = buildChatHistoryView([...data, conv({ id: 'z', tags: ['macro'] })], folders, { tag: 'macro' });
    // 'x' is archived, so it is out of the active scope; only 'z' matches.
    expect(tagged.matches).toBe(1);
  });
});

describe('storage', () => {
  it('round-trips folders and tolerates junk', () => {
    const s = memStorage();
    const folders: ChatFolder[] = [{ id: 'f1', name: 'Research', color: '#3b82f6', parentId: 'root', order: 2 }];
    saveFolders(s, folders);
    expect(loadFolders(s)).toEqual(folders);
    s.setItem('chat_folders_v1', '{bad json');
    expect(loadFolders(s)).toEqual([]);
    expect(normalizeFolders([{ name: 'no-id' }, { id: 'f2' }])).toEqual([{ id: 'f2', name: 'Folder', color: '#64748b' }]);
  });
});

describe('saveConversationsCache', () => {
  /** Storage that throws once the serialized payload exceeds `quota` chars. */
  const quotaStorage = (quota: number) => {
    let stored: string | null = null;
    return {
      get stored() {
        return stored;
      },
      setItem: (_k: string, v: string) => {
        if (v.length > quota) throw new DOMException('quota', 'QuotaExceededError');
        stored = v;
      },
    };
  };

  const list = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      conv({ id: `c${i}`, timestamp: i, messages: [{ id: `m${i}`, role: 'user', content: 'x'.repeat(10) }] }),
    );

  it('writes the whole list and reports nothing evicted when it fits', () => {
    const s = quotaStorage(100_000);
    expect(saveConversationsCache(s, list(5))).toBe(0);
    expect(JSON.parse(s.stored!)).toHaveLength(5);
  });

  it('evicts instead of freezing when the list outgrows the quota', () => {
    const s = quotaStorage(400);
    const dropped = saveConversationsCache(s, list(30));
    expect(dropped).toBeGreaterThan(0);
    const kept = JSON.parse(s.stored!) as Conversation[];
    // The most recent chats survive the eviction.
    expect(kept.some((c) => c.id === 'c29')).toBe(true);
    expect(kept.some((c) => c.id === 'c0')).toBe(false);
  });

  it('drops trashed and archived chats before active ones', () => {
    const padded = (id: string, extra: Partial<Conversation> = {}) =>
      conv({ id, timestamp: 1, messages: [{ id: `${id}-m`, role: 'user', content: 'x'.repeat(200) }], ...extra });
    const s = quotaStorage(600);
    const convs = [
      padded('active-old', { timestamp: 1 }),
      padded('active-new', { timestamp: 9 }),
      padded('archived', { archivedAt: 5 }),
      padded('trashed', { deletedAt: 8 }),
    ];
    expect(saveConversationsCache(s, convs)).toBeGreaterThan(0);
    const ids = (JSON.parse(s.stored!) as Conversation[]).map((c) => c.id);
    expect(ids).not.toContain('trashed');
    expect(ids).not.toContain('archived');
    expect(ids).toContain('active-new');
  });

  it('reports full eviction when storage rejects even an empty list', () => {
    const s = quotaStorage(-1);
    expect(saveConversationsCache(s, list(3))).toBe(3);
    expect(s.stored).toBeNull();
  });

  it('evicts in a bounded number of writes, not one per evicted chat', () => {
    // Regression: the cache write happens on the main thread ~400 ms after every
    // message, and the old loop re-serialized the whole list once per evicted
    // conversation. With a multi-megabyte history that O(n²) work froze the UI
    // for seconds exactly when a message was sent and when the reply landed.
    let writes = 0;
    const quota = 4_000;
    const storage = {
      setItem: (_k: string, v: string) => {
        writes += 1;
        if (v.length > quota) throw new DOMException('quota', 'QuotaExceededError');
      },
    };
    const many = Array.from({ length: 2_000 }, (_, i) =>
      conv({ id: `c${i}`, timestamp: i, messages: [{ id: `m${i}`, role: 'user', content: 'x'.repeat(40) }] }),
    );
    const dropped = saveConversationsCache(storage, many);
    expect(dropped).toBeGreaterThan(1_900);
    // ceil(log2(2000)) ~ 11 probes plus the initial full-list attempt.
    expect(writes).toBeLessThanOrEqual(16);
  });
});

describe('cross-tab conversation merge', () => {
  it('unions messages from both tabs instead of last-writer-wins', () => {
    const local = conv({
      id: 'chat',
      timestamp: 10,
      messages: [
        { id: 'u1', role: 'user', content: 'first' },
        { id: 'a1', role: 'assistant', content: 'streaming', status: 'streaming' },
      ],
    });
    const incoming = conv({
      id: 'chat',
      timestamp: 20,
      messages: [
        { id: 'a1', role: 'assistant', content: 'complete answer', status: 'completed' },
        { id: 'u2', role: 'user', content: 'second' },
      ],
    });

    const merged = mergeConversations([local], [incoming]);
    expect(merged).toHaveLength(1);
    expect(merged[0].messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2']);
    expect(merged[0].messages[1].content).toBe('complete answer');
    expect(merged[0].messages[1].status).toBe('completed');
  });

  it('keeps a terminal turn when the incoming copy is still streaming', () => {
    const local = conv({
      id: 'chat',
      messages: [{ id: 'a1', role: 'assistant', content: 'final', status: 'completed' }],
    });
    const incoming = conv({
      id: 'chat',
      messages: [{ id: 'a1', role: 'assistant', content: 'partial', status: 'streaming' }],
    });
    const merged = mergeConversations([local], [incoming]);
    expect(merged[0].messages[0].content).toBe('final');
    expect(merged[0].messages[0].status).toBe('completed');
  });

  it('never replaces a live turn that has activities with a bare placeholder', () => {
    // Regression: switching tabs re-merged the server/local copy, which was
    // still the `queued` placeholder (a live turn persists only at start/end).
    // The transcript fell back to "Preparing analysis" with every step gone.
    const activity = { id: 'tc1', kind: 'tool', name: 'search', label: 'Using tool search', status: 'running' } as never;
    const local = conv({
      id: 'chat',
      timestamp: 20,
      messages: [
        { id: 'a1', role: 'assistant', content: '', status: 'tool_running', activities: [activity] },
      ],
    });
    const stale = conv({
      id: 'chat',
      timestamp: 10,
      messages: [{ id: 'a1', role: 'assistant', content: '', status: 'queued', activities: [] }],
    });

    const merged = mergeConversations([local], [stale]);
    expect(merged[0].messages[0].status).toBe('tool_running');
    expect(merged[0].messages[0].activities).toHaveLength(1);
  });

  it('prefers the more advanced lifecycle status when neither copy has activity', () => {
    const local = conv({
      id: 'chat',
      messages: [{ id: 'a1', role: 'assistant', content: '', status: 'planning' }],
    });
    const incoming = conv({
      id: 'chat',
      messages: [{ id: 'a1', role: 'assistant', content: '', status: 'queued' }],
    });
    const merged = mergeConversations([local], [incoming]);
    expect(merged[0].messages[0].status).toBe('planning');
  });

  it('keeps the server message count when a summary merges over the local cache', () => {
    const local = conv({ id: 'chat', messages: [], timestamp: 10 });
    const summary = conv({ id: 'chat', messages: [], timestamp: 20, messageCount: 7 });
    const merged = mergeConversations([local], [summary]);
    expect(merged[0].messageCount).toBe(7);
  });
});

describe('project grouping', () => {
  const projects = [
    { id: 'r1', path: '/work/arena', label: 'arena', lastUsedAt: '2026-12-20T00:00:00Z' },
    { id: 'r2', path: '/work/talex', label: 'talex', lastUsedAt: '2026-12-22T00:00:00Z' },
    { id: '__default__', path: '/work/default', label: 'Default Project', isDefault: true },
  ];

  it('preserves workspaceRootId and workspacePath in normalizeConversation', () => {
    const c = normalizeConversation({
      id: 'c1',
      title: 'T',
      messages: [],
      timestamp: 100,
      workspaceRootId: 'r1',
      workspacePath: '/work/arena',
    });
    expect(c?.workspaceRootId).toBe('r1');
    expect(c?.workspacePath).toBe('/work/arena');
  });

  it('groups by workspaceRootId, falls back to normalized path, and routes unbound chats to default project', () => {
    const convs = [
      conv({ id: 'a', timestamp: 300, workspaceRootId: 'r1' }),
      conv({ id: 'b', timestamp: 200, workspacePath: '\\WORK\\TALEX\\' }),
      conv({ id: 'c', timestamp: 100 }),
    ];
    const groups = groupConversationsByProject(convs, projects, { defaultProjectId: '__default__' });
    expect(groups.map((g) => g.project?.id)).toEqual(['r1', 'r2', '__default__']);
    expect(groups[0].conversations.map((c) => c.id)).toEqual(['a']);
    expect(groups[1].conversations.map((c) => c.id)).toEqual(['b']);
    expect(groups[2].conversations.map((c) => c.id)).toEqual(['c']);
  });

  it('supports buildChatHistoryView with groupBy: projects while keeping pinned chats separate', () => {
    const convs = [
      conv({ id: 'p', timestamp: 500, pinned: true, workspaceRootId: 'r1' }),
      conv({ id: 'u', timestamp: 400, workspaceRootId: 'r2' }),
    ];
    const view = buildChatHistoryView(convs, [], {
      groupBy: 'projects',
      projects,
      defaultProjectId: '__default__',
      includeEmptyProjects: false,
    });
    expect(view.pinned.map((c) => c.id)).toEqual(['p']);
    expect(view.groups).toHaveLength(1);
    expect(view.groups[0].project?.id).toBe('r2');
  });

  it('nests sub-projects under their parent, prevents cycles, and keeps parents with active children visible', () => {
    const nested = [
      { id: 'p1', path: '/work/parent', label: 'parent' },
      { id: 'p2', path: '/work/child', label: 'child', parentId: 'p1' },
      { id: 'p3', path: '/work/grand', label: 'grand', parentId: 'p2' },
    ];
    expect(wouldProjectCycle(nested, 'p1', 'p3')).toBe(true);
    expect(wouldProjectCycle(nested, 'p3', 'p1')).toBe(false);
    expect(projectSubtreeIds(nested, 'p1').sort()).toEqual(['p1', 'p2', 'p3']);

    const groups = groupConversationsByProject(
      [conv({ id: 'c1', timestamp: 100, workspaceRootId: 'p3' })],
      nested,
      { includeEmptyProjects: false },
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].project?.id).toBe('p1');
    expect(groups[0].children?.[0].project?.id).toBe('p2');
    expect(groups[0].children?.[0].children?.[0].project?.id).toBe('p3');
    expect(groups[0].children?.[0].children?.[0].conversations.map((c) => c.id)).toEqual(['c1']);
  });
});
