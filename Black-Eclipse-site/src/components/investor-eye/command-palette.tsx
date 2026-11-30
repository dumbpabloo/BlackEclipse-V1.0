'use client';

// ── Investor Eye — command palette ───────────────────────────────────────────
// ⌘K / Ctrl+K opens one search over every action on the surface: layers,
// time windows, countries, events, projection and analysis controls. This is the
// "more control" affordance — a user never has to hunt for a chip or a panel to
// do the thing they already named.
//
// It is portaled to <body> so its frosted surface samples the real page (an
// animated/transformed ancestor is a backdrop root and would flatten the blur).

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bookmark, Command, MapPin, Maximize2, RefreshCw, Search, Target, X,
} from '@/lib/icons';
import { COUNTRIES } from '@/lib/investor-eye/countries';
import { ALL_LAYER_IDS, LAYER_META } from '@/lib/investor-eye/layers';
import {
  TIME_RANGES, useInvestorEyeStore, type TimeRangeId,
} from '@/lib/investor-eye/store';
import type { NormalizedEvent } from '@/lib/investor-eye/types';
import { cn } from '@/lib/utils';

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint: string;
  keywords?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  events: NormalizedEvent[];
  onRefresh: () => void;
}

export function CommandPalette({ open, onClose, events, onRefresh }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const store = useInvestorEyeStore;
  const activeLayers = useInvestorEyeStore((s) => s.activeLayers);
  const selectedCountry = useInvestorEyeStore((s) => s.selectedCountry);
  const leftRailOpen = useInvestorEyeStore((s) => s.leftRailOpen);
  const rightRailOpen = useInvestorEyeStore((s) => s.rightRailOpen);

  const items = useMemo<PaletteItem[]>(() => {
    const s = store.getState();
    const out: PaletteItem[] = [];

    for (const layerId of ALL_LAYER_IDS) {
      const meta = LAYER_META[layerId];
      const on = activeLayers.includes(layerId);
      out.push({
        id: `layer:${layerId}`,
        group: 'Layers',
        label: `${on ? 'Hide' : 'Show'} ${meta.name}`,
        hint: meta.hint,
        keywords: `layer ${meta.name} ${meta.group} ${on ? 'off hide' : 'on show'}`,
        run: () => s.toggleLayer(layerId),
      });
    }

    out.push({
      id: 'ask:map',
      group: 'Ask',
      label: 'Ask the map',
      hint: 'Answer a question from observed data and annotate the map',
      keywords: 'ask question natural language chat planet',
      run: () => {
        window.dispatchEvent(new CustomEvent('be:ask-map'));
        onClose();
      },
    });

    for (const range of TIME_RANGES) {
      out.push({
        id: `window:${range.id}`,
        group: 'Time window',
        label: `${range.label} window`,
        hint: `Read the last ${range.label.toLowerCase()}`,
        keywords: `time window range ${range.label} ${range.hours}h`,
        run: () => s.setTimeRange(range.id as TimeRangeId),
      });
    }

    for (const country of COUNTRIES) {
      out.push({
        id: `country:${country.iso2}`,
        group: 'Countries',
        label: country.name,
        hint: `${country.region} · ${country.iso2}`,
        keywords: `country ${country.name} ${country.iso2} ${country.iso3} ${country.region}`,
        run: () => {
          s.setSelectedCountry(country.iso2);
          s.setSelectedEvent(null);
          s.setSelectedMarket(null);
          s.setSelectedCompany(null);
          s.setRailTab('exposure');
        },
      });
    }

    for (const event of events.slice(0, 120)) {
      out.push({
        id: `event:${event.id ?? event.dedupKey}`,
        group: 'Events',
        label: event.headline || event.title,
        hint: `${event.severity} · ${event.eventType.replace(/_/g, ' ')} · ${event.countries.join(', ')}`,
        keywords: `event ${event.title} ${event.summary ?? ''} ${event.countries.join(' ')} ${event.channels.join(' ')}`,
        run: () => {
          s.setSelectedEvent(event);
          s.setDossierOpen(true);
          s.setSelectedCountry(null);
          s.setSelectedMarket(null);
          s.setSelectedCompany(null);
        },
      });
    }

    out.push(
      {
        id: 'view:globe',
        group: 'View',
        label: '3D globe',
        hint: 'Switch the projection to the globe',
        keywords: 'globe 3d projection view map',
        run: () => s.setMapMode('globe'),
      },
      {
        id: 'view:map',
        group: 'View',
        label: 'Flat map',
        hint: 'Switch the projection to the flat map',
        keywords: 'map flat 2d projection view',
        run: () => s.setMapMode('2d'),
      },
      {
        id: 'view:labels',
        group: 'View',
        label: s.showCountryLabels ? 'Hide country names' : 'Show country names',
        hint: 'Toggle country labels on the map',
        keywords: 'labels names country toggle view',
        run: () => s.setShowCountryLabels(!s.showCountryLabels),
      },
      {
        id: 'view:stars',
        group: 'View',
        label: s.showStars ? 'Hide starfield' : 'Show starfield',
        hint: 'Toggle the decorative starfield',
        keywords: 'stars starfield background toggle',
        run: () => s.setShowStars(!s.showStars),
      },
      {
        id: 'view:heat-up',
        group: 'View',
        label: 'Heatmap intensity +0.25×',
        hint: s.activeLayers.includes('event-heatmap') ? 'Raise the heat map contrast' : 'Turns on the heatmap',
        keywords: 'heat heatmap intensity density',
        run: () => {
          if (!s.activeLayers.includes('event-heatmap')) s.toggleLayer('event-heatmap');
          s.setHeatScale(Math.min(2, s.heatScale + 0.25));
        },
      },
      {
        id: 'view:heat-down',
        group: 'View',
        label: 'Heatmap intensity −0.25×',
        hint: 'Lower the heat map contrast',
        keywords: 'heat heatmap intensity density',
        run: () => s.setHeatScale(Math.max(0.5, s.heatScale - 0.25)),
      },
      {
        id: 'view:left-rail',
        group: 'View',
        label: leftRailOpen ? 'Hide layer rail' : 'Show layer rail',
        hint: 'Toggle the left layer column',
        keywords: 'left rail layers panel toggle',
        run: () => s.toggleLeftRail(),
      },
      {
        id: 'view:right-rail',
        group: 'View',
        label: rightRailOpen ? 'Hide analysis rail' : 'Show analysis rail',
        hint: 'Toggle the right analysis column',
        keywords: 'right rail analysis panel toggle',
        run: () => s.toggleRightRail(),
      },
      {
        id: 'action:full-page',
        group: 'Actions',
        label: 'Full-page map',
        hint: 'Map only, with the control dock',
        keywords: 'full page fullscreen immersive map',
        run: () => s.setFullPage(true),
      },
      {
        id: 'action:refresh',
        group: 'Actions',
        label: 'Refresh from sources',
        hint: 'Rebuild the world state',
        keywords: 'refresh reload fetch update',
        run: onRefresh,
      },
      {
        id: 'action:clear',
        group: 'Actions',
        label: 'Clear selection',
        hint: 'Close the dossier and deselect',
        keywords: 'clear close selection escape reset',
        run: () => s.clearSelection(),
      },
      {
        id: 'action:save',
        group: 'Actions',
        label: 'Save current view',
        hint: 'Layers + window + projection as a named preset',
        keywords: 'save view preset bookmark',
        run: () => {
          const name = window.prompt('Name this view');
          if (name) s.saveView(name);
        },
      },
    );

    if (selectedCountry) {
      for (const km of [250, 500, 1000, 2000]) {
        out.push({
          id: `radius:${km}`,
          group: 'Analysis scope',
          label: `${km} km focus radius`,
          hint: `Around ${COUNTRIES.find((c) => c.iso2 === selectedCountry)?.name ?? selectedCountry}`,
          keywords: `radius distance focus scope ${km} km`,
          run: () => { s.setRadiusKm(km); s.setRailTab('exposure'); },
        });
      }
    }

    return out;
  }, [activeLayers, events, leftRailOpen, onRefresh, rightRailOpen, selectedCountry, store]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // The default view: the controls people reach for most, not 300 rows.
      const priority = ['action:refresh', 'action:full-page', 'view:globe', 'view:left-rail', 'view:right-rail'];
      return items.filter((i) => priority.includes(i.id)).concat(
        items.filter((i) => !priority.includes(i.id) && i.group === 'Time window'),
      ).slice(0, 12);
    }
    const terms = q.split(/\s+/);
    return items
      .map((item) => {
        const hay = `${item.label} ${item.hint} ${item.keywords ?? ''}`.toLowerCase();
        const score = terms.reduce((sum, term) => (hay.includes(term) ? sum + (hay.startsWith(term) ? 2 : 1) : -100), 0);
        return { item, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40)
      .map((x) => x.item);
  }, [items, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setIndex(0);
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => setIndex(0), [query]);

  if (!open || typeof document === 'undefined') return null;

  const grouped = new Map<string, PaletteItem[]>();
  for (const item of filtered) {
    const list = grouped.get(item.group) ?? [];
    list.push(item);
    grouped.set(item.group, list);
  }
  const flat = [...grouped.values()].flat();

  const runAt = (i: number) => {
    const item = flat[i];
    if (!item) return;
    item.run();
    onClose();
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-start justify-center bg-black/40 px-3 pt-[12vh]">
      <div className="glass-card-strong w-full max-w-xl overflow-hidden rounded-2xl border border-white/12 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2.5">
          <Command size={14} className="text-primary" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); onClose(); }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => flat.length ? (i + 1) % flat.length : 0);
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => flat.length ? (i - 1 + flat.length) % flat.length : 0);
              }
              if (e.key === 'Enter') { e.preventDefault(); runAt(index); }
            }}
            placeholder="Search layers, countries, events or commands…"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-foreground outline-none placeholder:text-muted-foreground/60"
            aria-label="Command palette search"
          />
          <kbd className="rounded border border-white/10 bg-white/[0.04] px-1 py-0.5 font-mono text-[9px] text-muted-foreground">ESC</kbd>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground cursor-pointer" aria-label="Close command palette">
            <X size={12} />
          </button>
        </div>

        <div className="max-h-[54vh] overflow-y-auto px-1.5 py-1.5 scrollbar-hide">
          {flat.length === 0 && (
            <div className="flex items-center gap-2 px-3 py-6 text-[10px] italic text-muted-foreground/70">
              <Search size={12} /> Nothing matches “{query}”.
            </div>
          )}
          {[...grouped.entries()].map(([group, list]) => (
            <section key={group} className="mb-1">
              <div className="px-2 py-1 text-[8px] font-bold uppercase tracking-widest text-muted-foreground/60">
                {group}
              </div>
              {list.map((item) => {
                const i = flat.indexOf(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setIndex(i)}
                    onClick={() => runAt(i)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left cursor-pointer',
                      i === index ? 'bg-primary/15 text-foreground' : 'text-muted-foreground hover:bg-white/[0.04]',
                    )}
                  >
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-white/10 text-muted-foreground/80">
                      {item.group === 'Layers' ? <Target size={10} />
                        : item.group === 'Countries' ? <MapPin size={10} />
                        : item.group === 'Events' ? <Search size={10} />
                        : item.group === 'Actions' && item.id === 'action:refresh' ? <RefreshCw size={10} />
                        : item.group === 'Actions' && item.id === 'action:full-page' ? <Maximize2 size={10} />
                        : item.group === 'Actions' && item.id === 'action:save' ? <Bookmark size={10} />
                        : <Command size={10} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[10.5px] font-medium text-foreground/90">{item.label}</span>
                      <span className="block truncate text-[8.5px] text-muted-foreground/60">{item.hint}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[8px] text-muted-foreground/35">↵</span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>

        <div className="flex items-center justify-between border-t border-white/10 px-3 py-1.5 font-mono text-[8px] text-muted-foreground/55">
          <span>↑↓ navigate · ↵ run · esc close</span>
          <span>⌘K</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
