// Shared secret + callback base URL used between the Next.js front door and the
// Python runtime's JDdS data bridge. Reuses CRON_SECRET, which the API guard
// already trusts as `Authorization: Bearer <secret>`.

// W27: the always-on host's operator token. Precedence is deliberate:
//   1. HARNESS_RUNTIME_OPERATOR_TOKEN - a real env var, OR the encrypted
//      provider-key vault value that `applyStoredKeysToEnv()` copies here at
//      boot/save (so the operator can paste it in Settings instead of editing a
//      service file);
//   2. CRON_SECRET - the historical runtime secret;
//   3. HARNESS_AUTH_SECRET - the deployment's auth secret, accepted by the
//      runtime as the last fallback so one configured secret is enough.
// A remote runtime is NEVER retried against a local one; this only chooses the
// header value.
const OPERATOR_TOKEN_ENV = "HARNESS_RUNTIME_OPERATOR_TOKEN";
const PLACEHOLDERS = new Set(["", "change-me-to-a-random-secret"]);

function usableSecret(value: string | undefined): string | undefined {
  const secret = String(value ?? "").trim();
  return PLACEHOLDERS.has(secret) ? undefined : secret;
}

export type OperatorTokenSource = "operator" | "cron" | "auth" | "none";

export function resolveOperatorToken(
  env: Record<string, string | undefined> = process.env,
): { token?: string; source: OperatorTokenSource } {
  const direct = usableSecret(env[OPERATOR_TOKEN_ENV]);
  if (direct) return { token: direct, source: "operator" };
  const cron = usableSecret(env.CRON_SECRET);
  if (cron) return { token: cron, source: "cron" };
  const auth = usableSecret(env.HARNESS_AUTH_SECRET);
  if (auth) return { token: auth, source: "auth" };
  return { source: "none" };
}

export function runtimeCallbackToken(): string | undefined {
  return resolveOperatorToken().token;
}

/** Where the current operator token came from (diagnostics, never the value). */
export function runtimeCallbackTokenSource(): OperatorTokenSource {
  return resolveOperatorToken().source;
}

/**
 * Base URL the Python runtime uses to call back into Next.js for JDdS data.
 * Inside this process that is always loopback.
 */
export function runtimeBaseUrl(): string {
  const port = process.env.PORT ?? "3000";
  return process.env.HARNESS_CALLBACK_URL ?? `http://127.0.0.1:${port}`;
}
