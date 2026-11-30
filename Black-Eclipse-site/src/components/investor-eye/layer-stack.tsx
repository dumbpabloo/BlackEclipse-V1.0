'use client';

// ── Investor Eye — layer stack ───────────────────────────────────────────────
// The left rail of the workbench. It is deliberately a vertical, searchable
// stack (not a horizontal chip strip): layers are the primary control on a map
// page, and a tall list can show a name, its group, its availability and its
// state without truncating everything to 3 letters.
//
// Controls: search, show all / none, per-group solo, per-layer toggle, and the
// heatmap intensity multiplier. Every control writes the same store the map
// reads, so there is no second source of layer state.

import { useMemo, useState } from 'react';
import { Flame, Search, Settings2, X } from '@/lib/icons';
import {
  ALL_LAYER_IDS, LAYER_META, groupedLayerIds,
  type LayerId,
} from '@/lib/investor-eye/layers';
import { useInvestorEyeStore } from '@/lib/investor-eye/store';
import { cn } from '@/lib/utils';
import { SymbolGlyph } from './layer-controller';

interface LayerStackProps {
  active: LayerId[];
  onToggle: (id: LayerId) => void;
  available: Set<string>;
  className?: string;
}

export function LayerStack({ active, onToggle, available, className }: LayerStackProps) {
  const setLayers = useInvestorEyeStore((s) => s.setLayers);
  const heatScale = useInvestorEyeStore((s) => s.heatScale);
  const setHeatScale = useInvestorEyeStore((s) => s.setHeatScale);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groupedLayerIds()
      .map(({ group, ids }) => ({
        group,
        ids: ids.filter((id) => !q || LAYER_META[id].name.toLowerCase().includes(q)
          || LAYER_META[id].hint.toLowerCase().includes(q)),
      }))
      .filter((g) => g.ids.length > 0);
  }, [query]);

  const toggleGroup = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <aside className={cn('glass-card flex min-h-0 flex-col overflow-hidden rounded-2xl border border-white/10 dark:border-white/5', className)}>
      <div className="border-b border-white/10 px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Settings2 size={12} className="text-primary" />
            <span className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">Layers</span>
          </div>
          <span className="font-mono text-[9px] text-muted-foreground/70">
            {active.length}/{ALL_LAYER_IDS.length}
          </span>
        </div>
        <div className="mt-1.5 flex items-center gap-1">
          <button
            type="button"
            onClick={() => setLayers([...ALL_LAYER_IDS])}
            className="flex-1 rounded-md border border-border/30 px-1.5 py-1 text-[9px] font-semibold text-muted-foreground hover:border-primary/40 hover:text-foreground cursor-pointer"
          >
            ALL
          </button>
          <button
            type="button"
            onClick={() => setLayers([])}
            className="flex-1 rounded-md border border-border/30 px-1.5 py-1 text-[9px] font-semibold text-muted-foreground hover:border-primary/40 hover:text-foreground cursor-pointer"
          >
            NONE
          </button>
        </div>
        <div className="relative mt-1.5">
          <Search size={11} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground/60" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter layers…"
            className="w-full rounded-lg border border-border/40 bg-background/60 py-1.5 pl-7 pr-6 text-[10px] text-foreground outline-none placeholder:text-muted-foreground/50 focus:border-primary/40"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
              aria-label="Clear layer filter"
            >
              <X size={10} />
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5 scrollbar-hide">
        {groups.length === 0 && (
          <div className="px-2 py-6 text-center text-[10px] italic text-muted-foreground/70">
            No layer matches “{query}”.
          </div>
        )}
        {groups.map(({ group, ids }) => {
          const isCollapsed = collapsed.has(group.id);
          const groupActive = ids.filter((id) => active.includes(id));
          return (
            <section key={group.id} className="mb-1">
              <div className="flex items-center gap-1 px-1 py-1">
                <button
                  type="button"
                  onClick={() => toggleGroup(group.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                  aria-expanded={!isCollapsed}
                >
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: group.color }} />
                  <span className="truncate text-[8px] font-bold uppercase tracking-widest text-muted-foreground/80">
                    {group.name}
                  </span>
                  <span className="font-mono text-[8px] text-muted-foreground/45">
                    {groupActive.length}/{ids.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setLayers(ids)}
                  title={`Show only ${group.name}`}
                  className="rounded px-1 py-0.5 font-mono text-[8px] text-muted-foreground/60 hover:bg-accent/50 hover:text-foreground cursor-pointer"
                >
                  SOLO
                </button>
              </div>
              {!isCollapsed && ids.map((id) => {
                const meta = LAYER_META[id];
                const on = active.includes(id);
                const hasData = available.has(id);
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onToggle(id)}
                    aria-pressed={on}
                    title={hasData ? `${meta.hint} · Phase ${meta.phase}` : `${meta.name} — no data in this window`}
                    className={cn(
                      'group mb-0.5 flex w-full items-center gap-2 rounded-lg border px-1.5 py-1.5 text-left transition-colors cursor-pointer',
                      on
                        ? 'border-white/10 bg-white/[0.04]'
                        : 'border-transparent hover:bg-accent/30',
                      !hasData && 'opacity-50',
                    )}
                  >
                    <span
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border"
                      style={{
                        borderColor: on ? `${meta.color}66` : 'rgba(255,255,255,0.08)',
                        backgroundColor: on ? `${meta.color}1f` : 'transparent',
                      }}
                    >
                      <SymbolGlyph
                        glyph={meta.glyph}
                        symbol={meta.symbol}
                        color={on ? meta.color : 'currentColor'}
                        size={10}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn('block truncate text-[10px] font-semibold', on ? 'text-foreground' : 'text-muted-foreground')}>
                        {meta.name}
                      </span>
                      <span className="block truncate text-[8px] text-muted-foreground/55">
                        {hasData ? `${meta.phase === 2 ? 'P2 · ' : ''}${meta.hint}` : 'No data in window'}
                      </span>
                    </span>
                    <span
                      className={cn('h-1.5 w-1.5 shrink-0 rounded-full', on ? '' : 'bg-muted-foreground/25')}
                      style={on ? { backgroundColor: meta.color } : undefined}
                    />
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>

      <div className="border-t border-white/10 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
            <Flame size={11} className="text-orange-400" />
            Heat intensity
          </span>
          <span className="font-mono text-[9px] text-muted-foreground">{heatScale.toFixed(2)}×</span>
        </div>
        <input
          type="range"
          min={0.5}
          max={2}
          step={0.05}
          value={heatScale}
          onChange={(e) => setHeatScale(Number(e.target.value))}
          className="mt-1.5 h-1 w-full accent-[color:var(--primary)]"
          aria-label="Event heatmap intensity"
        />
        <div className="mt-1 flex justify-between font-mono text-[8px] text-muted-foreground/50">
          <span>soft</span>
          <button
            type="button"
            onClick={() => setHeatScale(1)}
            className="text-muted-foreground/60 hover:text-foreground cursor-pointer"
          >
            reset 1.00×
          </button>
          <span>hot</span>
        </div>
      </div>
    </aside>
  );
}
