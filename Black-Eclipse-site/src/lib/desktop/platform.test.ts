import { describe, expect, it } from 'vitest';
import { isMacPlatform } from './platform';

describe('isMacPlatform', () => {
  it('detects macOS from platform or user agent', () => {
    expect(isMacPlatform({ platform: 'MacIntel', userAgent: 'Mozilla/5.0' })).toBe(true);
    expect(
      isMacPlatform({
        platform: '',
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
      }),
    ).toBe(true);
  });

  it('returns false on Windows and Linux WebViews', () => {
    expect(
      isMacPlatform({
        platform: 'Win32',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      }),
    ).toBe(false);
    expect(
      isMacPlatform({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }),
    ).toBe(false);
  });
});
