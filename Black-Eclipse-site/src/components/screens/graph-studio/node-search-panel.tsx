'use client';

// ── Node search panel (the n8n-style "add a step" overlay) ────────────────────
// One searchable overlay for every insertion gesture: the empty-canvas button,
// Tab / Ctrl+K, a node's output "+", and the "+" that appears on an edge. It
// filters the SAME registry the palette used, and when the insertion point has
// typed ports it only offers nodes that can actually be wired there.

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { CornerDownLeft, Search, X } from '@/lib/icons';
import { listNodeDefinitions, getNodeDefinition } from '@/lib/graph-studio/registry';
import type { NodeCategory, NodeDefinition, NodePosition } from '@/lib/graph-studio/types';
import { useGraphEditor } from '@/lib/graph-studio/editor-store';
import {
  buildAppendToPort, buildInsertOnEdge, canAppendToPort, canInsertOnEdge, newNodeId,
} from '@/lib/graph-studio/edit-ops';
import { nodeIcon } from './node-icons';
import { BotAvatar } from '@/components/bots/bot-avatar';
import { avatarFor, useBotAvatarStore } from '@/lib/bots/avatar-store';
import type { AutomationView } from '@/lib/harness/clients/automation-browser';

export type NodeInsertTarget =
  | { kind: 'pane'; position: NodePosition }
  | { kind: 'edge'; edgeId: string }
  | { kind: 'output'; nodeId: string; handle: string };

type NodeGroupId = 'all' | 'bots_ai' | 'triggers' | 'market' | 'data_logic' | 'research_trade' | 'io';

const NODE_GROUPS: Array<{ id: NodeGroupId; label: string; categories: NodeCategory[]; includeBots?: boolean }> = [
  { id: 'all', label: 'All', categories: [], includeBots: true },
  { id: 'bots_ai', label: 'Bots & AI', categories: ['agent', 'skills', 'decision'], includeBots: true },
  { id: 'triggers', label: 'Triggers', categories: ['trigger'] },
  { id: 'market', label: 'Market & Quant', categories: ['finance', 'quant'] },
  { id: 'data_logic', label: 'Data & Logic', categories: ['data', 'transform', 'logic'] },
  { id: 'research_trade', label: 'Research & Trade', categories: ['research', 'trading', 'learning'] },
  { id: 'io', label: 'I/O & Media', categories: ['integration', 'media', 'output'] },
];

const CATEGORY_ORDER: NodeCategory[] = [
  'trigger', 'agent', 'skills', 'decision',
  'finance', 'quant',
  'data', 'transform', 'logic',
  'research', 'trading', 'learning',
  'integration', 'media', 'output',
];

const CATEGORY_LABELS: Record<NodeCategory, string> = {
  trigger: 'Triggers',
  data: 'Data',
  transform: 'Transform',
  logic: 'Logic',
  integration: 'Integrations',
  finance: 'Market data',
  quant: 'Quant',
  agent: 'Agents & Bots',
  skills: 'Skills',
  research: 'Research & evidence',
  trading: 'Paper trading',
  learning: 'Trade learning',
  decision: 'Decisions',
  media: 'Media',
  output: 'Output',
};

