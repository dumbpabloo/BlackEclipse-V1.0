'use client';

// ── Investor Eye — main screen ───────────────────────────────────────────────
// A geospatial investment workbench, not a dashboard of cards. The map is the
// hero and keeps the full centre column; the things an investor needs to decide
// are arranged around it:
//
//   left   layer stack (search, groups, solo, heat intensity)
//   centre map + time window + scope readout
//   right  Brief / Exposure / Selection / Sources
//
// The redesign follows the God's Eye View lessons that actually transfer to
// investing: the map is the answer surface, controls are always visible, a
// command palette reaches everything, and provenance is never hidden. It does
// NOT copy GEV's aircraft/satellite theatre — an investor needs fewer, denser
// layers and a decision trail, not a cockpit.
//
// Data flow: DataHub topics → pure builders (`exposure.ts`, `layers.ts`) →
// <WorldMap>. The page only wires; no business logic lives in the map.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Command, Loader2, Maximize2, PanelLeft, PanelRight, RefreshCw, ScanEye, X,
} from '@/lib/icons';
import { useTopic } from '@/lib/workspace/data-hub';
import {
  IE_COMPANIES_TOPIC, registerEconomyTopic, registerStateTopic,
} from '@/lib/investor-eye/topics';
import { buildAllLayers, buildFocusRingLayer, type LayerId } from '@/lib/investor-eye/layers';
import {
  TIME_RANGES, timeRangeHours, useInvestorEyeStore,
} from '@/lib/investor-eye/store';
import { formatClock } from '@/lib/investor-eye/format';
import { IconBadge } from '@/components/layout/page-header';
import { useDisplayTimeZone } from '@/lib/timezone';
import { countryByIso2 } from '@/lib/investor-eye/countries';
import { conflictCoverage } from '@/lib/investor-eye/coverage';
import {
  buildCountryExposure, buildCountryWeights, buildScenarios, buildSignalBoard,
  eventsWithinRadius,
} from '@/lib/investor-eye/exposure';
import { MARKET_ID_MAP } from '@/lib/markets';
import { useAggregatePortfolio } from '@/lib/dashboard/portfolio-store';
import { cn } from '@/lib/utils';
import type {
  CompanyPoint, EconomicLayerData, InvestorEyeState, NormalizedEvent,
} from '@/lib/investor-eye/types';
import { WorldMap } from './world-map';
import { Timeline } from './timeline';
import { DataStatusChip } from './data-status';
import { DotGrid } from '@/components/ui/ascii-loader';
import { FullPageMap } from './full-page-map';
import { MapViewControls } from './map-view-controls';
import { HeatmapToggle } from './heatmap-toggle';
import { LayerStack } from './layer-stack';
import { AnalysisRail } from './analysis-rail';
import { CommandPalette } from './command-palette';
import { EventDossierOverlay } from './event-dossier-overlay';
import { SavedViews } from './saved-views';
import { usePageShortcuts } from '@/hooks/use-page-shortcuts';
import { canHandleKeyboardEvent, matchesShortcut } from '@/lib/keyboard';

