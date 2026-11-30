import { describe, expect, it } from 'vitest';
import { resolveOperatorToken } from './runtime-auth';

const OP = 'HARNESS_RUNTIME_OPERATOR_TOKEN';

describe('operator token resolution', () => {
  it('prefers the always-on host token', () => {
    const result = resolveOperatorToken({ [OP]: 'host-token', CRON_SECRET: 'cron', HARNESS_AUTH_SECRET: 'auth' });
    expect(result).toEqual({ token: 'host-token', source: 'operator' });
  });

  it('falls back to CRON_SECRET, then HARNESS_AUTH_SECRET', () => {
    expect(resolveOperatorToken({ CRON_SECRET: 'cron', HARNESS_AUTH_SECRET: 'auth' }))
      .toEqual({ token: 'cron', source: 'cron' });
    expect(resolveOperatorToken({ HARNESS_AUTH_SECRET: 'auth' }))
      .toEqual({ token: 'auth', source: 'auth' });
  });

  it('ignores placeholders and blank values at every level', () => {
    expect(resolveOperatorToken({
      [OP]: 'change-me-to-a-random-secret',
      CRON_SECRET: '   ',
      HARNESS_AUTH_SECRET: 'real-auth',
    })).toEqual({ token: 'real-auth', source: 'auth' });
  });

  it('reports nothing configured instead of inventing a token', () => {
    expect(resolveOperatorToken({})).toEqual({ source: 'none' });
    expect(resolveOperatorToken({ CRON_SECRET: 'change-me-to-a-random-secret' })).toEqual({ source: 'none' });
  });
});
