import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ComputedFigures } from './computed-figures';
import { NotebookProvider } from './notebook-provider';

function renderWithNotebook(analysis: unknown) {
  return renderToStaticMarkup(
    <NotebookProvider chatId="chat-1" codeEnabled={false}>
      <ComputedFigures analysis={analysis} runId="run-1" />
    </NotebookProvider>,
  );
}

const plotlyAnalysis = {
  status: 'ok',
  source: 'import plotly.graph_objects as go\n',
  outputs: {
    __plotly_figures__: [{ data: [{ type: 'bar', x: [1], y: [2] }], layout: {} }],
  },
  figures: [
    {
      kind: 'plotly',
      format: 'plotly',
      origin: 'plotly',
      label: 'computed',
      isEvidence: false,
      artifact: null,
      series: [],
      seed: null,
    },
  ],
};

describe('ComputedFigures Open in Notebook', () => {
  it('shows Open in Notebook for an interactive captured figure', () => {
    const html = renderWithNotebook(plotlyAnalysis);
    expect(html).toContain('Open in Notebook');
    expect(html).not.toContain('payload was not attached');
    expect(html).toContain('background-color:#0f0f0f');
  });

  it('reports a missing payload honestly instead of offering the action', () => {
    const html = renderWithNotebook({
      ...plotlyAnalysis,
      outputs: {},
      figures: plotlyAnalysis.figures,
    });
    expect(html).toContain('payload was not attached');
    expect(html).not.toContain('Open in Notebook');
  });
});
