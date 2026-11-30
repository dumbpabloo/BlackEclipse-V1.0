// ─── Runtime target (W27) ──────────────────────────────────────────────────
// The desktop is the only front door, but the runtime it talks to may be the
// always-on host on another machine. This module makes that target explicit so
// the app can say "remote runtime unreachable" instead of silently starting a
// SECOND local runtime against a different database (split-brain).
//
// Precedence is deliberate and one-directional: an explicit `HARNESS_PY_URL`
// wins; there is no automatic fallback from a configured remote to local.

export interface RuntimeTarget {
  baseUrl: string;
  host: string;
  port: string;
  /** True when the target is not this machine. */
  remote: boolean;
  /** True when a secret is configured that the remote can validate. */
  authConfigured: boolean;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0']);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(String(host || '').toLowerCase());
}

export function resolveRuntimeTarget(
  env: Record<string, string | undefined> = {},
): RuntimeTarget {
  const host = env.HARNESS_PY_HOST?.trim() || '127.0.0.1';
  const port = env.HARNESS_PY_PORT?.trim() || '8765';
  const explicit = env.HARNESS_PY_URL?.trim();
  const baseUrl = (explicit || `http://${host}:${port}`).replace(/\/+$/, '');
  let parsedHost = host;
  let parsedPort = port;
  try {
    const url = new URL(baseUrl);
    parsedHost = url.hostname || host;
    parsedPort = url.port || (url.protocol === 'https:' ? '443' : '80');
  } catch {
    // An unparseable URL is still the operator's declared target; keep the
    // explicit string so a 503 names it instead of pretending it is local.
  }
  return {
    baseUrl,
    host: parsedHost,
    port: parsedPort,
    remote: !isLoopbackHost(parsedHost),
    authConfigured: Boolean(
      (env.HARNESS_RUNTIME_OPERATOR_TOKEN && env.HARNESS_RUNTIME_OPERATOR_TOKEN !== 'change-me-to-a-random-secret')
      || (env.CRON_SECRET && env.CRON_SECRET !== 'change-me-to-a-random-secret')
      || (env.HARNESS_AUTH_SECRET && env.HARNESS_AUTH_SECRET !== 'change-me-to-a-random-secret'),
    ),
  };
}

/** One honest sentence for a failed probe, naming the target. */
export function runtimeUnreachableMessage(target: RuntimeTarget): string {
  const where = target.remote
    ? `the remote runtime at ${target.baseUrl}`
    : 'the local runtime';
  return `${where} did not respond.${target.remote ? ' Start the always-on host, or point HARNESS_PY_URL back at this machine.' : ''}`;
}

/**
 * Whether `ensurePythonRuntime()` may spawn a LOCAL runtime.
 *
 * An EXPLICIT `HARNESS_PY_URL` is authoritative even when it points at loopback
 * (a self-hosted host on this machine, a tunnel, or a port-forward): spawning a
 * second runtime would compete for the same port and database. Only the
 * zero-config default (no URL set) may spawn.
 */
export function shouldSpawnLocalRuntime(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return !String(env.HARNESS_PY_URL ?? "").trim();
}
