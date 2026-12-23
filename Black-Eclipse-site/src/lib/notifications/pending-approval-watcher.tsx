'use client';

// ── Pending approval watcher ────────────────────────────────────────────────
// The durable approval/clarification rows survive a runtime restart (and the
// chat transcript may not be open). This watcher polls the pending list and
// raises one notification per unresolved item, so the notification center acts
// as the "needs your attention" inbox. Ids already in the persisted ledger are
// skipped, so a restart never spams duplicates for a card already announced.

import { useEffect, useRef } from 'react';
import { ALERT_NOTIFY_EVENT } from '@/lib/alerts/browser-notifier';
import { useNotificationsStore, type NotificationRequest } from './store';
import {
  selectApprovalNotifications,
  type ApprovalNotification,
  type PendingApprovalRow,
} from './approval-diff';

const POLL_MS = 20_000;

function announce(notification: ApprovalNotification): void {
  const detail: NotificationRequest = {
    id: notification.id,
    title: notification.title,
    body: notification.body,
    tab: 'chat',
    kind: 'approval',
    sound: 'notification',
  };
  window.dispatchEvent(new CustomEvent(ALERT_NOTIFY_EVENT, { detail }));
}

function ledgerApprovalIds(): Set<string> {
  return new Set(
    useNotificationsStore
      .getState()
      .items.filter((item) => item.kind === 'approval')
      .map((item) => item.id),
  );
}

export function PendingApprovalWatcher() {
  const notifiedRef = useRef<Set<string> | null>(null);
  const lastPollRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    notifiedRef.current = ledgerApprovalIds();

    const poll = async () => {
      if (document.hidden && Date.now() - lastPollRef.current < 60_000) return;
      lastPollRef.current = Date.now();
      try {
        const res = await fetch('/api/harness/mcp/approvals?status=pending', { cache: 'no-store' });
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as { approvals?: PendingApprovalRow[] };
        const rows = Array.isArray(body.approvals) ? body.approvals : [];
        const notified = notifiedRef.current ?? new Set<string>();
        const fresh = selectApprovalNotifications(rows, notified);
        for (const notification of fresh) {
          notified.add(notification.id);
          announce(notification);
        }
        notifiedRef.current = notified;
      } catch {
        /* offline / runtime down — try again next tick */
      }
    };

    const initial = setTimeout(() => {
      void poll();
    }, 7_000);
    const timer = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, []);

  return null;
}
