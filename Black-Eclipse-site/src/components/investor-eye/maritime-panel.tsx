'use client';

// ── Investor Eye — maritime flow monitor ─────────────────────────────────────
// IMF PortWatch daily AIS baseline for the 28 tracked chokepoints and the
// world's largest ports. An investor uses this to see whether physical trade is
// moving above or below its recent baseline — not as a live vessel count.
//
// Status = latest 7 observed days vs the preceding 7. Missing days are left
// missing, and the panel always carries the source + caveat.
//
// The optional AIS strip is a SHORT live sample (AISStream, operator key). It is
// deliberately separate from the daily PortWatch baseline so a handful of live
// pings can never be mistaken for a transit statistic.

import { useEffect, useMemo, useState } from 'react';
import { Ship } from '@/lib/icons';
import { distanceKm } from '@/lib/investor-eye/exposure';
import { SEVERITY_COLORS } from '@/lib/investor-eye/layers';
import type { NormalizedEvent, EventSeverity } from '@/lib/investor-eye/types';
import {
  MARITIME_STATUS_LABEL, maritimeStatusColor,
  type MaritimeNode, type MaritimePayload,
} from '@/lib/investor-eye/maritime';
import { openSettingsSection } from '@/lib/investor-eye/navigation';
import { aisStatusLabel, type AisPayload } from '@/lib/investor-eye/ais';
import { cn } from '@/lib/utils';

type Filter = 'chokepoints' | 'ports';

