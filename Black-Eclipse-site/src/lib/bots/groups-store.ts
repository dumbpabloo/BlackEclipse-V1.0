// ── Bot group chat store ──────────────────────────────────────────────────────
// The server (Python conversations service) is the source of truth for rooms,
// membership and transcripts. This store keeps the instant local snapshot for
// paint, maps server rows into the existing UI types, and refreshes on demand.
// New bots never join a room silently: pendingBots is computed server-side and
// joining is an explicit member update.

'use client';

import { useEffect } from 'react';
import { create } from 'zustand';
import { readLocalEnvelope, writeLocalEnvelope, type BotStateEnvelope } from '@/lib/bots/state-sync';
import {
  appendBotMessage,
  clearBotMessages,
  replaceBotMessages,
} from '@/lib/bots/message-log';
import {
  clearConversationMessages,
  createConversation,
  deleteConversation,
  fetchConversation,
  listConversations,
  postConversationMessage,
  setConversationMembers,
  updateConversation,
  type ConversationPolicy,
  type ServerConversation,
  type ServerConversationMessage,
} from '@/lib/bots/conversations-client';

export const BOT_GROUPS_KEY = 'be_bot_groups_v1';

export type GroupMode = 'parallel' | 'roundtable';
export type TurnPolicy = ConversationPolicy;

export interface BotGroup {
  id: string;
  name: string;
  /** Member bot ids in room order. */
  memberIds: string[];
  /** Optional uploaded group photo (data URL). */
  image?: string;
  /** Legacy presentation mode (kept for components/tests). */
  mode?: GroupMode;
  leadId?: string | null;
  routingMode?: 'all' | 'lead';
  /** Server turn policy: broadcast | routed | round_robin. */
  turnPolicy?: TurnPolicy;
  /** Active bots that are not members (visible pending/joinable state). */
  pendingBots?: { id: string; name: string; description?: string }[];
  createdAt: string;
  updatedAt?: string;
}

export interface GroupMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  at: string;
  authorId?: string;
  authorName?: string;
  error?: boolean;
  feedback?: 'up' | 'down';
  reactions?: Record<string, number>;
  delegations?: import('@/lib/agent/response-model').DelegationView[];
  pendingApproval?: import('@/lib/agent/response-model').PendingApproval;
  pendingClarification?: import('@/lib/agent/response-model').PendingClarification;
  scheduled?: boolean;
  runId?: string;
  taskId?: string;
  taskOwnerId?: string;
  taskStatus?: 'open' | 'running' | 'done' | 'blocked' | 'cancelled';
  replyToId?: string;
  threadId?: string;
  kind?: 'request' | 'reply' | 'result' | 'note';
  /** Server message status/sequence for ordered, paged, attributed rooms. */
  status?: 'pending' | 'running' | 'done' | 'failed' | string;
  seq?: number;
}

interface Persisted {
  groups: BotGroup[];
  byGroup: Record<string, GroupMessage[]>;
}

interface BotGroupsStore {
  groups: BotGroup[];
  byGroup: Record<string, GroupMessage[]>;
  hydrated: boolean;
  hydrate: () => void;
  createGroup: (input: { name: string; memberIds: string[]; image?: string; mode?: GroupMode }) => BotGroup;
  renameGroup: (id: string, name: string) => void;
  setGroupImage: (id: string, dataUrl: string | null) => void;
  setGroupMode: (id: string, mode: GroupMode) => void;
  setGroupLead: (id: string, leadId: string | null) => void;
  setGroupRouting: (id: string, routingMode: 'all' | 'lead') => void;
  setTurnPolicy: (id: string, policy: TurnPolicy) => void;
  /** Replace the member set (up to server limit). */
  setMembers: (id: string, memberIds: string[]) => void;
  removeMember: (botId: string) => void;
  deleteGroup: (id: string) => void;
  appendMessage: (groupId: string, message: GroupMessage) => void;
  appendScheduled: (groupId: string, message: GroupMessage & { runId: string }) => boolean;
  setMessages: (groupId: string, messages: GroupMessage[]) => void;
  updateMessage: (groupId: string, id: string, patch: Partial<GroupMessage>, persist?: boolean) => void;
  react: (groupId: string, id: string, emoji: string) => void;
  clearMessages: (groupId: string) => void;
  // Server-backed room operations
  refreshConversation: (groupId: string) => Promise<void>;
  postTurn: (
    groupId: string,
    content: string,
    input?: { policy?: TurnPolicy; targetBotId?: string | null },
  ) => Promise<void>;
}

