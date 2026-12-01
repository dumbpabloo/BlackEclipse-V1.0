// ── Investor Eye — client state ──────────────────────────────────────────────
// One Zustand store for all Investor Eye UI state (selection, layers, timeline,
// filters, search, portfolio overlay). Data fetching stays in DataHub topics;
// this store holds only view state and is persisted to localStorage — matching
// the repo's existing store convention.

'use client';

import { create } from 'zustand';
import { ALL_LAYER_IDS, type LayerId } from './layers';
import type { CompanyPoint, MapLayerType, NormalizedEvent } from './types';

export const TIME_RANGES = [
  { id: '1h', label: '1H', hours: 1 },
  { id: '6h', label: '6H', hours: 6 },
  { id: '24h', label: '24H', hours: 24 },
  { id: '7d', label: '7D', hours: 168 },
  { id: '30d', label: '30D', hours: 720 },
] as const;
export type TimeRangeId = (typeof TIME_RANGES)[number]['id'];

/** Phase 2 layers are registered but off by default (Phase 1 enables 2). */
export const DEFAULT_LAYERS: Record<LayerId, boolean> = {
  events: true,
  markets: true,
  conflict: false,
  shipping: false,
  trade: false,
  energy: false,
  commodities: false,
  chokepoints: true,
  ports: false,
  ais: false,
  economy: false,
  weather: false,
  fires: false,
  companies: false,
  risk: false,
  portfolio: false,
  datacenters: false,
  dams: false,
  cables: false,
  satellites: false,
  flights: false,
  // The heatmap is a first-class way to read WHERE activity concentrates, so it
  // is on by default (it sits under the pins and does not hide them).
  'event-heatmap': true,
};

export interface SelectedMarket {
  marketId: string;
  iso2?: string;
  name: string;
  symbol: string;
  price: number;
  changePct: number;
  currency?: string;
}

/** Presentation of the world visualization. */
export type MapMode = '2d' | 'globe';

/** Surface treatment for the map. `glow` is the lit-planet God's Eye look. */
export type MapSkin = 'black' | 'glow';
/** Pre-baked globe exposure: dim/standard/bright monochrome Earth textures. */
export type GlobeBrightness = 'dim' | 'standard' | 'bright';

/** The four jobs the right-hand analysis rail supports. */
export const RAIL_TABS = [
  { id: 'brief', label: 'Brief' },
  { id: 'exposure', label: 'Exposure' },
  { id: 'maritime', label: 'Maritime' },
  { id: 'space', label: 'Space & Air' },
  { id: 'selection', label: 'Selection' },
  { id: 'deep', label: 'Deep' },
  { id: 'sources', label: 'Sources' },
] as const;
export type RailTab = (typeof RAIL_TABS)[number]['id'];

interface InvestorEyeStore {
  selectedCountry: string | null;
  selectedEvent: NormalizedEvent | null;
  selectedMarket: SelectedMarket | null;
  selectedCompany: CompanyPoint | null;

  activeLayers: LayerId[];
  timeRange: TimeRangeId;
  /** Flat map or 3D globe (globe is lazy-loaded; falls back to `2d`). */
  mapMode: MapMode;
  /** Map surface: `glow` is the lit-planet look; `black` is flat terminal. */
  mapSkin: MapSkin;
  /** Globe exposure preset. */
  globeBrightness: GlobeBrightness;
  /** Draw the animated starfield behind the map. Purely decorative. */
  showStars: boolean;
  /** Draw country names on the map/globe. */
  showCountryLabels: boolean;
  /**
   * Immersive full-page mode: the world fills the viewport and only a minimal
   * control strip remains. View state, not a preference — deliberately NOT
   * persisted, so reopening the app never traps the user in full screen.
   */
  fullPage: boolean;

  /**
   * The selected event's FULL dossier is open as a wide overlay (vs the compact
   * right-rail peek). View state — deliberately NOT persisted, so reopening the
   * app never lands on a modal.
   */
  dossierOpen: boolean;

  /** Economic metric for the economy layer. */
  economicMetric: string;
  searchQuery: string;
  portfolioOverlay: boolean;

  /**
   * Focus radius around the selected country, in km. 0 = off. This is an
   * ANALYSIS scope: when on, the map draws the ring and event layers are read
   * from events inside it, so the panels and the map cannot disagree.
   */
  radiusKm: number;
  /** Multiplier for the severity heatmap (0.5–2). A display control, not data. */
  heatScale: number;
  /** Rail visibility. Persisted so an operator's workstation survives reloads. */
  leftRailOpen: boolean;
  rightRailOpen: boolean;
  /** Which analysis pane the right rail is showing. */
  railTab: RailTab;

