'use client';

// ── Investor Eye — analysis rail ─────────────────────────────────────────────
// The right-hand workstation column. Five jobs, one rail:
//
//   Brief      what changed, ranked signals, channel scenarios
//   Exposure   country table + the focus-radius scope
//   Selection  the clicked event / country / company (or a compact event list)
//   Deep       risk, alerts, transmissions, portfolio sectors, research, graph
//   Sources    provenance, feed health, governance
//
// Keeping these as tabs (rather than one long scroll) is the core UX change:
// the map never shrinks below the fold, and the pane a user is reading doesn't
// get pushed away by a different question's panel.

import { useMemo } from 'react';
import { ChevronRight, MapPin, Target, X } from '@/lib/icons';
import { TabBar } from '@/components/ui/tab-bar';
import { DataStatusChip } from './data-status';
import { EventPanel } from './event-panel';
import { CountryPanel } from './country-panel';
import { CompanyPanel } from './company-panel';
import { SourceHealthPanel } from './source-health-panel';
import { MaritimePanel } from './maritime-panel';
import { SpacePanel } from './space-panel';
import { InfrastructurePanel } from './infrastructure-panel';
import { RiskPanel } from './risk-panel';
import { AlertsPanel } from './alerts-panel';
import { TransmissionsPanel } from './transmissions-panel';
import { GraphPanel } from './graph-panel';
import { PortfolioPanel } from './portfolio-panel';
import { ConflictResearchPanel } from './conflict-research-panel';
import { WhatChanged } from './what-changed';
import { SignalBoard } from './signal-board';
import { ScenarioBoard } from './scenario-board';
import { ExposureTable } from './exposure-table';
import {
  RAIL_TABS, useInvestorEyeStore, type RailTab,
} from '@/lib/investor-eye/store';import type { CountryExposure, Scenario, Signal } from '@/lib/investor-eye/exposure';
import type { MaritimePayload } from '@/lib/investor-eye/maritime';
import type { AisPayload } from '@/lib/investor-eye/ais';
import type { SatellitePayload, SatellitePosition } from '@/lib/investor-eye/satellites';
import type { FlightsPayload } from '@/lib/investor-eye/flights';
import type { CountrySummary, InvestorEyeState, NormalizedEvent } from '@/lib/investor-eye/types';
import { SEVERITY_COLORS } from '@/lib/investor-eye/layers';
import { relativeAge } from '@/lib/investor-eye/format';
import { cn } from '@/lib/utils';

interface AnalysisRailProps {
  state: InvestorEyeState | null;
  loading: boolean;
  unavailable: boolean;
  hours: number;
  rows: CountryExposure[];
  signals: Signal[];
  scenarios: Scenario[];
  portfolioCountries: number;
  radiusKm: number;
  radiusEventCount: number;
  maritime: MaritimePayload | null;
  maritimeLoading: boolean;
  ais: AisPayload | null;
  aisLoading: boolean;
  satellites: SatellitePayload | null;
  satellitePositions: SatellitePosition[];
  flights: FlightsPayload | null;
  focus: { name: string; lon: number; lat: number } | null;
  globeBrightness: 'dim' | 'standard' | 'bright';
  onGlobeBrightness: (level: 'dim' | 'standard' | 'bright') => void;
  onSelectCountry: (iso2: string) => void;
  onSelectEvent: (event: NormalizedEvent) => void;
  onOpenEvent: (event: NormalizedEvent) => void;
  onOpenDossier: () => void;
  /** Render inside the HUD panel frame instead of its own glass card. */
  embedded?: boolean;
  onClose?: () => void;
  className?: string;
}

