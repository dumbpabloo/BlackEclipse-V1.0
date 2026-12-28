import { describe, it, expect } from 'vitest';
import { layoutDiagram, validateDiagramLayout } from './diagram-layout';
import { validateBlock, type DiagramBlock } from './contract';
import { DIAGRAM_TEXT, measureTextWidth } from './diagram-text';

function diagram(raw: unknown): DiagramBlock {
  const { block } = validateBlock(raw);
  if (block.type !== 'diagram') throw new Error('expected diagram block');
  return block;
}

const PFOF = {
  type: 'diagram',
  title: 'Payment for order flow — who pays whom',
  direction: 'LR',
  nodes: [
    { id: 'retail', label: 'Retail investor', tone: 'info' },
    { id: 'broker', label: 'Broker (e.g. Robinhood)' },
    { id: 'mm', label: 'Market maker (e.g. Citadel Securities)' },
    { id: 'exec', label: 'Execution and fill' },
    { id: 'rule', label: 'Rule 606 quarterly report' },
  ],
  edges: [
    { from: 'retail', to: 'broker', label: 'non-directed order' },
    { from: 'broker', to: 'mm', label: 'order routed for execution' },
    { from: 'retail', to: 'exec', label: 'fills the order' },
    { from: 'mm', to: 'broker', label: 'PFOF paid per share' },
    { from: 'broker', to: 'rule', label: 'discloses net PFOF, fees, rebates by venue' },
  ],
};

function expectNoOverlap(layout: Awaited<ReturnType<typeof layoutDiagram>>) {
  const issues = validateDiagramLayout(layout);
  expect(issues).toEqual([]);
}

