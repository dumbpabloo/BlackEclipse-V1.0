import { describe, expect, it } from 'vitest';
import {
  buildAskPrompt, citationsFor, citedRefs, selectAskEvents, toAskContextEvents,
} from './ask-ai';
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
    sources: [{ id: 'a', name: 'Reuters', url: 'https://example.com/a' }],
    primarySource: 'reuters',
    publishedAt: '2026-11-30T10:00:00Z',
    eventType: 'shipping',
    ...overrides,
  };
}

describe('Ask AI context', () => {
  it('ranks critical, corroborated events first and caps the set', () => {
    const events = [
      event({ dedupKey: 'low', severity: 'low', sourceCount: 1 }),
      event({ dedupKey: 'crit', severity: 'critical', sourceCount: 3 }),
      event({ dedupKey: 'med', severity: 'medium', sourceCount: 5 }),
    ];
    const picked = selectAskEvents(events, { limit: 2 });
    expect(picked.map((e) => e.dedupKey)).toEqual(['crit', 'med']);
  });

  it('filters by country before ranking', () => {
    const picked = selectAskEvents([
      event({ dedupKey: 'eg', countries: ['EG'] }),
      event({ dedupKey: 'us', countries: ['US'], severity: 'critical' }),
    ], { iso2: 'EG' });
    expect(picked.map((e) => e.dedupKey)).toEqual(['eg']);
  });

  it('builds a prompt with refs, scope and the no-invention rule', () => {
    const ctxEvents = toAskContextEvents([event(), event({ dedupKey: 'e2', severity: 'critical' })]);
    const prompt = buildAskPrompt(
      { question: 'Why is Red Sea risk rising?', windowHours: 24, iso2: 'EG', portfolioWeights: [{ iso2: 'EG', name: 'Egypt', weight: 0.04 }] },
      ctxEvents,
    );
    expect(prompt).toContain('QUESTION: Why is Red Sea risk rising?');
    expect(prompt).toContain('[E1]');
    expect(prompt).toContain('[E2]');
    expect(prompt).toContain('BOOK WEIGHTS');
    expect(prompt).toContain('only events you may cite');
  });

  it('resolves only real cited refs and drops invented ones', () => {
    const ctxEvents = toAskContextEvents([event(), event({ dedupKey: 'e2', title: 'Second' })]);
    const answer = 'Observed [E1]. Also [E99] is invented. Background not cited.';
    expect(citedRefs(answer)).toEqual(['E1', 'E99']);
    const citations = citationsFor(answer, ctxEvents);
    expect(citations).toHaveLength(1);
    expect(citations[0].id).toBe('e1');
    expect(citations[0].source).toBe('Reuters');
  });
});
