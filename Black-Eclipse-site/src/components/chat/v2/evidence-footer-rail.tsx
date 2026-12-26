'use client';

/**
 * Zone 4 Evidence Footer Rail: consolidates optional evidence, documents,
 * images, video, acquisition, and vision panels into compact tabbed chips
 * instead of stacking 6 full cards beneath every assistant turn.
 */

import React, { useState } from 'react';
import { cn } from '@/lib/utils';

export interface EvidenceTab {
  id: string;
  label: string;
  count?: number;
  content: React.ReactNode;
}

export function EvidenceFooterRail({
  tabs,
  className,
}: {
  tabs: EvidenceTab[];
  className?: string;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);

  if (tabs.length === 0) return null;
  const activeTab = tabs.find((t) => t.id === activeId) ?? null;

  return (
    <div className={cn('w-full', className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        {tabs.map((tab) => {
          const isActive = tab.id === activeId;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={isActive}
              onClick={() => setActiveId((curr) => (curr === tab.id ? null : tab.id))}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                isActive
                  ? 'border-primary/40 bg-primary/15 text-primary'
                  : 'border-white/10 bg-white/[0.03] text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && tab.count > 0 && (
                <span className="font-mono text-[10px] opacity-70">{tab.count}</span>
              )}
            </button>
          );
        })}
      </div>
      {activeTab && (
        <div className="glass-card-subtle mt-2 rounded-xl border border-white/10 p-3">
          {activeTab.content}
        </div>
      )}
    </div>
  );
}
