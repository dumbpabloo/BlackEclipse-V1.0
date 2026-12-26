"use client";

import { useEffect } from "react";
import { create } from "zustand";
import {
  normalizeChartColor,
  normalizeChartPalette,
  normalizeSection,
  palettesEqual,
  type ChartPalette,
  type PaletteSection,
} from "./chart-palette";

interface ChartPaletteStore {
  /** The stored / manual palette (used only when `override` is true, or as SSR fallback). */
  palette: ReturnType<typeof normalizeChartPalette>;
  /** The palette derived from the active app theme (pushed by the theme store). */
  themePalette: ChartPalette | null;
  /**
   * True when the user explicitly chose chart colors (Settings › Charts, a
   * preset button, or a user preset with a custom palette). Manual choices win
   * over the theme until the user clicks "Follow theme" / "Reset everything".
   */
  override: boolean;
  /**
   * Non-persisting overlay used by Settings › Customization's live theme
   * preview. When set, every consumer sees this instead of the effective
   * palette, so a draft theme recolors charts and market heatmaps instantly.
   * It is never written to localStorage, and any explicit chart edit clears it.
   */
  previewPalette: ChartPalette | null;
  hydrated: boolean;
  storageAvailable: boolean;
  /** Push the active theme's derived chart palette (from the theme store). */
  setThemePalette: (palette: unknown) => void;
  setPalette: (palette: unknown) => void;
  /** Return to following the active theme (drops any manual override). */
  followTheme: () => void;
  setSection: (section: PaletteSection, value: unknown) => void;
  setSeriesColor: (index: number, value: string) => void;
  reset: () => void;
  resetSection: (section: PaletteSection) => void;
  /** Show a non-persisted palette overlay (theme draft preview). */
  setPreview: (palette: unknown | null) => void;
  hydrate: () => void;
}

const STORAGE_KEY = "be_chart_palette_v2";
// One-time migration marker. The app used to ship a greyscale default (and the
// old theme bridge persisted it), so a stored palette identical to that default
// means "never chose anything" — it is moved to the coloured default once. The
// marker then protects a later, deliberate "Black & white" choice.
const PALETTE_REVISION_KEY = "be_chart_palette_rev";
const PALETTE_REVISION = "2";
// "1" = follow the active app theme's derived chart palette, "0" = the user
// explicitly chose manual chart colors. Absent on older storage: a stored
// custom palette is treated as a manual choice, a default/empty one follows.
const FOLLOW_THEME_KEY = "be_chart_palette_follow_v1";

/** The greyscale palette shipped before colour became the default. */
const LEGACY_NEUTRAL_PALETTE: ChartPalette = {
  candles: { up: "#e5e7eb", down: "#6b7280", neutral: "#a3a3a3" },
  lines: { primary: "#fafafa", series: ["#fafafa", "#a1a1aa", "#d4d4d8", "#71717a", "#e4e4e7", "#52525b"] },
  heatmap: { up: "#e5e7eb", mid: "#27272a", down: "#52525b" },
};

/**
 * Also the "Black & white" preset that shipped in Settings › Charts (its
 * heatmap ramp differs from the engine default). A palette equal to any of
 * these, saved before colour returned, is the bug's output — not a choice.
 */
const LEGACY_NEUTRAL_VARIANTS: ChartPalette[] = [
  LEGACY_NEUTRAL_PALETTE,
  {
    candles: LEGACY_NEUTRAL_PALETTE.candles,
    lines: LEGACY_NEUTRAL_PALETTE.lines,
    heatmap: { up: "#f5f5f5", mid: "#3f3f46", down: "#525252" },
  },
];

const SECTIONS: PaletteSection[] = ["candles", "lines", "heatmap"];
let listening = false;

function parseStoredPalette(value: string | null) {
  try {
    return normalizeChartPalette(value === null ? null : JSON.parse(value));
  } catch {
    return normalizeChartPalette(null);
  }
}

/** The palette without any preview overlay: manual when overridden, else theme. */
function basePalette(state: {
  palette: ChartPalette;
  themePalette: ChartPalette | null;
  override: boolean;
}): ChartPalette {
  return state.override ? state.palette : state.themePalette ?? state.palette;
}

/** The palette every consumer should render — the preview overlay if active. */
function effectivePalette(state: {
  palette: ChartPalette;
  themePalette: ChartPalette | null;
  override: boolean;
  previewPalette: ChartPalette | null;
}): ChartPalette {
  return state.previewPalette ?? basePalette(state);
}

function persistPalette(palette: ReturnType<typeof normalizeChartPalette>, follow: boolean): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(palette));
    // An explicit save is a real choice — even "Black & white" — so mark the
    // palette as chosen and never migrate it again.
    window.localStorage.setItem(PALETTE_REVISION_KEY, PALETTE_REVISION);
    window.localStorage.setItem(FOLLOW_THEME_KEY, follow ? "1" : "0");
    return true;
  } catch {
    return false;
  }
}

