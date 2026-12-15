import React from 'react';
import { useStudio } from '../store';
import { ScenarioCard } from './GalleryCard';

export function ScenariosPage() {
  const scenarios = useStudio((s) => s.scenarios);
  const session = useStudio((s) => s.session);
  const componentName = useStudio((s) => s.componentName);
  const scenarioId = useStudio((s) => s.scenarioId);
  const activeEdits = session && !componentName && scenarioId ? session.totalEdits : 0;
  return (
    <div className="flex h-full min-h-0 flex-col bg-studio-bg">
      <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-studio-border-soft px-6">
        <div className="flex items-baseline gap-2">
          <h1 className="text-[14px] font-semibold text-studio-text">Scenarios</h1>
          <span className="font-mono-ui text-[10.5px] tabular-nums text-studio-dim">{scenarios.length} curated scenes</span>
        </div>
        <p className="hidden text-[11px] text-studio-dim md:block">Multi-component Eclipse compositions with labelled preview fixtures and state</p>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1560px] px-6 py-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {scenarios.map((scenario) => (
              <ScenarioCard key={scenario.id} scenario={scenario} editedCount={scenarioId === scenario.id ? activeEdits : -1} />
            ))}
          </div>
          {scenarios.length === 0 ? (
            <div className="flex min-h-[300px] items-center justify-center rounded-xl border border-dashed border-studio-border text-[12px] text-studio-muted">No scenarios are registered.</div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
