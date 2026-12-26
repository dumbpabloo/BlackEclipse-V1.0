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
  McpAppFrame,
  eclipseToolRenderers,
  type ToolRenderProps,
} from '@/lib/ui-runtime';

export interface McpAppPayload {
  readonly html: string;
  readonly extraCspDomains?: string[];
}

/**
 * Find an external MCP app document in streamed args or a tool result. Accepts
 * the document at the top level or under the common MCP/result envelopes; never
 * fetches resources itself (the backend must have already supplied the HTML).
 */
function findMcpAppPayload(
  root: unknown,
  seen: Set<unknown>,
  budget: { nodes: number },
): McpAppPayload | null {
  const stack: unknown[] = [root];
  while (stack.length > 0 && budget.nodes < 32) {
    const value = stack.pop();
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    budget.nodes += 1;
    const record = value as Record<string, unknown>;
    if (typeof record.html === 'string' && record.html.trim() !== '') {
      const domains = Array.isArray(record.extraCspDomains)
        ? record.extraCspDomains.filter((domain): domain is string => typeof domain === 'string')
        : undefined;
      return {
        html: record.html,
        ...(domains && domains.length > 0 ? { extraCspDomains: domains } : {}),
      };
    }
    for (const key of ['mcpApp', 'structuredContent', 'result', 'data']) {
      if (record[key] !== undefined) stack.push(record[key]);
    }
  }
  return null;
}

export function readMcpAppPayload(args: unknown, result: unknown): McpAppPayload | null {
  const seen = new Set<unknown>();
  const budget = { nodes: 0 };
  // An authoritative result wins over the streamed arguments at any depth.
  return (
    findMcpAppPayload(result, seen, budget) ?? findMcpAppPayload(args, seen, budget)
  );
}

function EclipseMcpAppToolRenderer({
  status,
  args,
  result,
  onFollowup,
}: ToolRenderProps<unknown, unknown>) {
  if (status === 'inProgress') {
    return (
      <div className="glass-card-subtle flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-xs text-muted-foreground">
        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
        <span className="truncate font-medium text-foreground/80">MCP App</span>
        <span className="ml-auto text-[10px] uppercase tracking-wider opacity-60">Streaming</span>
      </div>
    );
  }
  const app = readMcpAppPayload(args, result);
  if (!app) return null;
  return (
    <div className="space-y-1.5">
      <McpAppFrame
        html={app.html}
        extraCspDomains={app.extraCspDomains}
        onMessage={onFollowup}
      />
      <p className="px-1 text-[10px] text-muted-foreground/60">
        MCP App · External — Not Eclipse Verified
      </p>
    </div>
  );
}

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
  eclipseToolRenderers.register('render_mcp_app', EclipseMcpAppToolRenderer);
}
