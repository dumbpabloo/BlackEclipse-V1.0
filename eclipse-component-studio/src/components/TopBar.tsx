import React from 'react';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  CornersOut,
  GridFour,
  Hand,
  CursorClick,
  Moon,
  Sun,
  CaretDown,
} from '@phosphor-icons/react';
import { activeTarget, useStudio } from '../store';
import { Badge, IconButton, Segmented, cx } from '../ui/primitives';

export function BrandMark() {
  return (
    <div className="relative flex h-8 w-8 shrink-0 items-center justify-center">
      <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden>
        <defs>
          <linearGradient id="ecs-ring" x1="3" y1="3" x2="27" y2="27" gradientUnits="userSpaceOnUse">
            <stop stopColor="#c8ff86" />
            <stop offset="0.55" stopColor="#a3ff4a" />
            <stop offset="1" stopColor="#4f8cff" />
          </linearGradient>
        </defs>
        <circle cx="15" cy="15" r="10.5" fill="none" stroke="url(#ecs-ring)" strokeWidth="2.4" strokeDasharray="49 17" strokeLinecap="round" transform="rotate(-52 15 15)" />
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
  const active = activeTarget(session);
  const scenario = scenarios.find((s) => s.id === scenarioId);
  const totalEdits = session?.totalEdits ?? 0;
  const status = session?.handoff.changeSet.status ?? 'clean';
  const canCopy = Boolean(session) && totalEdits > 0 && status !== 'blocked';
  const statusTone = status === 'blocked' ? 'red' : status === 'needs-review' ? 'amber' : 'accent';
  const statusLabel = totalEdits === 0 ? 'No changes' : status === 'blocked' ? 'Blocked' : status === 'needs-review' ? 'Review' : 'Ready';

  return (
    <header className="relative z-30 flex h-[54px] shrink-0 items-center gap-3 border-b border-studio-border bg-studio-panel px-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <BrandMark />
        <div className="min-w-0 leading-tight">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13px] font-semibold text-studio-text">Eclipse Component Studio</span>
            <span className="hidden items-center gap-1 rounded-md border border-studio-border bg-studio-raised px-1.5 py-0.5 text-[9.5px] font-medium text-studio-muted xl:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-studio-accent" />
              Read-only
            </span>
          </div>
          <div className="hidden truncate text-[10.5px] text-studio-dim md:block">
            {scenario ? scenario.title : 'Visual inspector for Black Eclipse UI'}
            {index ? <span className="font-mono-ui"> · {index.baseRevision} · {index.tsxFiles} TSX</span> : null}
          </div>
        </div>
      </div>

      <div className="mx-auto flex min-w-0 items-center gap-1.5">
        <Segmented
          ariaLabel="Canvas theme"
          value={theme}
          onChange={setTheme}
          options={[
            { value: 'dark', label: 'Dark', icon: <Moon size={12} /> },
            { value: 'light', label: 'Light', icon: <Sun size={12} /> },
          ]}
        />

        <div className="relative hidden sm:block">
          <select
            aria-label="Canvas width"
            value={width}
            onChange={(event) => setWidth(Number(event.target.value))}
            className="studio-select h-8 rounded-lg border border-studio-border bg-studio-panel pl-2.5 text-[11px] text-studio-text outline-none hover:border-studio-border focus:border-studio-accent/50"
          >
            <option value={390}>390 px · phone</option>
            <option value={768}>768 px · tablet</option>
            <option value={1024}>1024 px · laptop</option>
            <option value={1180}>1180 px · desktop</option>
            <option value={1440}>1440 px · wide</option>
          </select>
        </div>
        <IconButton title={fit ? 'Fit to window is on' : 'Fit to window is off'} active={fit} onClick={() => setFit(!fit)}>
          <CornersOut size={15} />
        </IconButton>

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

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <div className="mr-1 hidden items-center gap-1 text-[10px] text-studio-dim 2xl:flex">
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
            canCopy ? 'bg-studio-accent text-studio-accent-ink hover:bg-[#b6ff6a]' : 'cursor-not-allowed bg-studio-raised text-studio-dim',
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
