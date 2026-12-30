'use client';

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Star, X } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n/use-t';
import {
  commandArgHint,
  isCommandAvailable,
  type CommandSpec,
} from '@/lib/harness/commands/command-registry';
import {
  buildCommandPalette,
  type CommandPaletteSection,
} from '@/lib/harness/commands/command-palette-model';
import { useCommandMemory, toggleCommandFavorite } from '@/lib/harness/commands/command-history';
import { useProjectCommands } from '@/lib/harness/use-project-commands';

export { buildCommandPalette };
export type { CommandPaletteModel, CommandPaletteSection } from '@/lib/harness/commands/command-palette-model';

export interface CommandPaletteAnchor {
  left: number;
  width: number;
  bottom: number;
}

/** The active-command bar above the composer (summary + availability). */
export function ActiveCommandBadge({
  spec,
  onDismiss,
}: {
  spec: CommandSpec;
  onDismiss?: () => void;
}) {
  const t = useT();
  const available = isCommandAvailable(spec);
  const summary = spec.summaryKey ? t(spec.summaryKey) : spec.summary;
  return (
    <div className="animate-fade-in-up mb-2 flex min-w-0">
      <span
        className={cn(
          'inline-flex min-w-0 max-w-full items-center gap-3 rounded-2xl border px-4 py-2 text-xs leading-5',
          available
            ? 'border-white/10 bg-white/[0.04] text-muted-foreground'
            : 'border-amber-400/25 bg-amber-400/[0.06] text-amber-300/90',
        )}
      >
        <span
          className={cn(
            'shrink-0 whitespace-nowrap font-mono text-[13px] font-medium',
            available ? 'text-primary' : 'text-amber-300',
          )}
        >
          /{spec.name}
        </span>
        {!available && (
          <span className="shrink-0 text-[11px] text-amber-300/80">not available</span>
        )}
        <span className="h-4 w-px shrink-0 bg-white/10" aria-hidden="true" />
        <span className="min-w-0 truncate" title={summary}>
          {summary}
        </span>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Remove command"
            title="Remove command"
            className="-mr-1.5 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-white/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <X size={14} />
          </button>
        )}
      </span>
    </div>
  );
}

/** Reactive model for a composer token (`/`, `/sk`, …). Empty string = full catalog. */
export function useCommandPalette(query: string) {
  const { history, favorites } = useCommandMemory();
  const projectCommands = useProjectCommands();
  const token = useMemo(() => {
    const text = query.trimStart();
    if (!text.startsWith('/')) return null;
    const body = text.slice(1);
    if (/\s/.test(body)) return null; // past the command word
    return body.toLowerCase();
  }, [query]);

  const model = useMemo(
    () => buildCommandPalette(token ?? '', history.map((entry) => entry.name), favorites, projectCommands),
    [token, history, favorites, projectCommands],
  );

  const [highlight, setHighlight] = useState(0);
  useEffect(() => {
    setHighlight(0);
  }, [token]);

  useEffect(() => {
    if (highlight >= model.flat.length) setHighlight(0);
  }, [highlight, model.flat.length]);

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlight, model.flat.length]);

  return {
    token,
    sections: model.sections,
    flat: model.flat,
    open: token !== null && model.flat.length > 0,
    highlight,
    setHighlight,
    listRef,
  };
}

function gateLabel(spec: CommandSpec): string {
  const gates = [
    spec.permissions.approval === 'operator' ? 'operator' : '',
    spec.risk === 'high' || spec.risk === 'critical' ? `${spec.risk} risk` : '',
  ].filter(Boolean);
  return gates.join(' · ');
}

