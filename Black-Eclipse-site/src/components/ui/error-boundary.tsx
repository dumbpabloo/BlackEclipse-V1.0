'use client';

import React from 'react';
import { AlertTriangle, RefreshCw } from '@/lib/icons';
import { buildDebugPrompt, reportSelfDiagnostic } from '@/lib/diagnostics/self-diagnostics';

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  stack: string;
}

/**
 * Catches render errors in the subtree and shows a graceful fallback
 * instead of crashing the whole app.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, message: '', stack: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'Something went wrong',
      stack: error.stack || '',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary]', error, info);
    reportSelfDiagnostic({
      source: 'frontend',
      severity: 'error',
      message: error.message || 'React render error',
      stack: [error.stack, info.componentStack].filter(Boolean).join('\n'),
      component: 'ErrorBoundary',
    });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[100dvh] w-full items-center justify-center p-6">
          <div className="relative w-full max-w-md overflow-hidden rounded-2xl border border-rose-500/25 glass-card">
            {/* Rose wash sits OVER the glass so the surface still frosts (a solid
                fill would flatten the blur). */}
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 bg-gradient-to-br from-rose-500/[0.12] via-rose-500/[0.04] to-transparent"
            />
            <div className="relative flex flex-col items-center gap-3 px-6 py-8 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/15 text-rose-300">
                <AlertTriangle size={22} />
              </span>
              <div>
                <h2 className="text-base font-semibold tracking-tight text-foreground">Something went wrong</h2>
                <p className="mt-1 max-w-sm break-words text-[13px] leading-relaxed text-muted-foreground">
                  {this.state.message}
                </p>
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                <button
                  onClick={() => window.location.reload()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 cursor-pointer"
                >
                  <RefreshCw size={14} /> Reload
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const prompt = buildDebugPrompt(
                      this.state.message,
                      this.state.stack,
                      'ErrorBoundary',
                    );
                    const url = `/?tab=chat&prompt=${encodeURIComponent(prompt)}`;
                    window.location.href = url;
                  }}
                  className="glass-button inline-flex items-center gap-1.5 rounded-full border border-border/50 px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent cursor-pointer"
                >
                  Debug in Builds
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