describe('layoutDiagram (ELK-backed, text-aware)', () => {
  it('orders a chain top-to-bottom', async () => {
    const layout = await layoutDiagram(
      diagram({
        type: 'diagram',
        nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }],
        edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
      }),
    );
    const byId = Object.fromEntries(layout.nodes.map((n) => [n.id, n]));
    expect(byId.b!.y).toBeGreaterThan(byId.a!.y);
    expect(byId.c!.y).toBeGreaterThan(byId.b!.y);
    expect(layout.edges).toHaveLength(2);
    expect(layout.width).toBeGreaterThan(0);
    expectNoOverlap(layout);
  });

  it('drops edges that reference unknown nodes and reports a diagnostic', async () => {
    const layout = await layoutDiagram(
      diagram({ type: 'diagram', nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'ghost' }] }),
    );
    expect(layout.edges).toHaveLength(0);
    expect(layout.diagnostics.some((d) => d.includes('unknown node'))).toBe(true);
  });

  it('keeps wide wrapped labels inside their boxes without any overlap', async () => {
    const layout = await layoutDiagram(
      diagram({
        type: 'diagram',
        direction: 'LR',
        nodes: [
          { id: 'a', label: 'A very long node label that is close to the maximum width' },
          { id: 'b', label: 'Another equally long label sitting in the second column' },
          { id: 'c', label: 'Third' },
        ],
        edges: [
          { from: 'a', to: 'b', label: 'a long edge label that cannot fit the old fixed gap' },
          { from: 'b', to: 'c', label: 'second long edge label with extra words' },
        ],
      }),
      { maxWidth: 685 },
    );
    const byId = Object.fromEntries(layout.nodes.map((n) => [n.id, n]));
    for (const node of layout.nodes) {
      for (const line of node.lines) {
        expect(measureTextWidth(line, DIAGRAM_TEXT.nodeFontSize)).toBeLessThanOrEqual(
          node.width - DIAGRAM_TEXT.nodePadX * 2 + 1.5,
        );
      }
    }
    if (layout.direction === 'LR') {
      expect(byId.a!.x + byId.a!.width).toBeLessThan(byId.b!.x);
      expect(byId.b!.x + byId.b!.width).toBeLessThan(byId.c!.x);
    } else {
      expect(byId.a!.y + byId.a!.height).toBeLessThan(byId.b!.y);
      expect(byId.b!.y + byId.b!.height).toBeLessThan(byId.c!.y);
    }
    expectNoOverlap(layout);
  });

  it('fixes the PFOF diagram at chat width (labels never collide)', async () => {
    const layout = await layoutDiagram(diagram(PFOF), { maxWidth: 685 });
    expect(layout.nodes).toHaveLength(5);
    expect(layout.edges).toHaveLength(5);
    expectNoOverlap(layout);
    // Either inline labels or the numbered legend — both preserve every label.
    if (layout.mode === 'legend') {
      expect(layout.legend).toHaveLength(5);
      expect(layout.legend.map((entry) => entry.label)).toContain('discloses net PFOF, fees, rebates by venue');
    } else {
      expect(layout.edges.every((edge) => Boolean(edge.labelBox))).toBe(true);
    }
  });

  it('handles cycles without throwing or overlapping', async () => {
    const layout = await layoutDiagram(
      diagram({
        type: 'diagram',
        nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
        edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
      }),
    );
    expect(layout.nodes).toHaveLength(2);
    expectNoOverlap(layout);
  });

  it('keeps dense / branching graphs and 500-char labels overlap-free', async () => {
    const long = 'A very long label '.repeat(25).trim().slice(0, 500);
    const nodes = Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, label: i === 0 ? long : `Step ${i}` }));
    const edges = [
      ...Array.from({ length: 9 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}`, label: i % 2 ? 'routes' : 'feeds' })),
      { from: 'n0', to: 'n5', label: 'long skip edge label that used to overlap nodes' },
      { from: 'n1', to: 'n4', label: 'alternate path' },
      { from: 'n2', to: 'n2', label: 'self loop label' },
      { from: 'n3', to: 'n4', label: 'duplicate edge label one' },
      { from: 'n3', to: 'n4', label: 'duplicate edge label two' },
      { from: 'n6', to: 'n8', label: long },
    ];
    const layout = await layoutDiagram(
      diagram({ type: 'diagram', direction: 'LR', nodes, edges }),
      { maxWidth: 700 },
    );
    expect(layout.nodes).toHaveLength(10);
    expectNoOverlap(layout);
    if (layout.mode === 'legend') {
      expect(layout.legend.length).toBeGreaterThan(0);
    }
  });

  it('verifier detects overlapping labels (the old failure mode)', () => {
    const layout = {
      nodes: [
        { id: 'a', label: 'A', lines: ['A'], lineWidths: [8], labelWidth: 8, labelHeight: 16, truncated: false, tone: 'neutral' as const, x: 0, y: 0, width: 40, height: 40, layer: 0 },
        { id: 'b', label: 'B', lines: ['B'], lineWidths: [8], labelWidth: 8, labelHeight: 16, truncated: false, tone: 'neutral' as const, x: 80, y: 0, width: 40, height: 40, layer: 0 },
      ],
      edges: [
        { from: 'a', to: 'b', tone: 'neutral' as const, path: 'M0 0', points: [], labelBox: { text: 'one', lines: ['one'], lineWidths: [20], truncated: false, x: 30, y: 10, width: 40, height: 20 } },
        { from: 'a', to: 'b', tone: 'neutral' as const, path: 'M0 0', points: [], labelBox: { text: 'two', lines: ['two'], lineWidths: [20], truncated: false, x: 40, y: 12, width: 40, height: 20 } },
      ],
      width: 140, height: 60, diagnostics: [], mode: 'inline-labels' as const, legend: [], direction: 'LR' as const,
    };
    const issues = validateDiagramLayout(layout);
    expect(issues.some((issue) => issue.includes('overlap'))).toBe(true);
  });

  it('produces deterministic geometry for the same block and width', async () => {
    const a = await layoutDiagram(diagram(PFOF), { maxWidth: 685 });
    const b = await layoutDiagram(diagram(PFOF), { maxWidth: 685 });
    expect(b).toEqual(a);
  });
});
