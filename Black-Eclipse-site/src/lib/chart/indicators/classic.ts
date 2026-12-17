// Classic technical-analysis indicator pack. Ports ~60 indicators from the
// LSE Terminal catalogue using the pure math helpers in ./math.
//
// Every definition is deterministic over PriceBar[] and returns the same
// IndicatorResult contract as the native registry.

import type { IndicatorDefinition, IndicatorInput, IndicatorResult, PriceBar } from '@/lib/chart/types';
import { getChartPalette } from '@/lib/chart-palette-store';
import * as M from './math';
import * as X from './math-extra';

type Register = (def: IndicatorDefinition) => void;
type Settings = Record<string, number | string | boolean>;

function color(i: number): string {
  const palette = getChartPalette().lines.series;
  return palette[i % palette.length] ?? getChartPalette().lines.primary;
}

function num(settings: Settings, key: string, fallback: number): number {
  const v = Number(settings[key]);
  return Number.isFinite(v) ? v : fallback;
}

function closes(candles: PriceBar[]): number[] {
  return candles.map((c) => c.close);
}

const PERIOD_INPUT = (def = 14): IndicatorInput => ({
  key: 'period', label: 'Period', type: 'number', default: def, min: 1, max: 500, step: 1,
});

/** Overlay line indicator helper. */
function overlayLine(
  id: string, name: string, description: string,
  category: IndicatorDefinition['category'], inputs: IndicatorInput[],
  label: (s: Settings) => string,
  calc: (candles: PriceBar[], s: Settings) => (number | null)[],
): IndicatorDefinition {
  return {
    id, name, description, category, inputs,
    calculate(candles, settings) {
      return {
        pane: 'overlay',
        series: [{ id, label: label(settings), kind: 'line', data: calc(candles, settings), color: color(1) }],
      };
    },
  };
}

/** Separate-pane oscillator helper. */
function paneOsc(
  id: string, name: string, description: string,
  category: IndicatorDefinition['category'], inputs: IndicatorInput[],
  result: (candles: PriceBar[], s: Settings) => { series: IndicatorResult['series']; yMin?: number; yMax?: number; marks?: IndicatorResult['marks'] },
): IndicatorDefinition {
  return {
    id, name, description, category, inputs,
    calculate(candles, settings) {
      const r = result(candles, settings);
      return {
        pane: 'separate', paneHeight: 0.2, yMin: r.yMin, yMax: r.yMax,
        series: r.series, marks: r.marks,
      };
    },
  };
}