function CommandRow({
  spec,
  index,
  active,
  showCategory,
  favorite,
  onHighlight,
  onSelect,
}: {
  spec: CommandSpec;
  index: number;
  active: boolean;
  showCategory: boolean;
  favorite: boolean;
  onHighlight: (index: number) => void;
  onSelect: (spec: CommandSpec) => void;
}) {
  const t = useT();
  const available = isCommandAvailable(spec);
  const hint = commandArgHint(spec);
  const gates = gateLabel(spec);
  const summary = spec.summaryKey ? t(spec.summaryKey) : spec.summary;
  return (
    <div
      id={`cmd-option-${index}`}
      role="option"
      aria-selected={active}
      aria-disabled={!available}
      tabIndex={-1}
      onMouseEnter={() => onHighlight(index)}
      // onMouseDown (not onClick) keeps the textarea from blurring first.
      onMouseDown={(e) => {
        e.preventDefault();
        onSelect(spec);
      }}
      className={cn(
        'group flex w-full cursor-default items-start gap-2 rounded-lg px-4 py-2 text-left text-sm transition-colors',
        active
          ? 'bg-white/[0.07] ring-1 ring-inset ring-white/[0.06]'
          : 'hover:bg-white/[0.04]',
        !available && 'opacity-60',
      )}
    >
      {/* Two-line hierarchy: command name + arg hint (+ category) on the first
          line; the summary sits alone on the second line and clips instead of
          wrapping into a paragraph blob. */}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('shrink-0 font-mono text-xs font-medium', available ? 'text-primary' : 'text-amber-300/80')}>
            /{spec.name}
          </span>
          {hint && (
            <span className="hidden min-w-0 truncate font-mono text-[11px] text-muted-foreground/60 sm:inline">
              {hint}
            </span>
          )}
          {showCategory && (
            <span className="ml-auto hidden shrink-0 font-mono text-[11px] text-muted-foreground/60 sm:inline">
              {spec.category}
            </span>
          )}
        </div>
        <span className="min-w-0 truncate text-xs leading-snug text-muted-foreground">
          {summary}
        </span>
      </div>
      {spec.source === 'project' && (
        <span className="shrink-0 rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[11px] text-muted-foreground">
          project
        </span>
      )}
      {gates && (
        <span className="shrink-0 rounded-md border border-rose-400/20 bg-rose-400/[0.06] px-1.5 py-0.5 text-[11px] text-rose-300/90">
          {gates}
        </span>
      )}
      {!available && (
        <span className="shrink-0 text-[11px] text-amber-300/80">soon</span>
      )}
      <button
        type="button"
        aria-label={favorite ? 'Unpin command' : 'Pin command'}
        aria-pressed={favorite}
        title={favorite ? 'Unpin command' : 'Pin command'}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleCommandFavorite(spec.name);
        }}
        className={cn(
          'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
          favorite
            ? 'text-amber-300'
            : 'text-muted-foreground/60 opacity-0 hover:bg-white/[0.04] hover:text-muted-foreground group-hover:opacity-100 focus-visible:opacity-100',
        )}
      >
        <Star size={14} className="fill-current" />
      </button>
    </div>
  );
}

export interface CommandPaletteBodyProps {
  sections: readonly CommandPaletteSection[];
  flat: readonly CommandSpec[];
  highlight: number;
  query: string;
  favorites: readonly string[];
  layout: 'inline' | 'dialog';
  onHighlight: (index: number) => void;
  onSelect: (spec: CommandSpec) => void;
  listRef?: RefObject<HTMLDivElement | null>;
}

