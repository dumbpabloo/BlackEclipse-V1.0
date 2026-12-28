import { describe, expect, it } from 'vitest';
import { measureTextBox, measureTextWidth } from './diagram-text';

describe('diagram text measurement', () => {
  it('wraps words so every line fits the max width', () => {
    const box = measureTextBox('order routed for execution fills the order', {
      maxWidth: 90,
      fontSize: 11,
      lineHeight: 14,
      maxLines: 4,
    });
    expect(box.lines.length).toBeGreaterThan(1);
    for (const line of box.lines) {
      expect(measureTextWidth(line, 11)).toBeLessThanOrEqual(90);
    }
    expect(box.truncated).toBe(false);
  });

  it('breaks unbroken long tokens', () => {
    const box = measureTextBox('Supercalifragilisticexpialidocious'.repeat(4), {
      maxWidth: 80,
      fontSize: 12,
      lineHeight: 16,
      maxLines: 5,
    });
    expect(box.lines.length).toBeGreaterThan(1);
    for (const line of box.lines) {
      expect(measureTextWidth(line, 12)).toBeLessThanOrEqual(80);
    }
  });

  it('truncates beyond max lines with ellipsis and marks truncated', () => {
    const box = measureTextBox('one two three four five six seven eight nine ten', {
      maxWidth: 60,
      fontSize: 12,
      lineHeight: 16,
      maxLines: 2,
    });
    expect(box.truncated).toBe(true);
    expect(box.lines).toHaveLength(2);
    expect(box.lines[1]).toMatch(/…$/);
    expect(measureTextWidth(box.lines[1]!, 12)).toBeLessThanOrEqual(60);
  });
});
