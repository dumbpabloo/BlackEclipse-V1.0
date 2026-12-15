import { describe, expect, it } from 'vitest';
import { runGuardrails } from '../engine/guardrails';

describe('Eclipse guardrails', () => {
  it('blocks double blur on a glass surface', () => {
    const issues = runGuardrails({ classes: ['glass-card', 'backdrop-blur-xl', 'p-4'], tag: 'section', edits: [] });
    expect(issues.some((i) => i.rule === 'glass/no-double-blur' && i.severity === 'error')).toBe(true);
  });

  it('blocks transition-all and hover:scale on cards/buttons', () => {
    const issues = runGuardrails({ classes: ['glass-card', 'transition-all', 'hover:scale-105'], tag: 'section', edits: [] });
    expect(issues.map((i) => i.rule)).toEqual(expect.arrayContaining(['motion/named-only', 'motion/no-hover-scale-surface']));
    expect(issues.filter((i) => i.severity === 'error').length).toBeGreaterThanOrEqual(2);
  });

  it('blocks interface text under 10px', () => {
    const issues = runGuardrails({ classes: ['text-[9px]', 'text-[10px]', 'text-sm'], tag: 'p', edits: [] });
    expect(issues.filter((i) => i.rule === 'type/min-size')).toHaveLength(1);
    expect(issues[0].message).toContain('9px');
  });

  it('warns on uppercase, wide tracking, font-serif and literal brand colors', () => {
    const issues = runGuardrails({ classes: ['uppercase', 'tracking-widest', 'font-serif', 'text-[#ff3e3e]'], tag: 'p', edits: [] });
    expect(issues.map((i) => i.rule)).toEqual(expect.arrayContaining(['type/no-uppercase', 'type/no-wide-tracking', 'type/no-font-serif', 'token/prefer-token']));
    expect(issues.every((i) => i.severity === 'warning')).toBe(true);
  });

  it('does not flag clean Eclipse-style classes or info-only glass radius notes as errors', () => {
    const issues = runGuardrails({
      classes: ['relative', 'flex', 'rounded-2xl', 'glass-card', 'p-4', 'md:px-6', 'md:py-5', 'text-[10px]', 'tracking-normal', 'transition-colors'],
      tag: 'section',
      edits: [{ property: 'borderRadius', value: '16px' }],
    });
    expect(issues.filter((i) => i.severity !== 'info')).toEqual([]);
  });
});
