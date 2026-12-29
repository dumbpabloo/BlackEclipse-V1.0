import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { ResearchExperimentTree } from './research-experiment-tree';

describe('ResearchExperimentTree', () => {
  it('renders collapsed summary with strategy and Bandit Co-Opt badges', () => {
    const html = renderToStaticMarkup(
      <ResearchExperimentTree treeStrategy="puct_mcts" quantCoOpt={true} />,
    );
    expect(html).toContain('Experiment Tree');
    expect(html).toContain('puct_mcts');
    expect(html).toContain('Bandit Co-Opt');
    expect(html).toContain('UNAVAILABLE');
  });

  it('omits strategy badge when set to default latest', () => {
    const html = renderToStaticMarkup(
      <ResearchExperimentTree treeStrategy="latest" quantCoOpt={false} />,
    );
    expect(html).toContain('Experiment Tree');
    expect(html).not.toContain('latest');
    expect(html).not.toContain('Bandit Co-Opt');
  });

  it('renders Bandit Next telemetry strip when quantCoOpt and banditDecision are present', () => {
    const html = renderToStaticMarkup(
      <ResearchExperimentTree
        treeStrategy="puct_mcts"
        quantCoOpt={true}
        banditDecision={{ arm: 'factor', pulls: { factor: 3, model: 2, ensemble: 0 } }}
      />,
    );
    expect(html).toContain('Bandit Next:');
    expect(html).toContain('factor:3');
    expect(html).toContain('model:2');
  });
});
