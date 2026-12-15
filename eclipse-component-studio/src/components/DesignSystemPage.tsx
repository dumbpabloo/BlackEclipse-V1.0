import React from 'react';
import { useStudio } from '../store';

export function DesignSystemPage() {
  const index = useStudio((s) => s.index);
  if (!index) {
    return <div className="p-6 text-[12px] text-studio-muted">No project index loaded.</div>;
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-studio-bg">
      <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-studio-border-soft px-6">
        <div className="flex items-baseline gap-2">
          <h1 className="text-[14px] font-semibold text-studio-text">Design system</h1>
          <span className="font-mono-ui text-[10.5px] tabular-nums text-studio-dim">{index.colorTokens.length} color tokens · {index.recipes.length} glass recipes</span>
        </div>
        <p className="hidden text-[11px] text-studio-dim md:block">Parsed read-only from <span className="font-mono-ui text-studio-muted">src/app/globals.css</span></p>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-[1560px] gap-5 px-6 py-5 xl:grid-cols-[1.15fr_1fr]">
          <section className="rounded-xl border border-studio-border-soft bg-studio-panel p-5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-[12.5px] font-semibold text-studio-text">Semantic colors</h2>
              <span className="text-[10.5px] text-studio-dim">Active theme values</span>
            </div>
            <div className="mt-4 grid gap-x-6 gap-y-1 sm:grid-cols-2">
              {index.colorTokens.map((token) => (
                <div key={token.name} className="flex h-10 items-center gap-3 rounded-lg px-1.5 hover:bg-studio-raised" title={`--${token.name}: ${token.value}`}>
                  <span className="h-6 w-6 shrink-0 rounded-md border border-white/15" style={{ background: token.value || 'transparent' }} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11.5px] font-medium text-studio-text">{token.label}</p>
                    <p className="truncate font-mono-ui text-[10px] text-studio-dim">--{token.name}</p>
                  </div>
                  <span className="max-w-[112px] shrink-0 truncate font-mono-ui text-[10px] text-studio-muted">{token.value}</span>
                </div>
              ))}
            </div>
          </section>

          <div className="space-y-5">
            <section className="rounded-xl border border-studio-border-soft bg-studio-panel p-5">
              <h2 className="text-[12.5px] font-semibold text-studio-text">Scale</h2>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-studio-border-soft bg-studio-bg px-3 py-3">
                  <p className="font-mono-ui text-[18px] font-medium tabular-nums text-studio-text">{index.spacingPx}px</p>
                  <p className="mt-0.5 text-[10.5px] text-studio-dim">Spacing unit · 1 step</p>
                </div>
                <div className="rounded-lg border border-studio-border-soft bg-studio-bg px-3 py-3">
                  <p className="font-mono-ui text-[18px] font-medium tabular-nums text-studio-text">{index.radiusPx}px</p>
                  <p className="mt-0.5 text-[10.5px] text-studio-dim">Base radius · rounded-lg</p>
                </div>
              </div>
            </section>

            <section className="rounded-xl border border-studio-border-soft bg-studio-panel p-5">
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-[12.5px] font-semibold text-studio-text">Frosted-glass recipes</h2>
                <span className="text-[10.5px] text-studio-dim">{index.recipes.length} tiers</span>
              </div>
              <div className="mt-3 space-y-2">
                {index.recipes.map((recipe) => (
                  <div key={recipe.name} className="rounded-lg border border-studio-border-soft bg-studio-bg px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-ui text-[11px] font-medium text-studio-text">{recipe.name}</span>
                      <span className="font-mono-ui text-[10px] text-studio-dim">line {recipe.line}</span>
                    </div>
                    <p className="mt-0.5 text-[10.5px] text-studio-muted">{recipe.tier}</p>
                    <p className="mt-1.5 font-mono-ui text-[10px] leading-relaxed text-studio-dim">{recipe.blur || 'no blur'}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
