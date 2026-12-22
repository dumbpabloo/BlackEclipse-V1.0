import { describe, expect, it } from 'vitest';
import { coerceToolCard, isDisplayableToolCard } from './tool-cards';

function valid(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    kind: 'quote',
    title: 'AAPL',
    symbol: 'AAPL',
    asOf: '2026-11-29T14:00:00Z',
    source: 'jdds',
    status: 'ok',
    fields: [{ label: 'Price', value: '210.42' }],
    table: null,
    note: '',
    payloadSha256: 'a'.repeat(64),
    ...overrides,
  };
}

describe('coerceToolCard', () => {
  it('accepts a valid card', () => {
    const card = coerceToolCard(valid());
    expect(card?.kind).toBe('quote');
    expect(card?.fields[0]).toEqual({ label: 'Price', value: '210.42' });
  });

  it('drops a wrong schema version or an unknown kind', () => {
    expect(coerceToolCard(valid({ schemaVersion: 2 }))).toBeNull();
    expect(coerceToolCard(valid({ kind: 'not_a_kind' }))).toBeNull();
  });

  it('drops a card with no usable fields or table', () => {
    expect(coerceToolCard(valid({ fields: [] }))).toBeNull();
    expect(coerceToolCard(valid({ fields: [{ label: '', value: '' }] }))).toBeNull();
  });

  it('bounds fields and table rows and drops malformed entries', () => {
    const fields = Array.from({ length: 30 }, (_, index) => ({
      label: `F${index}`,
      value: String(index),
    }));
    fields.push({ label: '', value: 'bad' } as never);
    const rows = Array.from({ length: 30 }, (_, index) => ({ a: index, b: index * 2 }));
    const card = coerceToolCard(valid({
      fields,
      table: {
        columns: [
          { key: 'a', label: 'A' },
          { key: '', label: 'Bad' },
          { key: 'b', label: 'B' },
        ],
        rows,
      },
    }));
    expect(card?.fields).toHaveLength(12);
    expect(card?.table?.columns).toHaveLength(2);
    expect(card?.table?.rows).toHaveLength(12);
  });

  it('normalises an unknown status to ok', () => {
    expect(coerceToolCard(valid({ status: 'weird' }))?.status).toBe('ok');
    expect(coerceToolCard(valid({ status: 'stale' }))?.status).toBe('stale');
  });

  it('rejects non-objects', () => {
    expect(coerceToolCard(null)).toBeNull();
    expect(coerceToolCard('card')).toBeNull();
    expect(coerceToolCard({})).toBeNull();
  });
});

describe('isDisplayableToolCard', () => {
  it('hides the generic tool-result dump', () => {
    const card = coerceToolCard(valid({ kind: 'generic', title: 'search' }));
    expect(card && isDisplayableToolCard(card)).toBe(false);
  });

  it('hides unavailable cards and broker diagnostic dumps', () => {
    const unavailable = coerceToolCard(valid({ status: 'unavailable' }));
    expect(unavailable && isDisplayableToolCard(unavailable)).toBe(false);
    const diagnostic = coerceToolCard(valid({
      title: 'Quote',
      symbol: '',
      status: 'ok',
      fields: [
        { label: 'available', value: 'false' },
        { label: 'connectionId', value: 'brk_1c145f8ba0cf' },
        { label: 'kind', value: 'mt5' },
        { label: 'mode', value: 'demo' },
      ],
    }));
    expect(diagnostic && isDisplayableToolCard(diagnostic)).toBe(false);
    const symbolLessQuote = coerceToolCard(valid({ symbol: '', title: 'Quote' }));
    expect(symbolLessQuote && isDisplayableToolCard(symbolLessQuote)).toBe(false);
  });

  it('keeps the typed data cards', () => {
    for (const kind of ['quote', 'price_history', 'screener', 'options_chain', 'sec_filing', 'web_search']) {
      const card = coerceToolCard(valid({ kind }));
      expect(card && isDisplayableToolCard(card)).toBe(true);
    }
  });
});