export function InvestorEyeScreen() {
  const selectedCountry = useInvestorEyeStore((s) => s.selectedCountry);
  const selectedEvent = useInvestorEyeStore((s) => s.selectedEvent);
  const dossierOpen = useInvestorEyeStore((s) => s.dossierOpen);
  const setDossierOpen = useInvestorEyeStore((s) => s.setDossierOpen);
  const activeLayers = useInvestorEyeStore((s) => s.activeLayers);
  const timeRange = useInvestorEyeStore((s) => s.timeRange);
  const economicMetric = useInvestorEyeStore((s) => s.economicMetric);
  const mapMode = useInvestorEyeStore((s) => s.mapMode);
  const showStars = useInvestorEyeStore((s) => s.showStars);
  const showCountryLabels = useInvestorEyeStore((s) => s.showCountryLabels);
  const fullPage = useInvestorEyeStore((s) => s.fullPage);
  const highlightedCountries = useInvestorEyeStore((s) => s.highlightedCountries);
  const highlightNote = useInvestorEyeStore((s) => s.highlightNote);
  const radiusKm = useInvestorEyeStore((s) => s.radiusKm);
  const heatScale = useInvestorEyeStore((s) => s.heatScale);
  const leftRailOpen = useInvestorEyeStore((s) => s.leftRailOpen);
  const rightRailOpen = useInvestorEyeStore((s) => s.rightRailOpen);

  const setSelectedCountry = useInvestorEyeStore((s) => s.setSelectedCountry);
  const setSelectedEvent = useInvestorEyeStore((s) => s.setSelectedEvent);
  const setSelectedMarket = useInvestorEyeStore((s) => s.setSelectedMarket);
  const setSelectedCompany = useInvestorEyeStore((s) => s.setSelectedCompany);
  const clearSelection = useInvestorEyeStore((s) => s.clearSelection);
  const toggleLayer = useInvestorEyeStore((s) => s.toggleLayer);
  const setTimeRange = useInvestorEyeStore((s) => s.setTimeRange);
  const setMapMode = useInvestorEyeStore((s) => s.setMapMode);
  const setFullPage = useInvestorEyeStore((s) => s.setFullPage);
  const setRailTab = useInvestorEyeStore((s) => s.setRailTab);
  const toggleLeftRail = useInvestorEyeStore((s) => s.toggleLeftRail);
  const toggleRightRail = useInvestorEyeStore((s) => s.toggleRightRail);
  const setRadiusKm = useInvestorEyeStore((s) => s.setRadiusKm);
  const clearHighlights = useInvestorEyeStore((s) => s.clearHighlights);

  const hours = timeRangeHours(timeRange);
  const stateTopicId = useMemo(() => registerStateTopic(hours), [hours]);
  const stateEntry = useTopic<InvestorEyeState>(stateTopicId);
  const state = stateEntry.data;
  // The keyboard-nav handler reads the latest state without re-subscribing.
  const stateRef = useRef<InvestorEyeState | null>(null);
  stateRef.current = state ?? null;
  const settled = stateEntry.updatedAt !== null;
  const loading = !state && !settled;
  const unavailable = !state && settled;
  const switchingWindow = state != null && !unavailable && state.windowHours !== hours;
  const lastKnownAt = state?.lastKnownAt ?? null;
  const staleGeneratedAt = state?.refreshing ? state.generatedAt : null;
  const displayTz = useDisplayTimeZone();
  const coverage = useMemo(() => conflictCoverage(state), [state]);

  // Phase 2 inputs — only fetched when their layer is enabled.
  const needEconomy = activeLayers.includes('economy');
  const needCompanies = activeLayers.includes('companies');

  const economyTopicId = useMemo(
    () => (needEconomy ? registerEconomyTopic(economicMetric) : null),
    [needEconomy, economicMetric],
  );
  const economyEntry = useTopic<EconomicLayerData>(economyTopicId ?? 'investor-eye:economy:__idle__');
  const companiesEntry = useTopic<{ companies: CompanyPoint[] }>(needCompanies ? IE_COMPANIES_TOPIC : 'investor-eye:companies:__idle__');

  // The portfolio engine is the same one the Portfolio tab prices. We only read
  // its holdings/quotes to derive COUNTRY weights locally; no server mutation is
  // needed to show exposure on this page.
  const { stats, quotes } = useAggregatePortfolio();
  const portfolioWeights = useMemo(() => {
    const bySymbol = new Map(quotes.map((q) => [q.symbol.toUpperCase(), q]));
    return buildCountryWeights(
      stats.holdings.map((h) => ({ symbol: h.symbol, valueUsd: h.valueUsd })),
      (symbol) => {
        const quote = bySymbol.get(symbol.toUpperCase());
        if (!quote?.marketId) return undefined;
        const mapped = MARKET_ID_MAP[quote.marketId] ?? quote.marketId;
        return /^[A-Z]{2}$/.test(mapped) ? mapped : undefined;
      },
    );
  }, [stats.holdings, quotes]);
  const portfolioCountries = useMemo(
    () => [...portfolioWeights.values()].filter((w) => w > 0).length,
    [portfolioWeights],
  );

  const [commandOpen, setCommandOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const focusCountry = useMemo(
    () => (selectedCountry ? countryByIso2(selectedCountry) : null),
    [selectedCountry],
  );
  const radiusOn = Boolean(focusCountry && radiusKm > 0);
  const scopedEvents = useMemo(() => {
    if (!state) return [];
    if (!radiusOn || !focusCountry) return state.events;
    return eventsWithinRadius(state.events, focusCountry, radiusKm);
  }, [state, radiusOn, focusCountry, radiusKm]);
  const scopedState = useMemo(() => {
    if (!state) return null;
    if (!radiusOn || !focusCountry) return state;
    // Country totals must agree with the pins: recompute each country's event
    // count from the scoped set so the risk/density fill cannot show a
    // full-window hotspot that the radius has filtered out.
    const counts = new Map<string, { count: number; lastEventAt?: string }>();
    for (const event of scopedEvents) {
      for (const iso2 of new Set(event.countries)) {
        const cur = counts.get(iso2) ?? { count: 0 };
        cur.count += 1;
        if (!cur.lastEventAt || Date.parse(event.publishedAt) > Date.parse(cur.lastEventAt)) {
          cur.lastEventAt = event.publishedAt;
        }
        counts.set(iso2, cur);
      }
    }
    return {
      ...state,
      events: scopedEvents,
      countries: state.countries.map((country) => {
        const agg = counts.get(country.iso2);
        return agg
          ? { ...country, eventCount: agg.count, lastEventAt: agg.lastEventAt }
          : { ...country, eventCount: 0, lastEventAt: undefined };
      }),
    };
  }, [state, scopedEvents, radiusOn, focusCountry]);

  // Resolve the selected event/country from the latest state so a market or
  // event clicked earlier keeps working after a refresh replaces the arrays.
  // (The event panel also re-resolves its article metadata by URL.)

  const handleSelectCountry = useCallback((iso2: string) => {
    setSelectedCountry(iso2);
    setSelectedMarket(null);
    setSelectedEvent(null);
    setSelectedCompany(null);
    setRailTab('selection');
  }, [setSelectedCountry, setSelectedMarket, setSelectedEvent, setSelectedCompany, setRailTab]);

  // Table / signal focus keeps the Exposure pane open, where the radius and
  // country comparison live.
  const handleFocusCountry = useCallback((iso2: string) => {
    setSelectedCountry(iso2);
    setSelectedMarket(null);
    setSelectedEvent(null);
    setSelectedCompany(null);
    setRailTab('exposure');
  }, [setSelectedCountry, setSelectedMarket, setSelectedEvent, setSelectedCompany, setRailTab]);

  const handleSelectEvent = useCallback((event: NormalizedEvent) => {
    setSelectedEvent(event);
    setSelectedCountry(null);
    setSelectedCompany(null);
    setSelectedMarket(null);
    setRailTab('selection');
  }, [setSelectedEvent, setSelectedCountry, setSelectedCompany, setSelectedMarket, setRailTab]);

  // A pin/row/dossier request opens the FULL dossier; a rail list click shows the
  // compact peek first so arrowing through a feed never throws a modal up.
  const handleOpenEvent = useCallback((event: NormalizedEvent) => {
    setSelectedEvent(event);
    setSelectedCountry(null);
    setSelectedCompany(null);
    setSelectedMarket(null);
    setDossierOpen(true);
    setRailTab('selection');
  }, [setSelectedEvent, setSelectedCountry, setSelectedCompany, setSelectedMarket, setDossierOpen, setRailTab]);

  const layers = useMemo(() => {
    if (!scopedState) return [];
    const economy = needEconomy && economyEntry.data?.values
      ? { metricLabel: economyEntry.data.metricLabel, values: economyEntry.data.values }
      : null;
    const built = buildAllLayers({
      state: scopedState,
      economicValues: economy,
      companies: needCompanies ? companiesEntry.data?.companies : undefined,
      portfolioExposure: portfolioWeights.size > 0
        ? [...portfolioWeights.entries()].map(([iso2, weight]) => ({ iso2, weight }))
        : undefined,
      heatScale,
      onSelectEvent: handleOpenEvent,
      onSelectMarket: (m) => { setSelectedMarket({ ...m }); setRailTab('selection'); },
      onSelectCompany: (c) => { setSelectedCompany(c); setRailTab('selection'); },
    });
    if (radiusOn && focusCountry) {
      built.push(buildFocusRingLayer(
        { lon: focusCountry.lon, lat: focusCountry.lat },
        radiusKm,
        `${focusCountry.name} · ${radiusKm} km`,
      ));
    }
    return built.map((layer) => ({
      ...layer,
      enabled: activeLayers.includes(layer.id as LayerId)
        // Event Density is the spatial component of the risk layer; the focus
        // ring is a view layer and is always on while scoped.
        || (layer.id === 'density' && activeLayers.includes('risk'))
        || layer.id === 'focus-radius',
    }));
  }, [scopedState, activeLayers, needEconomy, economyEntry.data, needCompanies, companiesEntry.data, heatScale, portfolioWeights, radiusOn, focusCountry, radiusKm, handleOpenEvent, setSelectedMarket, setSelectedCompany, setRailTab]);

  const rows = useMemo(() => (scopedState ? buildCountryExposure({
    events: scopedEvents,
    countries: scopedState.countries,
    markets: scopedState.markets,
    portfolioWeights,
  }) : []), [scopedState, scopedEvents, portfolioWeights]);

  const signals = useMemo(() => buildSignalBoard(scopedEvents, rows, { limit: 6 }), [scopedEvents, rows]);
  const scenarios = useMemo(() => buildScenarios(scopedEvents, rows), [scopedEvents, rows]);

  const availableLayers = useMemo(() => {
    const set = new Set<string>(['events', 'markets']);
    if (!scopedState) return set;
    const events = scopedState.events;
    if (events.some((e) => ['conflict', 'military', 'protest'].includes(e.eventType))) set.add('conflict');
    if (events.some((e) => e.eventType === 'shipping' || e.channels.includes('Shipping & Logistics'))) set.add('shipping');
    if (events.some((e) => e.eventType === 'energy' || e.channels.includes('Energy'))) set.add('energy');
    if (events.some((e) => ['trade', 'tariff', 'shipping'].includes(e.eventType) || e.channels.includes('Trade & Tariffs'))) set.add('trade');
    if (events.some((e) => e.commodities.length > 0)) set.add('commodities');
    if (events.some((e) => e.eventType === 'natural_disaster' && e.category !== 'fire')) set.add('weather');
    if (events.some((e) => e.eventType === 'natural_disaster' && e.category === 'fire')) set.add('fires');
    if (economyEntry.data?.values && Object.keys(economyEntry.data.values).length > 0) set.add('economy');
    if (companiesEntry.data?.companies?.length) set.add('companies');
    if (portfolioWeights.size > 0) set.add('portfolio');
    set.add('risk');
    if (events.length > 0) set.add('event-heatmap');
    return set;
  }, [scopedState, economyEntry.data, companiesEntry.data, portfolioWeights]);

  const highlightPoints = useMemo(
    () => highlightedCountries
      .map((iso2) => countryByIso2(iso2))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .map((c) => ({ iso2: c.iso2, name: c.name, lon: c.lon, lat: c.lat })),
    [highlightedCountries],
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await fetch(`/api/investor-eye/state?hours=${hours}&refresh=1`);
      const { dataHub } = await import('@/lib/workspace/data-hub');
      dataHub.refresh(stateTopicId);
    } catch {
      /* the topic keeps its previous data — the status chip stays honest */
    } finally {
      setRefreshing(false);
    }
  }, [hours, stateTopicId]);

  const rootRef = useRef<HTMLDivElement>(null);
  usePageShortcuts(rootRef, [
    { id: 'investor-eye.palette', label: 'Open command palette', keys: 'S', run: () => setCommandOpen(true), enabled: !fullPage },
    { id: 'investor-eye.refresh', label: 'Refresh Investor Eye', keys: 'R', run: handleRefresh, enabled: !fullPage && !refreshing && !commandOpen },
  ]);

  // ⌘K / Ctrl+K opens the palette from anywhere on the page. Escape closes it
  // first, then the page's normal selection handling takes over.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useInvestorEyeStore.getState();
      if (!canHandleKeyboardEvent(e, rootRef.current) || s.fullPage || s.dossierOpen || commandOpen) return;
      if (matchesShortcut(e, 'Escape')) {
        e.preventDefault();
        clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clearSelection, commandOpen]);

  // j/k or ↓/↑ step through the newest-first event list and select each one.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useInvestorEyeStore.getState();
      if (!canHandleKeyboardEvent(e, rootRef.current) || s.fullPage || s.dossierOpen || commandOpen) return;

      const dir = matchesShortcut(e, 'J') || matchesShortcut(e, 'ArrowDown') ? 1 : matchesShortcut(e, 'K') || matchesShortcut(e, 'ArrowUp') ? -1 : 0;
      if (dir === 0) return;

      const events = (stateRef.current?.events ?? []);
      if (events.length === 0) return;
      e.preventDefault();

      const ordered = [...events].sort(
        (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
      );
      const current = useInvestorEyeStore.getState().selectedEvent;
      const curKey = current ? (current.id ?? current.dedupKey) : null;
      const idx = curKey ? ordered.findIndex((x) => (x.id ?? x.dedupKey) === curKey) : -1;
      const next = idx < 0 ? (dir > 0 ? 0 : ordered.length - 1) : Math.min(ordered.length - 1, Math.max(0, idx + dir));
      handleSelectEvent(ordered[next]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSelectEvent, commandOpen]);

  const criticalCount = scopedEvents.filter((e) => e.severity === 'critical').length;
  const highCount = scopedEvents.filter((e) => e.severity === 'high').length;
  const topRow = rows[0];
  const topOverlap = useMemo(
    () => rows.reduce((sum, r) => sum + r.portfolioWeight, 0),
    [rows],
  );

  if (fullPage) {
    return (
      <>
        <FullPageMap
          layers={layers}
          highlightPoints={highlightPoints}
          availableLayers={availableLayers}
          onSelectCountry={(iso2) => handleSelectCountry(iso2)}
          eventCount={scopedEvents.length}
          marketCount={state?.markets.length ?? 0}
          dataUnavailable={unavailable}
          lastKnownAt={state?.lastKnownAt ?? undefined}
          onExit={() => setFullPage(false)}
        />
        {dossierOpen && <EventDossierOverlay />}
      </>
    );
  }

  return (
    <div
      ref={rootRef}
      data-keyboard-scope="Investor Eye"
      className="flex h-full min-h-0 w-full flex-col gap-2 overflow-hidden p-2 md:p-3"
    >
      {/* ── Command bar ─────────────────────────────────────────────────── */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconBadge icon={ScanEye} size="sm" />
          <div>
            <h1 className="flex items-center gap-2 font-serif text-base font-semibold leading-none tracking-tight text-foreground">
              Investor Eye
              <span className="rounded-sm border border-primary/25 bg-primary/10 px-1 py-0.5 font-mono text-[8px] font-bold uppercase tracking-widest text-primary">
                Workbench
              </span>
            </h1>
            <p className="mt-0.5 text-[10px] text-muted-foreground">
              World events → economic channels → markets → your exposure
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {state && <DataStatusChip status={state.status} />}
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="glass-button flex items-center gap-1.5 rounded-lg border border-primary/25 px-2.5 py-1.5 text-[10px] font-semibold text-foreground hover:border-primary/50 cursor-pointer"
            title="Command palette (⌘K / Ctrl+K)"
          >
            <Command size={12} className="text-primary" />
            <span className="hidden sm:inline">Command</span>
            <kbd className="rounded bg-white/[0.06] px-1 font-mono text-[8px] text-muted-foreground">⌘K</kbd>
          </button>
          <SavedViews />
          <div className="flex items-center gap-0.5 rounded-lg glass-button p-0.5">
            <button
              type="button"
              onClick={toggleLeftRail}
              aria-pressed={leftRailOpen}
              title={leftRailOpen ? 'Hide layers rail' : 'Show layers rail'}
              className={cn(
                'rounded-md p-1.5 transition-colors cursor-pointer',
                leftRailOpen ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <PanelLeft size={12} />
            </button>
            <button
              type="button"
              onClick={toggleRightRail}
              aria-pressed={rightRailOpen}
              title={rightRailOpen ? 'Hide analysis rail' : 'Show analysis rail'}
              className={cn(
                'rounded-md p-1.5 transition-colors cursor-pointer',
                rightRailOpen ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <PanelRight size={12} />
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="glass-button flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[10px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
            title="Refresh from sources (R)"
          >
            {refreshing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setFullPage(true)}
            className="glass-button flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[10px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
            title="Full-page map"
          >
            <Maximize2 size={12} />
            <span className="hidden sm:inline">Map only</span>
          </button>
        </div>
      </header>

      {highlightNote && (
        <div className="flex shrink-0 items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/5 px-2.5 py-1 text-[10px] text-foreground">
          <span className="truncate">{highlightNote}</span>
          <button type="button" onClick={clearHighlights} className="shrink-0 text-muted-foreground hover:text-foreground cursor-pointer" aria-label="Clear highlights">
            <X size={11} />
          </button>
        </div>
      )}

      {/* ── Workbench: layers · map · analysis ──────────────────────────── */}
      <div className="flex min-h-0 flex-1 items-stretch gap-2">
        {leftRailOpen && (
          <LayerStack
            active={activeLayers}
            onToggle={(id) => toggleLayer(id)}
            available={availableLayers}
            className="w-[248px] shrink-0"
          />
        )}

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="relative min-h-[340px] flex-1 overflow-hidden rounded-2xl border border-white/10 glass-card dark:border-white/5">
            {loading && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background/40">
                <DotGrid size={44} />
                <div className="flex flex-col items-center gap-1">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                    Loading world state
                  </span>
                  <span className="font-mono text-[9px] text-muted-foreground/60">
                    {TIME_RANGES.find((r) => r.id === timeRange)?.label ?? ''} window · events, markets, sources
                  </span>
                </div>
              </div>
            )}
            {unavailable && (
              <div className="absolute left-1/2 top-2 z-20 -translate-x-1/2">
                <div className="glass-card-subtle rounded-lg border border-red-500/20 px-3 py-1 text-[10px] text-foreground">
                  DATA UNAVAILABLE{lastKnownAt ? ` · LAST KNOWN ${formatClock(lastKnownAt, displayTz)}` : ''}
                </div>
              </div>
            )}
            {!loading && !unavailable && staleGeneratedAt && (
              <div className="pointer-events-none absolute left-1/2 top-2 z-20 -translate-x-1/2">
                <div className="glass-card-subtle rounded-lg border border-sky-500/20 px-3 py-1 text-[10px] text-sky-200">
                  LAST KNOWN {formatClock(staleGeneratedAt, displayTz)} · REFRESHING
                </div>
              </div>
            )}
            {switchingWindow && (
              <div className="pointer-events-none absolute right-2 top-10 z-20">
                <div className="glass-card-subtle flex items-center gap-1.5 rounded-lg border border-primary/25 px-3 py-1 text-[10px] text-foreground">
                  <Loader2 size={11} className="animate-spin text-primary" />
                  Loading {TIME_RANGES.find((r) => r.id === timeRange)?.label ?? `${hours}h`} window — still showing {state?.windowHours}h
                </div>
              </div>
            )}

            <WorldMap
              className="absolute inset-0"
              layers={layers}
              highlightPoints={highlightPoints}
              selectedEventKey={selectedEvent ? (selectedEvent.id ?? selectedEvent.dedupKey) : null}
              onSelectCountry={handleSelectCountry}
              mode={mapMode}
              showStars={showStars}
              showCountryLabels={showCountryLabels}
              onModeUnavailable={() => setMapMode('2d')}
            />

            {/* Top-left: the honest headline readout. */}
            <div className="pointer-events-none absolute left-2 top-2 z-10 flex flex-wrap items-center gap-1">
              <span className="rounded-md border border-white/10 bg-black/35 px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase tracking-widest text-muted-foreground backdrop-blur-sm">
                World state · {hours}h
              </span>
              <span className="rounded-md border border-white/10 bg-black/35 px-1.5 py-0.5 font-mono text-[8px] text-foreground/80 backdrop-blur-sm">
                {scopedEvents.length} events
              </span>
              <span className="rounded-md border border-red-500/20 bg-red-500/10 px-1.5 py-0.5 font-mono text-[8px] text-red-300 backdrop-blur-sm">
                {criticalCount} critical
              </span>
              <span className="rounded-md border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[8px] text-amber-200 backdrop-blur-sm">
                {highCount} high
              </span>
            </div>

            {/* Top-right: projection + heat + immersive. */}
            <div className="absolute right-2 top-2 z-10 flex flex-wrap items-center justify-end gap-1">
              <HeatmapToggle showLabel={false} />
              <MapViewControls compact />
              <button
                type="button"
                onClick={() => setFullPage(true)}
                className="glass-button flex items-center gap-1 rounded-lg px-2 py-1.5 text-[9px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                title="Full-page map only"
              >
                <Maximize2 size={11} />
              </button>
            </div>

            {/* Bottom-left: scope + coverage. This is where "what am I looking
                at?" is answered, including the radius when one is active. */}
            <div className="absolute bottom-2 left-2 z-10 flex max-w-[70%] flex-col items-start gap-1">
              {radiusOn && focusCountry ? (
                <div className="flex items-center gap-1.5 rounded-md border border-primary/30 bg-black/45 px-2 py-0.5 font-mono text-[8px] text-primary backdrop-blur-sm">
                  <span className="font-bold">SCOPE</span>
                  <span className="text-foreground/85">{focusCountry.iso2} · {radiusKm} KM · {scopedEvents.length} EVENTS</span>
                  <button
                    type="button"
                    onClick={() => setRadiusKm(0)}
                    className="ml-0.5 rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                    aria-label="Clear focus radius"
                  >
                    <X size={9} />
                  </button>
                </div>
              ) : (
                <span className="pointer-events-none rounded-md border border-white/10 bg-black/30 px-2 py-0.5 font-mono text-[8px] text-muted-foreground/60 backdrop-blur-sm">
                  CLICK A COUNTRY TO SCOPE · ⌘K FOR COMMANDS
                </span>
              )}
              {state && !unavailable && coverage.status !== 'observed' && (
                <div className="pointer-events-none max-w-full rounded-md border border-amber-500/20 bg-black/45 px-2 py-0.5 font-mono text-[8.5px] text-amber-200/90 backdrop-blur-sm">
                  {coverage.explanation}
                </div>
              )}
            </div>

            {/* Bottom-right: provenance + concentration. */}
            <div className="pointer-events-none absolute bottom-2 right-2 z-10 rounded-md border border-white/10 bg-black/30 px-2 py-0.5 text-right font-mono text-[8px] text-muted-foreground backdrop-blur-sm">
              <div>
                {state?.markets.length ?? 0} markets · {rows.length} countries
                {scopedEvents.some((e) => e.replayed) && (
                  <span className="text-amber-300/80"> · {scopedEvents.filter((e) => e.replayed).length} retained</span>
                )}
              </div>
              {topRow && (
                <div className="mt-0.5 text-[7.5px] text-muted-foreground/60">
                  top pressure {topRow.iso2} · {Math.round(topRow.exposureScore * 100)}
                  {topOverlap > 0 && ` · ${(topOverlap * 100).toFixed(0)}% mapped`}
                </div>
              )}
            </div>

            <div className="pointer-events-none absolute bottom-0.5 left-2 z-0 font-mono text-[7px] text-muted-foreground/35">
              NATURAL EARTH · BLACKECLIPSE{mapMode === 'globe' ? ' · 3D GLOBE' : ''}
            </div>
          </div>

          <div className="shrink-0">
            <Timeline value={timeRange} onChange={setTimeRange} events={scopedEvents} windowHours={hours} />
          </div>
        </div>

        {rightRailOpen && (
          <AnalysisRail
            state={scopedState}
            loading={loading}
            unavailable={unavailable}
            hours={hours}
            rows={rows}
            signals={signals}
            scenarios={scenarios}
            portfolioCountries={portfolioCountries}
            radiusKm={radiusKm}
            radiusEventCount={radiusOn ? scopedEvents.length : 0}
            onSelectCountry={handleFocusCountry}
            onSelectEvent={handleSelectEvent}
            onOpenEvent={handleOpenEvent}
            onOpenDossier={() => setDossierOpen(true)}
            className="w-[372px] shrink-0"
          />
        )}
      </div>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        events={state?.events ?? []}
        onRefresh={() => void handleRefresh()}
      />

      {dossierOpen && <EventDossierOverlay />}
    </div>
  );
}