function mapServerMessage(message: ServerConversationMessage): GroupMessage {
  const failed = message.status === 'failed' || Boolean(message.error);
  const role: GroupMessage['role'] = message.role === 'operator' ? 'user' : 'assistant';
  return {
    id: message.id,
    role,
    content: message.content || '',
    at: message.at || message.createdAt,
    ...(message.authorId ? { authorId: message.authorId } : {}),
    ...(message.authorName ? { authorName: message.authorName } : {}),
    ...(failed ? { error: true } : {}),
    ...(message.runId ? { runId: message.runId } : {}),
    ...(message.taskId ? { taskId: message.taskId } : {}),
    ...(message.status ? { status: message.status } : {}),
    ...(typeof message.seq === 'number' ? { seq: message.seq } : {}),
  };
}

function mapServerConversation(room: ServerConversation): BotGroup {
  const policy: TurnPolicy = room.turnPolicy === 'routed' || room.turnPolicy === 'round_robin'
    ? room.turnPolicy
    : 'broadcast';
  return {
    id: room.id,
    name: room.name,
    memberIds: Array.isArray(room.memberIds) ? room.memberIds : [],
    image: room.image ?? undefined,
    mode: policy === 'broadcast' ? 'parallel' : 'roundtable',
    routingMode: policy === 'routed' ? 'lead' : 'all',
    turnPolicy: policy,
    pendingBots: Array.isArray(room.pendingBots)
      ? room.pendingBots.map((b) => ({ id: b.id, name: b.name, description: b.description }))
      : [],
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  };
}

function mapServerMessages(messages: ServerConversationMessage[]): GroupMessage[] {
  return messages
    .slice()
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
    .map(mapServerMessage);
}

/** Validate a decoded document from either storage medium. */
function sanitizePersisted(input: unknown): Persisted {
  const parsed = (input ?? {}) as Partial<Persisted>;
  const groups = Array.isArray(parsed.groups)
    ? parsed.groups.filter(isGroup).map((g) => ({
      ...g,
      mode: g.mode === 'roundtable' ? 'roundtable' as const : 'parallel' as const,
      turnPolicy: g.turnPolicy === 'routed' || g.turnPolicy === 'round_robin'
        ? g.turnPolicy
        : 'broadcast' as const,
      routingMode: g.routingMode === 'lead' ? 'lead' as const : 'all' as const,
    }))
    : [];
  const byGroup: Record<string, GroupMessage[]> = {};
  if (parsed.byGroup && typeof parsed.byGroup === 'object') {
    for (const [id, list] of Object.entries(parsed.byGroup)) {
      if (Array.isArray(list)) byGroup[id] = list.filter(isMessage);
    }
  }
  return { groups, byGroup };
}

function persistLocal(groups: BotGroup[], byGroup: Record<string, GroupMessage[]>) {
  if (typeof window === 'undefined') return;
  try {
    const envelope: BotStateEnvelope<Persisted> = {
      version: 2,
      data: { groups, byGroup },
      updatedAt: new Date().toISOString(),
    };
    writeLocalEnvelope(BOT_GROUPS_KEY, envelope);
  } catch {
    /* storage unavailable */
  }
}

function isGroup(v: unknown): v is BotGroup {
  if (!v || typeof v !== 'object') return false;
  const g = v as Record<string, unknown>;
  return (
    typeof g.id === 'string' &&
    typeof g.name === 'string' &&
    Array.isArray(g.memberIds) &&
    g.memberIds.every((m) => typeof m === 'string')
  );
}

function isMessage(v: unknown): v is GroupMessage {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === 'string' &&
    (m.role === 'user' || m.role === 'assistant') &&
    typeof m.content === 'string'
  );
}