export function registerClassicIndicators(register: Register): void {
  const close = (candles: PriceBar[]) => closes(candles);
  const highs = (candles: PriceBar[]) => candles.map((c) => c.high ?? c.close);
  const lows = (candles: PriceBar[]) => candles.map((c) => c.low ?? c.close);
  const volume = (candles: PriceBar[]) => candles.map((c) => c.volume ?? 0);

  // ── Moving average / trend overlays ─────────────────────────────────────

  register(overlayLine('dema', 'DEMA', 'Double Exponential Moving Average.', 'trend',
    [PERIOD_INPUT(20)], (s) => `DEMA ${num(s, 'period', 20)}`,
    (c, s) => M.dema(close(c), num(s, 'period', 20))));
  register(overlayLine('tema', 'TEMA', 'Triple Exponential Moving Average.', 'trend',
    [PERIOD_INPUT(20)], (s) => `TEMA ${num(s, 'period', 20)}`,
    (c, s) => M.tema(close(c), num(s, 'period', 20))));
  register(overlayLine('hma', 'HMA', 'Hull Moving Average.', 'trend',
    [PERIOD_INPUT(20)], (s) => `HMA ${num(s, 'period', 20)}`,
    (c, s) => M.hma(close(c), num(s, 'period', 20))));
  register(overlayLine('zlema', 'ZLEMA', 'Zero-Lag Exponential Moving Average.', 'trend',
    [PERIOD_INPUT(20)], (s) => `ZLEMA ${num(s, 'period', 20)}`,
    (c, s) => M.zlema(close(c), num(s, 'period', 20))));
  register(overlayLine('kama', 'KAMA', 'Kaufman Adaptive Moving Average.', 'trend',
    [PERIOD_INPUT(10)], (s) => `KAMA ${num(s, 'period', 10)}`,
    (c, s) => M.kama(close(c), num(s, 'period', 10))));
  register(overlayLine('lsma', 'LSMA', 'Least Squares Moving Average.', 'trend',
    [PERIOD_INPUT(25)], (s) => `LSMA ${num(s, 'period', 25)}`,
    (c, s) => M.lsma(close(c), num(s, 'period', 25))));
  register(overlayLine('alma', 'ALMA', 'Arnaud Legoux Moving Average.', 'trend',
    [PERIOD_INPUT(9), { key: 'offset', label: 'Offset', type: 'number', default: 0.85, min: 0, max: 1, step: 0.05 }, { key: 'sigma', label: 'Sigma', type: 'number', default: 6, min: 1, max: 20, step: 1 }],
    (s) => `ALMA ${num(s, 'period', 9)}`,
    (c, s) => M.alma(close(c), num(s, 'period', 9), num(s, 'offset', 0.85), num(s, 'sigma', 6))));
  register(overlayLine('smma', 'SMMA', 'Smoothed Moving Average (Wilder).', 'trend',
    [PERIOD_INPUT(20)], (s) => `SMMA ${num(s, 'period', 20)}`,
    (c, s) => M.rma(close(c), num(s, 'period', 20))));
  register(overlayLine('vwma', 'VWMA', 'Volume-Weighted Moving Average.', 'volume',
    [PERIOD_INPUT(20)], (s) => `VWMA ${num(s, 'period', 20)}`,
    (c, s) => M.vwma(c, num(s, 'period', 20))));

  // ── Overlay channels / levels ───────────────────────────────────────────

  register({
    id: 'donchian', name: 'Donchian Channels', description: 'High/low breakout channels.', category: 'volatility',
    inputs: [PERIOD_INPUT(20)],
    calculate(candles, settings) {
      const { upper, lower, mid } = M.donchian(candles, num(settings, 'period', 20));
      return {
        pane: 'overlay',
        series: [
          { id: 'upper', label: 'Upper', kind: 'line', data: upper, color: color(0), bandId: 'lower' },
          { id: 'mid', label: 'Mid', kind: 'line', data: mid, color: color(1) },
          { id: 'lower', label: 'Lower', kind: 'line', data: lower, color: color(0) },
        ],
      };
    },
  });

  register({
    id: 'keltner', name: 'Keltner Channels', description: 'EMA with ATR bands.', category: 'volatility',
    inputs: [PERIOD_INPUT(20), { key: 'atrPeriod', label: 'ATR Period', type: 'number', default: 10, min: 1, max: 100, step: 1 }, { key: 'mult', label: 'Multiplier', type: 'number', default: 2, min: 0.1, max: 10, step: 0.1 }],
    calculate(candles, settings) {
      const { mid, upper, lower } = M.keltner(candles, num(settings, 'period', 20), num(settings, 'atrPeriod', 10), num(settings, 'mult', 2));
      return {
        pane: 'overlay',
        series: [
          { id: 'upper', label: 'Upper', kind: 'line', data: upper, color: color(0), bandId: 'lower' },
          { id: 'mid', label: 'Mid', kind: 'line', data: mid, color: color(1) },
          { id: 'lower', label: 'Lower', kind: 'line', data: lower, color: color(0) },
        ],
      };
    },
  });

  register(overlayLine('supertrend', 'Supertrend', 'ATR-based trend follower.', 'trend',
    [PERIOD_INPUT(10), { key: 'mult', label: 'Multiplier', type: 'number', default: 3, min: 0.1, max: 10, step: 0.1 }],
    (s) => `Supertrend ${num(s, 'period', 10)}`,
    (c, s) => M.supertrend(c, num(s, 'period', 10), num(s, 'mult', 3))));
  register(overlayLine('parabolic-sar', 'Parabolic SAR', 'Stop-and-reversal dots.', 'trend',
    [{ key: 'step', label: 'Step', type: 'number', default: 0.02, min: 0.001, max: 0.2, step: 0.01 }, { key: 'max', label: 'Max', type: 'number', default: 0.2, min: 0.01, max: 1, step: 0.01 }],
    () => 'Parabolic SAR',
    (c, s) => M.parabolicSar(c, num(s, 'step', 0.02), num(s, 'max', 0.2))));

  register({
    id: 'ichimoku', name: 'Ichimoku Cloud', description: 'Conversion, base and leading spans.', category: 'trend',
    inputs: [{ key: 'tenkan', label: 'Tenkan', type: 'number', default: 9, min: 1, max: 100, step: 1 }, { key: 'kijun', label: 'Kijun', type: 'number', default: 26, min: 1, max: 200, step: 1 }, { key: 'senkouB', label: 'Senkou B', type: 'number', default: 52, min: 1, max: 400, step: 1 }],
    calculate(candles, settings) {
      const { conversion, base, spanA, spanB } = M.ichimoku(candles, num(settings, 'tenkan', 9), num(settings, 'kijun', 26), num(settings, 'senkouB', 52));
      return {
        pane: 'overlay',
        series: [
          { id: 'conversion', label: 'Conversion', kind: 'line', data: conversion, color: color(0) },
          { id: 'base', label: 'Base', kind: 'line', data: base, color: color(1) },
          { id: 'spanA', label: 'Span A', kind: 'line', data: spanA, color: color(2), bandId: 'spanB' },
          { id: 'spanB', label: 'Span B', kind: 'line', data: spanB, color: color(3) },
        ],
      };
    },
  });

  register({
    id: 'pivot-points', name: 'Pivot Points', description: 'Classic floor-trader pivots from the last bar.', category: 'black-eclipse',
    inputs: [],
    calculate(candles) {
      const last = candles[candles.length - 1];
      const high = last?.high ?? last?.close ?? 0;
      const low = last?.low ?? last?.close ?? 0;
      const closeP = last?.close ?? 0;
      const p = (high + low + closeP) / 3;
      const levels: Array<[string, number]> = [
        ['P', p],
        ['R1', 2 * p - low], ['S1', 2 * p - high],
        ['R2', p + (high - low)], ['S2', p - (high - low)],
        ['R3', high + 2 * (p - low)], ['S3', low - 2 * (high - p)],
      ];
      return {
        pane: 'overlay',
        series: levels.map(([label, value], i) => ({
          id: `pivot-${label}`, label: `${label} ${value.toFixed(2)}`, kind: 'line' as const,
          data: candles.map(() => value), color: color(i),
        })),
      };
    },
  });

  register({
    id: 'fib-retracement', name: 'Fibonacci Retracement', description: 'Retracement levels of the recent swing.', category: 'black-eclipse',
    inputs: [{ key: 'period', label: 'Lookback', type: 'number', default: 100, min: 5, max: 500, step: 1 }],
    calculate(candles, settings) {
      const period = Math.min(candles.length, Math.round(num(settings, 'period', 100)));
      const slice = candles.slice(-period);
      let hi = -Infinity, lo = Infinity;
      for (const c of slice) { hi = Math.max(hi, c.high ?? c.close); lo = Math.min(lo, c.low ?? c.close); }
      const levels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
      return {
        pane: 'overlay',
        series: levels.map((level, i) => {
          const value = lo + (hi - lo) * level;
          return {
            id: `fib-${level}`, label: `${(level * 100).toFixed(1)}% ${value.toFixed(2)}`, kind: 'line' as const,
            data: candles.map((_, idx) => (idx === candles.length - 1 ? value : null)), color: color(i),
          };
        }),
      };
    },
  });

  // ── Trend-strength / momentum oscillators ───────────────────────────────

  register(paneOsc('adx', 'ADX', 'Average Directional Index with +DI / -DI.', 'trend',
    [PERIOD_INPUT(14)],
    (c, s) => {
      const r = M.adx(c, num(s, 'period', 14));
      return {
        yMin: 0, yMax: 100,
        series: [
          { id: 'adx', label: 'ADX', kind: 'line', data: r.adx, color: color(0) },
          { id: 'plusDi', label: '+DI', kind: 'line', data: r.plusDi, color: color(1) },
          { id: 'minusDi', label: '-DI', kind: 'line', data: r.minusDi, color: color(2) },
        ],
      };
    }));

  register(paneOsc('cci', 'CCI', 'Commodity Channel Index.', 'momentum',
    [PERIOD_INPUT(20)],
    (c, s) => ({ series: [{ id: 'cci', label: 'CCI', kind: 'line', data: M.cci(c, num(s, 'period', 20)), color: color(0) }] })));

  register(paneOsc('williams-r', 'Williams %R', 'Overbought/oversold momentum.', 'momentum',
    [PERIOD_INPUT(14)],
    (c, s) => {
      const period = num(s, 'period', 14);
      const data = c.map((_, i) => {
        if (i < period - 1) return null;
        let hi = -Infinity, lo = Infinity;
        for (let j = i - period + 1; j <= i; j++) {
          hi = Math.max(hi, c[j].high ?? c[j].close);
          lo = Math.min(lo, c[j].low ?? c[j].close);
        }
        return hi === lo ? -50 : ((hi - c[i].close) / (hi - lo)) * -100;
      });
      return { yMin: -100, yMax: 0, series: [{ id: 'williams-r', label: 'Williams %R', kind: 'line', data, color: color(2) }] };
    }));

  register(paneOsc('stochastic', 'Stochastic', 'Stochastic oscillator (%K / %D).', 'momentum',
    [PERIOD_INPUT(14), { key: 'd', label: 'D Period', type: 'number', default: 3, min: 1, max: 50, step: 1 }],
    (c, s) => {
      const r = M.stochastic(c, num(s, 'period', 14), num(s, 'd', 3));
      return {
        yMin: 0, yMax: 100,
        series: [
          { id: 'k', label: '%K', kind: 'line', data: r.k, color: color(0) },
          { id: 'd', label: '%D', kind: 'line', data: r.d, color: color(1) },
        ],
      };
    }));

  register(paneOsc('stoch-rsi', 'Stochastic RSI', 'Stochastic transform of RSI.', 'momentum',
    [PERIOD_INPUT(14), { key: 'stoch', label: 'Stoch Period', type: 'number', default: 14, min: 1, max: 100, step: 1 }],
    (c, s) => {
      const r = M.stochasticRsi(close(c), num(s, 'period', 14), num(s, 'stoch', 14));
      return {
        yMin: 0, yMax: 100,
        series: [
          { id: 'k', label: '%K', kind: 'line', data: r.k, color: color(0) },
          { id: 'd', label: '%D', kind: 'line', data: r.d, color: color(1) },
        ],
      };
    }));

  register(paneOsc('mfi', 'MFI', 'Money Flow Index — volume-weighted RSI.', 'volume',
    [PERIOD_INPUT(14)],
    (c, s) => ({ yMin: 0, yMax: 100, series: [{ id: 'mfi', label: 'MFI', kind: 'line', data: M.mfi(c, num(s, 'period', 14)), color: color(3) }] })));

  register(paneOsc('momentum', 'Momentum', 'Close minus close N bars ago.', 'momentum',
    [PERIOD_INPUT(10)],
    (c, s) => ({ series: [{ id: 'momentum', label: 'Momentum', kind: 'line', data: M.momentum(close(c), num(s, 'period', 10)), color: color(0) }] })));

  register(paneOsc('roc', 'ROC', 'Rate of Change (%).', 'momentum',
    [PERIOD_INPUT(10)],
    (c, s) => ({ series: [{ id: 'roc', label: 'ROC', kind: 'line', data: M.roc(close(c), num(s, 'period', 10)), color: color(0) }] })));

  register(paneOsc('cmo', 'CMO', 'Chande Momentum Oscillator.', 'momentum',
    [PERIOD_INPUT(14)],
    (c, s) => ({ yMin: -100, yMax: 100, series: [{ id: 'cmo', label: 'CMO', kind: 'line', data: M.cmo(close(c), num(s, 'period', 14)), color: color(2) }] })));

  register(paneOsc('trix', 'TRIX', 'Triple-smoothed EMA rate of change.', 'momentum',
    [PERIOD_INPUT(15)],
    (c, s) => ({ series: [{ id: 'trix', label: 'TRIX', kind: 'line', data: M.trix(close(c), num(s, 'period', 15)), color: color(1) }] })));

  register(paneOsc('ppo', 'PPO', 'Percentage Price Oscillator.', 'momentum',
    [PERIOD_INPUT(12), { key: 'slow', label: 'Slow', type: 'number', default: 26, min: 2, max: 200, step: 1 }],
    (c, s) => {
      const r = M.ppo(close(c), num(s, 'period', 12), num(s, 'slow', 26));
      return {
        series: [
          { id: 'ppo', label: 'PPO', kind: 'line', data: r.ppo, color: color(0) },
          { id: 'signal', label: 'Signal', kind: 'line', data: r.signal, color: color(1) },
          { id: 'hist', label: 'Histogram', kind: 'bar', data: r.hist },
        ],
      };
    }));

  register(paneOsc('pvo', 'PVO', 'Percentage Volume Oscillator.', 'volume',
    [PERIOD_INPUT(12), { key: 'slow', label: 'Slow', type: 'number', default: 26, min: 2, max: 200, step: 1 }],
    (c, s) => {
      const r = M.ppo(volume(c), num(s, 'period', 12), num(s, 'slow', 26));
      return {
        series: [
          { id: 'pvo', label: 'PVO', kind: 'line', data: r.ppo, color: color(0) },
          { id: 'signal', label: 'Signal', kind: 'line', data: r.signal, color: color(1) },
          { id: 'hist', label: 'Histogram', kind: 'bar', data: r.hist },
        ],
      };
    }));

  register(paneOsc('ultimate-osc', 'Ultimate Oscillator', 'Multi-timeframe momentum oscillator.', 'momentum',
    [PERIOD_INPUT(7), { key: 'p2', label: 'Medium', type: 'number', default: 14, min: 2, max: 100, step: 1 }, { key: 'p3', label: 'Long', type: 'number', default: 28, min: 3, max: 200, step: 1 }],
    (c, s) => ({ yMin: 0, yMax: 100, series: [{ id: 'uo', label: 'UO', kind: 'line', data: M.ultimateOscillator(c, num(s, 'period', 7), num(s, 'p2', 14), num(s, 'p3', 28)), color: color(2) }] })));

  register(paneOsc('awesome-osc', 'Awesome Oscillator', 'Median-price SMA momentum histogram.', 'momentum',
    [],
    (c) => ({ series: [{ id: 'ao', label: 'Awesome Oscillator', kind: 'bar', data: M.awesomeOscillator(c) }] })));

  register(paneOsc('cmf', 'CMF', 'Chaikin Money Flow.', 'volume',
    [PERIOD_INPUT(20)],
    (c, s) => ({ series: [{ id: 'cmf', label: 'CMF', kind: 'line', data: M.chaikinMoneyFlow(c, num(s, 'period', 20)), color: color(3) }] })));

  register(paneOsc('adl', 'A/D Line', 'Accumulation / Distribution Line.', 'volume',
    [],
    (c) => ({ series: [{ id: 'adl', label: 'A/D Line', kind: 'line', data: M.adLine(c), color: color(3) }] })));

  register(paneOsc('force-index', 'Force Index', 'Elder Force Index (price × volume).', 'volume',
    [PERIOD_INPUT(13)],
    (c, s) => ({ series: [{ id: 'force-index', label: 'Force Index', kind: 'line', data: M.forceIndex(c, num(s, 'period', 13)), color: color(0) }] })));

  register(paneOsc('eom', 'Ease of Movement', 'Price move relative to volume.', 'volume',
    [PERIOD_INPUT(14)],
    (c, s) => ({ series: [{ id: 'eom', label: 'Ease of Movement', kind: 'line', data: M.easeOfMovement(c, num(s, 'period', 14)), color: color(1) }] })));

  register(paneOsc('vortex', 'Vortex Indicator', 'Trend-direction oscillator (VI+ / VI-).', 'trend',
    [PERIOD_INPUT(14)],
    (c, s) => {
      const r = M.vortex(c, num(s, 'period', 14));
      return {
        series: [
          { id: 'viPlus', label: 'VI+', kind: 'line', data: r.viPlus, color: color(0) },
          { id: 'viMinus', label: 'VI-', kind: 'line', data: r.viMinus, color: color(2) },
        ],
      };
    }));

  register(paneOsc('aroon', 'Aroon', 'Aroon Up / Down oscillator.', 'trend',
    [PERIOD_INPUT(14)],
    (c, s) => {
      const r = M.aroon(c, num(s, 'period', 14));
      return {
        yMin: 0, yMax: 100,
        series: [
          { id: 'up', label: 'Aroon Up', kind: 'line', data: r.up, color: color(0) },
          { id: 'down', label: 'Aroon Down', kind: 'line', data: r.down, color: color(2) },
        ],
      };
    }));

  register(paneOsc('choppiness', 'Choppiness Index', 'Trend vs range measure.', 'volatility',
    [PERIOD_INPUT(14)],
    (c, s) => ({ yMin: 0, yMax: 100, series: [{ id: 'chop', label: 'Choppiness', kind: 'line', data: M.choppiness(c, num(s, 'period', 14)), color: color(0) }] })));

  register(paneOsc('vhf', 'VHF', 'Vertical Horizontal Filter.', 'volatility',
    [PERIOD_INPUT(28)],
    (c, s) => ({ series: [{ id: 'vhf', label: 'VHF', kind: 'line', data: M.vhf(c, num(s, 'period', 28)), color: color(1) }] })));

  register(paneOsc('bb-percent', 'BB %B', 'Position within Bollinger Bands.', 'volatility',
    [PERIOD_INPUT(20), { key: 'mult', label: 'Std Dev', type: 'number', default: 2, min: 0.1, max: 5, step: 0.1 }],
    (c, s) => {
      const { upper, lower } = M.bollinger(close(c), num(s, 'period', 20), num(s, 'mult', 2));
      const data = close(c).map((v, i) => (upper[i] != null && lower[i] != null && upper[i] !== lower[i]
        ? (v - (lower[i] as number)) / ((upper[i] as number) - (lower[i] as number)) : null));
      return { yMin: 0, yMax: 100, series: [{ id: 'bb-percent', label: 'BB %B', kind: 'line', data, color: color(2) }] };
    }));

  register(paneOsc('bb-width', 'BB Width', 'Bollinger Band width.', 'volatility',
    [PERIOD_INPUT(20), { key: 'mult', label: 'Std Dev', type: 'number', default: 2, min: 0.1, max: 5, step: 0.1 }],
    (c, s) => {
      const { mid, upper, lower } = M.bollinger(close(c), num(s, 'period', 20), num(s, 'mult', 2));
      const data = close(c).map((_, i) => (upper[i] != null && lower[i] != null && mid[i] != null && mid[i] !== 0
        ? (((upper[i] as number) - (lower[i] as number)) / (mid[i] as number)) * 100 : null));
      return { series: [{ id: 'bb-width', label: 'BB Width', kind: 'line', data, color: color(3) }] };
    }));

  register(paneOsc('mass-index', 'Mass Index', 'Range expansion / reversal indicator.', 'volatility',
    [PERIOD_INPUT(25)],
    (c, s) => ({ series: [{ id: 'mass-index', label: 'Mass Index', kind: 'line', data: M.massIndex(c, num(s, 'period', 25)), color: color(0) }] })));

  register(paneOsc('stddev', 'Standard Deviation', 'Rolling standard deviation of close.', 'volatility',
    [PERIOD_INPUT(20)],
    (c, s) => ({ series: [{ id: 'stddev', label: 'Std Dev', kind: 'line', data: M.stdev(close(c), num(s, 'period', 20)), color: color(1) }] })));

  register(paneOsc('true-range', 'True Range', 'Wilder true range per bar.', 'volatility',
    [],
    (c) => ({ series: [{ id: 'true-range', label: 'True Range', kind: 'line', data: M.trueRange(c), color: color(0) }] })));

  register(paneOsc('volume-osc', 'Volume Oscillator', 'Fast vs slow volume SMA (%).', 'volume',
    [PERIOD_INPUT(5), { key: 'slow', label: 'Slow', type: 'number', default: 20, min: 2, max: 200, step: 1 }],
    (c, s) => ({ series: [{ id: 'volume-osc', label: 'Volume Osc', kind: 'line', data: M.volumeOscillator(c, num(s, 'period', 5), num(s, 'slow', 20)), color: color(3) }] })));

  register(paneOsc('vroc', 'VROC', 'Volume Rate of Change (%).', 'volume',
    [PERIOD_INPUT(14)],
    (c, s) => ({ series: [{ id: 'vroc', label: 'VROC', kind: 'line', data: M.vroc(c, num(s, 'period', 14)), color: color(3) }] })));

  register(paneOsc('fisher', 'Fisher Transform', 'Sharp turning-point oscillator.', 'momentum',
    [PERIOD_INPUT(10)],
    (c, s) => ({ series: [{ id: 'fisher', label: 'Fisher', kind: 'line', data: M.fisherTransform(c, num(s, 'period', 10)), color: color(2) }] })));

  register(paneOsc('dpo', 'DPO', 'Detrended Price Oscillator.', 'momentum',
    [PERIOD_INPUT(20)],
    (c, s) => ({ series: [{ id: 'dpo', label: 'DPO', kind: 'line', data: M.dpo(close(c), num(s, 'period', 20)), color: color(1) }] })));

  register(paneOsc('coppock', 'Coppock Curve', 'Long-term momentum curve.', 'momentum',
    [{ key: 'roc1', label: 'ROC 1', type: 'number', default: 11, min: 1, max: 100, step: 1 }, { key: 'roc2', label: 'ROC 2', type: 'number', default: 14, min: 1, max: 100, step: 1 }, { key: 'wma', label: 'WMA', type: 'number', default: 10, min: 1, max: 100, step: 1 }],
    (c, s) => ({ series: [{ id: 'coppock', label: 'Coppock', kind: 'line', data: M.coppock(close(c), num(s, 'roc1', 11), num(s, 'roc2', 14), num(s, 'wma', 10)), color: color(0) }] })));

  register(paneOsc('bop', 'Balance of Power', 'Buyer vs seller strength.', 'momentum',
    [PERIOD_INPUT(14)],
    (c, s) => ({ series: [{ id: 'bop', label: 'BOP', kind: 'line', data: M.balanceOfPower(c, num(s, 'period', 14)), color: color(1) }] })));

  register(paneOsc('elder-ray', 'Elder Ray', 'Bull / bear power around EMA.', 'momentum',
    [PERIOD_INPUT(13)],
    (c, s) => {
      const r = M.elderRay(c, num(s, 'period', 13));
      return {
        series: [
          { id: 'bull', label: 'Bull Power', kind: 'bar', data: r.bull },
          { id: 'bear', label: 'Bear Power', kind: 'bar', data: r.bear },
        ],
      };
    }));

  register(paneOsc('apo', 'APO', 'Absolute Price Oscillator.', 'momentum',
    [PERIOD_INPUT(12), { key: 'slow', label: 'Slow', type: 'number', default: 26, min: 2, max: 200, step: 1 }],
    (c, s) => {
      const f = M.ema(close(c), num(s, 'period', 12));
      const sl = M.ema(close(c), num(s, 'slow', 26));
      const data = close(c).map((_, i) => (f[i] != null && sl[i] != null ? (f[i] as number) - (sl[i] as number) : null));
      return { series: [{ id: 'apo', label: 'APO', kind: 'line', data, color: color(0) }] };
    }));

  register(paneOsc('rvi', 'Relative Vigor Index', 'Close-open strength vs range.', 'momentum',
    [PERIOD_INPUT(10)],
    (c, s) => {
      const r = M.rvi(c, num(s, 'period', 10));
      return {
        series: [
          { id: 'rvi', label: 'RVI', kind: 'line', data: r.rvi, color: color(0) },
          { id: 'signal', label: 'Signal', kind: 'line', data: r.signal, color: color(1) },
        ],
      };
    }));

  register(paneOsc('kst', 'KST', 'Know Sure Thing momentum.', 'momentum',
    [],
    (c) => ({ series: [{ id: 'kst', label: 'KST', kind: 'line', data: M.kst(c), color: color(2) }] })));

  register(paneOsc('pfe', 'PFE', 'Polarized Fractal Efficiency.', 'momentum',
    [PERIOD_INPUT(10)],
    (c, s) => ({ yMin: -100, yMax: 100, series: [{ id: 'pfe', label: 'PFE', kind: 'line', data: M.pfe(close(c), num(s, 'period', 10)), color: color(1) }] })));

  register(paneOsc('r-squared', 'R-Squared', 'Trend goodness-of-fit.', 'trend',
    [PERIOD_INPUT(14)],
    (c, s) => ({ yMin: 0, yMax: 1, series: [{ id: 'r-squared', label: 'R²', kind: 'line', data: M.rSquared(close(c), num(s, 'period', 14)), color: color(0) }] })));

  register(paneOsc('chaikin-vol', 'Chaikin Volatility', 'Volatility of the high-low range.', 'volatility',
    [PERIOD_INPUT(10)],
    (c, s) => ({ series: [{ id: 'chaikin-vol', label: 'Chaikin Volatility', kind: 'line', data: M.chaikinVolatility(c, num(s, 'period', 10)), color: color(0) }] })));

  register(paneOsc('net-volume', 'Net Volume', 'Volume signed by close direction.', 'volume',
    [],
    (c) => ({ series: [{ id: 'net-volume', label: 'Net Volume', kind: 'bar', data: M.netVolume(c) }] })));

  register(paneOsc('nvi', 'NVI', 'Negative Volume Index.', 'volume',
    [],
    (c) => ({ series: [{ id: 'nvi', label: 'NVI', kind: 'line', data: M.nvi(c), color: color(0) }] })));

  register(paneOsc('pvi', 'PVI', 'Positive Volume Index.', 'volume',
    [],
    (c) => ({ series: [{ id: 'pvi', label: 'PVI', kind: 'line', data: M.pvi(c), color: color(1) }] })));

  register(paneOsc('pvt', 'PVT', 'Price Volume Trend.', 'volume',
    [],
    (c) => ({ series: [{ id: 'pvt', label: 'PVT', kind: 'line', data: M.pvt(c), color: color(3) }] })));

  // ── Price transforms (overlays) ─────────────────────────────────────────

  register(overlayLine('typical-price', 'Typical Price', 'Average of high, low and close.', 'trend',
    [], () => 'Typical Price', (c) => M.typicalPrice(c)));
  register(overlayLine('median-price', 'Median Price', 'Midpoint of high and low.', 'trend',
    [], () => 'Median Price', (c) => M.medianPrice(c)));
  register(overlayLine('weighted-close', 'Weighted Close', '(H + L + 2C) / 4.', 'trend',
    [], () => 'Weighted Close', (c) => M.weightedClose(c)));
  register(overlayLine('volume-sma', 'Volume SMA', 'Simple moving average of volume.', 'volume',
    [PERIOD_INPUT(20)], (s) => `Volume SMA ${num(s, 'period', 20)}`,
    (c, s) => M.sma(volume(c), num(s, 'period', 20))));

  // ── Final LSE catalogue additions (30) ──────────────────────────────────

  register(overlayLine('t3', 'T3', 'Tillson T3 moving average.', 'trend',
    [PERIOD_INPUT(5), { key: 'vfactor', label: 'Volume Factor', type: 'number', default: 0.7, min: 0, max: 1, step: 0.05 }],
    (s) => `T3 ${num(s, 'period', 5)}`,
    (c, s) => X.t3(close(c), num(s, 'period', 5), num(s, 'vfactor', 0.7))));

  register(overlayLine('linear-regression', 'Linear Regression', 'Regression line over N bars.', 'trend',
    [PERIOD_INPUT(14)], (s) => `LinReg ${num(s, 'period', 14)}`,
    (c, s) => X.linearRegression(close(c), num(s, 'period', 14)).line));
  register(overlayLine('mcginley', 'McGinley Dynamic', 'Adaptive moving average tracking price speed.', 'trend',
    [PERIOD_INPUT(14)], (s) => `McGinley ${num(s, 'period', 14)}`,
    (c, s) => X.mcgInley(close(c), num(s, 'period', 14))));

  register(overlayLine('lr-slope', 'LR Slope', 'Slope of the linear regression line.', 'trend',
    [PERIOD_INPUT(14)], (s) => `LR Slope ${num(s, 'period', 14)}`,
    (c, s) => X.linearRegression(close(c), num(s, 'period', 14)).slope));

  register({
    id: 'acceleration-bands', name: 'Acceleration Bands', description: 'Accelerating high/low bands.', category: 'volatility',
    inputs: [PERIOD_INPUT(20), { key: 'factor', label: 'Factor', type: 'number', default: 4, min: 1, max: 20, step: 0.5 }],
    calculate(candles, settings) {
      const { upper, mid, lower } = X.accelerationBands(candles, num(settings, 'period', 20), num(settings, 'factor', 4));
      return {
        pane: 'overlay',
        series: [
          { id: 'upper', label: 'Upper', kind: 'line', data: upper, color: color(0), bandId: 'lower' },
          { id: 'mid', label: 'Mid', kind: 'line', data: mid, color: color(1) },
          { id: 'lower', label: 'Lower', kind: 'line', data: lower, color: color(0) },
        ],
      };
    },
  });

  register({
    id: 'envelopes', name: 'Envelopes', description: 'Percentage bands around an SMA.', category: 'volatility',
    inputs: [PERIOD_INPUT(20), { key: 'pct', label: 'Percent', type: 'number', default: 10, min: 0.1, max: 50, step: 0.5 }],
    calculate(candles, settings) {
      const { upper, mid, lower } = X.envelopes(close(candles), num(settings, 'period', 20), num(settings, 'pct', 10));
      return {
        pane: 'overlay',
        series: [
          { id: 'upper', label: 'Upper', kind: 'line', data: upper, color: color(0), bandId: 'lower' },
          { id: 'mid', label: 'Mid', kind: 'line', data: mid, color: color(1) },
          { id: 'lower', label: 'Lower', kind: 'line', data: lower, color: color(0) },
        ],
      };
    },
  });

  register({
    id: 'price-channel', name: 'Price Channel', description: 'Prior N-bar highest-high / lowest-low channel.', category: 'trend',
    inputs: [PERIOD_INPUT(20)],
    calculate(candles, settings) {
      const { upper, lower } = X.priceChannel(candles, num(settings, 'period', 20));
      return {
        pane: 'overlay',
        series: [
          { id: 'upper', label: 'Upper', kind: 'line', data: upper, color: color(0), bandId: 'lower' },
          { id: 'lower', label: 'Lower', kind: 'line', data: lower, color: color(2) },
        ],
      };
    },
  });

  register({
    id: 'alligator', name: 'Alligator', description: 'Jaw / teeth / lips smoothed medians.', category: 'trend',
    inputs: [],
    calculate(candles) {
      const { jaw, teeth, lips } = X.alligator(candles);
      return {
        pane: 'overlay',
        series: [
          { id: 'jaw', label: 'Jaw', kind: 'line', data: jaw, color: color(0) },
          { id: 'teeth', label: 'Teeth', kind: 'line', data: teeth, color: color(1) },
          { id: 'lips', label: 'Lips', kind: 'line', data: lips, color: color(2) },
        ],
      };
    },
  });

  register(paneOsc('gator', 'Gator Oscillator', 'Alligator line divergences.', 'trend',
    [],
    (c) => {
      const { upper, lower } = X.gator(c);
      return {
        series: [
          { id: 'upper', label: 'Upper', kind: 'bar', data: upper },
          { id: 'lower', label: 'Lower', kind: 'bar', data: lower },
        ],
      };
    }));

  register({
    id: 'chandelier-exit', name: 'Chandelier Exit', description: 'ATR trailing stop levels.', category: 'volatility',
    inputs: [PERIOD_INPUT(22), { key: 'mult', label: 'Multiplier', type: 'number', default: 3, min: 0.1, max: 10, step: 0.1 }],
    calculate(candles, settings) {
      const { long, short } = X.chandelierExit(candles, num(settings, 'period', 22), num(settings, 'mult', 3));
      return {
        pane: 'overlay',
        series: [
          { id: 'long', label: 'Long Stop', kind: 'line', data: long, color: color(0) },
          { id: 'short', label: 'Short Stop', kind: 'line', data: short, color: color(2) },
        ],
      };
    },
  });

  register({
    id: 'chande-kroll-stop', name: 'Chande Kroll Stop', description: 'ATR-based long/short trailing stops.', category: 'volatility',
    inputs: [PERIOD_INPUT(10), { key: 'mult', label: 'Multiplier', type: 'number', default: 3, min: 0.1, max: 10, step: 0.1 }],
    calculate(candles, settings) {
      const { long, short } = X.chandeKrollStop(candles, num(settings, 'period', 10), num(settings, 'mult', 3));
      return {
        pane: 'overlay',
        series: [
          { id: 'long', label: 'Long Stop', kind: 'line', data: long, color: color(0) },
          { id: 'short', label: 'Short Stop', kind: 'line', data: short, color: color(2) },
        ],
      };
    },
  });

  register(paneOsc('connors-rsi', 'Connors RSI', 'Composite RSI of price, streak and percent rank.', 'momentum',
    [PERIOD_INPUT(3), { key: 'streak', label: 'Streak', type: 'number', default: 2, min: 1, max: 50, step: 1 }],
    (c, s) => ({ yMin: 0, yMax: 100, series: [{ id: 'crsi', label: 'Connors RSI', kind: 'line', data: X.connorsRsi(c, num(s, 'period', 3), num(s, 'streak', 2)), color: color(0) }] })));

  register(paneOsc('correlation', 'Correlation', 'Rolling price/volume correlation.', 'trend',
    [PERIOD_INPUT(20)],
    (c, s) => ({
      yMin: -1, yMax: 1,
      series: [{ id: 'correlation', label: 'Correlation', kind: 'line', data: X.rollingCorrelation(close(c), volume(c), num(s, 'period', 20)), color: color(1) }],
    })));

  register({
    id: 'fractals', name: 'Fractals', description: 'Five-bar fractal swing highs and lows.', category: 'trend',
    inputs: [],
    calculate(candles) {
      const { highs, lows } = X.fractals(candles);
      return {
        pane: 'overlay',
        series: [
          { id: 'high', label: 'Fractal High', kind: 'line', data: highs, color: color(2) },
          { id: 'low', label: 'Fractal Low', kind: 'line', data: lows, color: color(0) },
        ],
      };
    },
  });

  register(paneOsc('hist-vol', 'Historical Volatility', 'Annualized standard deviation of log returns (%).', 'volatility',
    [PERIOD_INPUT(20)],
    (c, s) => ({ series: [{ id: 'hvol', label: 'Historical Vol %', kind: 'line', data: X.histVolatility(c, num(s, 'period', 20)), color: color(3) }] })));

  register(paneOsc('klinger', 'Klinger Volume', 'Volume force oscillator.', 'volume',
    [PERIOD_INPUT(34), { key: 'slow', label: 'Slow', type: 'number', default: 55, min: 2, max: 200, step: 1 }],
    (c, s) => {
      const r = X.klinger(c, num(s, 'period', 34), num(s, 'slow', 55));
      return {
        series: [
          { id: 'klinger', label: 'Klinger', kind: 'line', data: r.line, color: color(3) },
          { id: 'signal', label: 'Signal', kind: 'line', data: r.signal, color: color(1) },
        ],
      };
    }));

  register(paneOsc('psychological-line', 'Psychological Line', 'Share of up bars (%).', 'momentum',
    [PERIOD_INPUT(12)],
    (c, s) => ({ yMin: 0, yMax: 100, series: [{ id: 'psy', label: 'Psychological Line', kind: 'line', data: X.psychologicalLine(close(c), num(s, 'period', 12)), color: color(2) }] })));

  register(paneOsc('qstick', 'Qstick', 'SMA of close-minus-open.', 'momentum',
    [PERIOD_INPUT(10)],
    (c, s) => ({ series: [{ id: 'qstick', label: 'Qstick', kind: 'line', data: X.qstick(c, num(s, 'period', 10)), color: color(0) }] })));

  register(paneOsc('twiggs-money-flow', 'Twiggs Money Flow', 'Volume-weighted money flow oscillator.', 'volume',
    [PERIOD_INPUT(21)],
    (c, s) => ({ series: [{ id: 'tmf', label: 'Twiggs Money Flow', kind: 'line', data: X.twiggsMoneyFlow(c, num(s, 'period', 21)), color: color(3) }] })));

  register(paneOsc('ulcer-index', 'Ulcer Index', 'Drawdown-based downside risk.', 'volatility',
    [PERIOD_INPUT(14)],
    (c, s) => ({ series: [{ id: 'ulcer', label: 'Ulcer Index', kind: 'line', data: X.ulcerIndex(c, num(s, 'period', 14)), color: color(2) }] })));

  register(overlayLine('zigzag', 'Zig Zag', 'Swing pivots at a percentage deviation.', 'trend',
    [{ key: 'deviation', label: 'Deviation %', type: 'number', default: 5, min: 0.1, max: 50, step: 0.1 }],
    (s) => `Zig Zag ${num(s, 'deviation', 5)}%`,
    (c, s) => X.zigzag(c, num(s, 'deviation', 5))));

  register(paneOsc('squeeze-momentum', 'Squeeze Momentum', 'Linear-regression momentum histogram.', 'momentum',
    [PERIOD_INPUT(20)],
    (c, s) => ({ series: [{ id: 'squeeze', label: 'Squeeze Momentum', kind: 'bar', data: X.squeezeMomentum(c, num(s, 'period', 20)) }] })));

  register(paneOsc('tsi', 'TSI', 'True Strength Index.', 'momentum',
    [PERIOD_INPUT(25)],
    (c, s) => ({ series: [{ id: 'tsi', label: 'TSI', kind: 'line', data: X.tsi(close(c), num(s, 'period', 25)), color: color(1) }] })));

  register(paneOsc('smi', 'SMI', 'Stochastic Momentum Index.', 'momentum',
    [PERIOD_INPUT(10), { key: 'smooth', label: 'Smooth', type: 'number', default: 3, min: 1, max: 20, step: 1 }],
    (c, s) => {
      const r = X.smi(c, num(s, 'period', 10), 3, num(s, 'smooth', 3));
      return {
        yMin: -100, yMax: 100,
        series: [
          { id: 'smi', label: 'SMI', kind: 'line', data: r.smi, color: color(0) },
          { id: 'signal', label: 'Signal', kind: 'line', data: r.signal, color: color(1) },
        ],
      };
    }));

  register(paneOsc('schaff-trend-cycle', 'Schaff Trend Cycle', 'Cyclical MACD stochastic oscillator.', 'trend',
    [PERIOD_INPUT(23), { key: 'slow', label: 'Slow', type: 'number', default: 50, min: 2, max: 200, step: 1 }],
    (c, s) => ({ yMin: 0, yMax: 100, series: [{ id: 'stc', label: 'STC', kind: 'line', data: X.schaffTrendCycle(close(c), num(s, 'period', 23), num(s, 'slow', 50)), color: color(2) }] })));

  register(paneOsc('natr', 'NATR', 'Normalized Average True Range (%).', 'volatility',
    [PERIOD_INPUT(14)],
    (c, s) => ({ series: [{ id: 'natr', label: 'NATR %', kind: 'line', data: X.natr(c, num(s, 'period', 14)), color: color(0) }] })));

  register(paneOsc('rel-volatility-index', 'Rel Volatility Index', 'ATR% relative to its own average.', 'volatility',
    [PERIOD_INPUT(14)],
    (c, s) => {
      const period = num(s, 'period', 14);
      const natrVal = X.natr(c, period);
      const valid = natrVal.map((v) => v ?? 0);
      const avg = M.sma(valid, period);
      const data = natrVal.map((v, i) => (v != null && avg[i] != null && (avg[i] as number) > 0 ? (v / (avg[i] as number)) * 100 : null));
      return { series: [{ id: 'rel-vol', label: 'Rel Volatility', kind: 'line', data, color: color(2) }] };
    }));

  const pivotOverlay = (
    id: string, name: string, description: string,
    levelFn: (bar: PriceBar) => Array<[string, number]>,
  ): IndicatorDefinition => ({
    id, name, description, category: 'black-eclipse', inputs: [],
    calculate(candles) {
      const last = candles[candles.length - 1];
      const levels = last ? levelFn(last) : [];
      return {
        pane: 'overlay',
        series: levels.map(([label, value], i) => ({
          id: `${id}-${label}`, label: `${label} ${value.toFixed(2)}`, kind: 'line' as const,
          data: candles.map((_, idx) => (idx === candles.length - 1 ? value : null)), color: color(i),
        })),
      };
    },
  });

  register(pivotOverlay('camarilla-pivots', 'Camarilla Pivots', 'Camarilla reversal levels from the last bar.', (bar) => {
    const h = bar.high ?? bar.close, l = bar.low ?? bar.close, c = bar.close;
    const range = h - l;
    return [
      ['R4', c + (range * 1.1) / 2], ['R3', c + (range * 1.1) / 4],
      ['R2', c + (range * 1.1) / 6], ['R1', c + (range * 1.1) / 12],
      ['S1', c - (range * 1.1) / 12], ['S2', c - (range * 1.1) / 6],
      ['S3', c - (range * 1.1) / 4], ['S4', c - (range * 1.1) / 2],
    ];
  }));
  register(pivotOverlay('demark-pivots', 'DeMark Pivots', 'DeMark pivot levels from the last bar.', (bar) => {
    const h = bar.high ?? bar.close, l = bar.low ?? bar.close, c = bar.close, o = bar.open ?? c;
    const x = c < o ? h + 2 * l + c : c > o ? 2 * h + l + c : h + l + 2 * c;
    const p = x / 4;
    return [['P', p], ['R1', x / 2 - l], ['S1', x / 2 - h]];
  }));
  register(pivotOverlay('woodie-pivots', 'Woodie Pivots', 'Woodie pivot levels from the last bar.', (bar) => {
    const h = bar.high ?? bar.close, l = bar.low ?? bar.close, c = bar.close;
    const p = (h + l + 2 * c) / 4;
    return [
      ['P', p], ['R1', 2 * p - l], ['S1', 2 * p - h],
      ['R2', p + (h - l)], ['S2', p - (h - l)],
    ];
  }));
}
