import { describe, expect, it } from 'vitest';
import {
  buildCountryExposure, buildCountryWeights, buildScenarios, buildSignalBoard,
  distanceKm, eventsWithinRadius, focusRing, portfolioOverlap,
} from './exposure';
import type { CountrySummary, MarketObservation, NormalizedEvent } from './types';

function event(overrides: Partial<NormalizedEvent> = {}): NormalizedEvent {
  return {
    dedupKey: 'k',
    title: 'Event',
    eventType: 'conflict',
    severity: 'medium',
    channels: [],
    commodities: [],
    sectors: [],
    securities: [],
    countries: ['DE'],
    lon: 10,
    lat: 51,
    confidence: 0.6,
    sourceCount: 1,
    sources: [],
    primarySource: 'test',
    publishedAt: new Date().toISOString(),
    ...overrides,
  };
}

const countries: CountrySummary[] = [
  {
    iso2: 'DE', name: 'Germany', region: 'Europe', lon: 10.5, lat: 51.2,
    eventCount: 2, markets: [],
  },
  {
    iso2: 'US', name: 'United States', region: 'North America', lon: -98.5, lat: 39.8,
    eventCount: 0, markets: [],
  },
];

const markets: MarketObservation[] = [
  {
    marketId: 'DE', iso2: 'DE', name: 'DAX', symbol: 'DAX',
    price: 18000, changePct: -2.5, provenance: 'LIVE',
  },
];

describe('buildCountryExposure', () => {
  it('aggregates observed events, market print and portfolio weight', () => {
    const rows = buildCountryExposure({
      events: [
        event({ severity: 'critical', sourceCount: 3, relevance: 0.9, channels: ['Energy'] }),
        event({ severity: 'high', channels: ['Energy', 'Trade & Tariffs'], dedupKey: 'k2' }),
      ],
      countries,
      markets,
      portfolioWeights: new Map([['DE', 0.4]]),
    });
    const de = rows.find((r) => r.iso2 === 'DE')!;
    expect(de.eventCount).toBe(2);
    expect(de.criticalCount).toBe(1);
    expect(de.highCount).toBe(2);
    expect(de.corroboratedCount).toBe(1);
    expect(de.portfolioWeight).toBe(0.4);
    expect(de.marketChangePct).toBe(-2.5);
    expect(de.topChannels[0]).toEqual({ channel: 'Energy', count: 2 });
    expect(de.drivers.join(' | ')).toContain('40.0% of portfolio');
    expect(de.exposureScore).toBeGreaterThan(0);
  });

  it('keeps countries with no events but real portfolio weight, with null market', () => {
    const rows = buildCountryExposure({
      events: [],
      countries,
      markets: [],
      portfolioWeights: { US: 0.25 },
    });
    const us = rows.find((r) => r.iso2 === 'US')!;
    expect(us.eventCount).toBe(0);
    expect(us.marketChangePct).toBeNull();
    expect(us.marketSymbol).toBeNull();
    expect(us.drivers).toContain('No events in this window');
    expect(us.portfolioWeight).toBe(0.25);
  });

  it('never invents a country that is absent from the gazetteer', () => {
    const rows = buildCountryExposure({
      events: [event({ countries: ['ZZ'] })],
      countries: [],
      markets: [],
    });
    expect(rows.some((r) => r.iso2 === 'ZZ')).toBe(false);
  });
});

