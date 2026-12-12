'use client';

/**
 * Registers Black Eclipse's core Interactive Response Engine blocks as
 * out-of-band tool-call renderers in `eclipseToolRenderers`.
 *
 * Each tool renders a progressive shimmer preview while arguments stream
 * (`status === 'inProgress'`), then renders the validated `ResponseView` block
 * once complete — reusing the existing frosted-glass visual components without
 * duplicating any rendering code.
 */

import React from 'react';
import { ResponseView } from './response-view';
import { finalizeResponse } from '@/lib/response/finalize';
import {
  eclipseToolRenderers,
  type ToolRenderProps,
} from '@/lib/ui-runtime';

function makeBlockToolRenderer(blockType: string, label: string) {
  return function EclipseBlockToolRenderer({
    status,
    args,
    compact,
    onFollowup,
  }: ToolRenderProps<Record<string, unknown>>) {
    if (status === 'inProgress') {
      const title = typeof args.title === 'string' && args.title.trim() ? args.title : label;
      return (
        <div className="glass-card-subtle flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs text-muted-foreground">
          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
          <span className="truncate font-medium text-foreground/80">{title}</span>
          <span className="ml-auto text-[10px] uppercase tracking-wider opacity-60">Streaming</span>
        </div>
      );
    }

    const payload = {
      schemaVersion: '1.0',
      blocks: [{ type: blockType, ...args }],
    };
    const finalized = finalizeResponse(payload);
    return <ResponseView response={finalized.response} compact={compact} onFollowup={onFollowup} />;
  };
}

let registered = false;

export function registerEclipseToolRenderers(): void {
  if (registered) return;
  registered = true;

  eclipseToolRenderers.register('render_chart', makeBlockToolRenderer('chart', 'Chart'));
  eclipseToolRenderers.register(
    'render_financial_chart',
    makeBlockToolRenderer('financial_chart', 'Financial Chart'),
  );
  eclipseToolRenderers.register('render_table', makeBlockToolRenderer('data_table', 'Data Table'));
  eclipseToolRenderers.register('render_metrics', makeBlockToolRenderer('metric_grid', 'Metrics'));
  eclipseToolRenderers.register('render_flow', makeBlockToolRenderer('flow', 'Process Flow'));
  eclipseToolRenderers.register(
    'render_simulation',
    makeBlockToolRenderer('simulation', 'Interactive Calculator'),
  );
}