  /** Countries highlighted by a natural-language search (ISO2). */
  highlightedCountries: string[];
  highlightNote: string | null;

  /** Saved intelligence postures (persisted). */
  views: SavedView[];

  setSelectedCountry: (iso2: string | null) => void;
  setSelectedEvent: (event: NormalizedEvent | null) => void;
  setSelectedMarket: (market: SelectedMarket | null) => void;
  setSelectedCompany: (company: CompanyPoint | null) => void;
  clearSelection: () => void;

  toggleLayer: (id: LayerId) => void;
  setLayers: (ids: LayerId[]) => void;
  setTimeRange: (id: TimeRangeId) => void;
  setMapMode: (mode: MapMode) => void;
  setMapSkin: (skin: MapSkin) => void;
  setGlobeBrightness: (level: GlobeBrightness) => void;
  setShowStars: (on: boolean) => void;
  setShowCountryLabels: (on: boolean) => void;
  setFullPage: (on: boolean) => void;
  setDossierOpen: (on: boolean) => void;
  setEconomicMetric: (id: string) => void;
  setSearchQuery: (q: string) => void;
  setPortfolioOverlay: (on: boolean) => void;
  setRadiusKm: (km: number) => void;
  setHeatScale: (scale: number) => void;
  setRailTab: (tab: RailTab) => void;
  toggleLeftRail: () => void;
  toggleRightRail: () => void;
  applyHighlights: (countries: string[], note: string | null) => void;
  clearHighlights: () => void;

  /** Snapshot the current view state as a named preset. */
  saveView: (name: string) => SavedView | null;
  /** Apply a saved preset. */
  applyView: (id: string) => void;
  deleteView: (id: string) => void;
}

const STORAGE_KEY = 'be_investor_eye_v1';

/** Cap on saved postures — a palette, not a database. */
export const MAX_VIEWS = 20;

interface Persisted {
  activeLayers: LayerId[];
  timeRange: TimeRangeId;
  economicMetric: string;
  portfolioOverlay: boolean;
  mapMode: MapMode;
  mapSkin: MapSkin;
  globeBrightness: GlobeBrightness;
  showStars: boolean;
  showCountryLabels: boolean;
  radiusKm?: number;
  heatScale?: number;
  leftRailOpen?: boolean;
  rightRailOpen?: boolean;
  railTab?: RailTab;
  /** Operator-saved intelligence postures (layer + window + metric presets). */
  views?: SavedView[];
}

/**
 * A saved "intelligence posture": the layer/window/metric combination a user
 * wants to return to. Only view state — never data — so restoring one is
 * instant and cannot resurrect stale observations.
 */
export interface SavedView {
  id: string;
  name: string;
  activeLayers: LayerId[];
  timeRange: TimeRangeId;
  mapMode: MapMode;
  showStars: boolean;
  showCountryLabels: boolean;
  economicMetric: string;
  portfolioOverlay: boolean;
  /** Optional focus scope captured with the view state (never observations). */
  focusIso2?: string | null;
  radiusKm?: number;
  heatScale?: number;
  createdAt: string;
}

