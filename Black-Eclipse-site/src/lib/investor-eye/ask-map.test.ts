import { describe, expect, it } from 'vitest';
import { answerMapQuestion, type AskContext } from './ask-map';
import type { NormalizedEvent } from './types';

function event(overrides: Partial<NormalizedEvent> = {}): NormalizedEvent {
  return {
    dedupKey: 'e1',
    title: 'Red Sea shipping attack',
    severity: 'high',
    channels: ['Shipping & Logistics'],
    commodities: [],
    sectors: [],
    securities: [],
    countries: ['EG'],
    confidence: 0.8,
    sourceCount: 2,
    sources: [],
    primarySource: 'test',
    publishedAt: new Date().toISOString(),
    eventType: 'shipping',
    ...overrides,
  };
}

const ctx: AskContext = {
  events: [event()],
  rows: [
    {
      iso2: 'EG', name: 'Egypt', region: 'Middle East',
      eventCount: 4, highCount: 2, portfolioWeight: 0.042,
      exposureScore: 0.8,
      topChannels: [{ channel: 'Shipping & Logistics', count: 3 }],
    },
    {
      iso2: 'US', name: 'United States', region: 'North America',
      eventCount: 9, highCount: 3, portfolioWeight: 0.31,
      exposureScore: 0.6,
      topChannels: [{ channel: 'Markets', count: 4 }],
    },
  ],
  signals: [
    { title: 'Red Sea shipping attack', country: 'EG', severity: 'high', reasons: ['two sources'] },
  ],
  portfolioCountries: 2,
  weights: [
    { iso2: 'US', name: 'United States', weight: 0.31 },
    { iso2: 'EG', name: 'Egypt', weight: 0.042 },
  ],
};

describe('Ask the Map', () => {
  it('answers a country question from observed rows', () => {
    const a = answerMapQuestion('What is happening in Egypt?', ctx);
    expect(a.fallback).toBe(false);
    expect(a.highlights).toEqual(['EG']);
    expect(a.answer).toMatch(/4 observed events/);
    expect(a.answer).toMatch(/high\/critical/);
    expect(a.answer).toMatch(/Shipping/);
  });

  it('enables the shipping layers for a shipping question', () => {
    const a = answerMapQuestion('shipping risk in the Red Sea', ctx);
    expect(a.layers).toContain('chokepoints');
    expect(a.layers).toContain('ports');
    expect(a.layers).toContain('cables');
    expect(a.note).toMatch(/SHIPPING/);
  });

  it('uses portfolio weights and refuses to invent a book', () => {
    const a = answerMapQuestion('what is my portfolio exposed to?', ctx);
    expect(a.highlights[0]).toBe('US');
    expect(a.answer).toMatch(/31\.0%/);
    const empty = answerMapQuestion('what is my portfolio exposed to?', { ...ctx, portfolioCountries: 0 });
    expect(empty.answer).toMatch(/No portfolio weights/);
  });

  it('turns on satellites for an orbital question', () => {
    const a = answerMapQuestion('satellites over Taiwan', ctx);
    expect(a.layers).toContain('satellites');
    expect(a.answer).toMatch(/CelesTrak/);
  });

  it('falls back honestly and still annotates the strongest pressure', () => {
    const a = answerMapQuestion('banana', ctx);
    expect(a.fallback).toBe(true);
    expect(a.note).toMatch(/UNMATCHED/);
    expect(a.highlights.length).toBeGreaterThan(0);
    expect(a.answer).toMatch(/did not map/i);
  });
});