export function NodeSearchPanel({
  target,
  bots = [],
  onClose,
  onInserted,
}: {
  target: NodeInsertTarget;
  bots?: AutomationView[];
  onClose: () => void;
  onInserted?: (nodeId: string) => void;
}) {
  const ir = useGraphEditor((s) => s.ir);
  const dispatch = useGraphEditor((s) => s.dispatch);
  const dispatchMany = useGraphEditor((s) => s.dispatchMany);
  const setSelection = useGraphEditor((s) => s.setSelection);
  const avatars = useBotAvatarStore((s) => s.avatars);
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<NodeGroupId>('all');
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const compatible = useMemo(() => {
    if (!ir) return [];
    const edge = target.kind === 'edge' ? ir.edges.find((item) => item.id === target.edgeId) : undefined;
    return listNodeDefinitions().filter((def) => {
      if (target.kind === 'edge') {
        return edge ? canInsertOnEdge(ir, edge, def.type, def.version) : false;
      }
      if (target.kind === 'output') {
        return canAppendToPort(ir, target.nodeId, target.handle, def.type, def.version);
      }
      return true;
    });
  }, [ir, target]);

  const activeGroupDef = useMemo(
    () => NODE_GROUPS.find((g) => g.id === groupFilter) ?? NODE_GROUPS[0],
    [groupFilter],
  );

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return compatible.filter((def) => {
      if (groupFilter !== 'all' && !activeGroupDef.categories.includes(def.category)) {
        return false;
      }
      if (!q) return true;
      return (
        def.label.toLowerCase().includes(q)
        || def.type.toLowerCase().includes(q)
        || def.description.toLowerCase().includes(q)
        || CATEGORY_LABELS[def.category].toLowerCase().includes(q)
      );
    });
  }, [compatible, query, groupFilter, activeGroupDef]);

  const groups = useMemo(() => {
    const map = new Map<NodeCategory, NodeDefinition[]>();
    for (const def of results) {
      (map.get(def.category) ?? map.set(def.category, []).get(def.category)!).push(def);
    }
    return [...map.entries()].sort(
      ([a], [b]) => CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b),
    );
  }, [results]);

  /**
   * What this insertion point actually is. "Insert a node" is meaningless until
   * you know the port you are plugging into — the list is already filtered to
   * compatible nodes, so the hint explains WHY it is filtered.
   */
  const hint = useMemo(() => {
    if (!ir) return null;
    if (target.kind === 'edge') {
      const edge = ir.edges.find((item) => item.id === target.edgeId);
      if (!edge) return null;
      const source = ir.nodes.find((node) => node.id === edge.source);
      const targetNode = ir.nodes.find((node) => node.id === edge.target);
      const sourceDef = source ? getNodeDefinition(source.type, source.version) : undefined;
      const targetDef = targetNode ? getNodeDefinition(targetNode.type, targetNode.version) : undefined;
      const outPort = sourceDef?.outputs.find((port) => port.id === edge.sourceHandle);
      const inPort = targetDef?.inputs.find((port) => port.id === edge.targetHandle);
      return `Between ${source?.label ?? edge.source} · ${outPort?.name ?? edge.sourceHandle} and ${inPort?.name ?? edge.targetHandle} — the new node must take ${inPort?.type ?? 'any'} in and give it back out.`;
    }
    if (target.kind === 'output') {
      const node = ir.nodes.find((item) => item.id === target.nodeId);
      const def = node ? getNodeDefinition(node.type, node.version) : undefined;
      const port = def?.outputs.find((item) => item.id === target.handle);
      const name = port?.name ?? target.handle;
      if (port?.kind === 'control') {
        return `After ${node?.label ?? target.nodeId} · ${name} — a branch (run control). Only nodes with a Run control input can follow it.`;
      }
      return `After ${node?.label ?? target.nodeId} · ${name} (${port?.type ?? 'any'}). The new node must accept that type.`;
    }
    return null;
  }, [ir, target]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setActive(0);
  }, [query, groupFilter]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const choose = (def: NodeDefinition) => {
    if (!ir) return;
    setError(null);
    if (target.kind === 'pane') {
      const id = newNodeId(ir);
      const ok = dispatch({
        op: 'add_node',
        node: {
          id,
          type: def.type,
          version: def.version,
          config: def.defaultConfig(),
          layout: target.position,
        },
      });
      if (ok) {
        setSelection({ nodeIds: [id], edgeIds: [] });
        onInserted?.(id);
        onClose();
      }
      return;
    }
    if (target.kind === 'edge') {
      const result = buildInsertOnEdge(ir, target.edgeId, def.type, def.version);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (dispatchMany(result.patches)) {
        setSelection({ nodeIds: [result.nodeId], edgeIds: [] });
        onInserted?.(result.nodeId);
        onClose();
      }
      return;
    }
    const result = buildAppendToPort(ir, target.nodeId, target.handle, def.type, def.version);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (dispatchMany(result.patches)) {
      setSelection({ nodeIds: [result.nodeId], edgeIds: [] });
      onInserted?.(result.nodeId);
      onClose();
    }
  };

  const botNodeDef = useMemo(
    () => compatible.find((def) => def.type === 'agent.bot'),
    [compatible],
  );

  const matchingBots = useMemo(() => {
    if (!botNodeDef || bots.length === 0) return [];
    if (!activeGroupDef.includeBots) return [];
    const q = query.trim().toLowerCase();
    if (!q) return bots;
    return bots.filter(
      (bot) =>
        bot.name.toLowerCase().includes(q)
        || (bot.description ?? '').toLowerCase().includes(q),
    );
  }, [botNodeDef, bots, query, activeGroupDef]);

  const groupCounts = useMemo(() => {
    const counts: Record<NodeGroupId, number> = {
      all: compatible.length + (botNodeDef ? bots.length : 0),
      bots_ai: 0,
      triggers: 0,
      market: 0,
      data_logic: 0,
      research_trade: 0,
      io: 0,
    };
    for (const def of compatible) {
      for (const g of NODE_GROUPS) {
        if (g.id !== 'all' && g.categories.includes(def.category)) {
          counts[g.id] += 1;
        }
      }
    }
    if (botNodeDef) counts.bots_ai += bots.length;
    return counts;
  }, [compatible, botNodeDef, bots.length]);

  const chooseBot = (bot: AutomationView) => {
    if (!ir || !botNodeDef) return;
    setError(null);
    const botConfig = {
      ...botNodeDef.defaultConfig(),
      botId: bot.id,
    };
    if (target.kind === 'pane') {
      const id = newNodeId(ir);
      const ok = dispatch({
        op: 'add_node',
        node: {
          id,
          type: botNodeDef.type,
          version: botNodeDef.version,
          label: bot.name,
          config: botConfig,
          layout: target.position,
        },
      });
      if (ok) {
        setSelection({ nodeIds: [id], edgeIds: [] });
        onInserted?.(id);
        onClose();
      }
      return;
    }
    const result = target.kind === 'edge'
      ? buildInsertOnEdge(ir, target.edgeId, botNodeDef.type, botNodeDef.version)
      : buildAppendToPort(ir, target.nodeId, target.handle, botNodeDef.type, botNodeDef.version);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const patched = [
      ...result.patches,
      { op: 'update_node_label' as const, nodeId: result.nodeId, label: bot.name },
      { op: 'update_node_config' as const, nodeId: result.nodeId, config: botConfig },
    ];
    if (dispatchMany(patched)) {
      setSelection({ nodeIds: [result.nodeId], edgeIds: [] });
      onInserted?.(result.nodeId);
      onClose();
    }
  };

  const flatItems = useMemo(() => {
    const items: Array<{ kind: 'bot'; bot: AutomationView } | { kind: 'node'; def: NodeDefinition }> = [
      ...matchingBots.map((bot) => ({ kind: 'bot' as const, bot })),
      ...groups.flatMap(([, defs]) => defs.map((def) => ({ kind: 'node' as const, def }))),
    ];
    return items;
  }, [matchingBots, groups]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((index) => Math.min(Math.max(0, flatItems.length - 1), index + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = flatItems[active];
      if (!item) return;
      if (item.kind === 'bot') chooseBot(item.bot);
      else choose(item.def);
    }
  };

  const title =
    target.kind === 'edge'
      ? 'Insert a step into this connection'
      : target.kind === 'output'
        ? 'Add a step after this node'
        : 'Add a step';

  return createPortal(
    <div className="fixed inset-0 z-[120] flex justify-end">
      <button
        type="button"
        aria-label="Close node library"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-black/35"
      />
      <aside className="glass-drawer relative flex h-full w-full max-w-[440px] flex-col overflow-hidden border-l border-white/10 shadow-[-24px_0_80px_rgba(0,0,0,0.55)] sm:rounded-l-2xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[12.5px] font-semibold text-foreground">{title}</p>
            <p className="mt-0.5 text-[10.5px] text-muted-foreground/75">
              Filter by category or search by name, type, or Bot.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Close node library"
            aria-label="Close node library"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground"
          >
            <X size={14} />
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-3.5 py-2.5">
          <Search size={15} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search nodes, categories, or bots…"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/70"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="rounded px-1 text-[10px] text-muted-foreground hover:bg-white/10 hover:text-foreground"
            >
              Clear
            </button>
          )}
          <span className="shrink-0 rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-muted-foreground">Esc</span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-white/10 bg-white/[0.02] px-3 py-2">
          {NODE_GROUPS.filter((g) => g.id === 'all' || groupCounts[g.id] > 0).map((g) => {
            const selected = groupFilter === g.id;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => setGroupFilter(g.id)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors',
                  selected
                    ? 'border-primary/40 bg-primary/15 text-primary'
                    : 'border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/20 hover:text-foreground',
                )}
              >
                <span>{g.label}</span>
                <span className="text-[9.5px] tabular-nums opacity-70">{groupCounts[g.id]}</span>
              </button>
            );
          })}
        </div>
        {hint && (
          <p className="shrink-0 border-b border-white/10 bg-white/[0.02] px-3.5 py-1.5 text-[10.5px] leading-snug text-muted-foreground">
            {hint}
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
          {matchingBots.length > 0 && (
            <div className="mb-3.5">
              <div className="mb-1.5 flex items-center justify-between px-2">
                <span className="text-[10.5px] font-semibold tracking-normal text-primary/90">
                  Your Bots
                </span>
                <span className="text-[10px] tabular-nums text-muted-foreground/70">
                  {matchingBots.length}
                </span>
              </div>
              <div className="space-y-0.5">
                {matchingBots.map((bot, botIdx) => (
                  <button
                    key={bot.id}
                    type="button"
                    onMouseEnter={() => setActive(botIdx)}
                    onClick={() => chooseBot(bot)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors',
                      botIdx === active ? 'bg-white/10' : 'hover:bg-white/[0.06]',
                    )}
                  >
                    <span className="relative flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#1a1a1c]">
                      <BotAvatar botId={bot.id} spec={avatarFor(avatars, bot.id)} size={28} />
                      <span
                        className={cn(
                          'absolute bottom-0 right-0 h-1.5 w-1.5 rounded-full ring-1 ring-background',
                          bot.state === 'active' ? 'bg-emerald-400' : 'bg-slate-500',
                        )}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium text-foreground">{bot.name}</span>
                      {bot.description && (
                        <span className="block truncate text-[10.5px] text-muted-foreground">{bot.description}</span>
                      )}
                    </span>
                    <span className="shrink-0 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[9.5px] font-medium text-primary">
                      Bot
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {results.length === 0 && matchingBots.length === 0 && (
            <p className="px-2 py-8 text-center text-[12px] text-muted-foreground">
              {compatible.length === 0
                ? 'No node can be wired at this point. A control (branch) output only accepts a node with a Run control input, and a data output only accepts a matching type.'
                : 'No matching nodes in this category.'}
            </p>
          )}
          {groups.map(([category, defs]) => (
            <div key={category} className="mb-3.5">
              <div className="mb-1.5 flex items-center justify-between px-2">
                <span className="text-[10.5px] font-semibold tracking-normal text-muted-foreground/85">
                  {CATEGORY_LABELS[category]}
                </span>
                <span className="text-[10px] tabular-nums text-muted-foreground/60">
                  {defs.length}
                </span>
              </div>
              <div className="space-y-0.5">
                {defs.map((def) => {
                  const index = flatItems.findIndex(
                    (item) => item.kind === 'node' && item.def.type === def.type && item.def.version === def.version,
                  );
                  const Icon = nodeIcon(def.icon, def.category);
                  return (
                    <button
                      key={`${def.type}@${def.version}`}
                      type="button"
                      onMouseEnter={() => setActive(index)}
                      onClick={() => choose(def)}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors',
                        index === active ? 'bg-white/10' : 'hover:bg-white/[0.05]',
                      )}
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-primary">
                        <Icon size={14} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-medium text-foreground">{def.label}</span>
                        <span className="block truncate text-[10.5px] text-muted-foreground">{def.description}</span>
                      </span>
                      <span className="shrink-0 text-right text-[10px] leading-tight text-muted-foreground/70">
                        <span className="block tabular-nums">
                          {def.inputs.length} in · {def.outputs.length} out
                        </span>
                        <span className="block">
                          {def.outputs.some((p) => p.kind === 'control') ? 'branch' : def.type.split('.')[0]}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-white/10 px-3.5 py-2 text-[10px] text-muted-foreground">
          <span className="flex items-center gap-1"><CornerDownLeft size={10} /> add</span>
          <span>↑↓ navigate</span>
          <span className="ml-auto tabular-nums">{flatItems.length} item{flatItems.length === 1 ? '' : 's'}</span>
        </div>
        {error && <p className="border-t border-rose-500/20 bg-rose-500/10 px-3 py-1.5 text-[10.5px] text-rose-200">{error}</p>}
      </aside>
    </div>,
    document.body,
  );
}
