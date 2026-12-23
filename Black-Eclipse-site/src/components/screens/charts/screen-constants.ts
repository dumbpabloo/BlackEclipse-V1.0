// Timeframe/study constants and the indicator-settings helper shared by the
// Charts screen. Kept out of charts-screen.tsx so the screen stays under its
// line budget.

import type { Timeframe } from '@/lib/chart/types';
import type { ChartsStudies } from '@/lib/charts/layout';
import { getIndicator } from '@/lib/chart/indicators/registry';
import type { OrderflowTab } from '@/components/screens/charts/charts-orderflow';

export const KEY_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1H', '4H', '1D', '1W'];

/** Which persisted study a dock tab maps to. */
export const TAB_STUDY: Partial<Record<OrderflowTab, keyof ChartsStudies>> = {
  tape: 'tape',
  ladder: 'dom',
  tpo: 'tpo',
  big: 'bigTrades',
  depth: 'heatmap',
};

/** The API's footprint timeframes and the window requested for each chart TF. */
export const FOOTPRINT_TF: Record<Timeframe, string> = {
  '1s': '1m', '5s': '1m', '10s': '1m', '15s': '1m', '30s': '1m',
  '1m': '1m', '2m': '1m', '3m': '3m', '5m': '5m', '10m': '5m', '15m': '15m', '30m': '30m',
  '1H': '1h', '2H': '1h', '4H': '4h', '1D': '1d', '1W': '1d', '1M': '1d',
};

export const FOOTPRINT_WINDOW_MS: Record<Timeframe, number> = {
  '1s': 3_600_000, '5s': 3_600_000, '10s': 3_600_000, '15s': 3_600_000, '30s': 3_600_000,
  '1m': 6 * 3_600_000, '2m': 12 * 3_600_000, '3m': 12 * 3_600_000, '5m': 24 * 3_600_000, '10m': 24 * 3_600_000,
  '15m': 2 * 86_400_000,
  '30m': 3 * 86_400_000,
  '1H': 7 * 86_400_000,
  '2H': 7 * 86_400_000,
  '4H': 14 * 86_400_000,
  '1D': 60 * 86_400_000,
  '1W': 180 * 86_400_000,
  '1M': 365 * 86_400_000,
};

export function indicatorSettings(id: string): Record<string, number | string | boolean> {
  const def = getIndicator(id);
  if (!def) return {};
  const settings: Record<string, number | string | boolean> = {};
  for (const input of def.inputs) settings[input.key] = input.default;
  return settings;
}
