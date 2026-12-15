import React from 'react';
import { Check, Copy } from '@phosphor-icons/react';
import type { ScenarioSummary } from '../../shared/types';
import { apiUrl, prefetchComponentFile, useStudio } from '../store';
import { buildImportStatement, cvaBadge, kindLabel, propBadge, type LibraryEntry } from '../library';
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

function Thumb({ src, alt, label, hint }: { src: string; alt: string; label: string; hint?: string }) {
  const [state, setState] = React.useState<'loading' | 'loaded' | 'failed'>('loading');
  React.useEffect(() => {
    setState('loading');
  }, [src]);
  return (
    <div className="relative aspect-[16/10] w-full overflow-hidden rounded-[10px] border border-white/[0.045] bg-[#0d0f11]">
      {state !== 'failed' ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
          className={cx('absolute inset-0 h-full w-full object-contain p-2 transition-opacity duration-150', state === 'loaded' ? 'opacity-100' : 'opacity-0')}
        />
      ) : null}
      {state === 'loading' ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-6 text-center">
          <span className="font-mono-ui text-[11px] text-studio-dim">{label}</span>
          <span className="text-[10.5px] text-studio-dim/70">Rendering preview</span>
        </div>
      ) : null}
      {state === 'failed' ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/[0.035] font-mono-ui text-[11px] font-medium uppercase text-studio-muted">
            {label.split(' ')[0]?.slice(0, 2) || 'EC'}
          </span>
          <span className="font-mono-ui text-[11px] text-studio-muted">{label}</span>
          <span className="max-w-[230px] text-[10.5px] leading-relaxed text-studio-dim">{hint ?? 'Needs app context to render a preview — open to inspect live'}</span>
        </div>
      ) : null}
    </div>
  );
}

export function GalleryCard({ entry, editedCount, active }: { entry: LibraryEntry; editedCount: number; active: boolean }) {
  const openComponent = useStudio((s) => s.openComponent);
  const notify = useStudio((s) => s.notify);
  const fingerprint = useStudio((s) => s.index?.fingerprint ?? '');
  const [copied, setCopied] = React.useState(false);
  const copyTimer = React.useRef<number | null>(null);
  const prefetched = React.useRef(false);
  const isMlChart = Boolean(entry.mlFigure);
  const warmPreview = () => {
    if (prefetched.current || isMlChart) return;
    prefetched.current = true;
    prefetchComponentFile(entry.file);
  };
  React.useEffect(() => () => {
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
  }, []);
  const badge = isMlChart ? 'Python chart' : cvaBadge(entry) ?? propBadge(entry);
  const mlScenarioId = entry.mlScenarioId ?? (entry.mlFigure ? `ml/charts/${entry.mlFigure}` : null);
  const thumbUrl = isMlChart && mlScenarioId
    ? apiUrl(`/thumbnail?scenario=${encodeURIComponent(mlScenarioId)}&v=${encodeURIComponent(fingerprint)}`)
    : apiUrl(`/thumbnail?file=${encodeURIComponent(entry.file)}&name=${encodeURIComponent(entry.name)}&v=${encodeURIComponent(fingerprint)}`);
  const importLine = buildImportStatement(entry);
  const copyPayload = isMlChart ? entry.mlFigure ?? entry.name : importLine;
  const copyHint = isMlChart ? `Copy Python figure name: ${copyPayload}` : `Copy import: ${importLine}`;

  const copy = async (event: React.MouseEvent) => {
    event.stopPropagation();
    const ok = await copyText(copyPayload);
    if (!ok) {
      notify('Clipboard access was blocked by the browser.', 'error');
      return;
    }
    setCopied(true);
    notify(isMlChart ? `Copied Python figure "${copyPayload}"` : `Copied import for ${entry.name}`, 'success');
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`Open ${entry.name} in the editor`}
      onPointerEnter={warmPreview}
      onFocus={warmPreview}
      onClick={() => openComponent(entry)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openComponent(entry);
        }
      }}
      className={cx(
        'gallery-card group flex cursor-pointer flex-col rounded-xl border bg-studio-panel p-2.5 text-left outline-none transition-colors focus-visible:border-studio-accent/60 focus-visible:ring-2 focus-visible:ring-studio-accent/25',
        active ? 'border-studio-accent/35' : 'border-studio-border-soft hover:border-studio-border hover:bg-studio-raised',
      )}
    >
      <div className="relative">
        <Thumb src={thumbUrl} alt={`${entry.name} preview`} label={`${entry.name} · ${entry.file.replace('src/components/', '')}`} />
        <div className="pointer-events-none absolute inset-x-2.5 top-2.5 flex items-start justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-[rgba(10,11,13,0.72)] px-1.5 py-1 text-[10px] font-medium text-studio-muted backdrop-blur-sm">
            <span className={cx('h-1.5 w-1.5 rounded-full', isMlChart ? 'bg-studio-blue' : entry.kind === 'primitive' ? 'bg-studio-accent' : entry.kind === 'screen' ? 'bg-studio-blue' : 'bg-studio-dim')} />
            {isMlChart ? 'Python chart' : kindLabel(entry.kind)}
          </span>
          <span className="flex items-center gap-1">
            {editedCount > 0 && active ? <span className="rounded-md bg-[rgba(163,255,74,0.14)] px-1.5 py-1 text-[10px] font-medium text-studio-accent">{editedCount} edit{editedCount === 1 ? '' : 's'}</span> : null}
            {badge ? <span className="rounded-md bg-[rgba(10,11,13,0.72)] px-1.5 py-1 font-mono-ui text-[10px] text-studio-muted backdrop-blur-sm">{badge}</span> : null}
          </span>
        </div>
      </div>

      <div className="mt-3 flex min-w-0 items-start justify-between gap-2 px-0.5">
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 truncate text-[13px] font-semibold text-studio-text">
            {entry.name}
            {active && editedCount === 0 ? <span className="rounded bg-studio-raised px-1.5 py-0.5 text-[9.5px] font-medium text-studio-dim">open</span> : null}
          </h3>
          <p className="mt-0.5 truncate text-[11.5px] text-studio-muted" title={entry.description}>{entry.description}</p>
        </div>
        <button
          type="button"
          onClick={(event) => void copy(event)}
          title={copyHint}
          aria-label={isMlChart ? `Copy Python figure name for ${entry.name}` : `Copy import for ${entry.name}`}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-studio-border-soft text-studio-dim transition-colors hover:border-studio-border hover:bg-studio-raised hover:text-studio-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-studio-accent/50"
        >
          {copied ? <Check size={14} className="text-studio-accent" /> : <Copy size={14} />}
        </button>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 px-0.5">
        <span className="truncate font-mono-ui text-[10px] text-studio-dim" title={isMlChart ? `${entry.file} · ${entry.mlFigure}` : `${entry.file}:${entry.line}`}>
          {isMlChart ? `${entry.file} · ${entry.mlFigure}` : entry.file.replace('src/components/', '')}
        </span>
        <span className="shrink-0 font-mono-ui text-[10px] tabular-nums text-studio-dim" title={isMlChart ? 'Computed by the Python ML Figure Kit' : 'JSX usages counted across src/'}>
          {isMlChart ? 'Python computed' : `${entry.usageCount}× used`}
        </span>
      </div>
    </article>
  );
}

