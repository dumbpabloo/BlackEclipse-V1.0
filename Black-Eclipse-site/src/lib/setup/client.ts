/**
 * Coalesced `GET /api/setup` for boot.
 *
 * The SPA shell and `OnboardingGate` both need the first-run state on mount;
 * without coalescing that is two identical round-trips racing on the same
 * connection budget. Concurrent callers share one in-flight promise, and the
 * cache is cleared as soon as it settles so later reads stay fresh.
 *
 * Generic over the caller's response shape so `src/lib` never imports upward
 * from `src/components` (see `import-boundaries.test.ts`).
 */
let inFlight: Promise<unknown> | null = null;

export function fetchSetupState<T = { completed?: boolean }>(): Promise<T> {
  if (!inFlight) {
    inFlight = fetch("/api/setup", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`setup state answered HTTP ${res.status}`);
        return (await res.json()) as unknown;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight as Promise<T>;
}