function newGroupId(): string {
  return `grp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function stamp(group: BotGroup): BotGroup {
  return { ...group, updatedAt: new Date().toISOString() };
}

function reportServerError(err: unknown): void {
  if (typeof console !== 'undefined') {
    console.warn('[conversations] sync failed:', err instanceof Error ? err.message : err);
  }
}

function roomPatch(group: BotGroup) {
  return {
    name: group.name,
    turnPolicy: group.turnPolicy ?? 'broadcast',
    image: group.image ?? null,
  };
}

export const useBotGroupsStore = create<BotGroupsStore>((set, get) => {
  const commit = (groups: BotGroup[], byGroup: Record<string, GroupMessage[]>) => {
    persistLocal(groups, byGroup);
    set({ groups, byGroup });
  };

  const syncRoom = (group: BotGroup): void => {
    if (typeof window === 'undefined') return;
    void updateConversation(group.id, roomPatch(group)).catch((err) => {
      // A room that only exists in a stale local cache: create it on demand.
      void createConversation({
        id: group.id,
        name: group.name,
        memberIds: group.memberIds,
        turnPolicy: group.turnPolicy ?? 'broadcast',
        image: group.image ?? null,
      }).catch(() => reportServerError(err));
    });
  };

  const applyServerConversation = (room: ServerConversation, messages?: ServerConversationMessage[]) => {
    const group = mapServerConversation(room);
    const current = get();
    const exists = current.groups.some((g) => g.id === group.id);
    const groups = exists
      ? current.groups.map((g) => (g.id === group.id ? group : g))
      : [...current.groups, group];
    const byGroup = { ...current.byGroup };
    if (messages) byGroup[group.id] = mapServerMessages(messages);
    commit(groups, byGroup);
  };

  const syncFromServer = async () => {
    let rooms: ServerConversation[];
    try {
      rooms = await listConversations();
    } catch {
      return;
    }
    const local = readLocalEnvelope<Persisted>(BOT_GROUPS_KEY);
    const localGroups = sanitizePersisted(local?.data).groups;
    // One-time migration of legacy browser-only rooms into the server store.
    if (rooms.length === 0 && localGroups.length > 0) {
      for (const g of localGroups) {
        try {
          await createConversation({
            id: g.id,
            name: g.name,
            memberIds: g.memberIds,
            turnPolicy: g.turnPolicy ?? 'broadcast',
            image: g.image ?? null,
          });
        } catch {
          /* keep going; one invalid legacy room must not block the rest */
        }
      }
      try {
        rooms = await listConversations();
      } catch {
        return;
      }
    }
    const groups = rooms.map(mapServerConversation);
    const byGroup: Record<string, GroupMessage[]> = {};
    for (const room of rooms) {
      try {
        const detail = await fetchConversation(room.id);
        byGroup[room.id] = mapServerMessages(detail.messages);
      } catch {
        /* a room read failure leaves its history empty; never invent turns */
      }
    }
    commit(groups, byGroup);
  };

  const refreshConversation = async (groupId: string) => {
    try {
      const detail = await fetchConversation(groupId);
      applyServerConversation(detail.conversation, detail.messages);
    } catch (err) {
      reportServerError(err);
    }
  };

  return {
    groups: [],
    byGroup: {},
    hydrated: false,

    hydrate: () => {
      const local = readLocalEnvelope<Persisted>(BOT_GROUPS_KEY);
      const { groups, byGroup } = sanitizePersisted(local?.data);
      set({ groups, byGroup, hydrated: true });
      void syncFromServer();
    },

    createGroup: ({ name, memberIds, image, mode }) => {
      const cleanName = name.trim();
      const group: BotGroup = stamp({
        id: newGroupId(),
        name: cleanName,
        memberIds: [...memberIds],
        image,
        mode: mode === 'roundtable' ? 'roundtable' : 'parallel',
        routingMode: 'all',
        turnPolicy: 'broadcast',
        pendingBots: [],
        createdAt: new Date().toISOString(),
      });
      commit([group, ...get().groups], get().byGroup);
      if (typeof window !== 'undefined') {
        void createConversation({
          id: group.id,
          name: group.name,
          memberIds: group.memberIds,
          turnPolicy: group.turnPolicy,
          image: group.image ?? null,
        })
          .then((room) => applyServerConversation(room, []))
          .catch((err) => reportServerError(err));
      }
      return group;
    },

    renameGroup: (id, name) => {
      const next = get().groups.map((g) => (g.id === id ? stamp({ ...g, name: name.trim() || g.name }) : g));
      commit(next, get().byGroup);
      const changed = next.find((g) => g.id === id);
      if (changed) syncRoom(changed);
    },

    setGroupImage: (id, dataUrl) => {
      const next = get().groups.map((g) => {
        if (g.id !== id) return g;
        const room = stamp({ ...g });
        if (dataUrl) room.image = dataUrl;
        else delete room.image;
        return room;
      });
      commit(next, get().byGroup);
      const changed = next.find((g) => g.id === id);
      if (changed) syncRoom(changed);
    },

    setGroupMode: (id, mode) => {
      const next = get().groups.map((g) => {
        if (g.id !== id) return g;
        const policy: TurnPolicy = mode === 'roundtable' ? 'broadcast' : 'broadcast';
        return stamp({ ...g, mode: mode === 'roundtable' ? 'roundtable' : 'parallel', turnPolicy: policy });
      });
      commit(next, get().byGroup);
      const changed = next.find((g) => g.id === id);
      if (changed) syncRoom(changed);
    },

    setGroupRouting: (id, routingMode) => {
      const next = get().groups.map((g) => (
        g.id === id ? stamp({
          ...g,
          routingMode: routingMode === 'lead' ? 'lead' : 'all',
          turnPolicy: routingMode === 'lead' ? 'routed' : 'broadcast',
        }) : g
      ));
      commit(next, get().byGroup);
      const changed = next.find((g) => g.id === id);
      if (changed) syncRoom(changed);
    },

    setGroupLead: (id, leadId) => {
      const next = get().groups.map((g) => {
        if (g.id !== id) return g;
        const room = stamp({ ...g });
        if (leadId && g.memberIds.includes(leadId)) room.leadId = leadId;
        else delete room.leadId;
        return room;
      });
      commit(next, get().byGroup);
    },

    setTurnPolicy: (id, policy) => {
      const next = get().groups.map((g) => (
        g.id === id ? stamp({ ...g, turnPolicy: policy }) : g
      ));
      commit(next, get().byGroup);
      const changed = next.find((g) => g.id === id);
      if (changed) syncRoom(changed);
    },

    setMembers: (id, memberIds) => {
      const unique = [...new Set(memberIds)].slice(0, 50);
      const previous = get().groups.find((g) => g.id === id);
      const next = get().groups.map((g) => (g.id === id ? stamp({
        ...g,
        memberIds: unique,
        pendingBots: (g.pendingBots ?? []).filter((b) => !unique.includes(b.id)),
        ...(g.leadId && !unique.includes(g.leadId) ? { leadId: null } : {}),
      }) : g));
      commit(next, get().byGroup);
      const changed = next.find((g) => g.id === id);
      if (!changed || typeof window === 'undefined') return;
      const previousIds = new Set(previous?.memberIds ?? []);
      const nextIds = new Set(unique);
      const add = unique.filter((mid) => !previousIds.has(mid));
      const remove = [...previousIds].filter((mid) => !nextIds.has(mid));
      void setConversationMembers(id, { add, remove })
        .then((room) => applyServerConversation(room))
        .catch((err) => reportServerError(err));
    },

    removeMember: (botId) => {
      const all = get().groups;
      const groups = all
        .map((g) => (g.memberIds.includes(botId) ? stamp({
          ...g,
          memberIds: g.memberIds.filter((id) => id !== botId),
          ...(g.leadId === botId ? { leadId: null } : {}),
        }) : g))
        .filter((g) => g.memberIds.length > 0);
      const byGroup = { ...get().byGroup };
      for (const g of all) {
        if (!groups.some((next) => next.id === g.id)) {
          delete byGroup[g.id];
          if (typeof window !== 'undefined') void deleteConversation(g.id).catch(() => {});
        }
      }
      commit(groups, byGroup);
      for (const group of groups) {
        if (all.find((old) => old.id === group.id)?.memberIds.includes(botId)) syncRoom(group);
      }
    },

    deleteGroup: (id) => {
      const byGroup = { ...get().byGroup };
      delete byGroup[id];
      commit(get().groups.filter((g) => g.id !== id), byGroup);
      if (typeof window !== 'undefined') {
        void deleteConversation(id).catch((err) => reportServerError(err));
        void clearBotMessages('groups', id);
      }
    },

    appendMessage: (groupId, message) => {
      const byGroup = { ...get().byGroup, [groupId]: [...(get().byGroup[groupId] ?? []), message] };
      commit(get().groups, byGroup);
      if (typeof window !== 'undefined') {
        void appendBotMessage('groups', groupId, message);
      }
    },

    appendScheduled: (groupId, message) => {
      const list = get().byGroup[groupId] ?? [];
      if (list.some((m) => m.runId === message.runId)) return false;
      commit(get().groups, { ...get().byGroup, [groupId]: [...list, message] });
      if (typeof window !== 'undefined') {
        void appendBotMessage('groups', groupId, message);
      }
      return true;
    },

    setMessages: (groupId, messages) => {
      commit(get().groups, { ...get().byGroup, [groupId]: messages });
      if (typeof window !== 'undefined') {
        void replaceBotMessages('groups', groupId, messages);
      }
    },

    updateMessage: (groupId, id, patch, persistNow = true) => {
      const list = get().byGroup[groupId];
      if (!list) return;
      const updated = list.map((m) => (m.id === id ? { ...m, ...patch } : m));
      const byGroup = { ...get().byGroup, [groupId]: updated };
      commit(get().groups, byGroup);
      if (persistNow && typeof window !== 'undefined') {
        const message = updated.find((m) => m.id === id);
        if (message) void appendBotMessage('groups', groupId, message);
      }
    },

    clearMessages: (groupId) => {
      const byGroup = { ...get().byGroup };
      delete byGroup[groupId];
      commit(get().groups, byGroup);
      if (typeof window !== 'undefined') {
        void clearConversationMessages(groupId).catch(() => {});
        void clearBotMessages('groups', groupId);
      }
    },

    react: (groupId, id, emoji) => {
      const list = get().byGroup[groupId];
      if (!list) return;
      const updated = list.map((message) => {
        if (message.id !== id) return message;
        const reactions = { ...(message.reactions ?? {}) };
        reactions[emoji] = (reactions[emoji] ?? 0) + 1;
        return { ...message, reactions };
      });
      commit(get().groups, { ...get().byGroup, [groupId]: updated });
      const message = updated.find((item) => item.id === id);
      if (message && typeof window !== 'undefined') {
        void appendBotMessage('groups', groupId, message);
      }
    },

    refreshConversation,

    postTurn: async (groupId, content, input) => {
      try {
        await postConversationMessage(groupId, content, input);
      } catch (err) {
        const status = (err as Error & { status?: number })?.status;
        const group = get().groups.find((g) => g.id === groupId);
        if (status === 404 && group) {
          // The optimistic local room had not reached the server yet.
          await createConversation({
            id: group.id,
            name: group.name,
            memberIds: group.memberIds,
            turnPolicy: group.turnPolicy ?? 'broadcast',
            image: group.image ?? null,
          });
          await postConversationMessage(groupId, content, input);
        } else {
          throw err;
        }
      }
      await refreshConversation(groupId);
    },
  };
});

export function useHydrateBotGroups() {
  const hydrate = useBotGroupsStore((s) => s.hydrate);
  const hydrated = useBotGroupsStore((s) => s.hydrated);
  useEffect(() => {
    if (!hydrated) hydrate();
  }, [hydrated, hydrate]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === BOT_GROUPS_KEY) hydrate();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [hydrate]);
}
