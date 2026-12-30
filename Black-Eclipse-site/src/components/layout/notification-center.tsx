'use client';

// ── Header notification bar ──────────────────────────────────────────────────
// The visible surface of the notification ledger (`lib/notifications/store`).
// It renders a quiet bell with an unread count in the desktop title bar and a
// frosted panel that lists the full ledger, filters by kind, and opens what the
// item points at: the original story link when it carries one (news alerts),
// otherwise the owning tab. Opening the panel does NOT mark items read — only
// selecting one (or Mark all read) does.

import { useCallback, useEffect, useMemo, useRef, useState, type ElementType } from 'react';
import {
  Bell,
  Bot,
  Check,
  CheckCircle2,
  ExternalLink,
  ListChecks,
  ShieldAlert,
  X,
} from '@/lib/icons';
import { cn } from '@/lib/utils';
import { openExternal } from '@/lib/desktop/external';
import {
  totalUnread,
  useHydrateNotifications,
  useNotificationsStore,
  type AppNotification,
  type NotificationKind,
} from '@/lib/notifications/store';

type Filter = 'all' | NotificationKind;

const KIND_META: Record<NotificationKind, { label: string; plural: string; icon: ElementType }> = {
  alert: { label: 'Alert', plural: 'Alerts', icon: Bell },
  task: { label: 'Task', plural: 'Tasks', icon: ListChecks },
  approval: { label: 'Approval', plural: 'Approvals', icon: ShieldAlert },
  agent: { label: 'Agent', plural: 'Agents', icon: Bot },
  bot: { label: 'Bot', plural: 'Bots', icon: Bot },
};

const FILTER_ORDER: NotificationKind[] = ['alert', 'task', 'approval', 'agent', 'bot'];

function timeAgo(ms: number): string {
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/** Open what a notification points at: the real source when it carries a link,
 *  otherwise the tab that owns it (the SPA shell listens for that). */
function openNotification(item: AppNotification) {
  const store = useNotificationsStore.getState();
  store.markRead(item.id);
  if (item.url) {
    // The desktop shell owns external links (a new-window request is not hosted).
    if (!openExternal(item.url)) window.open(item.url, '_blank', 'noopener,noreferrer');
    return;
  }
  store.markTabRead(item.tab);
  window.dispatchEvent(new CustomEvent('be:navigate', { detail: { tab: item.tab } }));
}

export function NotificationCenter() {
  useHydrateNotifications();
  const items = useNotificationsStore((s) => s.items);
  const unread = totalUnread(items);

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const counts = useMemo(() => {
    const out: Partial<Record<NotificationKind, number>> = {};
    for (const item of items) out[item.kind] = (out[item.kind] ?? 0) + 1;
    return out;
  }, [items]);

  const visible = useMemo(
    () => (filter === 'all' ? items : items.filter((n) => n.kind === filter)),
    [items, filter],
  );

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  // Only show kind filters that have at least one notification; an empty lane
  // ("Bots (0)") is noise rather than discovery.
  const presentKinds = FILTER_ORDER.filter((kind) => (counts[kind] ?? 0) > 0);

  // The panel is only rendered on the client; the trigger itself is stable so
  // SSR and hydration agree (badge starts at 0 until the ledger hydrates).
  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread > 0 ? `Notifications — ${unread} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={unread > 0 ? `${unread} unread notification${unread === 1 ? '' : 's'}` : 'Notifications'}
        className={cn(
          'relative grid h-8 w-8 place-items-center rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
          open
            ? 'bg-foreground/[0.08] text-foreground'
            : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground',
        )}
      >
        <Bell size={15} />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full border border-background bg-rose-500 px-0.5 text-[9px] font-medium leading-none text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Notifications"
          tabIndex={-1}
          className="absolute right-0 top-[calc(100%+0.5rem)] z-[140] w-[420px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-border/50 glass-card-strong shadow-xl outline-none animate-fade-in-up"
        >
          {/* Header */}
          <div className="flex items-center gap-2 border-b border-border/20 px-4 py-3">
            <Bell size={14} className="shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-foreground">Notifications</p>
              <p className="text-[11px] text-muted-foreground">
                {items.length} total · {unread > 0 ? `${unread} unread` : 'all read'}
              </p>
            </div>
            <div className="ml-auto flex items-center gap-1">
              {unread > 0 && (
                <button
                  type="button"
                  onClick={() => useNotificationsStore.getState().markAllRead()}
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  title="Mark every notification read"
                >
                  <Check size={12} /> Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => close(true)}
                aria-label="Close notifications"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {/* Kind filters */}
          <div className="flex items-center gap-1 overflow-x-auto border-b border-border/20 px-3 py-2 scrollbar-hide">
            <FilterChip
              active={filter === 'all'}
              label="All"
              count={items.length}
              onClick={() => setFilter('all')}
            />
            {presentKinds.map((kind) => (
              <FilterChip
                key={kind}
                active={filter === kind}
                label={KIND_META[kind].plural}
                count={counts[kind] ?? 0}
                onClick={() => setFilter(kind)}
              />
            ))}
          </div>

          {/* Ledger */}
          <div className="max-h-[min(60vh,440px)] overflow-y-auto overscroll-contain p-2">
            {visible.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
                <span className="flex size-10 items-center justify-center rounded-full border border-border/40 bg-foreground/[0.03]">
                  <CheckCircle2 size={18} className="text-muted-foreground" />
                </span>
                <p className="text-[13px] font-medium text-foreground">
                  {items.length === 0 ? 'No notifications yet' : 'Nothing in this filter'}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Fired alerts, background tasks, approvals and agent runs appear here.
                </p>
              </div>
            ) : (
              <ul className="space-y-0.5">
                {visible.map((item) => {
                  const meta = KIND_META[item.kind] ?? KIND_META.alert;
                  const Icon = meta.icon;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          openNotification(item);
                          close();
                        }}
                        className={cn(
                          'group flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors cursor-pointer hover:bg-foreground/[0.045] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
                          !item.read && 'bg-foreground/[0.03]',
                        )}
                      >
                        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border/40 bg-foreground/[0.03] text-muted-foreground">
                          <Icon size={14} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-start gap-2">
                            <span className="min-w-0 flex-1 whitespace-normal break-words text-[12.5px] font-medium leading-snug text-foreground">
                              {item.title}
                            </span>
                            {!item.read && (
                              <span
                                aria-label="Unread"
                                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary"
                              />
                            )}
                            <span className="shrink-0 pt-px font-mono text-[11px] text-muted-foreground">
                              {timeAgo(item.at)}
                            </span>
                          </span>
                          {item.body && (
                            <span className="mt-1 line-clamp-2 block text-[12px] leading-relaxed text-muted-foreground">
                              {item.body}
                            </span>
                          )}
                          <span className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
                            {meta.label} · {item.tab}
                            {item.url && (
                              <>
                                <ExternalLink size={11} />
                                <span>source</span>
                              </>
                            )}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end border-t border-border/20 px-4 py-2">
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('be:navigate', { detail: { tab: 'alerts' } }));
                useNotificationsStore.getState().markTabRead('alerts');
                close();
              }}
              className="cursor-pointer text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              Open Alerts
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function FilterChip({
  active,
  label,
  count,
  onClick,
}: {
  active: boolean;
  label: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
        active
          ? 'bg-foreground/[0.07] font-medium text-foreground'
          : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
      )}
    >
      <span>{label}</span>
      <span className="font-mono text-[10px] text-muted-foreground">{count}</span>
    </button>
  );
}
