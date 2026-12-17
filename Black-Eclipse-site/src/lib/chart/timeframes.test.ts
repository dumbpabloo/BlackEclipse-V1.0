import { describe, expect, it } from 'vitest';
import { TIMEFRAMES, timeframeToYahoo } from './types';
import { resampleSpec } from './resample-bars';

describe('chart timeframes', () => {
  it('includes sub-minute, resampled and Renko-supporting timeframes', () => {
    for (const tf of ['1s', '5s', '10s', '15s', '30s', '1m', '2m', '3m', '5m', '10m'] as const) {
      expect(TIMEFRAMES).toContain(tf);
    }
    expect(new Set(TIMEFRAMES).size).toBe(TIMEFRAMES.length);
  });

  it('maps derived timeframes to their real base provider interval', () => {
    expect(timeframeToYahoo('1s')).toEqual({ interval: '1s', range: '1d' });
    for (const tf of ['5s', '10s', '15s', '30s'] as const) {
      expect(timeframeToYahoo(tf)).toEqual({ interval: '1s', range: '1d' });
      expect(resampleSpec(tf)?.baseInterval).toBe('1s');
    }
    for (const tf of ['2m', '10m'] as const) {
      expect(timeframeToYahoo(tf)).toEqual({ interval: '1m', range: '5d' });
      expect(resampleSpec(tf)?.baseInterval).toBe('1m');
    }
    expect(resampleSpec('1m')).toBeNull();
  });
});
