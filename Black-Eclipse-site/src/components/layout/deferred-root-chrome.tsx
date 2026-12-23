'use client';

// Lazy-load non-first-paint root overlays and background watchers so their
// code stays out of the initial `/` bundle and hydrates after first paint.

import dynamic from '@/lib/compat/next-dynamic';

const RiskAckGate = dynamic(
  () => import('@/components/legal/risk-ack-gate').then((m) => m.RiskAckGate),
  { ssr: false },
);
const UpdateBanner = dynamic(
  () => import('@/components/layout/update-banner').then((m) => m.UpdateBanner),
  { ssr: false },
);
const ConfirmDialogHost = dynamic(
  () => import('@/components/ui/confirm-dialog-host').then((m) => m.ConfirmDialogHost),
  { ssr: false },
);
const TaskCompletionWatcher = dynamic(
  () => import('@/lib/notifications/task-watcher').then((m) => m.TaskCompletionWatcher),
  { ssr: false },
);
const BotsRunWatcher = dynamic(
  () => import('@/lib/notifications/bots-run-watcher').then((m) => m.BotsRunWatcher),
  { ssr: false },
);
const ChannelActivityWatcher = dynamic(
  () => import('@/lib/notifications/channel-watcher').then((m) => m.ChannelActivityWatcher),
  { ssr: false },
);
const NewsAlertWatcher = dynamic(
  () => import('@/lib/notifications/news-watcher').then((m) => m.NewsAlertWatcher),
  { ssr: false },
);
const PendingApprovalWatcher = dynamic(
  () => import('@/lib/notifications/pending-approval-watcher').then((m) => m.PendingApprovalWatcher),
  { ssr: false },
);

export function DeferredRootChrome() {
  return (
    <>
      <RiskAckGate />
      <ConfirmDialogHost />
      <TaskCompletionWatcher />
      <BotsRunWatcher />
      <ChannelActivityWatcher />
      <NewsAlertWatcher />
      <PendingApprovalWatcher />
      <UpdateBanner />
    </>
  );
}
