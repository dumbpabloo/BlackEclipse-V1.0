'use client';

/**
 * Tamper-resistant host provenance badge rendered OUTSIDE any visual iframe.
 * Untrusted HTML inside a visual can never forge or hide this badge.
 */

import React from 'react';
import { cn } from '@/lib/utils';

export type VisualProvenance = 'jdds_verified' | 'computed' | 'illustrative' | 'mcp_external';

const META: Record<VisualProvenance, { label: string; className: string }> = {
  jdds_verified: {
    label: 'JDdS Verified',
    className: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300',
  },
  computed: {
    label: 'Computed',
    className: 'border-primary/30 bg-primary/10 text-primary',
  },
  illustrative: {
    label: 'Illustrative',
    className: 'border-amber-400/30 bg-amber-500/10 text-amber-300',
  },
  mcp_external: {
    label: 'MCP External · Not Eclipse Verified',
    className: 'border-zinc-400/30 bg-zinc-500/10 text-zinc-300',
  },
};

export function VisualProvenanceBadge({
  provenance,
  dataSources,
  className,
}: {
  provenance: VisualProvenance;
  dataSources?: string[];
  className?: string;
}) {
  const meta = META[provenance] ?? META.illustrative;
  const sourceTitle = dataSources && dataSources.length > 0 ? dataSources.join(' · ') : undefined;

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium tracking-tight',
        meta.className,
        className,
      )}
      title={sourceTitle}
    >
      {meta.label}
    </span>
  );
}
