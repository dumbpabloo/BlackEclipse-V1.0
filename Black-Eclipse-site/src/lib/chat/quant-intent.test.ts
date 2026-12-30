import { describe, expect, it } from 'vitest';
import { detectQuantResearchIntent, extractPythonBlocks } from './quant-intent';

describe('detectQuantResearchIntent', () => {
  it('returns false for normal financial questions and explanations', () => {
    const cases = [
      ['What is a P/E ratio?', 'The price-to-earnings (P/E) ratio measures a company’s current share price relative to its earnings per share.'],
      ['Summarize AAPL latest earnings', 'Apple reported quarterly revenue of $94.9B, up 6% year over year.'],
      ['Explain how Federal Reserve rate cuts affect bonds', 'When interest rates fall, existing bond prices generally rise because their fixed coupons become more attractive.'],
      ['Hi, how are you?', 'Hello! How can I help with your financial research today?'],
    ];

    for (const [prompt, reply] of cases) {
      const result = detectQuantResearchIntent(reply, prompt);
      expect(result.isQuantResearch).toBe(false);
      expect(result.confidence).toBe('none');
    }
  });

  it('detects quantitative research, backtesting, and strategy development', () => {
    const result = detectQuantResearchIntent(
      'Here is a mean-reversion backtest with Sharpe ratio 1.42 and max drawdown -8.3%.',
      'Build and backtest a mean reversion trading strategy on SPY',
      ['quant_backtest_run'],
    );
    expect(result.isQuantResearch).toBe(true);
    expect(result.confidence).toBe('high');
    expect(result.reasons).toContain('backtest');
    expect(result.reasons).toContain('strategy');
  });

  it('does not show the notebook CTA for keyword-only answers without executable evidence', () => {
    const result = detectQuantResearchIntent(
      'A mean-reversion backtest with a Sharpe ratio is one approach; portfolio optimization can help too.',
      'Tell me about backtesting and portfolio optimization',
    );
    expect(result.isQuantResearch).toBe(false);
  });

  it('detects quant tool execution even with concise text', () => {
    const result = detectQuantResearchIntent(
      'Completed the run.',
      'Run the model',
      ['quant_backtest_run'],
    );
    expect(result.isQuantResearch).toBe(true);
    expect(result.reasons).toContain('quant-tool');
  });

  it('extracts executable Python code fences', () => {
    const md = [
      'Here is the simulation:',
      '```python',
      'import numpy as np',
      'returns = np.random.normal(0.0005, 0.01, 252)',
      'result = {"sharpe": float(returns.mean() / returns.std() * np.sqrt(252))}',
      '```',
    ].join('\n');

    const blocks = extractPythonBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain('import numpy as np');

    const intent = detectQuantResearchIntent(md, 'Run a Monte Carlo simulation');
    expect(intent.isQuantResearch).toBe(true);
    expect(intent.confidence).toBe('high');
    expect(intent.pythonBlocks).toHaveLength(1);
  });
});