export function MaritimePanel({
  payload, loading, events, ais, aisLoading,
}: {
  payload: MaritimePayload | null; loading?: boolean; events: NormalizedEvent[];
  ais?: AisPayload | null; aisLoading?: boolean;
}) {
  const [filter, setFilter] = useState<Filter>('chokepoints');
  const [sort, setSort] = useState<'pressure' | 'change' | 'annual'>('pressure');

  // If PortWatch has port daily data but no chokepoint daily rows, show the
  // ports rather than an empty table. Never hide the missing chokepoint data:
  // the filter chips stay available and the source caveat remains.
  useEffect(() => {
    if (!payload || payload.status !== 'ok') return;
    const hasChoke = payload.nodes.some((n) => n.kind === 'chokepoint' && n.latest != null);
    const hasPort = payload.nodes.some((n) => n.kind === 'port' && n.latest != null);
    if (!hasChoke && hasPort) setFilter('ports');
  }, [payload]);

  const nodes = useMemo(() => {
    const all = payload?.nodes ?? [];
    const kind = filter === 'chokepoints' ? 'chokepoint' : 'port';
    const rank = (n: MaritimeNode) => {
      if (n.status === 'constricted') return 3;
      if (n.status === 'watch') return 2;
      if (n.status === 'surging') return 1;
      return 0;
    };
    return all
      .filter((n) => n.kind === kind)
      .map((node) => {
        const nearby = events.filter((event) => {
          if (typeof event.lon !== 'number' || typeof event.lat !== 'number') return false;
          return distanceKm({ lon: node.lon, lat: node.lat }, { lon: event.lon, lat: event.lat }) <= 500;
        });
        const topSeverity: EventSeverity = nearby.some((e) => e.severity === 'critical') ? 'critical'
          : nearby.some((e) => e.severity === 'high') ? 'high'
            : nearby.some((e) => e.severity === 'medium') ? 'medium' : 'low';
        return { node, nearbyCount: nearby.length, topSeverity };
      })
      .sort((a, b) => {
        if (sort === 'annual') return (b.node.annualVessels ?? 0) - (a.node.annualVessels ?? 0);
        if (sort === 'change') return (a.node.changePct ?? 999) - (b.node.changePct ?? 999);
        return rank(b.node) - rank(a.node)
          || b.nearbyCount - a.nearbyCount
          || (a.node.changePct ?? 999) - (b.node.changePct ?? 999);
      });
  }, [payload, filter, sort, events]);

  const constricted = (payload?.nodes ?? []).filter((n) => n.status === 'constricted').length;
  const watch = (payload?.nodes ?? []).filter((n) => n.status === 'watch').length;
  const flowNodes = (payload?.nodes ?? []).filter((n) => n.latest != null).length;

  if (loading && !payload) {
    return <div className="px-2 py-8 text-center text-[10px] italic text-muted-foreground/70">Loading IMF PortWatch…</div>;
  }
  if (!payload || payload.status !== 'ok') {
    return (
      <div className="space-y-2">
        <div className="rounded-xl border border-border/25 px-3 py-3 text-[10px] leading-relaxed text-muted-foreground">
          <div className="font-semibold text-foreground">Maritime feed unavailable</div>
          <p className="mt-1">IMF PortWatch did not return a usable daily baseline. No transit numbers are estimated.</p>
          {payload?.errors?.[0] && <p className="mt-1 font-mono text-[8px] text-muted-foreground/60">{payload.errors[0]}</p>}
        </div>
        <AisStrip payload={ais ?? null} loading={aisLoading} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="grid grid-cols-3 gap-1">
        <Kpi label="Flow nodes" value={`${flowNodes}/${payload.nodes.length}`} tone={flowNodes ? 'default' : 'muted'} />
        <Kpi label="Constricted" value={String(constricted)} tone={constricted ? 'danger' : 'muted'} />
        <Kpi label="Watch" value={String(watch)} tone={watch ? 'warn' : 'muted'} />
      </div>

      <AisStrip payload={ais ?? null} loading={aisLoading} />

      <div className="mt-2 flex flex-wrap items-center gap-1">
        {(['chokepoints', 'ports'] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={cn(
              'rounded border px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-wider cursor-pointer',
              filter === f
                ? 'border-primary/40 bg-primary/15 text-primary'
                : 'border-white/10 text-muted-foreground hover:text-foreground',
            )}
          >
            {f}
          </button>
        ))}
        <span className="ml-auto font-mono text-[8px] text-muted-foreground/50">SORT</span>
        {(['pressure', 'change', 'annual'] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setSort(s)}
            className={cn(
              'rounded px-1 py-0.5 font-mono text-[8px] uppercase tracking-wider cursor-pointer',
              sort === s ? 'text-foreground' : 'text-muted-foreground/60 hover:text-foreground',
            )}
          >
            {s}
          </button>
        ))}
      </div>

      <div className="mt-1.5 min-h-0 flex-1 overflow-y-auto pr-0.5 scrollbar-hide">
        <div className="grid grid-cols-[minmax(0,1.4fr)_46px_40px_42px_28px] gap-1 border-b border-white/[0.07] px-1 pb-1 font-mono text-[7px] uppercase tracking-wider text-muted-foreground/50">
          <span>Node</span>
          <span className="text-right">Latest</span>
          <span className="text-right">7d</span>
          <span className="text-right">vs prior</span>
          <span className="text-right">EV</span>
        </div>
        {nodes.map(({ node, nearbyCount, topSeverity }) => (
          <div
            key={node.id}
            className="grid grid-cols-[minmax(0,1.4fr)_46px_40px_42px_28px] items-center gap-1 border-b border-white/[0.04] px-1 py-1.5"
            title={`${node.name} · ${MARITIME_STATUS_LABEL[node.status]}${node.industries.length ? ` · ${node.industries.join(', ')}` : ''}`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: node.latest != null
                      ? maritimeStatusColor(node.status)
                      : nearbyCount > 0 ? SEVERITY_COLORS[topSeverity] : 'rgba(148,163,184,0.45)',
                  }}
                />
                <span className="truncate text-[9.5px] font-medium text-foreground/90">{node.name}</span>
              </div>
              <div className="truncate pl-2.5 font-mono text-[7.5px] text-muted-foreground/55">
                {node.latest != null
                  ? `${MARITIME_STATUS_LABEL[node.status]} · ${node.country ?? node.iso3 ?? '—'}`
                  : nearbyCount > 0
                    ? `EVENT ${topSeverity.toUpperCase()} · ${node.country ?? node.iso3 ?? '—'}`
                    : `NO FLOW · ${node.country ?? node.iso3 ?? '—'}`}
              </div>
            </div>
            <span className="text-right font-mono text-[9px] text-foreground/80">{node.latest ?? '—'}</span>
            <span className="text-right font-mono text-[8px] text-muted-foreground/70">{node.avg7 ?? '—'}</span>
            <span
              className={cn(
                'text-right font-mono text-[8px]',
                node.changePct == null ? 'text-muted-foreground/40'
                  : node.changePct <= -10 ? 'text-red-400'
                    : node.changePct >= 20 ? 'text-emerald-400' : 'text-muted-foreground',
              )}
            >
              {node.changePct == null ? '—' : `${node.changePct > 0 ? '+' : ''}${node.changePct.toFixed(0)}%`}
            </span>
            <span
              className="text-right font-mono text-[8px]"
              style={{ color: nearbyCount > 0 ? SEVERITY_COLORS[topSeverity] : 'rgba(148,163,184,0.45)' }}
            >
              {nearbyCount}
            </span>
          </div>
        ))}
        {nodes.length === 0 && (
          <div className="px-2 py-5 text-center text-[10px] italic text-muted-foreground/60">No nodes returned.</div>
        )}
      </div>

      <div className="mt-1.5 flex items-start gap-1 border-t border-white/[0.06] pt-1.5 text-[7.5px] leading-relaxed text-muted-foreground/45">
        <Ship size={9} className="mt-0.5 shrink-0" />
        <span>{payload.attribution} · {payload.disclaimer}</span>
      </div>
    </div>
  );
}

