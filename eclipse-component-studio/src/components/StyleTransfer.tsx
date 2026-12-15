import React from 'react';
import { Check, ClipboardText, Copy, X } from '@phosphor-icons/react';
import type { TargetState } from '../../shared/types';
import { computedStyleToCss, cssToEdits } from '../styles-css';
import { useStudio } from '../store';
import type { ComputedStyle } from '../types';
import { cx } from '../ui/primitives';

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to execCommand
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Copy computed CSS from the selected element and paste CSS declarations back onto the
 * current target. The paste parser maps normal CSS properties to semantic Tailwind edits,
 * so a style lifted from one component can be applied to another in one history step.
 */
export function StyleTransferButtons({ target, computed, disabled }: { target: TargetState; computed: ComputedStyle | undefined; disabled: boolean }) {
  const variant = useStudio((s) => s.variant);
  const applyStyleEdits = useStudio((s) => s.applyStyleEdits);
  const notify = useStudio((s) => s.notify);
  const [copied, setCopied] = React.useState(false);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [pasteText, setPasteText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const timerRef = React.useRef<number | null>(null);
  const areaRef = React.useRef<HTMLTextAreaElement | null>(null);

  React.useEffect(() => () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
  }, []);

  React.useEffect(() => {
    setCopied(false);
  }, [target.key]);

  React.useEffect(() => {
    if (dialogOpen) window.setTimeout(() => areaRef.current?.focus(), 30);
  }, [dialogOpen]);

  const copyCss = async () => {
    if (!computed) {
      notify('Select an element with a rendered style first.', 'info');
      return;
    }
    const ok = await copyText(computedStyleToCss(computed));
    if (!ok) {
      notify('Clipboard access was blocked.', 'error');
      return;
    }
    setCopied(true);
    notify('Copied CSS styles — paste onto another element to apply them.', 'success');
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1800);
  };

  const applyCss = async (raw: string) => {
    if (disabled || busy) return;
    const parsed = cssToEdits(raw, variant || undefined);
    if (parsed.edits.length === 0) {
      const first = parsed.skipped[0];
      notify(first ? `Nothing to apply — ${first.property}: ${first.reason}` : 'No CSS declarations found to apply.', 'error');
      return;
    }
    setBusy(true);
    const ok = await applyStyleEdits(parsed.edits);
    setBusy(false);
    if (!ok) return;
    const skipped = parsed.skipped.length > 0 ? ` · skipped ${parsed.skipped.length} (${parsed.skipped.slice(0, 2).map((s) => s.property).join(', ')}${parsed.skipped.length > 2 ? '…' : ''})` : '';
    notify(`Applied ${parsed.edits.length} style${parsed.edits.length === 1 ? '' : 's'}${skipped}`, 'success');
    setDialogOpen(false);
    setPasteText('');
  };

  const pasteCss = async () => {
    if (disabled) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        await applyCss(text);
        return;
      }
    } catch {
      // Clipboard read needs permission; fall back to the paste box.
    }
    setDialogOpen(true);
  };

  const buttonClass = cx(
    'inline-flex h-7 items-center gap-1.5 rounded-md border border-studio-border-soft px-2 text-[10px] font-medium text-studio-muted transition-colors',
    disabled ? 'cursor-not-allowed opacity-45' : 'hover:border-studio-border hover:bg-studio-raised hover:text-studio-text',
  );

  return (
    <>
      <div className="mt-2 flex items-center gap-1.5">
        <button type="button" onClick={() => void copyCss()} className={buttonClass} title="Copy this element's computed design CSS" aria-label="Copy CSS styles">
          {copied ? <Check size={11} className="text-studio-accent" /> : <Copy size={11} />}
          Copy CSS
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => void pasteCss()}
          className={buttonClass}
          title={disabled ? 'This element is not editable' : 'Paste CSS declarations onto this element (applies in one undo step)'}
          aria-label="Paste CSS styles"
        >
          <ClipboardText size={11} />
          Paste CSS
        </button>
        <span className="ml-auto font-mono-ui text-[9px] text-studio-dim" title="Paste uses the selected variant chip (Base unless a variant is chosen)">
          {variant || 'base'}
        </span>
      </div>

      {dialogOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button type="button" aria-label="Close paste styles" onClick={() => setDialogOpen(false)} className="absolute inset-0 cursor-default bg-black/55" />
          <div className="studio-popover ecs-fade-up relative z-10 w-[460px] max-w-full rounded-xl p-4" role="dialog" aria-modal="true" aria-label="Paste CSS styles">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[12.5px] font-semibold text-studio-text">Paste CSS styles</p>
                <p className="mt-1 text-[10.5px] leading-relaxed text-studio-muted">
                  Paste declarations from <span className="font-mono-ui text-studio-muted">Copy CSS</span> or any stylesheet, e.g. <span className="font-mono-ui">box-shadow: 0 8px 24px rgba(0,0,0,.35);</span>. They apply to the selected element at <span className="font-mono-ui text-studio-accent">{variant || 'base'}</span>.
                </p>
              </div>
              <button type="button" onClick={() => setDialogOpen(false)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-studio-muted hover:bg-studio-hover hover:text-studio-text" aria-label="Close paste styles dialog">
                <X size={14} />
              </button>
            </div>
            <textarea
              ref={areaRef}
              value={pasteText}
              onChange={(event) => setPasteText(event.target.value)}
              placeholder={'padding: 12px;\nborder-radius: 12px;\nbox-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);'}
              spellCheck={false}
              className="studio-select mt-3 h-40 w-full resize-none rounded-lg border border-studio-border bg-[#0a0c0f] p-2.5 font-mono-ui text-[10.5px] leading-relaxed text-studio-text outline-none focus:border-studio-accent/55"
              aria-label="CSS declarations to paste"
            />
            <div className="mt-3 flex items-center justify-end gap-2">
              <button type="button" onClick={() => setDialogOpen(false)} className="inline-flex h-8 items-center rounded-lg border border-studio-border bg-studio-panel px-3 text-[11px] text-studio-muted hover:text-studio-text">
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !pasteText.trim()}
                onClick={() => void applyCss(pasteText)}
                className={cx(
                  'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[11px] font-semibold transition-colors',
                  busy || !pasteText.trim() ? 'cursor-not-allowed bg-studio-raised text-studio-dim' : 'bg-studio-accent text-[#0a1300] hover:bg-[#b6ff6a]',
                )}
              >
                {busy ? 'Applying…' : 'Apply styles'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
