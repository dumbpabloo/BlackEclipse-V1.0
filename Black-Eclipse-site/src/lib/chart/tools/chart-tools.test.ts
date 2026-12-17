import { describe, expect, it } from 'vitest';
import { evaluateExpression } from './expression';
import { CHART_TOOL_EXAMPLES, exampleAsRecord } from './examples';
import { validateDeclarativeSource, validateSandboxSource, normalizeManifest } from './manifest';
import { evaluateDeclarativeTool } from './runtime';
import {
  SANDBOX_CSP, buildSandboxSrcdoc, extractSandboxSource, sandboxIframeAttributes,
} from './sandbox';
import type { ChartToolRecord, ChartToolSnapshot } from './types';

function bars(n = 4) {
  return Array.from({ length: n }, (_, i) => ({
    time: 1_700_000_000_000 + i * 60_000,
    open: 100 + i,
    high: 101 + i,
    low: 99 + i,
    close: 100 + i + 0.5,
    volume: 10,
  }));
}

function snapshot(overrides: Partial<ChartToolSnapshot> = {}): ChartToolSnapshot {
  return {
    identity: { symbol: 'BTCUSDT', market: 'CRYPTO', timeframe: '1m' },
    capabilities: { trades: true, depth: true },
    provenance: { source: 'binance', retrievedAt: new Date().toISOString(), freshness: 'live' },
    bars: bars(),
    trades: [
      { ts: 1_700_000_000_000 + 5_000, price: 100, qty: 2, side: 'buy' },
      { ts: 1_700_000_000_000 + 15_000, price: 101, qty: 1, side: 'sell' },
      { ts: 1_700_000_060_000 + 5_000, price: 102, qty: 3, side: 'buy' },
      { ts: 1_700_000_120_000 + 5_000, price: 103, qty: 4, side: 'sell' },
    ],
    ...overrides,
  };
}

describe('chart tool expression evaluator', () => {
  it('evaluates rolling and cumulative functions over series', () => {
    const context = { close: [1, 2, 3, 4], delta: [2, -1, 3, 0] };
    expect(evaluateExpression('cumsum(delta)', context, 4)).toEqual([2, 1, 4, 4]);
    expect(evaluateExpression('rolling_mean(close, 2)', context, 4)).toEqual([null, 1.5, 2.5, 3.5]);
    expect(evaluateExpression('delta > 0 ? delta : 0', context, 4)).toEqual([2, 0, 3, 0]);
  });

  it('rejects unknown identifiers and disallowed functions', () => {
    expect(() => evaluateExpression('nope + 1', {}, 1)).toThrow(/unknown identifier/);
    expect(() => evaluateExpression('evil(1)', {}, 1)).toThrow(/not allowed/);
    expect(() => evaluateExpression('1; 2', {}, 1)).toThrow();
  });
});

describe('chart tool manifests', () => {
  it('normalizes a valid manifest and resolves defaults', () => {
    const { manifest, issues } = normalizeManifest(CHART_TOOL_EXAMPLES[0].manifest);
    expect(issues).toEqual([]);
    expect(manifest.id).toBe('cvd');
    expect(manifest.kind).toBe('pane');
    expect(manifest.params.signalPeriod.default).toBe(10);
  });

  it('validates declarative sources and refuses unknown primitives', () => {
    const good = validateDeclarativeSource(CHART_TOOL_EXAMPLES[0].source);
    expect(good.issues).toEqual([]);
    expect(good.source?.draw).toHaveLength(4);
    const bad = validateDeclarativeSource({ draw: [{ t: 'evalScript' }] });
    expect(bad.source).toBeNull();
    expect(bad.issues.join(' ')).toContain('display-list primitive');
  });

  it('refuses sandboxed tools that reach the network or DOM', () => {
    const blocked = validateSandboxSource({ source: 'export function draw(){ fetch("https://x"); return document.body; }' });
    expect(blocked.code).toBeNull();
    expect(blocked.issues.join(' ')).toMatch(/fetch/);
    expect(blocked.issues.join(' ')).toMatch(/document/);
    const clean = validateSandboxSource({ source: 'export function compute(s){ return s; } export function draw(){ return {commands:[]}; }' });
    expect(clean.issues).toEqual([]);
  });
});