function AisStrip({ payload, loading }: { payload: AisPayload | null; loading?: boolean }) {
  const top = useMemo(
    () => (payload?.status === 'ok' ? [...payload.nodes].sort((a, b) => (b.sog ?? 0) - (a.sog ?? 0)).slice(0, 3) : []),
    [payload],
  );

  if (!payload || payload.status === 'key_required') {
    return (
      <button
        type="button"
        onClick={() => openSettingsSection('investor-eye')}
        className="mt-2 flex w-full items-center gap-1.5 rounded-lg border border-dashed border-white/[0.12] px-2 py-1.5 text-left text-[8px] leading-relaxed text-muted-foreground/70 transition-colors hover:border-primary/35 hover:text-foreground cursor-pointer"
      >
        <Ship size={9} className="shrink-0" />
        <span>
          <span className="font-mono font-semibold uppercase tracking-wider text-foreground/80">Live AIS</span>
          {' '}— optional. Add an AISStream key in Settings → Investor Eye to sample live vessel positions.
        </span>
      </button>
    );
  }

  if (payload.status !== 'ok') {
    return (
      <div className="mt-2 rounded-lg border border-white/[0.07] px-2 py-1.5 text-[8px] leading-relaxed text-muted-foreground/55">
        <span className="font-mono font-semibold uppercase tracking-wider text-foreground/70">Live AIS</span>
        {' '}— key present, but no position reports in the last sample window.
        {payload.error ? ` ${payload.error}` : ''}
      </div>
    );
  }

  return (
    <div className="mt-2 rounded-lg border border-white/[0.07] bg-white/[0.02] px-2 py-1.5">
      <div className="flex items-center gap-1.5 text-[8px]">
        <span className="relative flex h-1.5 w-1.5">
          <span className="absolute inline-flex h-full w-full rounded-full bg-cyan-400/70" />
        </span>
        <span className="font-mono font-semibold uppercase tracking-[0.14em] text-cyan-300/90">Live AIS</span>
        <span className="font-mono text-foreground/80">{payload.nodes.length} vessels</span>
        <span className="ml-auto font-mono text-[7px] text-muted-foreground/45">sample · not census</span>
      </div>
      {top.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[8px] text-muted-foreground/70">
          {top.map((v) => (
            <span key={v.mmsi} className="truncate">
              {v.name} <span className="font-mono text-foreground/75">{v.sog == null ? '—' : `${v.sog.toFixed(1)} kn`}</span>
              {v.navStatus != null && (
                <span className="text-muted-foreground/45"> · {aisStatusLabel(v.navStatus)}</span>
              )}
            </span>
          ))}
        </div>
      )}
      <div className="mt-1 text-[7px] leading-relaxed text-muted-foreground/40">
        {payload.disclaimer}
      </div>
    </div>
  );
}

function Kpi({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'danger' | 'warn' | 'muted' }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-1.5 py-1">
      <div className="text-[7px] uppercase tracking-widest text-muted-foreground/55">{label}</div>
      <div className={cn(
        'mt-0.5 font-mono text-[12px] font-semibold',
        tone === 'danger' ? 'text-red-400' : tone === 'warn' ? 'text-amber-300' : tone === 'muted' ? 'text-muted-foreground/60' : 'text-foreground',
      )}>{value}</div>
    </div>
  );
}
