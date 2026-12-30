// ── Quant-research intent detector ──────────────────────────────────────────
//
// Pure, deterministic classifier that distinguishes quantitative research /
// strategy development / data-analysis turns from normal financial conversation.
//
// Design rule: NEVER force notebook UI into normal conversations (general
// questions, news, explanations, definitions, casual chat). Only surface the
// notebook workspace affordance when the user or assistant is genuinely doing
// quantitative research, strategy development, backtesting, modeling, or
// executable Python analysis.

export interface QuantIntentSignal {
  isQuantResearch: boolean;
  confidence: 'none' | 'medium' | 'high';
  reasons: string[];
  /** Extracted Python code blocks from the assistant response, if any. */
  pythonBlocks: string[];
}

const HIGH_SIGNAL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bbacktest(?:ing|ed|s)?\b/i, reason: 'backtest' },
  { pattern: /\b(?:trading|quant(?:itative)?)\s+strateg(?:y|ies)\b/i, reason: 'strategy' },
  { pattern: /\bwalk[- ]?forward\b/i, reason: 'walk-forward' },
  { pattern: /\bmonte\s+carlo\b/i, reason: 'monte-carlo' },
  { pattern: /\b(?:sharpe|sortino|calmar|information)\s+ratio\b/i, reason: 'risk-metrics' },
  { pattern: /\b(?:alpha|factor)\s+(?:model|research|decay|exposure|regression)\b/i, reason: 'factor-research' },
  { pattern: /\bportfolio\s+optimi[sz](?:ation|er|e)\b/i, reason: 'portfolio-optimization' },
  { pattern: /\b(?:mean[- ]?reversion|momentum|pairs\s+trading|stat(?:istical)?\s+arb)\b/i, reason: 'quant-strategy' },
  { pattern: /\b(?:black[- ]?scholes|implied\s+volatility\s+surface|greeks\s+model|garch|arima|cointegration)\b/i, reason: 'quant-modeling' },
  { pattern: /\b(?:pandas|numpy|scipy|statsmodels|scikit-learn|sklearn|vectorbt|backtrader|ta-lib)\b/i, reason: 'python-quant-lib' },
  { pattern: /\b(?:jupyter|notebook\s+cell|run\s+(?:a\s+)?python\s+(?:script|analysis|simulation))\b/i, reason: 'notebook-request' },
];

const MEDIUM_SIGNAL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(?:max\s+drawdown|win\s+rate|profit\s+factor|expectancy)\b/i, reason: 'performance-stats' },
  { pattern: /\b(?:correlation\s+matrix|covariance|beta\s+hedge|volatility\s+targeting)\b/i, reason: 'statistical-analysis' },
  { pattern: /\b(?:dataset|time[- ]?series|ohlcv|rolling\s+(?:window|mean|std|corr))\b/i, reason: 'dataset-analysis' },
  { pattern: /\b(?:parameter\s+sweep|grid\s+search|hyperparameter|out[- ]of[- ]sample)\b/i, reason: 'experimentation' },
];

const PYTHON_FENCE_RE = /```(?:python|py)\s*\r?\n([\s\S]*?)```/gi;

/** Extract fenced Python code blocks from markdown text. */
export function extractPythonBlocks(text: string): string[] {
  if (!text) return [];
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(PYTHON_FENCE_RE.source, 'gi');
  while ((match = re.exec(text)) !== null) {
    const code = match[1]?.trim();
    if (code && code.length >= 12) {
      blocks.push(code);
    }
  }
  return blocks;
}

/**
 * Classify whether a user prompt + assistant response represents quantitative
 * research that benefits from the Jupyter-style Notebook workspace.
 */
export function detectQuantResearchIntent(
  assistantContent: string,
  userPrompt?: string,
  toolNames?: string[],
): QuantIntentSignal {
  const combined = `${userPrompt ?? ''}\n${assistantContent ?? ''}`;
  const reasons: string[] = [];
  let score = 0;
  let hasQuantTool = false;

  // 1. Check tool calls made during the turn (strongest signal if quant/analysis tools ran)
  if (toolNames && toolNames.length > 0) {
    hasQuantTool = toolNames.some((name) =>
      /^(?:quant_|backtest_|analysis_run|factor_|portfolio_opt|ml_|stats_)/i.test(name),
    );
    if (hasQuantTool) {
      score += 3;
      reasons.push('quant-tool');
    }
  }

  // 2. Check Python code fences in the assistant response
  const pythonBlocks = extractPythonBlocks(assistantContent);
  if (pythonBlocks.length > 0) {
    score += 2;
    reasons.push('python-code');
  }

  // 3. Check high-signal quant keywords
  for (const { pattern, reason } of HIGH_SIGNAL_PATTERNS) {
    if (pattern.test(combined)) {
      score += 2;
      if (!reasons.includes(reason)) reasons.push(reason);
    }
  }

  // 4. Check medium-signal quant keywords
  for (const { pattern, reason } of MEDIUM_SIGNAL_PATTERNS) {
    if (pattern.test(combined)) {
      score += 1;
      if (!reasons.includes(reason)) reasons.push(reason);
    }
  }

  // Keywords alone are not actionable in the Notebook: a turn only qualifies
  // when there is executable evidence (ran quant/analysis tools) or Python code
  // in the response. Otherwise the CTA would appear on ordinary answers that
  // merely mention a quant term.
  const hasExecutableEvidence = hasQuantTool || pythonBlocks.length > 0;
  if (!hasExecutableEvidence) {
    return { isQuantResearch: false, confidence: 'none', reasons: [], pythonBlocks };
  }

  if (score >= 4) {
    return { isQuantResearch: true, confidence: 'high', reasons, pythonBlocks };
  }
  if (score >= 2) {
    return { isQuantResearch: true, confidence: 'medium', reasons, pythonBlocks };
  }
  return { isQuantResearch: false, confidence: 'none', reasons: [], pythonBlocks };
}
