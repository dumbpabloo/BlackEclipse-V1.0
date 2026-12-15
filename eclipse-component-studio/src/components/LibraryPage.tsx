import React from 'react';
import { ArrowClockwise, MagnifyingGlass, Shuffle } from '@phosphor-icons/react';
import { useStudio } from '../store';
import { buildLibrary, filterLibrary, GROUP_CHIP, GROUP_ORDER } from '../library';
import type { LibrarySort, LibrarySource } from '../types';
import { GalleryCard } from './GalleryCard';
import { Spinner, cx } from '../ui/primitives';

export function LibraryPage() {
  const components = useStudio((s) => s.components);
  const libraryQuery = useStudio((s) => s.libraryQuery);
  const librarySection = useStudio((s) => s.librarySection);
  const librarySource = useStudio((s) => s.librarySource);
  const librarySort = useStudio((s) => s.librarySort);
  const thumbnailMode = useStudio((s) => s.thumbnailMode);
  const updateLibrary = useStudio((s) => s.updateLibrary);
  const openRandomComponent = useStudio((s) => s.openRandomComponent);
  const session = useStudio((s) => s.session);
  const componentName = useStudio((s) => s.componentName);
  const componentFile = useStudio((s) => s.componentFile);
  const scenarioId = useStudio((s) => s.scenarioId);

  const all = React.useMemo(() => buildLibrary(components), [components]);
  const counts = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of all) map.set(entry.group, (map.get(entry.group) ?? 0) + 1);
    return map;
  }, [all]);
  const filtered = React.useMemo(
    () => filterLibrary(all, { query: libraryQuery, section: librarySection, source: librarySource, sort: librarySort }),
    [all, libraryQuery, librarySection, librarySource, librarySort],
  );
  // The full filtered catalogue is rendered on the page. Cards use CSS containment and
  // lazy images so all 854 entries stay scrolled/rendered without mounting 854 iframes.
  const visible = filtered;
  const hasFilters = Boolean(libraryQuery.trim()) || librarySection !== 'All' || librarySource !== 'all';
  const filteredBySource = React.useMemo(() => {
    const base = filterLibrary(all, { query: '', section: 'All', source: 'all', sort: 'popular' });
    return base;
  }, [all]);
  const sourceCounts: Record<LibrarySource, number> = React.useMemo(() => ({
    all: filteredBySource.length,
    cva: filteredBySource.filter((e) => e.hasCva).length,
    inferred: filteredBySource.filter((e) => e.propsInferred && e.props.length > 0).length,
    open: filteredBySource.filter((e) => !e.propsInferred).length,
  }), [filteredBySource]);

  const clearFilters = () => updateLibrary({ libraryQuery: '', librarySection: 'All', librarySource: 'all' });

  return (
    <div className="flex h-full min-h-0 flex-col bg-studio-bg">
      <header className="flex h-16 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-studio-border-soft px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-baseline gap-2">
            <h1 className="text-[14px] font-semibold text-studio-text">Library</h1>
            <span className="font-mono-ui text-[10.5px] tabular-nums text-studio-dim">{filtered.length} of {all.length}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[10.5px] text-studio-dim">
              Section
              <select
                aria-label="Section filter"
                value={librarySection}
                onChange={(event) => updateLibrary({ librarySection: event.target.value })}
                className="studio-select h-8 rounded-lg border border-studio-border-soft bg-studio-panel pl-2.5 text-[11px] text-studio-text outline-none transition-colors hover:border-studio-border focus:border-studio-accent/50"
              >
                <option value="All">All components</option>
                {GROUP_ORDER.filter((group) => counts.get(group)).map((group) => (
                  <option key={group} value={group}>{GROUP_CHIP[group] ?? group} ({counts.get(group)})</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[10.5px] text-studio-dim">
              Source
              <select
                aria-label="Source filter"
                value={librarySource}
                onChange={(event) => updateLibrary({ librarySource: event.target.value as LibrarySource })}
                className="studio-select h-8 rounded-lg border border-studio-border-soft bg-studio-panel pl-2.5 text-[11px] text-studio-text outline-none transition-colors hover:border-studio-border focus:border-studio-accent/50"
              >
                <option value="all">All sources ({sourceCounts.all})</option>
                <option value="cva">cva variants ({sourceCounts.cva})</option>
                <option value="inferred">Auto props ({sourceCounts.inferred})</option>
                <option value="open">Open contract ({sourceCounts.open})</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-[10.5px] text-studio-dim">
              Sort
              <select
                aria-label="Sort components"
                value={librarySort}
                onChange={(event) => updateLibrary({ librarySort: event.target.value as LibrarySort })}
                className="studio-select h-8 rounded-lg border border-studio-border-soft bg-studio-panel pl-2.5 text-[11px] text-studio-text outline-none transition-colors hover:border-studio-border focus:border-studio-accent/50"
              >
                <option value="popular">Most used</option>
                <option value="name">Name A–Z</option>
                <option value="category">Category</option>
              </select>
            </label>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {libraryQuery.trim() ? (
            <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-studio-border-soft bg-studio-panel px-2.5 text-[10.5px] text-studio-muted">
              <MagnifyingGlass size={12} />
              “{libraryQuery.trim()}”
            </span>
          ) : null}
          <button
            type="button"
            onClick={openRandomComponent}
            title="Open a random Eclipse component in the editor"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-studio-border bg-studio-panel px-2.5 text-[10.5px] font-medium text-studio-muted transition-colors hover:border-studio-accent/30 hover:text-studio-text"
          >
            <Shuffle size={12} />
            Random
          </button>
          <span
            className={cx('inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[10.5px]', thumbnailMode === 'playwright' ? 'border-studio-border-soft text-studio-muted' : 'border-[rgba(255,200,87,0.22)] text-studio-amber')}
            title={thumbnailMode === 'playwright' ? 'Card images are rendered from the real preview harness and cached' : 'Preview images are unavailable; cards show source tiles until opened'}
          >
            <span className={cx('h-1.5 w-1.5 rounded-full', thumbnailMode === 'playwright' ? 'bg-studio-accent' : 'bg-studio-amber')} />
            {thumbnailMode === 'playwright' ? 'Live previews' : 'Source tiles'}
          </span>
        </div>
      </header>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1560px] px-6 py-5">
          {thumbnailMode === 'unavailable' ? (

            <div className="mb-4 rounded-lg border border-[rgba(255,200,87,0.22)] bg-[rgba(255,200,87,0.05)] px-3 py-2.5 text-[11px] leading-relaxed text-[#ffe1a6]">
              Preview images are not available in this environment. Cards show source tiles; open any card to render it live in the editor.
            </div>
          ) : null}

          {hasFilters ? (
            <div className="mb-4 flex items-center justify-between gap-3">
              <p className="text-[11px] text-studio-dim">
                Showing {visible.length} of {filtered.length} matching component{filtered.length === 1 ? '' : 's'}
                {librarySection !== 'All' ? ` in ${GROUP_CHIP[librarySection] ?? librarySection}` : ''}
              </p>
              <button type="button" onClick={clearFilters} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-studio-border-soft px-2.5 text-[11px] text-studio-muted transition-colors hover:bg-studio-panel hover:text-studio-text">
                <ArrowClockwise size={12} />
                Clear filters
              </button>
            </div>
          ) : null}

          {visible.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" data-library-grid>
              {visible.map((entry) => {
                const isActive = entry.mlFigure
                  ? !componentName && scenarioId === (entry.mlScenarioId ?? `ml/charts/${entry.mlFigure}`)
                  : componentName === entry.name && componentFile === entry.file;
                return <GalleryCard key={entry.key} entry={entry} active={isActive} editedCount={isActive && session ? session.totalEdits : 0} />;
              })}
            </div>
          ) : (
            <div className="flex min-h-[340px] flex-col items-center justify-center rounded-xl border border-dashed border-studio-border px-6 text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-studio-border bg-studio-panel text-studio-muted">
                <MagnifyingGlass size={18} />
              </div>
              <p className="text-[12.5px] font-medium text-studio-text">No components match these filters</p>
              <p className="mt-1 max-w-[320px] text-[11px] leading-relaxed text-studio-muted">Try a shorter name, another category, or clear the source filter.</p>
              <button type="button" onClick={clearFilters} className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-lg border border-studio-border bg-studio-panel px-3 text-[11.5px] font-medium text-studio-text transition-colors hover:bg-studio-raised">
                Clear filters
              </button>
            </div>
          )}

          {filtered.length > 0 ? (
            <p className="mt-6 pb-2 text-center text-[10.5px] text-studio-dim">All {filtered.length} component{filtered.length === 1 ? '' : 's'} shown</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
