import React from 'react';
import { Check, Code, Copy, Warning, X } from '@phosphor-icons/react';
import { useStudio } from '../store';
import { Badge, Spinner, cx } from '../ui/primitives';

function statusTone(status: string): 'accent' | 'amber' | 'red' | 'neutral' {
  if (status === 'ready') return 'accent';
  if (status === 'needs-review') return 'amber';
  if (status === 'blocked') return 'red';
  return 'neutral';
}

function statusLabel(status: string): string {
  if (status === 'ready') return 'Ready for OpenCode';
  if (status === 'needs-review') return 'Needs review';
  if (status === 'blocked') return 'Blocked';
  return 'No changes';
}

export function ChangesDrawer() {
  const open = useStudio((s) => s.changesOpen);
  const session = useStudio((s) => s.session);
  const copied = useStudio((s) => s.copied);
  const setOpen = useStudio((s) => s.setChangesOpen);
  const copyHandoff = useStudio((s) => s.copyHandoff);
  const [tab, setTab] = React.useState<'handoff' | 'diff'>('handoff');

  React.useEffect(() => {
    if (open) setTab('handoff');
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  if (!open) return null;
  const changeSet = session?.handoff.changeSet;
  const status = changeSet?.status ?? 'clean';
  const editedTargets = session?.targets.filter((target) => target.edits.length > 0) ?? [];
  const canCopy = Boolean(session) && status !== 'blocked' && status !== 'clean' && (changeSet?.fileCount ?? 0) > 0;
  const diffText = changeSet?.files.map((file) => `# ${file.file}\n${file.diff.trim()}`).join('\n\n') ?? '';
  const copyText = tab === 'handoff' ? session?.handoff.markdown ?? '' : diffText;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button type="button" aria-label="Close changes" onClick={() => setOpen(false)} className="absolute inset-0 cursor-default bg-black/55 backdrop-blur-[2px]" />
      <section className="ecs-slide-in studio-popover relative z-10 flex h-full w-[590px] max-w-[94vw] flex-col border-y-0 border-r-0" role="dialog" aria-modal="true" aria-label="Changes and OpenCode handoff">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-studio-border-soft px-5 py-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-[15px] font-semibold text-studio-text">Changes</h2>
              <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-studio-muted">
              {editedTargets.length > 0
                ? `${editedTargets.length} edited target${editedTargets.length === 1 ? '' : 's'} · ${changeSet?.fileCount ?? 0} file${changeSet?.fileCount === 1 ? '' : 's'} · ${changeSet?.warnings ?? 0} warning${changeSet?.warnings === 1 ? '' : 's'} · ${changeSet?.errors ?? 0} error${changeSet?.errors === 1 ? '' : 's'}`
                : 'Nothing to hand off yet. Select an element and change a property.'}
            </p>
          </div>
          <button type="button" onClick={() => setOpen(false)} className="flex h-8 w-8 items-center justify-center rounded-lg text-studio-muted transition-colors hover:bg-studio-hover hover:text-studio-text" aria-label="Close changes">
            <X size={16} />
          </button>
        </header>

        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-studio-border-soft px-5 py-2.5">
          <div className="inline-flex items-center gap-0.5 rounded-lg border border-studio-border bg-studio-panel p-0.5">
            {(
              [
                ['handoff', 'OpenCode handoff'],
                ['diff', 'Unified diff'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={cx('inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium transition-colors', tab === id ? 'bg-studio-raised text-studio-text' : 'text-studio-muted hover:text-studio-text')}
              >
                {id === 'handoff' ? <Code size={12} /> : <Copy size={12} />}
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            {!copied ? (
              <button
                type="button"
                disabled={!canCopy}
                onClick={() => void copyHandoff(copyText)}
                className={cx(
                  'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[11px] font-semibold transition-colors',
                  canCopy ? 'bg-studio-accent text-[#0a1300] hover:bg-[#b6ff6a]' : 'cursor-not-allowed bg-studio-raised text-studio-dim',
                )}
                title={status === 'blocked' ? 'Resolve blocking guardrail errors first' : !canCopy ? 'Make an edit first' : 'Copy to clipboard'}
              >
                <Copy size={13} />
                Copy for OpenCode
              </button>
            ) : (
              <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[rgba(163,255,74,0.3)] bg-[rgba(163,255,74,0.10)] px-3 text-[11px] font-semibold text-studio-accent">
                <Check size={13} />
                Copied
              </span>
            )}
          </div>
        </div>

        {editedTargets.length > 0 ? (
          <div className="shrink-0 border-b border-studio-border-soft px-5 py-3">
            <div className="scroll-thin flex max-h-[132px] flex-col gap-1.5 overflow-y-auto">
              {editedTargets.map((target) => (
                <div key={target.key} className="flex items-start gap-2.5 rounded-lg border border-studio-border-soft bg-studio-panel px-3 py-2">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-studio-border bg-studio-raised font-mono-ui text-[9.5px] text-studio-accent">{target.edits.length}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[11px] font-medium text-studio-text">{target.info.displayName ?? target.info.componentName ?? target.info.tag}</span>
                      <span className="font-mono-ui text-[9.5px] text-studio-dim">{target.info.file.replace('src/components/', '')}:{target.info.line}</span>
                      <span className="text-[10px] text-studio-dim">· {target.info.siteSummary}</span>
                    </div>
                    <p className="mt-0.5 text-[10.5px] leading-relaxed text-studio-muted">{target.changeSummary.join(' · ')}</p>
                    {target.issues.filter((issue) => issue.severity !== 'info').length > 0 ? (
                      <div className="mt-1.5 space-y-1">
                        {target.issues
                          .filter((issue) => issue.severity !== 'info')
                          .map((issue, index) => (
                            <p key={index} className={cx('flex items-start gap-1.5 text-[10px] leading-relaxed', issue.severity === 'error' ? 'text-studio-red' : 'text-studio-amber')}>
                              <Warning size={11} className="mt-0.5 shrink-0" />
                              <span>{issue.message}</span>
                            </p>
                          ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {status === 'blocked' ? (
          <div className="mx-5 mt-3 flex shrink-0 items-start gap-2 rounded-lg border border-[rgba(255,107,107,0.28)] bg-[rgba(255,107,107,0.08)] px-3 py-2.5 text-[11px] leading-relaxed text-[#ffc2c2]">
            <Warning size={14} className="mt-0.5 shrink-0" />
            <span>Copying is disabled while a guardrail error is unresolved. Remove the flagged utility or choose a compliant value; warnings alone allow copy and are recorded in the handoff.</span>
          </div>
        ) : null}

        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-5">
          {editedTargets.length === 0 ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-2xl border border-dashed border-studio-border px-8 text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-studio-border bg-studio-panel text-studio-muted">
                <Code size={19} />
              </div>
              <p className="text-[12px] font-medium text-studio-text">Your handoff will appear here</p>
              <p className="mt-1 max-w-[330px] text-[11px] leading-relaxed text-studio-muted">
                Edit a component on the canvas, then return here to review the exact class-string replacements, preconditions, and verification steps for OpenCode.
              </p>
            </div>
          ) : tab === 'handoff' ? (
            <pre className="handoff-pre rounded-2xl border border-studio-border-soft bg-[#090b0e] p-4 text-[#c9d0da]">{session?.handoff.markdown}</pre>
          ) : diffText ? (
            <pre className="handoff-pre rounded-2xl border border-studio-border-soft bg-[#090b0e] p-4 text-[#c9d0da]">{diffText}</pre>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border border-studio-border-soft bg-studio-panel px-4 py-5 text-[11px] text-studio-muted">
              <Spinner size={13} /> Compiling the diff…
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-studio-border-soft px-5 py-3 text-[10.5px] text-studio-dim">
          <span className="inline-flex items-center gap-1.5">
            <Check size={12} className="text-studio-accent" />
            No files were modified in the Eclipse checkout
          </span>
          <span className="font-mono-ui text-[9.5px]">handoff · read-only index</span>
        </footer>
      </section>
    </div>
  );
}
