'use client';

// ── Self-Diagnostics Reporter ────────────────────────────────────────────────
// Captures uncaught frontend errors and React ErrorBoundary crashes into
// `be-server`'s bounded ring buffer (`POST /api/harness/diagnostics/report`)
// so Eclipse's `eclipse_diagnostics` tool can read live failures directly.

export interface SelfDiagnosticInput {
  source?: 'frontend' | 'python' | 'rust' | 'tool';
  severity?: 'error' | 'warn' | 'info';
  message: string;
  stack?: string;
  route?: string;
  component?: string;
}

const DEDUPE_WINDOW_MS = 10_000;
const recentFingerprints = new Map<string, number>();
let installed = false;

function currentRoute(): string {
  if (typeof window === 'undefined') return '';
  return `${window.location.pathname}${window.location.search}`.slice(0, 200);
}

export function reportSelfDiagnostic(input: SelfDiagnosticInput): void {
  if (typeof window === 'undefined') return;
  const message = String(input.message || '').trim().slice(0, 600);
  if (!message) return;

  const now = Date.now();
  const fp = `${input.source ?? 'frontend'}:${input.component ?? ''}:${message.slice(0, 120)}`;
  const last = recentFingerprints.get(fp);
  if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return;
  recentFingerprints.set(fp, now);
  if (recentFingerprints.size > 50) {
    const oldest = recentFingerprints.keys().next().value;
    if (oldest) recentFingerprints.delete(oldest);
  }

  try {
    void fetch('/api/harness/diagnostics/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        source: input.source ?? 'frontend',
        severity: input.severity ?? 'error',
        message,
        stack: input.stack ? String(input.stack).slice(0, 4000) : undefined,
        route: input.route ?? currentRoute(),
        component: input.component,
      }),
    }).catch(() => {
      // Never let diagnostics reporting throw or loop.
    });
  } catch {
    // Ignore reporting errors.
  }
}

export function installGlobalErrorCapture(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  window.addEventListener('error', (event) => {
    const err = event.error instanceof Error ? event.error : null;
    const message = err?.message || event.message || 'Uncaught window error';
    const stack = err?.stack || (event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined);
    reportSelfDiagnostic({ source: 'frontend', severity: 'error', message, stack });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const message =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : 'Unhandled promise rejection';
    const stack = reason instanceof Error ? reason.stack : undefined;
    reportSelfDiagnostic({ source: 'frontend', severity: 'error', message, stack });
  });
}

export function buildDebugPrompt(
  message: string,
  stack?: string,
  component?: string,
): string {
  const parts = [
    'Please debug and fix this live Eclipse UI error.',
    component ? `Component: ${component}` : '',
    `Error: ${message.slice(0, 300)}`,
    stack ? `Stack:\n${stack.split('\n').slice(0, 6).join('\n')}` : '',
    'Use `eclipse_diagnostics` to inspect recent live errors, locate the root cause, fix it cleanly, and verify with checks.',
  ].filter(Boolean);
  return parts.join('\n');
}
