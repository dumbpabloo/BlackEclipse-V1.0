import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearUiFocus,
  getUiFocus,
  setUiFocus,
  setWorkspaceFocus,
  subscribeUiFocus,
} from './ui-focus';

describe('ui focus store', () => {
  beforeEach(() => clearUiFocus());

  it('merges workspace fields without dropping the focused page', () => {
    setUiFocus({ page: { blueprintId: 'uibp_1', title: 'Rates' } });
    setWorkspaceFocus({ tab: 'charts', symbol: 'nvda', market: 'US', interval: '1H' });
    expect(getUiFocus()).toEqual({
      page: { blueprintId: 'uibp_1', title: 'Rates' },
      tab: 'charts',
      symbol: 'NVDA',
      market: 'US',
      interval: '1H',
    });
  });

  it('bounds text and indicator lists and removes empty fields', () => {
    setWorkspaceFocus({
      tab: 'x'.repeat(200),
      indicators: ['RSI', 'MACD', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'],
    });
    const focus = getUiFocus()!;
    expect(focus.tab).toHaveLength(80);
    expect(focus.indicators).toHaveLength(12);
    setWorkspaceFocus({ tab: undefined, symbol: '   ' });
    expect(getUiFocus()).toEqual({ indicators: focus.indicators });
  });

  it('does not notify when the value is unchanged', () => {
    let calls = 0;
    const unsubscribe = setUiFocusListeners(() => {
      calls += 1;
    });
    setUiFocus({ tab: 'charts' });
    setWorkspaceFocus({ tab: 'charts' });
    expect(calls).toBe(1);
    unsubscribe();
  });
});

// Local helper keeps the listener subscription out of the public test surface.
function setUiFocusListeners(listener: () => void): () => void {
  return subscribeUiFocus(listener);
}
