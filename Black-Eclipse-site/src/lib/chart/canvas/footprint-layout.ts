// ── Canvas chart: footprint cell layout ──────────────────────────────────────
// Pure decisions for drawing a trade footprint, kept out of the renderer so the
// "is this readable?" rule is testable. Mirrors the production terminal model:
// cells are only legible above a minimum column width, values compact to K/M/B,
// each cell shades by intensity in a small number of steps, and an imbalance is
// a ratio test with a minimum-volume floor.
//
// Nothing here draws. `drawFootprint` in renderer.ts turns these results into
// pixels.

/** Below this column width (CSS px) numbers are dropped and only bars remain. */
export const FOOTPRINT_MIN_TEXT_COLUMN_PX = 20;

/** Hard floor from the reference terminal: 15 device px per column. */
export const FOOTPRINT_MIN_COLUMN_DEVICE_PX = 15;

/** Above this width both bid and ask numbers are readable side by side. */
export const FOOTPRINT_TWO_SIDED_TEXT_PX = 34;

export type FootprintDisplayMode = 'split' | 'stacked' | 'delta';

export interface FootprintTextPlan {
  /** Whether any numbers are drawn for this column. */
  showText: boolean;
  /** Whether both sides are drawn (false = one compact value). */
  twoSided: boolean;
  /** Font size in CSS px, already clamped to a readable range. */
  fontPx: number;
}

export interface FootprintCellLayout {
  /** Normalised magnitude for shading; always 0..1. */
  intensity: number;
  /** Quantised shading step; 0 is the darkest step. */
  step: number;
  /** Width in px the cell bar occupies. */
  widthPx: number;
  /** Compact label, or null when the column is too narrow. */
  text: string | null;
  /** True when this side clears the imbalance ratio and volume floor. */
  imbalanced: boolean;
}

export interface FootprintLayoutOptions {
  columnWidthPx: number;
  maxValue: number;
  /** Device pixel ratio; widens the legibility gate on hi-dpi screens. */
  dpr?: number;
  /** 2..8 quantisation steps (default 4). */
  shadingSteps?: number;
  /** Percentage advantage the winning side needs (default 10). */
  imbalanceRatio?: number;
  /** Winning side must also clear this absolute volume (default 0). */
  imbalanceMinVolume?: number;
}

/** Column width in CSS px for a given bar spacing. Never below 2. */
export function footprintColumnWidth(spacing: number): number {
  return Math.max(2, Number.isFinite(spacing) ? spacing - 3 : 2);
}

/** Layout the text plan for one column. */
export function footprintTextPlan(columnWidthPx: number, dpr = 1): FootprintTextPlan {
  const gate = Math.max(FOOTPRINT_MIN_TEXT_COLUMN_PX, FOOTPRINT_MIN_COLUMN_DEVICE_PX * Math.max(1, dpr));
  if (!Number.isFinite(columnWidthPx) || columnWidthPx < gate) {
    return { showText: false, twoSided: false, fontPx: 0 };
  }
  const twoSided = columnWidthPx >= Math.max(FOOTPRINT_TWO_SIDED_TEXT_PX, gate * 1.7);
  const fontPx = Math.max(6, Math.min(8, Math.floor(columnWidthPx / (twoSided ? 4 : 3))));
  return { showText: true, twoSided, fontPx };
}

/** Compact volume label matching the reference terminal's scale. */
export function formatFootprintValue(value: number): string {
  if (!Number.isFinite(value)) return '-';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${trimZero(value / 1e9)}B`;
  if (abs >= 1e6) return `${trimZero(value / 1e6)}M`;
  if (abs >= 1e3) return `${trimZero(value / 1e3)}K`;
  if (abs >= 100) return String(Math.round(value));
  if (abs >= 10) return trimZero(value, 1);
  if (abs >= 1) return trimZero(value, 2);
  if (abs === 0) return '0';
  return value.toPrecision(2);
}

/** Number of shading steps, clamped to the 2..8 range the terminal exposes. */
export function shadingSteps(steps: number | undefined): number {
  const n = typeof steps === 'number' && Number.isFinite(steps) ? Math.round(steps) : 4;
  return Math.min(8, Math.max(2, n));
}

/** Intensity (0..1) for a value against the column's max, quantised. */
export function cellIntensity(value: number, maxValue: number, steps = 4): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(maxValue) || maxValue <= 0) return 0;
  const ratio = Math.min(1, value / maxValue);
  const count = shadingSteps(steps);
  // Quantise upward so the first non-zero cell is always visible.
  return Math.min(1, Math.ceil(ratio * count) / count);
}

/** True when `winner` dominates `loser` by the configured ratio and floor. */
export function isImbalanced(
  winner: number,
  loser: number,
  ratioPercent = 10,
  minVolume = 0
): boolean {
  if (!Number.isFinite(winner) || winner <= 0) return false;
  if (winner < Math.max(0, minVolume)) return false;
  const ratio = Math.max(0, ratioPercent) / 100;
  return winner >= loser * (1 + ratio) - 1e-9;
}

/** Layout one side of a footprint row. */
export function layoutFootprintCell(options: {
  value: number;
  maxValue: number;
  halfWidthPx: number;
  otherValue: number;
  text: FootprintTextPlan;
  side: 'bid' | 'ask';
  shadingSteps?: number;
}): FootprintCellLayout {
  const { value, maxValue, halfWidthPx, otherValue, text, side } = options;
  const intensity = cellIntensity(value, maxValue, options.shadingSteps ?? 4);
  const step = Math.round(intensity * shadingSteps(options.shadingSteps));
  const widthPx = value > 0 ? Math.max(1, Math.min(1, intensity) * Math.max(0, halfWidthPx - 1)) : 0;
  const imbalanced = isImbalanced(value, otherValue);
  let label: string | null = null;
  if (text.showText && value > 0) {
    // Narrow columns get the winning side only; both sides need real room.
    label = text.twoSided || side === 'ask' ? formatFootprintValue(value) : null;
  }
  return { intensity, step, widthPx, text: label, imbalanced };
}

/** Trim `1.0` to `1` without losing meaningful decimals. */
function trimZero(value: number, digits = 1): string {
  const rounded = Number(value.toFixed(digits));
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}