export function ScenarioCard({ scenario, editedCount }: { scenario: ScenarioSummary; editedCount: number }) {
  const requestScenario = useStudio((s) => s.requestScenario);
  const activeScenario = useStudio((s) => (s.componentName ? null : s.scenarioId));
  const active = activeScenario === scenario.id && editedCount >= 0;
  const fingerprint = useStudio((s) => s.index?.fingerprint ?? '');
  const thumbUrl = apiUrl(`/thumbnail?scenario=${encodeURIComponent(scenario.id)}&v=${encodeURIComponent(fingerprint)}`);
  const current = activeScenario === scenario.id;
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`Open scenario ${scenario.title}`}
      onClick={() => requestScenario(scenario.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          requestScenario(scenario.id);
        }
      }}
      className={cx(
        'gallery-card group flex cursor-pointer flex-col rounded-xl border bg-studio-panel p-2.5 text-left outline-none transition-colors focus-visible:border-studio-accent/60 focus-visible:ring-2 focus-visible:ring-studio-accent/25',
        current && active ? 'border-studio-accent/35' : 'border-studio-border-soft hover:border-studio-border hover:bg-studio-raised',
      )}
    >
      <div className="relative">
        <Thumb src={thumbUrl} alt={`${scenario.title} preview`} label={scenario.title} hint="Scenario preview is not available yet — open to view it live" />
        <div className="pointer-events-none absolute inset-x-2.5 top-2.5 flex items-start justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-[rgba(10,11,13,0.72)] px-1.5 py-1 text-[10px] font-medium text-studio-muted backdrop-blur-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-studio-accent" />
            Scenario
          </span>
          {current && editedCount > 0 ? <span className="rounded-md bg-[rgba(163,255,74,0.14)] px-1.5 py-1 text-[10px] font-medium text-studio-accent">{editedCount} edit{editedCount === 1 ? '' : 's'}</span> : null}
        </div>
      </div>
      <div className="mt-3 min-w-0 px-0.5">
        <h3 className="truncate text-[13px] font-semibold text-studio-text">{scenario.title}</h3>
        <p className="mt-0.5 line-clamp-1 text-[11.5px] text-studio-muted" title={scenario.description}>{scenario.description}</p>
      </div>
      <div className="mt-2 flex flex-wrap gap-1 px-0.5">
        {scenario.components.slice(0, 4).map((name) => (
          <span key={name} className="rounded border border-studio-border-soft bg-studio-bg px-1.5 py-0.5 text-[10px] text-studio-dim">
            {name}
          </span>
        ))}
        {scenario.components.length > 4 ? <span className="px-1 text-[10px] text-studio-dim">+{scenario.components.length - 4}</span> : null}
      </div>
    </article>
  );
}