function loadPersisted(): Partial<Persisted> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    // Reconcile with the canonical layer list: drop retired ids. A saved list
    // that survives reconciliation wins; otherwise fall back to the defaults
    // (so a brand-new layer is never silently lost, and an empty save is
    // indistinguishable from "never customized").
    const known = new Set<string>(ALL_LAYER_IDS);
    const saved = Array.isArray(parsed.activeLayers)
      ? parsed.activeLayers.filter((id): id is LayerId => known.has(id))
      : [];
    const allIds = Object.keys(DEFAULT_LAYERS) as LayerId[];
    return {
      activeLayers: saved.length > 0 ? allIds.filter((id) => saved.includes(id)) : undefined,
      timeRange: TIME_RANGES.some((r) => r.id === parsed.timeRange) ? (parsed.timeRange as TimeRangeId) : '24h',
      economicMetric: parsed.economicMetric ?? 'inflation',
      portfolioOverlay: parsed.portfolioOverlay ?? false,
      mapMode: parsed.mapMode === 'globe' ? 'globe' : '2d',
      mapSkin: 'black',
      globeBrightness: parsed.globeBrightness === 'dim' || parsed.globeBrightness === 'bright' ? parsed.globeBrightness : 'standard',
      showStars: typeof parsed.showStars === 'boolean' ? parsed.showStars : true,
      showCountryLabels: typeof parsed.showCountryLabels === 'boolean' ? parsed.showCountryLabels : false,
      radiusKm: Number.isFinite(Number(parsed.radiusKm))
        ? Math.max(0, Math.min(3000, Number(parsed.radiusKm)))
        : 0,
      heatScale: Number.isFinite(Number(parsed.heatScale))
        ? Math.max(0.5, Math.min(2, Number(parsed.heatScale)))
        : 1,
      leftRailOpen: typeof parsed.leftRailOpen === 'boolean' ? parsed.leftRailOpen : true,
      rightRailOpen: typeof parsed.rightRailOpen === 'boolean' ? parsed.rightRailOpen : false,
      railTab: RAIL_TABS.some((t) => t.id === parsed.railTab) ? (parsed.railTab as RailTab) : 'brief',
      views: Array.isArray(parsed.views)
        ? parsed.views.filter((v): v is SavedView => Boolean(v && typeof v.name === 'string')).slice(0, MAX_VIEWS)
        : undefined,
    };
  } catch {
    return {};
  }
}

function persist(state: InvestorEyeStore) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        activeLayers: state.activeLayers,
        timeRange: state.timeRange,
        economicMetric: state.economicMetric,
        portfolioOverlay: state.portfolioOverlay,
        mapMode: state.mapMode,
        mapSkin: state.mapSkin,
        globeBrightness: state.globeBrightness,
        showStars: state.showStars,
        showCountryLabels: state.showCountryLabels,
        radiusKm: state.radiusKm,
        heatScale: state.heatScale,
        leftRailOpen: state.leftRailOpen,
        rightRailOpen: state.rightRailOpen,
        railTab: state.railTab,
        views: state.views,
      } satisfies Persisted),
    );
  } catch {
    /* quota / private mode — in-memory only */
  }
}

const defaultActive = (Object.keys(DEFAULT_LAYERS) as LayerId[]).filter((id) => DEFAULT_LAYERS[id]);