describe('buildSignalBoard', () => {
  it('ranks severe corroborated events that touch the portfolio higher', () => {
    const events = [
      event({ dedupKey: 'low', severity: 'low', countries: ['US'], lon: -98, lat: 39 }),
      event({
        dedupKey: 'critical', severity: 'critical', sourceCount: 4, relevance: 0.95,
        countries: ['DE'], channels: ['Energy'],
      }),
    ];
    const rows = buildCountryExposure({
      events, countries, markets, portfolioWeights: { DE: 0.5 },
    });
    const board = buildSignalBoard(events, rows, { limit: 2 });
    expect(board).toHaveLength(2);
    expect(board[0].event.dedupKey).toBe('critical');
    expect(board[0].reasons.join(' | ')).toMatch(/critical severity/);
    expect(board[0].reasons.join(' | ')).toMatch(/4 independent sources/);
    expect(board[0].reasons.join(' | ')).toMatch(/50.0% portfolio overlap/);
    expect(board[0].affected[0]).toMatchObject({ iso2: 'DE', portfolioWeight: 0.5 });
  });

  it('honours the limit and never returns fabricated reasons', () => {
    const board = buildSignalBoard([event()], [], { limit: 0 });
    expect(board).toEqual([]);
  });

  it('collapses provider copies of the same story into one signal', () => {
    const events = [
      event({
        dedupKey: 'a', severity: 'critical', sourceCount: 4,
        title: 'DENVER — Houston, Texas, United States',
        lon: -95.36, lat: 29.76, publishedAt: '2026-11-30T00:00:00.000Z',
      }),
      event({
        dedupKey: 'b', severity: 'critical', sourceCount: 4,
        title: 'UNITED STATES — Houston, Texas, United States',
        lon: -95.36, lat: 29.76, publishedAt: '2026-11-30T00:00:00.000Z',
      }),
    ];
    const board = buildSignalBoard(events, [], { limit: 6 });
    expect(board).toHaveLength(1);
    expect(board[0].event.dedupKey).toBe('a');
  });
});

describe('buildScenarios', () => {
  it('separates observed, quiet and unavailable channels honestly', () => {
    const events = [
      event({ eventType: 'energy', severity: 'high', channels: ['Energy'], dedupKey: 'e1' }),
      event({ eventType: 'shipping', severity: 'medium', channels: ['Shipping & Logistics'], dedupKey: 'e2', countries: ['EG'] }),
    ];
    const rows = buildCountryExposure({ events, countries, markets, portfolioWeights: { DE: 0.3 } });
    const scenarios = buildScenarios(events, rows);
    const energy = scenarios.find((s) => s.id === 'energy')!;
    const trade = scenarios.find((s) => s.id === 'trade')!;
    expect(energy.status).toBe('observed');
    expect(energy.matchedCount).toBe(1);
    expect(energy.intensity).toBeGreaterThan(0);
    expect(energy.portfolioExposure).toBeCloseTo(0.3, 5);
    expect(trade.status).toBe('quiet');
    expect(trade.matchedCount).toBe(0);
    expect(trade.caveat).toMatch(/not a probability/i);
  });

  it('reports unavailable when the event feed itself is unavailable', () => {
    const scenarios = buildScenarios([], []);
    expect(scenarios.every((s) => s.status === 'unavailable')).toBe(true);
    expect(scenarios[0].drivers[0]).toMatch(/unavailable/i);
  });
});

describe('portfolio + geography helpers', () => {
  it('normalizes mapped holdings and drops unmapped value', () => {
    const weights = buildCountryWeights(
      [
        { symbol: 'AAA', valueUsd: 60 },
        { symbol: 'BBB', valueUsd: 40 },
        { symbol: 'CCC', valueUsd: 100 },
      ],
      (symbol) => (symbol === 'AAA' ? 'DE' : symbol === 'BBB' ? 'US' : undefined),
    );
    expect(weights.get('DE')).toBeCloseTo(0.6, 6);
    expect(weights.get('US')).toBeCloseTo(0.4, 6);
    expect(weights.size).toBe(2);
  });

  it('computes great-circle distance and radius membership', () => {
    const berlin = { lon: 13.4, lat: 52.5 };
    const paris = { lon: 2.35, lat: 48.86 };
    const km = distanceKm(berlin, paris);
    expect(km).toBeGreaterThan(850);
    expect(km).toBeLessThan(920);
    const events = [
      event({ id: 'near', lon: 13, lat: 52 }),
      event({ id: 'far', lon: 2.35, lat: 48.86 }),
      event({ id: 'no-geo', lon: undefined, lat: undefined }),
    ];
    expect(eventsWithinRadius(events, berlin, 100).map((e) => e.id)).toEqual(['near']);
  });

  it('builds a closed ring with longitudes normalized', () => {
    const ring = focusRing({ lon: 179, lat: 0 }, 500, 24);
    expect(ring).toHaveLength(25);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    for (const [lon] of ring) {
      expect(lon).toBeGreaterThanOrEqual(-180);
      expect(lon).toBeLessThanOrEqual(180);
    }
  });

  it('caps portfolio overlap at 1', () => {
    expect(portfolioOverlap(['DE', 'US'], { DE: 0.7, US: 0.5 })).toBe(1);
    expect(portfolioOverlap(['DE'], { DE: 0.2 })).toBeCloseTo(0.2, 6);
  });
});
