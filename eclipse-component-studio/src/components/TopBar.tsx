import React from 'react';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowLeft,
  CaretDown,
  CornersOut,
  CursorClick,
  GridFour,
  Hand,
  ListBullets,
  Moon,
  Shuffle,
  Sun,
  Trash,
} from '@phosphor-icons/react';
import { activeTarget, useStudio } from '../store';
import { Badge, IconButton, Segmented, cx } from '../ui/primitives';

export function BrandMark({ spin = false }: { spin?: boolean }) {
  return (
    <div className="relative flex h-8 w-8 shrink-0 items-center justify-center">
      <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden className={spin ? 'brand-mark-spin' : undefined}>
        <circle cx="15" cy="15" r="10.5" fill="none" stroke="#a3ff4a" strokeWidth="2.4" strokeDasharray="49 17" strokeLinecap="round" transform="rotate(-52 15 15)" />
        <circle cx="15" cy="15" r="4.2" fill="#0b0d10" stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
        <circle cx="22.2" cy="8.2" r="2.1" fill="#a3ff4a" />
      </svg>
    </div>
  );
}

export function TopBar() {
  const index = useStudio((s) => s.index);
  const scenarios = useStudio((s) => s.scenarios);
  const scenarioId = useStudio((s) => s.scenarioId);
  const componentName = useStudio((s) => s.componentName);
  const session = useStudio((s) => s.session);
  const theme = useStudio((s) => s.theme);
  const width = useStudio((s) => s.width);
  const fit = useStudio((s) => s.fit);
  const mode = useStudio((s) => s.mode);
  const checkerboard = useStudio((s) => s.checkerboard);
  const changesOpen = useStudio((s) => s.changesOpen);
  const setTheme = useStudio((s) => s.setTheme);
  const setWidth = useStudio((s) => s.setWidth);
  const setFit = useStudio((s) => s.setFit);
  const setMode = useStudio((s) => s.setMode);
  const toggleCheckerboard = useStudio((s) => s.toggleCheckerboard);
  const undo = useStudio((s) => s.undo);
  const redo = useStudio((s) => s.redo);
  const setChangesOpen = useStudio((s) => s.setChangesOpen);
  const openRandomComponent = useStudio((s) => s.openRandomComponent);
  const resetAllEdits = useStudio((s) => s.resetAllEdits);
  const editorReturnView = useStudio((s) => s.editorReturnView);
  const backToView = useStudio((s) => s.backToView);
  const layersOpen = useStudio((s) => s.layersOpen);
  const setLayersOpen = useStudio((s) => s.setLayersOpen);
  const layerCount = useStudio((s) => s.layers.length);
  const active = activeTarget(session);
  const scenario = scenarios.find((s) => s.id === scenarioId);
  const returnLabel = editorReturnView === 'scenarios' ? 'Scenarios' : 'Library';
  const totalEdits = session?.totalEdits ?? 0;
  const status = session?.handoff.changeSet.status ?? 'clean';
  const canCopy = Boolean(session) && totalEdits > 0 && status !== 'blocked';
  const statusTone = status === 'blocked' ? 'red' : status === 'needs-review' ? 'amber' : 'accent';
  const statusLabel = totalEdits === 0 ? 'No changes' : status === 'blocked' ? 'Blocked' : status === 'needs-review' ? 'Review' : 'Ready';

  return (
    <header className="relative z-30 grid h-[54px] shrink-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 border-b border-studio-border bg-studio-panel px-2">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => backToView(editorReturnView)}
          title={`Back to ${returnLabel}`}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-studio-border-soft bg-studio-panel px-2 text-[11px] font-medium text-studio-muted transition-colors hover:border-studio-border hover:bg-studio-raised hover:text-studio-text"
        >
          <ArrowLeft size={14} />
          <span className="hidden min-[1500px]:inline">{returnLabel}</span>
        </button>
        <span className="hidden h-5 w-px shrink-0 bg-studio-border sm:block" />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-[13px] font-semibold text-studio-text">{componentName ?? scenario?.title ?? 'Editor'}</span>
            <span className="hidden shrink-0 items-center rounded-md border border-studio-border bg-studio-panel px-1.5 py-0.5 text-[10px] font-medium text-studio-muted xl:inline-flex">
              {componentName ? 'Component editor' : 'Scenario editor'}
            </span>
          </div>
          <div className="hidden truncate text-[10.5px] text-studio-dim md:block">
            {componentName ? 'Mounted live from Eclipse source' : 'Curated preview fixture · not live data'}
            {index ? <span className="font-mono-ui"> · {index.baseRevision} · {index.tsxFiles} TSX</span> : null}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setLayersOpen(!layersOpen)}
          aria-pressed={layersOpen}
          title="Show anchored layers on this canvas"
          className={cx(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition-colors',
            layersOpen ? 'border-studio-border bg-studio-raised text-studio-text' : 'border-transparent text-studio-muted hover:bg-studio-panel hover:text-studio-text',
          )}
        >
          <ListBullets size={14} />
          <span className="hidden xl:inline">Layers</span>
          <span className="font-mono-ui text-[10px] tabular-nums text-studio-dim">{layerCount}</span>
        </button>
        <IconButton title="Open a random component" onClick={openRandomComponent}>
          <Shuffle size={15} />
        </IconButton>
      </div>

      <div className="flex shrink-0 items-center justify-center gap-1.5">
        <Segmented
          ariaLabel="Canvas theme"
          value={theme}
          onChange={setTheme}
          options={[
            { value: 'dark', label: 'Dark', icon: <Moon size={12} /> },
            { value: 'light', label: 'Light', icon: <Sun size={12} /> },
          ]}
        />

        <div className="relative hidden min-[1320px]:block">
          <select
            aria-label="Canvas width"
            value={width}
            onChange={(event) => setWidth(Number(event.target.value))}
            className="studio-select h-8 w-[124px] rounded-lg border border-studio-border bg-studio-panel pl-2 text-[10.5px] text-studio-text outline-none hover:border-studio-border focus:border-studio-accent/50"
          >
            <option value={390}>390 px · phone</option>
            <option value={768}>768 px · tablet</option>
            <option value={1024}>1024 px · laptop</option>
            <option value={1180}>1180 px · desktop</option>
            <option value={1440}>1440 px · wide</option>
          </select>
        </div>
        <span className="hidden min-[1320px]:inline-flex">
          <IconButton title={fit ? 'Fit to window is on' : 'Fit to window is off'} active={fit} onClick={() => setFit(!fit)}>
            <CornersOut size={15} />
          </IconButton>
        </span>

        <div className="mx-1 hidden h-5 w-px bg-studio-border lg:block" />

        <Segmented
          ariaLabel="Pointer mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'inspect', label: 'Inspect', icon: <CursorClick size={12} />, title: 'Click elements to select them' },
            { value: 'interact', label: 'Interact', icon: <Hand size={12} />, title: 'Use controls in the preview without selecting' },
          ]}
        />
        <IconButton title={checkerboard ? 'Hide checkerboard backdrop' : 'Show checkerboard backdrop to verify glass blur'} active={checkerboard} onClick={toggleCheckerboard}>
          <GridFour size={15} />
        </IconButton>
      </div>

      <div className="flex shrink-0 items-center justify-self-end gap-1.5">
        <div className="mr-1 hidden items-center gap-1 text-[10px] text-studio-dim min-[1700px]:flex">
          {active?.edits.length ? (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-studio-accent" />
              <span>selected target has {active.edits.length} edit{active.edits.length === 1 ? '' : 's'}</span>
            </>
          ) : (
            <span>Click a component to begin</span>
          )}
        </div>
        <IconButton title={session?.canUndo ? `Undo ${session.undoLabel ?? ''}` : 'Nothing to undo'} disabled={!session?.canUndo} onClick={() => void undo()}>
          <ArrowCounterClockwise size={15} />
        </IconButton>
        <IconButton title={session?.canRedo ? `Redo ${session.redoLabel ?? ''}` : 'Nothing to redo'} disabled={!session?.canRedo} onClick={() => void redo()}>
          <ArrowClockwise size={15} />
        </IconButton>
        <IconButton title={totalEdits > 0 ? 'Reset all edits in this preview' : 'No edits to reset'} disabled={totalEdits === 0} onClick={() => void resetAllEdits()}>
          <Trash size={15} />
        </IconButton>

        <button
          type="button"
          onClick={() => setChangesOpen(!changesOpen)}
          className={cx(
            'inline-flex h-8 items-center gap-2 rounded-lg border px-2.5 text-[11px] font-medium transition-colors',
            changesOpen ? 'border-studio-border bg-studio-raised text-studio-text' : 'border-studio-border bg-studio-panel text-studio-muted hover:bg-studio-hover hover:text-studio-text',
          )}
        >
          Changes
          <span
            className={cx(
              'inline-flex min-w-[17px] items-center justify-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold leading-none',
              totalEdits === 0 ? 'bg-studio-raised text-studio-dim' : statusTone === 'red' ? 'bg-[rgba(255,107,107,0.16)] text-studio-red' : statusTone === 'amber' ? 'bg-[rgba(255,200,87,0.16)] text-studio-amber' : 'bg-[rgba(163,255,74,0.16)] text-studio-accent',
            )}
          >
            {totalEdits}
          </span>
        </button>

        <button
          type="button"
          disabled={!canCopy}
          onClick={() => setChangesOpen(true)}
          className={cx(
            'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[11px] font-semibold transition-colors',
            canCopy ? 'bg-studio-accent text-[#0a1300] hover:bg-[#b6ff6a]' : 'cursor-not-allowed bg-studio-raised text-studio-dim',
          )}
          title={canCopy ? 'Review and copy the OpenCode handoff' : status === 'blocked' ? 'Resolve blocking guardrail errors first' : 'Make an edit first'}
        >
          Review &amp; copy
          <CaretDown size={11} weight="bold" />
        </button>
      </div>
    </header>
  );
}
