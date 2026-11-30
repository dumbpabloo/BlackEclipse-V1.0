import { describe, expect, it } from 'vitest';
import {
  isLoopbackHost,
  resolveRuntimeTarget,
  runtimeUnreachableMessage,
  shouldSpawnLocalRuntime,
} from './runtime-target';

describe('runtime target', () => {
  it('defaults to this machine on 127.0.0.1:8765', () => {
    const target = resolveRuntimeTarget({});
    expect(target.baseUrl).toBe('http://127.0.0.1:8765');
    expect(target.host).toBe('127.0.0.1');
    expect(target.port).toBe('8765');
    expect(target.remote).toBe(false);
    expect(target.authConfigured).toBe(false);
  });

  it('treats an explicit non-loopback URL as remote', () => {
    const target = resolveRuntimeTarget({ HARNESS_PY_URL: 'https://host.tailnet.ts.net/' });
    expect(target.baseUrl).toBe('https://host.tailnet.ts.net');
    expect(target.host).toBe('host.tailnet.ts.net');
    expect(target.port).toBe('443');
    expect(target.remote).toBe(true);
  });

  it('keeps localhost and ::1 local', () => {
    expect(resolveRuntimeTarget({ HARNESS_PY_URL: 'http://localhost:8790' }).remote).toBe(false);
    expect(resolveRuntimeTarget({ HARNESS_PY_URL: 'http://[::1]:8790' }).remote).toBe(false);
    expect(isLoopbackHost('LOCALHOST')).toBe(true);
    expect(isLoopbackHost('10.0.0.5')).toBe(false);
  });

  it('reports whether a real secret is configured', () => {
    expect(resolveRuntimeTarget({ CRON_SECRET: 'change-me-to-a-random-secret' }).authConfigured).toBe(false);
    expect(resolveRuntimeTarget({ CRON_SECRET: 's3cret' }).authConfigured).toBe(true);
    expect(resolveRuntimeTarget({ HARNESS_RUNTIME_OPERATOR_TOKEN: 'host' }).authConfigured).toBe(true);
    expect(resolveRuntimeTarget({ HARNESS_AUTH_SECRET: 'auth' }).authConfigured).toBe(true);
  });

  it('names the remote target in a failure instead of implying local', () => {
    const remote = resolveRuntimeTarget({ HARNESS_PY_URL: 'http://10.0.0.5:8790' });
    expect(runtimeUnreachableMessage(remote)).toContain('http://10.0.0.5:8790');
    expect(runtimeUnreachableMessage(remote)).toContain('Start the always-on host');
    const local = resolveRuntimeTarget({});
    expect(runtimeUnreachableMessage(local)).toBe('the local runtime did not respond.');
  });

  it('never spawns a local runtime for a configured remote target', () => {
    expect(shouldSpawnLocalRuntime({})).toBe(true);
    expect(shouldSpawnLocalRuntime({ HARNESS_PY_URL: 'http://localhost:8790' })).toBe(false);
    expect(shouldSpawnLocalRuntime({ HARNESS_PY_URL: 'http://host.tailnet.ts.net:8790' })).toBe(false);
  });
});
