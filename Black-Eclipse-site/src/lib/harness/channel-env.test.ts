import { describe, expect, it } from 'vitest';
import { DEV, STABLE, channelEnv } from '../../../scripts/lib/channels';

// Regression: the desktop channel env must NOT declare HARNESS_PY_URL.
// `shouldSpawnLocalRuntime()` treats any explicit URL as a remote target and
// refuses to spawn, so exporting the channel's own loopback URL left the app
// answering RUNTIME_UNAVAILABLE forever (stable build 0.4.32).
describe('desktop channel env', () => {
  it('never sets HARNESS_PY_URL (host + port already describe the target)', () => {
    for (const channel of [STABLE, DEV]) {
      const env = channelEnv(channel) as Record<string, string>;
      expect(env.HARNESS_PY_URL).toBeUndefined();
      expect(env.HARNESS_PY_HOST).toBe('127.0.0.1');
      expect(env.HARNESS_PY_PORT).toBe(String(channel.harnessPort));
    }
  });
});