/** The list + detail body shared by the inline composer palette and the ⌘K dialog. */
export function CommandPaletteBody({
  sections,
  flat,
  highlight,
  query,
  favorites,
  layout,
  onHighlight,
  onSelect,
  listRef,
}: CommandPaletteBodyProps) {
  const t = useT();
  const active = flat[Math.min(Math.max(highlight, 0), Math.max(0, flat.length - 1))];
  const isDialog = layout === 'dialog';
  const favoriteSet = new Set(favorites);
  const [listScrolling, setListScrolling] = useState(false);
  const listScrollTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (listScrollTimer.current !== null) window.clearTimeout(listScrollTimer.current);
    },
    [],
  );
  const onListScroll = () => {
    setListScrolling(true);
    if (listScrollTimer.current !== null) window.clearTimeout(listScrollTimer.current);
    listScrollTimer.current = window.setTimeout(() => setListScrolling(false), 800);
  };

  if (!flat.length) {
    return (
      <div className="px-4 py-8 text-center text-xs text-muted-foreground">
        {t('code.command.noMatches')}
      </div>
    );
  }

  const visibleSections = sections.filter((section) => section.commands.length > 0);
  const list = (
    <div
      ref={listRef}
      role="listbox"
      aria-label={t('code.command.paletteLabel')}
      aria-activedescendant={active ? `cmd-option-${Math.min(highlight, flat.length - 1)}` : undefined}
      onScroll={onListScroll}
      className={cn(
        'command-palette-scroll overflow-x-hidden overflow-y-auto overscroll-contain p-2',
        listScrolling && 'is-scrolling',
        isDialog ? 'max-h-none' : 'max-h-[45vh]',
      )}
    >
      {visibleSections.map((section, si) => {
        const firstIndex = flat.indexOf(section.commands[0]);
        return (
          <div key={section.key} className={cn('pb-2', si > 0 && 'mt-1 border-t border-white/[0.06] pt-2')}>
            {section.title && (
              <div className="px-4 pb-1 pt-1 text-xs font-medium text-muted-foreground/70">
                {section.titleKey ? t(section.titleKey) : section.title}
              </div>
            )}
            {section.commands.map((spec, i) => {
              const index = firstIndex + i;
              return (
                <CommandRow
                  key={spec.name}
                  spec={spec}
                  index={index}
                  active={index === highlight}
                  showCategory={Boolean(query.trim())}
                  favorite={favoriteSet.has(spec.name)}
                  onHighlight={onHighlight}
                  onSelect={onSelect}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );

  if (!isDialog) {
    return (
      <>
        {list}
        {active && (
          <div className="border-t border-white/[0.06] px-4 py-3">
            <div className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              {active.description}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-muted-foreground/70">
              <span>
                /{active.name} {commandArgHint(active)}
              </span>
              {active.aliases.length > 0 && (
                <span>
                  {active.aliases.map((alias) => `/${alias}`).join(' · ')}
                </span>
              )}
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-white/10">{list}</div>
      <aside className="hidden min-h-0 w-72 shrink-0 flex-col gap-3 overflow-y-auto p-4 sm:flex">
        {active ? (
          <>
            <div>
              <div className="font-mono text-sm font-medium text-foreground">/{active.name}</div>
              <div className="mt-1 text-[11px] text-muted-foreground/70">
                {active.category} · {active.risk} risk · {active.permissions.approval ?? 'none'}
              </div>
            </div>
            <p className="text-[13px] leading-relaxed text-muted-foreground">{active.description}</p>
            <div className="rounded-lg border border-white/[0.06] bg-white/[0.03] px-2.5 py-2 font-mono text-[11px] text-muted-foreground">
              /{active.name}
              {commandArgHint(active) ? ` ${commandArgHint(active)}` : ''}
            </div>
            {active.aliases.length > 0 && (
              <div className="text-xs text-muted-foreground">
                <span className="text-muted-foreground/70">{t('code.command.aliases')}: </span>
                {active.aliases.map((alias) => `/${alias}`).join(', ')}
              </div>
            )}
            {active.examples.length > 0 && (
              <div className="text-xs text-muted-foreground">
                <div className="mb-1 text-muted-foreground/70">{t('code.command.examples')}</div>
                <ul className="space-y-1">
                  {active.examples.slice(0, 3).map((example) => (
                    <li key={example} className="truncate font-mono text-[11px] text-muted-foreground">
                      {example}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : null}
      </aside>
    </div>
  );
}

export interface CommandPaletteProps {
  anchor: CommandPaletteAnchor | null;
  open: boolean;
  query: string;
  sections: readonly CommandPaletteSection[];
  flat: readonly CommandSpec[];
  highlight: number;
  favorites: readonly string[];
  onHighlight: (index: number) => void;
  onSelect: (spec: CommandSpec) => void;
  listRef: RefObject<HTMLDivElement | null>;
}

/** The inline palette anchored above the composer. */
export function CommandPalette({
  anchor,
  open,
  query,
  sections,
  flat,
  highlight,
  favorites,
  onHighlight,
  onSelect,
  listRef,
}: CommandPaletteProps) {
  if (!open || !anchor || typeof document === 'undefined') return null;
  return createPortal(
    <div
      style={{ position: 'fixed', left: anchor.left, width: anchor.width, bottom: anchor.bottom }}
      className="animate-fade-in-up z-[120] overflow-hidden rounded-2xl glass-command-popover shadow-lg"
    >
      <CommandPaletteBody
        sections={sections}
        flat={flat}
        highlight={highlight}
        query={query}
        favorites={favorites}
        layout="inline"
        onHighlight={onHighlight}
        onSelect={onSelect}
        listRef={listRef}
      />
    </div>,
    document.body,
  );
}