export function AnalysisRail({
  state, loading, unavailable, hours, rows, signals, scenarios,
  portfolioCountries, radiusKm, radiusEventCount,
  maritime, maritimeLoading,
  ais, aisLoading,
  satellites, satellitePositions, flights, focus, globeBrightness, onGlobeBrightness,
  onSelectCountry, onSelectEvent, onOpenEvent, onOpenDossier,
  embedded = false, onClose, className,
}: AnalysisRailProps) {
  const tab = useInvestorEyeStore((s) => s.railTab);
  const setRailTab = useInvestorEyeStore((s) => s.setRailTab);
  const selectedCountry = useInvestorEyeStore((s) => s.selectedCountry);
  const selectedEvent = useInvestorEyeStore((s) => s.selectedEvent);
  const selectedCompany = useInvestorEyeStore((s) => s.selectedCompany);
  const setSelectedEvent = useInvestorEyeStore((s) => s.setSelectedEvent);
  const setSelectedCountry = useInvestorEyeStore((s) => s.setSelectedCountry);
  const setSelectedCompany = useInvestorEyeStore((s) => s.setSelectedCompany);
  const setRadiusKm = useInvestorEyeStore((s) => s.setRadiusKm);

  const countrySummary: CountrySummary | undefined = useMemo(
    () => state?.countries.find((c) => c.iso2 === selectedCountry),
    [state, selectedCountry],
  );
  const selectedRow = rows.find((r) => r.iso2 === selectedCountry);

  const recent = useMemo(
    () => [...(state?.events ?? [])]
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
      .slice(0, 40),
    [state],
  );

  return (
    <aside className={cn(
      embedded
        ? 'flex h-full min-h-0 flex-col [&_.glass-card]:!border-transparent [&_.glass-card]:!bg-transparent [&_.glass-card]:!shadow-none [&_.glass-card]:!backdrop-blur-none'
        : 'glass-card flex min-h-0 flex-col overflow-hidden rounded-2xl border border-white/10 dark:border-white/5',
      className,
    )}>
      <div className="border-b border-white/10 px-2.5 pt-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="font-mono text-[9px] font-bold uppercase tracking-[0.18em] text-primary/90">
            {embedded ? `Intelligence · ${RAIL_TABS.find((t) => t.id === tab)?.label ?? 'Brief'}` : 'Analysis'}
          </span>
          <div className="flex items-center gap-1">
            {state && <DataStatusChip status={state.status} />}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label="Close intelligence panel"
              >
                <X size={11} />
              </button>
            )}
          </div>
        </div>
        <TabBar
          variant="subtle"
          wrap
          className={cn('!mb-0 mt-1 !rounded-xl !p-0.5', embedded && 'hidden')}
          items={RAIL_TABS.map((t) => ({
            id: t.id,
            label: t.label,
            badge: t.id === 'exposure' && rows.length > 0
              ? <span className="ml-0.5 rounded-sm bg-white/[0.06] px-1 font-mono text-[8px] text-muted-foreground">{rows.length}</span>
              : t.id === 'brief' && signals.length > 0
                ? <span className="ml-0.5 rounded-sm bg-primary/15 px-1 font-mono text-[8px] text-primary">{signals.length}</span>
                : undefined,
          }))}
          activeId={tab}
          onChange={(id) => setRailTab(id as RailTab)}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2 scrollbar-hide">
        {loading && (
          <div className="px-2 py-8 text-center text-[10px] italic text-muted-foreground/70">
            Loading world state…
          </div>
        )}
        {!loading && unavailable && (
          <div className="rounded-xl border border-red-500/20 bg-red-500/[0.04] px-3 py-3 text-[10px] text-muted-foreground">
            <div className="font-semibold text-red-300">DATA UNAVAILABLE</div>
            <p className="mt-1 leading-relaxed">
              No sources responded for this window. Nothing is estimated or filled in.
              {state?.lastKnownAt ? ` Last known ${relativeAge(state.lastKnownAt)}.` : ''}
            </p>
          </div>
        )}

        {!loading && !unavailable && tab === 'brief' && state && (
          <div className="space-y-2">
            <Section
              title="Signals"
              aside="severity × relevance × corroboration × recency"
            >
              <SignalBoard
                signals={signals}
                onSelect={(signal) => { onSelectEvent(signal.event); onOpenDossier(); }}
                onFocusCountry={onSelectCountry}
              />
            </Section>
            <Section title="Channel scenarios" aside="observed, not forecast">
              <ScenarioBoard scenarios={scenarios} onFocusCountry={onSelectCountry} />
            </Section>
            <Section title="Window read" aside={`${hours}h`}>
              <WhatChanged events={state.events} markets={state.markets} windowHours={hours} />
            </Section>
            <p className="px-1 text-[8px] leading-relaxed text-muted-foreground/45">
              Scores describe observed events and your own concentration. They are
              not probabilities, price targets, or investment advice.
            </p>
          </div>
        )}

        {!loading && !unavailable && tab === 'exposure' && (
          <div className="flex h-full min-h-0 flex-col">
            <div className="grid grid-cols-3 gap-1">
              <Kpi label="Countries" value={String(rows.length)} />
              <Kpi label="In portfolio" value={String(portfolioCountries)} tone={portfolioCountries > 0 ? 'primary' : 'muted'} />
              <Kpi
                label="Top pressure"
                value={rows[0] ? `${rows[0].iso2} ${Math.round(rows[0].exposureScore * 100)}` : '—'}
                tone={rows[0] && rows[0].exposureScore >= 0.66 ? 'danger' : 'default'}
              />
            </div>

            <div className="mt-2 rounded-xl border border-white/[0.07] bg-white/[0.015] px-2 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
                  <Target size={10} className="text-primary" />
                  Focus radius
                </span>
                {selectedCountry ? (
                  <button
                    type="button"
                    onClick={() => setSelectedCountry(null)}
                    className="flex items-center gap-0.5 text-[8px] text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X size={9} /> clear
                  </button>
                ) : null}
              </div>
              {selectedCountry ? (
                <>
                  <div className="mt-1 flex items-center gap-1.5">
                    <span className="font-mono text-[9px] text-primary">{selectedCountry}</span>
                    <span className="truncate text-[9px] text-muted-foreground">
                      {selectedRow?.name ?? countrySummary?.name ?? selectedCountry}
                    </span>
                    <span className="ml-auto shrink-0 font-mono text-[8px] text-muted-foreground/70">
                      {radiusKm > 0 ? `${radiusEventCount} events in ${radiusKm} km` : 'radius off'}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {[0, 250, 500, 1000, 2000].map((km) => (
                      <button
                        key={km}
                        type="button"
                        onClick={() => setRadiusKm(km)}
                        className={cn(
                          'rounded-md border px-1.5 py-0.5 font-mono text-[8px] transition-colors cursor-pointer',
                          radiusKm === km
                            ? 'border-primary/40 bg-primary/15 text-primary'
                            : 'border-border/30 text-muted-foreground hover:border-primary/30 hover:text-foreground',
                        )}
                      >
                        {km === 0 ? 'OFF' : `${km}km`}
                      </button>
                    ))}
                  </div>
                  {radiusKm > 0 && (
                    <input
                      type="range"
                      min={100}
                      max={2000}
                      step={50}
                      value={Math.max(100, radiusKm)}
                      onChange={(e) => setRadiusKm(Number(e.target.value))}
                      className="mt-1.5 h-1 w-full accent-[color:var(--primary)]"
                      aria-label="Focus radius in kilometres"
                    />
                  )}
                </>
              ) : (
                <p className="mt-1 text-[9px] leading-relaxed text-muted-foreground/60">
                  Select a country on the map or in the table below, then scope the
                  event layers to a radius around it.
                </p>
              )}
            </div>

            <div className="mt-2 min-h-[260px] flex-1">
              <ExposureTable
                rows={rows}
                selectedIso={selectedCountry}
                onSelect={onSelectCountry}
                portfolioCountries={portfolioCountries}
              />
            </div>
          </div>
        )}

        {!loading && tab === 'maritime' && (
          <div className="h-full min-h-0">
            <MaritimePanel payload={maritime} loading={maritimeLoading} events={state?.events ?? []} ais={ais} aisLoading={aisLoading} />
          </div>
        )}

        {!loading && tab === 'space' && (
          <div className="h-full min-h-0">
            <SpacePanel
              satellites={satellites}
              positions={satellitePositions}
              flights={flights}
              focus={focus}
              globeBrightness={globeBrightness}
              onGlobeBrightness={onGlobeBrightness}
            />
          </div>
        )}

        {!loading && !unavailable && tab === 'selection' && (
          <div className="space-y-2">
            {selectedEvent ? (
              <div className="h-[min(62vh,560px)] overflow-hidden rounded-xl border border-white/10">
                <EventPanel
                  event={selectedEvent}
                  onClose={() => setSelectedEvent(null)}
                  onSelectCountry={(iso2) => { setSelectedEvent(null); onSelectCountry(iso2); }}
                  onOpen={onOpenDossier}
                />
              </div>
            ) : selectedCompany ? (
              <div className="max-h-[62vh] overflow-hidden rounded-xl border border-white/10">
                <CompanyPanel
                  company={selectedCompany}
                  onClose={() => setSelectedCompany(null)}
                  onSelectCountry={(iso2) => { setSelectedCompany(null); onSelectCountry(iso2); }}
                />
              </div>
            ) : selectedCountry ? (
              <div className="h-[min(62vh,560px)] overflow-hidden rounded-xl border border-white/10">
                <CountryPanel
                  iso2={selectedCountry}
                  name={countrySummary?.name ?? selectedCountry}
                  hours={hours}
                  onClose={() => setSelectedCountry(null)}
                  onSelectEvent={onSelectEvent}
                />
              </div>
            ) : (
              <>
                <div className="rounded-xl border border-dashed border-border/30 px-3 py-2 text-[9px] leading-relaxed text-muted-foreground/65">
                  Click a pin, a country or a signal. The dossier opens here, beside
                  the map, instead of below the fold.
                </div>
                <Section title="Latest events" aside={`${recent.length}`}>
                  <div className="space-y-0.5">
                    {recent.map((event) => (
                      <button
                        key={event.id ?? event.dedupKey}
                        type="button"
                        onClick={() => onSelectEvent(event)}
                        onDoubleClick={() => onOpenEvent(event)}
                        className="flex w-full items-start gap-1.5 rounded-lg px-1.5 py-1 text-left hover:bg-white/[0.04] cursor-pointer"
                      >
                        <span
                          className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: SEVERITY_COLORS[event.severity] }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="line-clamp-2 text-[9.5px] leading-snug text-foreground/85">
                            {event.headline || event.title}
                          </span>
                          <span className="mt-0.5 flex items-center gap-1 font-mono text-[8px] text-muted-foreground/55">
                            <span>{event.countries.slice(0, 3).join(' ') || '—'}</span>
                            <span>·</span>
                            <span>{relativeAge(event.publishedAt)}</span>
                          </span>
                        </span>
                        <ChevronRight size={10} className="mt-1 shrink-0 text-muted-foreground/30" />
                      </button>
                    ))}
                    {recent.length === 0 && (
                      <div className="px-2 py-5 text-center text-[10px] italic text-muted-foreground/60">
                        No events in this window.
                      </div>
                    )}
                  </div>
                </Section>
              </>
            )}
          </div>
        )}

        {!loading && tab === 'deep' && (
          <div className="space-y-2">
            <Section title="Risk dimensions" aside="decomposable, not a forecast">
              <RiskPanel />
            </Section>
            <Section title="Strategic infrastructure" aside="datacenters · hydro">
              <InfrastructurePanel />
            </Section>
            <Section title="Alerts" aside="your rules">
              <AlertsPanel />
            </Section>
            <Section title="Transmission chains" aside="event → channel → asset">
              <TransmissionsPanel />
            </Section>
            <Section title="Portfolio exposure" aside="sector + intersections">
              <PortfolioPanel />
            </Section>
            {state && (
              <Section title="Cited research" aside="AI-assisted, cited">
                <ConflictResearchPanel windowHours={hours} />
              </Section>
            )}
            <Section title="Relationship graph" aside="observed + inferred">
              <GraphPanel />
            </Section>
          </div>
        )}

        {!loading && tab === 'sources' && (
          <div className="space-y-2">
            {state && (
              <div className="rounded-xl border border-white/[0.06] px-2.5 py-2">
                <div className="flex items-center justify-between text-[9px]">
                  <span className="font-bold uppercase tracking-widest text-muted-foreground">Window</span>
                  <span className="font-mono text-muted-foreground/70">{state.windowHours}h · {state.events.length} events</span>
                </div>
                <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[8.5px] text-muted-foreground/70">
                  <span>provenance <b className="text-foreground/80">{state.status.provenance}</b></span>
                  <span>generated <b className="text-foreground/80">{relativeAge(state.generatedAt)}</b></span>
                  <span>retained <b className="text-foreground/80">{state.events.filter((e) => e.replayed).length}</b></span>
                  <span>sources <b className="text-foreground/80">{state.status.sources.length}</b></span>
                </div>
              </div>
            )}
            <Section title="Source health" aside="from the real run log">
              <SourceHealthPanel />
            </Section>
            {state && state.status.sources.length > 0 && (
              <Section title="Sources in this state">
                <div className="space-y-0.5">
                  {state.status.sources.map((source) => (
                    <div key={source.id} className="flex items-start justify-between gap-2 px-1 py-0.5 text-[9px]">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full',
                          source.state === 'available' ? 'bg-emerald-400'
                            : source.state === 'rate_limited' ? 'bg-amber-400'
                            : source.state === 'error' ? 'bg-red-400'
                            : 'bg-muted-foreground/40',
                        )} />
                        <span className="truncate text-muted-foreground">{source.name}</span>
                      </span>
                      <span className="shrink-0 font-mono text-[8px] text-muted-foreground/60">
                        {source.state === 'rate_limited' ? 'throttled' : source.state}
                      </span>
                    </div>
                  ))}
                </div>
              </Section>
            )}
            <div className="flex items-start gap-1 px-1 text-[8px] leading-relaxed text-muted-foreground/45">
              <MapPin size={9} className="mt-0.5 shrink-0" />
              <span>Layers without real data are disabled, never filled. Source latencies and licences live in Source health above.</span>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

function Section({
  title, aside, children,
}: { title: string; aside?: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-1 flex items-baseline justify-between gap-2 px-0.5">
        <span className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">{title}</span>
        {aside && <span className="truncate font-mono text-[8px] text-muted-foreground/50">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

function Kpi({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'primary' | 'danger' | 'muted' }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-1.5 py-1">
      <div className="text-[7.5px] uppercase tracking-widest text-muted-foreground/60">{label}</div>
      <div className={cn(
        'mt-0.5 font-mono text-[12px] font-semibold',
        tone === 'primary' ? 'text-primary' : tone === 'danger' ? 'text-red-400' : tone === 'muted' ? 'text-muted-foreground/60' : 'text-foreground',
      )}>
        {value}
      </div>
    </div>
  );
}