describe('sandboxed chart tool runtime contract', () => {
  it('builds an isolated iframe with allow-scripts only and a no-network CSP', () => {
    const attrs = sandboxIframeAttributes();
    expect(attrs.sandbox).toBe('allow-scripts');
    expect(attrs.sandbox).not.toContain('allow-same-origin');
    expect(attrs.sandbox).not.toContain('allow-top-navigation');
    expect(attrs.srcdoc).toContain(SANDBOX_CSP);
    expect(attrs.srcdoc).toContain("default-src 'none'");
    expect(attrs.srcdoc).toContain("script-src 'unsafe-inline'");
    // The bootstrap shadows the dangerous globals before running user code.
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'document', 'localStorage', 'parent', 'globalThis']) {
      expect(buildSandboxSrcdoc()).toContain(name);
    }
  });

  it('extracts source from either the stored object or a raw string', () => {
    const base = exampleAsRecord(CHART_TOOL_EXAMPLES[0]);
    const asRecord = (source: ChartToolRecord['source']): ChartToolRecord => ({ ...base, source });
    expect(extractSandboxSource(asRecord({ source: 'export function draw(){ return {commands:[]}; }' }))).toContain('export function draw');
    expect(extractSandboxSource(asRecord('export function compute(s){ return s; }'))).toContain('export function compute');
    expect(extractSandboxSource(asRecord({ draw: [] }))).toBeNull();
  });

  it('refuses network, DOM, storage and parent access in source validation', () => {
    for (const line of [
      'fetch("https://evil.example")',
      'new WebSocket("wss://evil.example")',
      'document.cookie',
      'localStorage.getItem("x")',
      'parent.postMessage({}, "*")',
      'window.location = "https://evil.example"',
      'new Function("return 1")()',
    ]) {
      const result = validateSandboxSource({ source: `export function draw(){ ${line}; return {commands:[]}; }` });
      expect(result.issues.length, line).toBeGreaterThan(0);
    }
  });
});

describe('declarative chart tool runtime', () => {
  it('computes CVD from trades and returns a display list with a readout', () => {
    const record = exampleAsRecord(CHART_TOOL_EXAMPLES[0]);
    const out = evaluateDeclarativeTool({ record, snapshot: snapshot(), params: { signalPeriod: 2 } });
    expect(out.unavailable).toBeNull();
    expect(out.placement).toBe('pane');
    expect(out.display.some((c) => c.t === 'line')).toBe(true);
    expect(out.readout[0].label).toBe('CVD');
    // deltas per bar: +2-1=+1, +3, -4, 0 -> cumulative 1, 4, 0, 0
    expect(out.readout[0].value).toBe('0');
    expect(out.domain?.min).toBeLessThanOrEqual(0);
    expect(out.domain?.max).toBeGreaterThanOrEqual(4);
  });

  it('resolves trade markers for the volume-bubbles overlay', () => {
    const record = exampleAsRecord(CHART_TOOL_EXAMPLES[1]);
    const out = evaluateDeclarativeTool({ record, snapshot: snapshot(), params: { minNotional: 250 } });
    expect(out.placement).toBe('overlay');
    const markers = out.display.find((c) => c.t === 'markers');
    expect(markers).toBeTruthy();
    if (markers && markers.t === 'markers') {
      // only prints with notional >= 250: 102*3=306, 103*4=412
      expect(markers.points?.map((p) => p.price)).toEqual([102, 103]);
      expect(markers.points?.[0].side).toBe('up');
    }
  });

  it('renders an explicit unavailable state when a capability is missing', () => {
    const record = exampleAsRecord(CHART_TOOL_EXAMPLES[0]);
    const out = evaluateDeclarativeTool({
      record,
      snapshot: snapshot({ capabilities: { trades: false, depth: false, reason: 'no stored prints for AAPL' }, trades: [] }),
    });
    expect(out.unavailable).toContain('no stored prints');
    expect(out.display[0]).toEqual({ t: 'unavailable', message: expect.stringContaining('unavailable') });
  });

  it('reports compute errors as an unavailable state rather than throwing', () => {
    const record = exampleAsRecord(CHART_TOOL_EXAMPLES[0]);
    record.source = { compute: { cvd: 'notAThing(1)' }, draw: [] };
    const out = evaluateDeclarativeTool({ record, snapshot: snapshot() });
    expect(out.unavailable).toBeTruthy();
    expect(out.display[0].t).toBe('unavailable');
  });
});
