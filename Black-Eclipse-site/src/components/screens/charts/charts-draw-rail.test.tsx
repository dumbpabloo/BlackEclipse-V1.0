import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChartsDrawRail } from './charts-draw-rail';
import { getAllDrawingDefs } from '@/lib/chart/drawings/tools';

describe('ChartsDrawRail', () => {
  it('renders a side rail with every registered drawing tool', () => {
    const html = renderToStaticMarkup(
      <ChartsDrawRail tool="cursor" onTool={() => {}} drawingCount={2} />,
    );
    expect(html).toContain('data-charts-draw-rail');
    expect(html).toContain('aria-label="Drawing tools"');
    // Cursor + every registered drawing type.
    expect((html.match(/<button/g) ?? []).length).toBe(getAllDrawingDefs().length + 1);
    expect(html).toContain('title="Parallel channel"');
    expect(html).toContain('title="Heart"');
    expect(html).toContain('title="Highlighter"');
    expect(html).toContain('aria-pressed="true"');
  });

  it('exposes magnet, marquee and drawing-style controls when wired', () => {
    const html = renderToStaticMarkup(
      <ChartsDrawRail
        tool="cursor"
        onTool={() => {}}
        drawingCount={0}
        magnet
        onToggleMagnet={() => {}}
        marquee
        onToggleMarquee={() => {}}
        style={{ color: '#38bdf8', width: 2.5, lineStyle: 'dashed' }}
        onStyleChange={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Magnet (snap to OHLC)"');
    expect(html).toContain('aria-label="Marquee select"');
    expect(html).toContain('aria-label="Drawing style"');
  });

  it('renders the edit-toolbar manage actions when wired', () => {
    const html = renderToStaticMarkup(
      <ChartsDrawRail
        tool="cursor"
        onTool={() => {}}
        drawingCount={1}
        onUndo={() => {}}
        onRedo={() => {}}
        onDelete={() => {}}
        onDuplicate={() => {}}
        onToggleLock={() => {}}
        onToggleVisibility={() => {}}
      />,
    );
    for (const label of ['Undo drawing', 'Redo drawing', 'Delete drawing', 'Duplicate drawing', 'Lock drawing', 'Toggle drawing visibility']) {
      expect(html).toContain(`aria-label="${label}"`);
    }
  });
});
