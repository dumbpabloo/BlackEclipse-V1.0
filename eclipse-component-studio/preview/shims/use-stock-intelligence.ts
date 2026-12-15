// Preview-only fixture for the stock intelligence panels. The real hook fetches
// /api/stocks/:symbol/intelligence, which the Studio preview document blocks;
// returning a labelled synthetic response keeps the real chart cards inspectable.

import { useMemo } from 'react';
import type { StockIntelligenceResponse } from '@/lib/stock-intelligence/types';

const LABELS = [
  '2026-06-01', '2026-06-08', '2026-06-15', '2026-06-22', '2026-06-29', '2026-07-06',
  '2026-07-13', '2026-07-20', '2026-07-27', '2026-08-03', '2026-08-10', '2026-08-17',
];
const PRICE = [118.4, 121.2, 119.8, 124.1, 126.8, 125.3, 129.7, 132.4, 130.8, 134.2, 136.6, 138.4];
const DRAWDOWN = [0, -1.2, -2.8, -0.4, 0, -1.9, -0.6, 0, -1.4, 0, 0, 0];
const RELATIVE = [0, 0.6, -0.4, 1.8, 3.1, 2.4, 4.7, 6.2, 5.1, 7.8, 9.4, 10.6];
const SURPRISE = [0.08, -0.04, 0.12, 0.06, -0.02, 0.15, 0.09, 0.04];

const provenance = {
  state: 'DERIVED' as const,
  sources: [{ id: 'ecs-preview', label: 'ECS preview fixture', tier: 'derived' as const }],
};

export function useStockIntelligence(symbol: string, market: string, enabled = true) {
  return useMemo(() => {
    if (!enabled) return { data: null, loading: false, error: null, refresh: () => undefined };
    const data: StockIntelligenceResponse = {
      available: true,
      symbol,
      market,
      currency: 'USD',
      generatedAt: '2026-09-18T20:00:00.000Z',
      warnings: ['Preview fixture data — not live market intelligence.'],
      charts: [
        {
          id: 'price-trend',
          title: 'Price trend',
          subtitle: 'Synthetic preview series',
          unit: 'price',
          state: 'READY',
          labels: LABELS,
          series: [{ name: symbol || 'NVDA', values: PRICE }],
          provenance,
          note: 'Preview fixture.',
        },
        {
          id: 'drawdown',
          title: 'Drawdown',
          subtitle: 'Synthetic preview series',
          unit: 'percent',
          state: 'READY',
          labels: LABELS,
          series: [{ name: 'Drawdown', values: DRAWDOWN }],
          provenance,
        },
        {
          id: 'relative-performance',
          title: 'Relative performance',
          subtitle: 'Synthetic preview series',
          unit: 'percent',
          state: 'READY',
          labels: LABELS,
          series: [{ name: 'Relative', values: RELATIVE }],
          provenance,
        },
        {
          id: 'earnings-surprise',
          title: 'Earnings surprise',
          subtitle: 'Synthetic preview series',
          unit: 'percent',
          state: 'READY',
          labels: SURPRISE.map((_, i) => `Q${(i % 4) + 1}`),
          series: [{ name: 'Surprise', values: SURPRISE }],
          provenance,
        },
      ],
    };
    return { data, loading: false, error: null, refresh: () => undefined };
  }, [symbol, market, enabled]);
}
