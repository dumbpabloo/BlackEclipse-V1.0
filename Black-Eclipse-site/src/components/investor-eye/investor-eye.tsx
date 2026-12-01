'use client';

// ── Investor Eye — geospatial investment console ────────────────────────────
// Full-bleed God's Eye-style surface. The map is the page: no card frame, no
// page padding, no answer column pushing it below the fold. Chrome floats over
// it the way a sensor console does — brand bar, vertical icon rails, glass
// intelligence panels, a bottom command dock, and a HUD overlay with real
// telemetry only.
//
// The investment layer (exposure, ranked signals, channel scenarios, focus
// radius, portfolio overlap) is computed by `lib/investor-eye/exposure.ts` and
// rendered in the panels. Nothing on the HUD is decorative data: every count
// and coordinate comes from the current state or the user's selection.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, Command, Database, Flame, Layers2, Loader2, MapPin,
  Maximize2, Minimize2, Network, Orbit, PanelLeft, PanelRight, RefreshCw,
  ScanEye, Ship, Table2, X,
} from '@/lib/icons';
import { useTopic } from '@/lib/workspace/data-hub';
import {
  IE_AIS_TOPIC, IE_COMPANIES_TOPIC, IE_FLIGHTS_TOPIC, IE_MARITIME_TOPIC, IE_SATELLITES_TOPIC,
  registerEconomyTopic, registerStateTopic,
} from '@/lib/investor-eye/topics';
import { buildAllLayers, buildCablesLayer, buildFocusRingLayer, type LayerId } from '@/lib/investor-eye/layers';
import {
  TIME_RANGES, timeRangeHours, useInvestorEyeStore, type RailTab,
} from '@/lib/investor-eye/store';
import { formatClock } from '@/lib/investor-eye/format';
import { useDisplayTimeZone } from '@/lib/timezone';
import { countryByIso2 } from '@/lib/investor-eye/countries';
import { conflictCoverage } from '@/lib/investor-eye/coverage';
import {
  buildCountryExposure, buildCountryWeights, buildScenarios, buildSignalBoard,
  eventsWithinRadius,
} from '@/lib/investor-eye/exposure';
import { buildMaritimeLayer, type MaritimePayload } from '@/lib/investor-eye/maritime';
import { buildAisLayer, type AisPayload } from '@/lib/investor-eye/ais';
import {
  buildSatelliteLayer, buildSatellitePositions,
  type SatellitePayload, type SatellitePosition,
} from '@/lib/investor-eye/satellites';
import { buildFlightsLayer, type FlightsPayload } from '@/lib/investor-eye/flights';
import { MARKET_ID_MAP } from '@/lib/markets';
import { useAggregatePortfolio } from '@/lib/dashboard/portfolio-store';
import { cn } from '@/lib/utils';
import type {
  CompanyPoint, EconomicLayerData, InvestorEyeState, NormalizedEvent,
} from '@/lib/investor-eye/types';
import { WorldMap } from './world-map';
import { DataStatusChip } from './data-status';
import { DotGrid } from '@/components/ui/ascii-loader';
import { LayerStack } from './layer-stack';
import { AnalysisRail } from './analysis-rail';
import { CommandPalette } from './command-palette';
import { AskMap } from './ask-map';
import type { AskAnswer } from '@/lib/investor-eye/ask-map';
import { CommandDock } from './command-dock';
import { HudIconRail, HudOverlay, HudPanel, type HudRailItem } from './hud-chrome';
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
  const mapSkin = useInvestorEyeStore((s) => s.mapSkin);
  const globeBrightness = useInvestorEyeStore((s) => s.globeBrightness);
  const setGlobeBrightness = useInvestorEyeStore((s) => s.setGlobeBrightness);
  const showStars = useInvestorEyeStore((s) => s.showStars);
  const showCountryLabels = useInvestorEyeStore((s) => s.showCountryLabels);
  const fullPage = useInvestorEyeStore((s) => s.fullPage);
  const highlightedCountries = useInvestorEyeStore((s) => s.highlightedCountries);
  const highlightNote = useInvestorEyeStore((s) => s.highlightNote);
  const radiusKm = useInvestorEyeStore((s) => s.radiusKm);
  const heatScale = useInvestorEyeStore((s) => s.heatScale);
  const leftRailOpen = useInvestorEyeStore((s) => s.leftRailOpen);
  const rightRailOpen = useInvestorEyeStore((s) => s.rightRailOpen);
  const railTab = useInvestorEyeStore((s) => s.railTab);

  const setSelectedCountry = useInvestorEyeStore((s) => s.setSelectedCountry);
  const setSelectedEvent = useInvestorEyeStore((s) => s.setSelectedEvent);
  const setSelectedMarket = useInvestorEyeStore((s) => s.setSelectedMarket);
  const setSelectedCompany = useInvestorEyeStore((s) => s.setSelectedCompany);
  const clearSelection = useInvestorEyeStore((s) => s.clearSelection);
  const toggleLayer = useInvestorEyeStore((s) => s.toggleLayer);
  const setLayersStore = useInvestorEyeStore((s) => s.setLayers);
  const applyHighlights = useInvestorEyeStore((s) => s.applyHighlights);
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

  const [hoveredIso, setHoveredIso] = useState<string | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  useEffect(() => {
    const onAsk = () => setAskOpen(true);
    window.addEventListener('be:ask-map', onAsk);
    return () => window.removeEventListener('be:ask-map', onAsk);
  }, []);
  const [refreshing, setRefreshing] = useState(false);
  const [clock, setClock] = useState('--:--:--');

  useEffect(() => {
    const tick = () => setClock(new Date().toISOString().slice(11, 19));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Phase 2 inputs — only fetched when their layer is enabled.
  const needEconomy = activeLayers.includes('economy');
  const needCompanies = activeLayers.includes('companies');
  const economyTopicId = useMemo(
    () => (needEconomy ? registerEconomyTopic(economicMetric) : null),
    [needEconomy, economicMetric],
  );
  const economyEntry = useTopic<EconomicLayerData>(economyTopicId ?? 'investor-eye:economy:__idle__');
  const companiesEntry = useTopic<{ companies: CompanyPoint[] }>(needCompanies ? IE_COMPANIES_TOPIC : 'investor-eye:companies:__idle__');
  const maritimeEntry = useTopic<MaritimePayload>(IE_MARITIME_TOPIC);
  const maritime = maritimeEntry.data;
  const maritimeLoading = !maritime && maritimeEntry.updatedAt === null;
  const aisEntry = useTopic<AisPayload>(IE_AIS_TOPIC);
  const ais = aisEntry.data;
  const aisLoading = !ais && aisEntry.updatedAt === null;
  const satellitesEntry = useTopic<SatellitePayload>(IE_SATELLITES_TOPIC);
  const flightsEntry = useTopic<FlightsPayload>(IE_FLIGHTS_TOPIC);
  const satellites = satellitesEntry.data;
  const flights = flightsEntry.data;

  // Satellite positions are propagated locally, so the map updates every 15 s
  // without re-polling CelesTrak. `clock` is only advanced while the orbital
  // layer (or the Space & Air pane) is in use.
  const spaceActive = activeLayers.includes('satellites') || activeLayers.includes('flights')
    || (rightRailOpen && railTab === 'space');
  const [orbitClock, setOrbitClock] = useState(() => Date.now());
  useEffect(() => {
    if (!spaceActive) return;
    const id = window.setInterval(() => setOrbitClock(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [spaceActive]);
  const satellitePositions = useMemo<SatellitePosition[]>(
    () => (spaceActive && satellites?.status === 'ok'
      ? buildSatellitePositions(satellites.satellites, new Date(orbitClock))
      : []),
    [spaceActive, satellites, orbitClock],
  );

  // Country weights come from the same portfolio engine the Portfolio tab
  // prices; no second portfolio system and no server mutation.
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

  const focusCountry = useMemo(
    () => (selectedCountry ? countryByIso2(selectedCountry) : null),
    [selectedCountry],
  );
  const hoverCountry = useMemo(
    () => (hoveredIso ? countryByIso2(hoveredIso) : null),
    [hoveredIso],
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

  const handleSelectCountry = useCallback((iso2: string) => {
    setSelectedCountry(iso2);
    setSelectedMarket(null);
    setSelectedEvent(null);
    setSelectedCompany(null);
    setRailTab('selection');
  }, [setSelectedCountry, setSelectedMarket, setSelectedEvent, setSelectedCompany, setRailTab]);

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
    if (maritime?.status === 'ok') {
      built.push(
        buildMaritimeLayer(maritime.nodes, 'chokepoint'),
        buildMaritimeLayer(maritime.nodes, 'port'),
      );
    }
    if (ais?.status === 'ok' && ais.nodes.length > 0) built.push(buildAisLayer(ais.nodes));
    built.push(buildCablesLayer());
    if (satellitePositions.length > 0) built.push(buildSatelliteLayer(satellitePositions));
    if (flights?.status === 'ok' && flights.flights.length > 0) built.push(buildFlightsLayer(flights.flights));
    return built.map((layer) => ({
      ...layer,
      enabled: activeLayers.includes(layer.id as LayerId)
        || (layer.id === 'density' && activeLayers.includes('risk'))
        || layer.id === 'focus-radius',
    }));
  }, [scopedState, activeLayers, needEconomy, economyEntry.data, needCompanies, companiesEntry.data, heatScale, portfolioWeights, radiusOn, focusCountry, radiusKm, maritime, ais, satellitePositions, flights, handleOpenEvent, setSelectedMarket, setSelectedCompany, setRailTab]);

  const rows = useMemo(() => (scopedState ? buildCountryExposure({
    events: scopedEvents,
    countries: scopedState.countries,
    markets: scopedState.markets,
    portfolioWeights,
  }) : []), [scopedState, scopedEvents, portfolioWeights]);

  const signals = useMemo(() => buildSignalBoard(scopedEvents, rows, { limit: 6 }), [scopedEvents, rows]);
  const scenarios = useMemo(() => buildScenarios(scopedEvents, rows), [scopedEvents, rows]);

  const askContext = useMemo(() => ({
    events: scopedEvents,
    rows: rows.map((r) => ({
      iso2: r.iso2, name: r.name, region: r.region,
      eventCount: r.eventCount, highCount: r.highCount,
      portfolioWeight: r.portfolioWeight, exposureScore: r.exposureScore,
      topChannels: r.topChannels,
    })),
    signals: signals.map((s) => ({
      title: s.event.title,
      country: s.affected[0]?.iso2 ?? null,
      severity: s.event.severity,
      reasons: s.reasons,
    })),
    portfolioCountries,
    weights: [...portfolioWeights.entries()].map(([iso2, weight]) => ({
      iso2,
      name: countryByIso2(iso2)?.name ?? iso2,
      weight,
    })),
  }), [scopedEvents, rows, signals, portfolioCountries, portfolioWeights]);

  const handleAskApply = useCallback((answer: AskAnswer) => {
    if (answer.layers.length > 0) {
      setLayersStore([...new Set([...activeLayers, ...answer.layers])] as LayerId[]);
    }
    if (answer.highlights.length > 0) {
      applyHighlights(answer.highlights, answer.note);
    }
    if (answer.highlights.length === 1) {
      const country = countryByIso2(answer.highlights[0]);
      if (country) setSelectedCountry(country.iso2);
    }
  }, [activeLayers, setLayersStore, applyHighlights, setSelectedCountry]);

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
    set.add('datacenters');
    set.add('dams');
    set.add('cables');
    set.add('satellites');
    set.add('flights');
    if (maritime?.status === 'ok' && maritime.nodes.some((n) => n.kind === 'chokepoint')) set.add('chokepoints');
    if (maritime?.status === 'ok' && maritime.nodes.some((n) => n.kind === 'port')) set.add('ports');
    if (ais?.status === 'ok' && ais.nodes.length > 0) set.add('ais');
    if (events.length > 0) set.add('event-heatmap');
    return set;
  }, [scopedState, economyEntry.data, companiesEntry.data, portfolioWeights, maritime, ais]);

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

  // At narrower desktop widths two open panels would leave only a sliver of
  // map. Opening one side retires the other, so the globe always keeps usable
  // width. Wide screens can still show both.
  const handleToggleLeftPanel = useCallback(() => {
    if (!leftRailOpen && rightRailOpen && typeof window !== 'undefined' && window.innerWidth < 1180) {
      toggleRightRail();
    }
    toggleLeftRail();
  }, [leftRailOpen, rightRailOpen, toggleLeftRail, toggleRightRail]);

  const handleOpenTab = useCallback((tab: RailTab) => {
    if (leftRailOpen && typeof window !== 'undefined' && window.innerWidth < 1180) {
      toggleLeftRail();
    }
    setRailTab(tab);
  }, [leftRailOpen, setRailTab, toggleLeftRail]);

  const rootRef = useRef<HTMLDivElement>(null);
  usePageShortcuts(rootRef, [
    { id: 'investor-eye.palette', label: 'Open command palette', keys: 'S', run: () => setCommandOpen(true), enabled: !fullPage },
    { id: 'investor-eye.refresh', label: 'Refresh Investor Eye', keys: 'R', run: handleRefresh, enabled: !fullPage && !refreshing && !commandOpen },
  ]);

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
      if (!canHandleKeyboardEvent(e, rootRef.current) || s.dossierOpen || commandOpen) return;
      if (matchesShortcut(e, 'Escape')) {
        e.preventDefault();
        if (s.fullPage) setFullPage(false);
        else clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clearSelection, commandOpen, setFullPage]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useInvestorEyeStore.getState();
      if (!canHandleKeyboardEvent(e, rootRef.current) || s.fullPage || s.dossierOpen || commandOpen) return;
      const dir = matchesShortcut(e, 'J') || matchesShortcut(e, 'ArrowDown') ? 1 : matchesShortcut(e, 'K') || matchesShortcut(e, 'ArrowUp') ? -1 : 0;
      if (dir === 0) return;
      const events = (stateRef.current?.events ?? []);
      if (events.length === 0) return;
      e.preventDefault();
      const ordered = [...events].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
      const current = useInvestorEyeStore.getState().selectedEvent;
      const curKey = current ? (current.id ?? current.dedupKey) : null;
      const idx = curKey ? ordered.findIndex((x) => (x.id ?? x.dedupKey) === curKey) : -1;
      const next = idx < 0 ? (dir > 0 ? 0 : ordered.length - 1) : Math.min(ordered.length - 1, Math.max(0, idx + dir));
      handleSelectEvent(ordered[next]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSelectEvent, commandOpen]);

  const heatOn = activeLayers.includes('event-heatmap');
  const criticalCount = scopedEvents.filter((e) => e.severity === 'critical').length;
  const highCount = scopedEvents.filter((e) => e.severity === 'high').length;
  const readoutCountry = hoverCountry ?? focusCountry;
  const targetLabel = hoverCountry
    ? `HOVER · ${hoverCountry.name}`
    : focusCountry ? `TARGET · ${focusCountry.name}` : null;
  const targetCoords = readoutCountry ? { lat: readoutCountry.lat, lon: readoutCountry.lon } : null;

  const leftRailItems: HudRailItem[] = [
    {
      id: 'layers', label: 'Data layers', icon: Layers2, active: leftRailOpen,
      onClick: handleToggleLeftPanel,
    },
    {
      id: 'heat', label: heatOn ? 'Hide heatmap' : 'Show heatmap', icon: Flame, active: heatOn,
      onClick: () => toggleLayer('event-heatmap'),
    },
    {
      id: 'full', label: fullPage ? 'Exit full map' : 'Full map', icon: fullPage ? Minimize2 : Maximize2,
      active: fullPage,
      onClick: () => setFullPage(!fullPage),
    },
  ];

  const rightRailItems: HudRailItem[] = [
    { id: 'brief', label: 'Brief', icon: Activity, active: rightRailOpen && railTab === 'brief', badge: signals.length, onClick: () => handleOpenTab('brief') },
    { id: 'exposure', label: 'Exposure', icon: Table2, active: rightRailOpen && railTab === 'exposure', badge: rows.length, onClick: () => handleOpenTab('exposure') },
    { id: 'maritime', label: 'Maritime flows', icon: Ship, active: rightRailOpen && railTab === 'maritime', badge: maritime?.nodes.filter((n) => n.status === 'constricted').length ?? 0, onClick: () => handleOpenTab('maritime') },
    { id: 'space', label: 'Space & Air', icon: Orbit, active: rightRailOpen && railTab === 'space', badge: satellitePositions.length, onClick: () => handleOpenTab('space') },
    { id: 'selection', label: 'Selection', icon: MapPin, active: rightRailOpen && railTab === 'selection', onClick: () => handleOpenTab('selection') },
    { id: 'deep', label: 'Deep dive', icon: Network, active: rightRailOpen && railTab === 'deep', onClick: () => handleOpenTab('deep') },
    { id: 'sources', label: 'Sources', icon: Database, active: rightRailOpen && railTab === 'sources', onClick: () => handleOpenTab('sources') },
  ];

  return (
    <div
      ref={rootRef}
      data-keyboard-scope="Investor Eye"
      className="relative h-full w-full overflow-hidden bg-[#020406]"
    >
      <WorldMap
        className="absolute inset-0"
        layers={layers}
        highlightPoints={highlightPoints}
        selectedEventKey={selectedEvent ? (selectedEvent.id ?? selectedEvent.dedupKey) : null}
        onSelectCountry={handleSelectCountry}
        onHoverCountry={setHoveredIso}
        mode={mapMode}
        skin={mapSkin}
        globeBrightness={globeBrightness}
        showStars={showStars}
        showCountryLabels={showCountryLabels}
        onModeUnavailable={() => setMapMode('2d')}
      />

      <HudOverlay
        mode={mapMode}
        targetLabel={targetLabel}
        targetCoords={targetCoords}
        critical={criticalCount}
        high={highCount}
        scopeKm={radiusOn ? radiusKm : 0}
      />

      {/* Top brand + telemetry */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-40 flex items-start justify-between gap-3 bg-gradient-to-b from-black/75 via-black/25 to-transparent px-3 pb-8 pt-2.5">
        <div className="pointer-events-auto flex items-center gap-2.5">
          <span className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-primary/35 bg-primary/10">
            <ScanEye size={15} className="text-primary" />
            <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-primary" />
          </span>
          <div>
            <div className="font-mono text-[12px] font-bold leading-none tracking-[0.24em] text-foreground">
              INVESTOR EYE
            </div>
            <div className="mt-1 font-mono text-[7px] uppercase leading-none tracking-[0.18em] text-muted-foreground/60">
              Geospatial investment intelligence · Black Eclipse
            </div>
          </div>
        </div>

        <div className="pointer-events-none hidden items-center gap-3 self-center rounded-full border border-white/[0.07] bg-black/35 px-3 py-1 font-mono text-[8px] uppercase tracking-[0.16em] text-muted-foreground/70 backdrop-blur-md lg:flex">
          <span className="flex items-center gap-1.5 text-primary">
            <span className={cn('h-1.5 w-1.5 rounded-full', loading ? 'bg-amber-400' : unavailable ? 'bg-red-400' : 'bg-primary animate-pulse')} />
            {loading ? 'LOADING' : unavailable ? 'NO FEED' : 'LIVE'}
          </span>
          <span className="h-3 w-px bg-white/10" />
          <span>{TIME_RANGES.find((r) => r.id === timeRange)?.label ?? `${hours}H`} WINDOW</span>
          <span className="h-3 w-px bg-white/10" />
          <span>UTC {clock}</span>
          <span className="h-3 w-px bg-white/10" />
          <span>{scopedEvents.length} EVENTS</span>
          <span>{criticalCount} CRIT</span>
        </div>

        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5">
          {state && <DataStatusChip status={state.status} />}
          {!fullPage && <SavedViews />}
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-primary/30 bg-black/45 px-2 py-1.5 font-mono text-[8px] font-bold uppercase tracking-wider text-primary backdrop-blur-md hover:bg-primary/15 cursor-pointer"
            title="Command palette (⌘K / Ctrl+K)"
          >
            <Command size={12} /> <span className="hidden sm:inline">Command</span>
            <kbd className="rounded bg-black/50 px-1 text-[7px] text-primary/70">⌘K</kbd>
          </button>
          <button
            type="button"
            onClick={() => setAskOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-white/12 bg-black/45 px-2 py-1.5 font-mono text-[8px] font-bold uppercase tracking-wider text-foreground/85 backdrop-blur-md hover:border-primary/35 hover:text-primary cursor-pointer"
            title="Ask the map in natural language"
          >
            <ScanEye size={12} /> <span className="hidden sm:inline">Ask</span>
          </button>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/45 px-2 py-1.5 font-mono text-[8px] uppercase tracking-wider text-muted-foreground backdrop-blur-md hover:border-primary/30 hover:text-foreground cursor-pointer"
            title="Refresh from sources (R)"
          >
            {refreshing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          </button>
          {!fullPage && (
            <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-black/45 p-0.5 backdrop-blur-md">
              <button
                type="button"
                onClick={handleToggleLeftPanel}
                aria-pressed={leftRailOpen}
                title={leftRailOpen ? 'Hide data layers' : 'Show data layers'}
                className={cn('rounded-md p-1.5 cursor-pointer', leftRailOpen ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:text-foreground')}
              >
                <PanelLeft size={12} />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (rightRailOpen) toggleRightRail();
                  else handleOpenTab(railTab);
                }}
                aria-pressed={rightRailOpen}
                title={rightRailOpen ? 'Hide intelligence panel' : 'Show intelligence panel'}
                className={cn('rounded-md p-1.5 cursor-pointer', rightRailOpen ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:text-foreground')}
              >
                <PanelRight size={12} />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => setFullPage(!fullPage)}
            className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/45 px-2 py-1.5 font-mono text-[8px] uppercase tracking-wider text-muted-foreground backdrop-blur-md hover:border-primary/30 hover:text-foreground cursor-pointer"
            title={fullPage ? 'Exit full map (Esc)' : 'Full map'}
          >
            {fullPage ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
        </div>
      </header>

      {highlightNote && (
        <div className="pointer-events-auto absolute left-1/2 top-[62px] z-40 flex max-w-[80%] -translate-x-1/2 items-center gap-2 rounded border border-primary/25 bg-black/70 px-2.5 py-1 font-mono text-[8px] text-foreground backdrop-blur-md">
          <span className="truncate">{highlightNote}</span>
          <button type="button" onClick={clearHighlights} className="text-muted-foreground hover:text-foreground cursor-pointer" aria-label="Clear highlights">
            <X size={9} />
          </button>
        </div>
      )}

      {/* State banners — above the map, below the brand bar. */}
      <div className="pointer-events-none absolute inset-x-0 top-[58px] z-20 flex flex-col items-center gap-1">
        {unavailable && (
          <div className="rounded border border-red-500/25 bg-black/70 px-2.5 py-1 font-mono text-[8px] uppercase tracking-wider text-red-300 backdrop-blur-md">
            Data unavailable{lastKnownAt ? ` · last known ${formatClock(lastKnownAt, displayTz)}` : ''}
          </div>
        )}
        {!loading && !unavailable && staleGeneratedAt && (
          <div className="rounded border border-sky-500/25 bg-black/70 px-2.5 py-1 font-mono text-[8px] uppercase tracking-wider text-sky-200 backdrop-blur-md">
            Last known {formatClock(staleGeneratedAt, displayTz)} · refreshing
          </div>
        )}
        {switchingWindow && (
          <div className="flex items-center gap-1.5 rounded border border-primary/30 bg-black/70 px-2.5 py-1 font-mono text-[8px] uppercase tracking-wider text-foreground backdrop-blur-md">
            <Loader2 size={10} className="animate-spin text-primary" />
            Loading {TIME_RANGES.find((r) => r.id === timeRange)?.label ?? `${hours}h`} · still showing {state?.windowHours}h
          </div>
        )}
        {loading && (
          <div className="mt-[16vh] flex flex-col items-center gap-2">
            <DotGrid size={38} />
            <span className="font-mono text-[8px] uppercase tracking-[0.22em] text-muted-foreground/70">
              Acquiring world state
            </span>
          </div>
        )}
      </div>

      {/* Left icon rail + data layer panel */}
      {!fullPage && (
        <div className="absolute left-2 top-1/2 z-40 -translate-y-1/2">
          <HudIconRail items={leftRailItems} side="left" />
        </div>
      )}
      {!fullPage && leftRailOpen && (
        <HudPanel side="left">
          <LayerStack
            embedded
            active={activeLayers}
            onToggle={(id) => toggleLayer(id)}
            available={availableLayers}
            onClose={toggleLeftRail}
          />
        </HudPanel>
      )}

      {/* Right icon rail + intelligence panel */}
      {!fullPage && (
        <div className="absolute right-2 top-1/2 z-40 -translate-y-1/2">
          <HudIconRail items={rightRailItems} side="right" />
        </div>
      )}
      {!fullPage && rightRailOpen && (
        <HudPanel side="right">
          <AnalysisRail
            embedded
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
            maritime={maritime}
            maritimeLoading={maritimeLoading}
            ais={ais}
            aisLoading={aisLoading}
            satellites={satellites ?? null}
            satellitePositions={satellitePositions}
            globeBrightness={globeBrightness}
            onGlobeBrightness={setGlobeBrightness}
            flights={flights ?? null}
            focus={focusCountry ? { name: focusCountry.name, lon: focusCountry.lon, lat: focusCountry.lat } : null}
            onSelectCountry={handleFocusCountry}
            onSelectEvent={handleSelectEvent}
            onOpenEvent={handleOpenEvent}
            onOpenDossier={() => setDossierOpen(true)}
            onClose={toggleRightRail}
          />
        </HudPanel>
      )}

      {/* Bottom coordinate / attribution readouts, outside the panels. */}
      <div className="pointer-events-none absolute bottom-[142px] left-[54px] z-10 hidden font-mono text-[7px] uppercase tracking-[0.16em] text-muted-foreground/55 md:block">
        <div className="text-primary/60">{readoutCountry ? `${readoutCountry.name} · ${readoutCountry.region}` : 'NO TARGET · HOVER OR CLICK A COUNTRY'}</div>
        {targetCoords && (
          <div className="mt-0.5">
            LAT {Math.abs(targetCoords.lat).toFixed(3)}°{targetCoords.lat >= 0 ? 'N' : 'S'} · LON {Math.abs(targetCoords.lon).toFixed(3)}°{targetCoords.lon >= 0 ? 'E' : 'W'}
          </div>
        )}
        {state && !unavailable && coverage.status !== 'observed' && (
          <div className="mt-0.5 max-w-[420px] text-amber-200/70">{coverage.explanation}</div>
        )}
      </div>
      <div className="pointer-events-none absolute bottom-[142px] right-[54px] z-10 hidden text-right font-mono text-[7px] uppercase tracking-[0.16em] text-muted-foreground/45 md:block">
        <div>{state?.markets.length ?? 0} MARKETS · {rows.length} COUNTRIES · {scopedEvents.length} EVENTS</div>
        <div className="mt-0.5">NATURAL EARTH · JDDS · BLACK SURFACE</div>
      </div>

      {/* Top ranked signal, visible when the left panel is closed. This is the
          one-line answer the page owes a user before they open anything. */}
      {!fullPage && !leftRailOpen && signals[0] && (
        <button
          type="button"
          onClick={() => handleOpenEvent(signals[0].event)}
          className="absolute bottom-[176px] left-[54px] z-20 w-[300px] rounded-lg border border-primary/25 bg-[#05080a]/75 p-2.5 text-left shadow-[0_12px_40px_rgba(0,0,0,0.5)] backdrop-blur-xl hover:border-primary/50 cursor-pointer"
          title="Open the top-ranked signal dossier"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[7px] font-bold uppercase tracking-[0.2em] text-primary">
              Top signal
            </span>
            <span className="font-mono text-[7px] uppercase text-muted-foreground/55">
              {signals[0].event.severity}
            </span>
          </div>
          <div className="mt-1 line-clamp-2 text-[10px] font-medium leading-snug text-foreground/95">
            {signals[0].event.headline || signals[0].event.title}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {signals[0].reasons.slice(0, 2).map((reason) => (
              <span key={reason} className="rounded-sm border border-white/10 bg-white/[0.04] px-1 py-0.5 font-mono text-[7px] text-muted-foreground/70">
                {reason}
              </span>
            ))}
          </div>
        </button>
      )}

      {/* Bottom command dock */}
      {!fullPage && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 z-40 flex justify-center px-2 md:px-4">
          <CommandDock
            timeRange={timeRange}
            onTimeRange={setTimeRange}
            events={scopedEvents}
            windowHours={hours}
            targetIso={focusCountry?.iso2 ?? null}
            targetName={focusCountry?.name ?? null}
            radiusKm={radiusKm}
            onRadius={setRadiusKm}
            scopedCount={scopedEvents.length}
            onCommand={() => setCommandOpen(true)}
            heatOn={heatOn}
            onToggleHeat={() => toggleLayer('event-heatmap')}
            mapMode={mapMode}
            onMapMode={setMapMode}
          />
        </div>
      )}

      {fullPage && (
        <div className="pointer-events-auto absolute bottom-4 left-1/2 z-40 -translate-x-1/2">
          <button
            type="button"
            onClick={() => setFullPage(false)}
            className="flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/70 px-3 py-1.5 font-mono text-[9px] uppercase tracking-wider text-foreground backdrop-blur-md hover:border-primary/40 cursor-pointer"
          >
            <Minimize2 size={12} /> Exit map <kbd className="rounded bg-white/10 px-1 text-[7px]">ESC</kbd>
          </button>
        </div>
      )}

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        events={state?.events ?? []}
        onRefresh={() => void handleRefresh()}
      />

      <AskMap
        open={askOpen}
        onClose={() => setAskOpen(false)}
        context={askContext}
        onApply={handleAskApply}
        windowHours={hours}
        iso2={selectedCountry}
        onOpenEvent={handleOpenEvent}
      />

      {dossierOpen && <EventDossierOverlay />}
    </div>
  );
}