function listenToStorage() {
  if (listening || typeof window === "undefined") return;
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY && event.key !== FOLLOW_THEME_KEY && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
    } catch {
      return;
    }
    if (event.key === FOLLOW_THEME_KEY) {
      useChartPaletteStore.setState({ override: event.newValue === "0" });
      return;
    }
    const palette = parseStoredPalette(event.newValue);
    let override = false;
    if (event.newValue !== null) {
      try {
        override = window.localStorage.getItem(FOLLOW_THEME_KEY) !== "1";
      } catch {
        override = true;
      }
    }
    useChartPaletteStore.setState({ palette, override, hydrated: true });
  });
  listening = true;
}

export const useChartPaletteStore = create<ChartPaletteStore>((set, get) => ({
  palette: normalizeChartPalette(null),
  themePalette: null,
  override: false,
  previewPalette: null,
  hydrated: false,
  storageAvailable: true,
  hydrate: () => {
    if (typeof window === "undefined") return;
    listenToStorage();
    if (get().hydrated) return;
    let palette = normalizeChartPalette(null);
    let override = false;
    let storageAvailable = true;
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      palette = parseStoredPalette(stored);
      // A stored greyscale palette with no revision marker predates the
      // coloured default (the old theme bridge wrote it), so it was never a
      // choice. Move it to the default once; the marker keeps a later,
      // deliberate "Black & white" save intact.
      if (
        stored !== null &&
        LEGACY_NEUTRAL_VARIANTS.some((variant) => sameVariant(palette, variant)) &&
        !window.localStorage.getItem(PALETTE_REVISION_KEY)
      ) {
        palette = normalizeChartPalette(null);
        window.localStorage.setItem(PALETTE_REVISION_KEY, PALETTE_REVISION);
      }
      const follow = window.localStorage.getItem(FOLLOW_THEME_KEY);
      if (follow === "1") override = false;
      else if (follow === "0") override = true;
      else override = stored !== null && !palettesEqual(palette, normalizeChartPalette(null));
    } catch {
      storageAvailable = false;
    }
    set({ palette, override, hydrated: true, storageAvailable });
  },
  setPalette: (raw) => {
    get().hydrate();
    const palette = normalizeChartPalette(raw);
    // `null` is the explicit "follow the theme again" signal.
    const follow = raw === null;
    const storageAvailable = persistPalette(palette, follow);
    // An explicit edit ends any theme preview overlay so the user's own chart
    // choices are what they see.
    set({ palette, override: !follow, previewPalette: null, storageAvailable });
  },
  followTheme: () => {
    get().setPalette(null);
  },
  setThemePalette: (raw) => {
    const next = normalizeChartPalette(raw);
    const current = get().themePalette;
    if (current && palettesEqual(next, current)) return;
    set({ themePalette: next });
  },
  setPreview: (raw) => {
    const next = raw === null ? null : normalizeChartPalette(raw);
    const current = get().previewPalette;
    // Skip identical previews so rapid theme-drag ticks don't re-render every
    // chart consumer when the derived market colors did not actually change.
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    set({ previewPalette: next });
  },
  setSection: (section, value) => {
    if (!SECTIONS.includes(section)) return;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    get().hydrate();
    const base = basePalette(get());
    get().setPalette({ ...base, [section]: normalizeSection(section, value) });
  },
  setSeriesColor: (index, value) => {
    const color = normalizeChartColor(value);
    if (!color || !Number.isInteger(index) || index < 0 || index >= 6) return;
    get().hydrate();
    const base = basePalette(get());
    const series = [...base.lines.series];
    series[index] = color;
    get().setPalette({ ...base, lines: { ...base.lines, series } });
  },
  reset: () => get().setPalette(null),
  resetSection: (section) => {
    if (!SECTIONS.includes(section)) return;
    get().hydrate();
    // While following the theme the section already shows the theme's colors.
    if (!get().override) return;
    const base = basePalette(get());
    get().setPalette({ ...base, [section]: normalizeSection(section, null) });
  },
}));

// The old helper name above is kept as an implementation detail for the shared
// legacy-neutral comparison; palettesEqual lives in chart-palette.ts.
function sameVariant(a: ChartPalette, b: ChartPalette): boolean {
  return palettesEqual(a, b);
}

export function useChartPalette() {
  const palette = useChartPaletteStore((state) => effectivePalette(state));
  const hydrate = useChartPaletteStore((state) => state.hydrate);
  useEffect(() => hydrate(), [hydrate]);
  return palette;
}

export function getChartPalette() {
  useChartPaletteStore.getState().hydrate();
  return effectivePalette(useChartPaletteStore.getState());
}

export function subscribeChartPalette(listener: () => void): () => void {
  const unsubscribe = useChartPaletteStore.subscribe((state, previous) => {
    if (effectivePalette(state) !== effectivePalette(previous)) listener();
  });
  useChartPaletteStore.getState().hydrate();
  return unsubscribe;
}