export const useInvestorEyeStore = create<InvestorEyeStore>((set, get) => {
  const persisted = loadPersisted();
  return {
    selectedCountry: null,
    selectedEvent: null,
    selectedMarket: null,
    selectedCompany: null,
    activeLayers: persisted.activeLayers ?? defaultActive,
    timeRange: persisted.timeRange ?? '24h',
    mapMode: persisted.mapMode ?? '2d',
    mapSkin: 'black',
    globeBrightness: persisted.globeBrightness ?? 'standard',
    showStars: persisted.showStars ?? true,
    showCountryLabels: persisted.showCountryLabels ?? false,
    fullPage: false,
    dossierOpen: false,
    economicMetric: persisted.economicMetric ?? 'inflation',
    searchQuery: '',
    portfolioOverlay: persisted.portfolioOverlay ?? false,
    radiusKm: persisted.radiusKm ?? 0,
    heatScale: persisted.heatScale ?? 1,
    leftRailOpen: persisted.leftRailOpen ?? true,
    rightRailOpen: persisted.rightRailOpen ?? false,
    railTab: persisted.railTab ?? 'brief',
    highlightedCountries: [],
    highlightNote: null,
    views: persisted.views ?? [],

    setSelectedCountry: (iso2) => set({ selectedCountry: iso2 }),
    setSelectedEvent: (event) => set({ selectedEvent: event }),
    setSelectedMarket: (market) =>
      set({ selectedMarket: market, selectedCountry: market?.iso2 ?? get().selectedCountry }),
    // A company carries its HQ country, so select both — the panel can pivot.
    setSelectedCompany: (company) =>
      set({ selectedCompany: company, selectedCountry: company?.iso2 ?? get().selectedCountry }),
    clearSelection: () =>
      set({ selectedCountry: null, selectedEvent: null, selectedMarket: null, selectedCompany: null, dossierOpen: false }),

    toggleLayer: (id) => {
      const current = get().activeLayers;
      const next = current.includes(id) ? current.filter((l) => l !== id) : [...current, id];
      set({ activeLayers: next });
      persist(get());
    },
    setLayers: (ids) => {
      set({ activeLayers: ids });
      persist(get());
    },
    setTimeRange: (id) => {
      set({ timeRange: id });
      persist(get());
    },
    setMapMode: (mode) => {
      set({ mapMode: mode });
      persist(get());
    },
    setMapSkin: (skin) => {
      set({ mapSkin: skin });
      persist(get());
    },
    setGlobeBrightness: (level) => {
      set({ globeBrightness: level });
      persist(get());
    },
    setShowStars: (on) => {
      set({ showStars: on });
      persist(get());
    },
    setShowCountryLabels: (on) => {
      set({ showCountryLabels: on });
      persist(get());
    },
    setFullPage: (on) => set({ fullPage: on }),
    setDossierOpen: (on) => set({ dossierOpen: on }),
    setEconomicMetric: (id) => {
      set({ economicMetric: id });
      persist(get());
    },
    setSearchQuery: (q) => set({ searchQuery: q }),
    setPortfolioOverlay: (on) => {
      set({ portfolioOverlay: on });
      persist(get());
    },
    setRadiusKm: (km) => {
      const clamped = Number.isFinite(km) ? Math.max(0, Math.min(3000, Math.round(km))) : 0;
      set({ radiusKm: clamped });
      persist(get());
    },
    setHeatScale: (scale) => {
      const clamped = Number.isFinite(scale) ? Math.max(0.5, Math.min(2, Number(scale.toFixed(2)))) : 1;
      set({ heatScale: clamped });
      persist(get());
    },
    setRailTab: (tab) => {
      set({ railTab: tab, rightRailOpen: true });
      persist(get());
    },
    toggleLeftRail: () => {
      set({ leftRailOpen: !get().leftRailOpen });
      persist(get());
    },
    toggleRightRail: () => {
      set({ rightRailOpen: !get().rightRailOpen });
      persist(get());
    },
    applyHighlights: (countries, note) => set({ highlightedCountries: countries, highlightNote: note }),
    clearHighlights: () => set({ highlightedCountries: [], highlightNote: null }),

    saveView: (name) => {
      const trimmed = name.trim().slice(0, 40);
      if (!trimmed) return null;
      const s = get();
      const view: SavedView = {
        id: `view-${Date.now().toString(36)}`,
        name: trimmed,
        activeLayers: [...s.activeLayers],
        timeRange: s.timeRange,
        mapMode: s.mapMode,
        showStars: s.showStars,
        showCountryLabels: s.showCountryLabels,
        economicMetric: s.economicMetric,
        portfolioOverlay: s.portfolioOverlay,
        focusIso2: s.selectedCountry,
        radiusKm: s.radiusKm,
        heatScale: s.heatScale,
        createdAt: new Date().toISOString(),
      };
      // Re-saving the same name replaces it, so the list stays a set of
      // postures rather than accumulating duplicates.
      const rest = s.views.filter((v) => v.name !== trimmed);
      set({ views: [view, ...rest].slice(0, MAX_VIEWS) });
      persist(get());
      return view;
    },
    applyView: (id) => {
      const view = get().views.find((v) => v.id === id);
      if (!view) return;
      // Reconcile layers against the canonical registry so a view saved before a
      // layer existed/retired never restores a dead id.
      const known = new Set<string>(ALL_LAYER_IDS);
      set({
        activeLayers: view.activeLayers.filter((l) => known.has(l)),
        timeRange: view.timeRange,
        mapMode: view.mapMode,
        showStars: view.showStars ?? true,
        showCountryLabels: view.showCountryLabels ?? true,
        economicMetric: view.economicMetric,
        portfolioOverlay: view.portfolioOverlay,
        selectedCountry: view.focusIso2 ?? null,
        radiusKm: Number.isFinite(Number(view.radiusKm))
          ? Math.max(0, Math.min(3000, Number(view.radiusKm)))
          : 0,
        heatScale: Number.isFinite(Number(view.heatScale))
          ? Math.max(0.5, Math.min(2, Number(view.heatScale)))
          : 1,
        railTab: view.focusIso2 ? 'exposure' : get().railTab,
      });
      persist(get());
    },
    deleteView: (id) => {
      set({ views: get().views.filter((v) => v.id !== id) });
      persist(get());
    },
  };
});

export function timeRangeHours(id: TimeRangeId): number {
  return TIME_RANGES.find((r) => r.id === id)?.hours ?? 24;
}

/** Phase 1 layer ids (used to label the controller honestly). */
export const PHASE1_LAYERS: LayerId[] = ['events', 'markets'];

export type { LayerId, MapLayerType };
