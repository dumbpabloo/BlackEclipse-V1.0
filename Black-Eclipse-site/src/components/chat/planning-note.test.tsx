import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlanningNote } from './planning-note';

describe('PlanningNote', () => {
  it('shows the entire plan instead of clamping it behind a show-more control', () => {
    const content = Array.from({ length: 8 }, (_, i) => `Narration step ${i + 1} finished.`).join(' ');
    const html = renderToStaticMarkup(<PlanningNote content={content} />);
    for (let i = 1; i <= 8; i += 1) {
      expect(html).toContain(`Narration step ${i} finished.`);
    }
    expect(html).not.toContain('Show full plan');
  });
});
