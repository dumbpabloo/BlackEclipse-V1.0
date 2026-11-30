import { describe, expect, it } from 'vitest';
import { codeModeBadge } from './run-insights';

describe('code mode run badge', () => {
  it('returns null when no program ran', () => {
    expect(codeModeBadge([])).toBeNull();
    expect(codeModeBadge([{ type: 'tool.completed', data: { name: 'market_get_quote' } }])).toBeNull();
  });

  it('sums the runtime records from tool_code events', () => {
    const badge = codeModeBadge([
      { type: 'tool.completed', data: { codeMode: { codeCalls: 1, bridgedToolCalls: 6, durationMs: 400 } } },
      { type: 'model.completed', data: {} },
      { type: 'tool.completed', data: { codeMode: { codeCalls: 1, bridgedToolCalls: 2, durationMs: 100 } } },
    ]);
    expect(badge).toEqual({
      programs: 2,
      bridgedToolCalls: 8,
      durationMs: 500,
      label: 'code ×2 · 8 tool calls',
    });
  });

  it('uses the singular label for one program', () => {
    const badge = codeModeBadge([
      { type: 'tool.completed', data: { codeMode: { codeCalls: 1, bridgedToolCalls: 4, durationMs: 10 } } },
    ]);
    expect(badge?.label).toBe('code · 4 tool calls');
  });

  it('ignores malformed records instead of inventing numbers', () => {
    const badge = codeModeBadge([
      { type: 'tool.completed', data: { codeMode: 'nope' } },
      { type: 'tool.completed', data: { codeMode: { codeCalls: 1 } } },
    ]);
    expect(badge).toEqual({ programs: 1, bridgedToolCalls: 0, durationMs: 0, label: 'code' });
  });
});
