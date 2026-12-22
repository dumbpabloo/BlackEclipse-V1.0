import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../../app/globals.css'), 'utf8');

function tileBlock(): string {
  const start = css.indexOf('.graphite-tile {');
  const end = css.indexOf('\n}', start);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, end);
}

describe('graphite response tiles', () => {
  it('derives its surface from the active theme instead of a fixed graphite fill', () => {
    const block = tileBlock();
    expect(block).toContain('var(--card)');
    expect(block).toContain('var(--primary)');
    expect(block).not.toMatch(/#1f1f1f/i);
  });

  it('is borderless so the tile reads as a soft surface, not an outlined box', () => {
    expect(tileBlock()).not.toMatch(/border\s*:/);
    expect(tileBlock()).not.toMatch(/border-color\s*:/);
  });

  it('keeps the light/dark shadow nuance in the dark rule only', () => {
    const darkStart = css.indexOf('html.dark .graphite-tile {');
    expect(darkStart).toBeGreaterThan(0);
    const darkBlock = css.slice(darkStart, css.indexOf('\n}', darkStart));
    expect(darkBlock).not.toMatch(/background\s*:/);
    expect(darkBlock).toContain('inset 0 1px 0');
  });
});
