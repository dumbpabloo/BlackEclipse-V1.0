'use client';

// ── Background tasks ────────────────────────────────────────────────────────
// One normalized view of "work still running" across the harness:
//   * chat runs (the conversation-scoped run manager),
//   * goal loops (the autonomy runtime),
//   * scheduled jobs (Phase-6 harness jobs currently in a run).
//
// The workbench never invents a task row: a source that is unavailable simply
// contributes nothing, and the panel shows an honest empty state. The hook is
// read-only; stop actions are owned by the surfaces that already know how to
// cancel a run/goal/job.

import { useEffect, useMemo, useState } from 'react';
import { useRunningConversationIds } from '@/lib/agent/use-agent-run';
import { listGoals } from '@/lib/harness/clients/autonomy-browser';
import { onGoalsChanged } from '@/lib/harness/goals-events';
import { listJobs } from '@/lib/harness/clients/jobs-browser';
import type { AppTab } from '@/lib/app-tabs';

export type BackgroundTaskKind = 'chat-run' | 'goal' | 'job';

export interface BackgroundTask {
  id: string;
  title: string;
  kind: BackgroundTaskKind;
  status: 'running' | 'queued' | 'waiting';
  startedAt?: number;
  conversationId?: string;
  runId?: string;
  goalId?: string;
  tab: AppTab;
}

export interface ConversationTitle {
  id: string;
  title: string;
}

const REFRESH_MS = 8_000;

export function useBackgroundTasks(
  conversations: ReadonlyArray<ConversationTitle> = [],
): BackgroundTask[] {
  const runningConversationIds = useRunningConversationIds();
  const [goals, setGoals] = useState<BackgroundTask[]>([]);
  const [jobs, setJobs] = useState<BackgroundTask[]>([]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;

    const refresh = async () => {
      try {
        const rows = await listGoals();
        if (stopped) return;
        const live = rows
          .filter((goal) => goal.status === 'active')
          .map<BackgroundTask>((goal) => ({
            id: `goal:${goal.id}`,
            title: goal.objective || 'Goal run',
            kind: 'goal',
            status: 'running',
            startedAt: goal.createdAt ? Date.parse(goal.createdAt) : undefined,
            runId: goal.currentRunId ?? undefined,
            goalId: goal.id,
            tab: 'chat',
          }));
        setGoals(live);
      } catch {
        if (!stopped) setGoals([]);
      }
    };

    const refreshJobs = async () => {
      try {
        const rows = await listJobs();
        if (stopped) return;
        const live = rows
          .filter((job) => job.lastRun?.status === 'running')
          .map<BackgroundTask>((job) => ({
            id: `job:${job.id}`,
            title: job.name || 'Scheduled job',
            kind: 'job',
            status: 'running',
            startedAt: job.lastRun?.startedAt ? Date.parse(job.lastRun.startedAt) : undefined,
            runId: job.lastRun?.runId ?? undefined,
            tab: 'tasks',
          }));
        setJobs(live);
      } catch {
        if (!stopped) setJobs([]);
      }
    };

    const tick = () => {
      void refresh();
      void refreshJobs();
    };
    tick();
    timer = window.setInterval(tick, REFRESH_MS);
    const off = onGoalsChanged(() => void refresh());
    return () => {
      stopped = true;
      if (timer) window.clearInterval(timer);
      off();
    };
  }, []);

  const chatRuns = useMemo<BackgroundTask[]>(() => {
    const titles = new Map(conversations.map((conversation) => [conversation.id, conversation.title]));
    return runningConversationIds.map((id) => ({
      id: `run:${id}`,
      title: titles.get(id)?.trim() || 'Agent run',
      kind: 'chat-run',
      status: 'running',
      conversationId: id,
      tab: 'chat',
    }));
  }, [conversations, runningConversationIds]);

  return useMemo(() => {
    const seen = new Set<string>();
    const merged = [...chatRuns, ...goals, ...jobs];
    return merged.filter((task) => {
      if (seen.has(task.id)) return false;
      seen.add(task.id);
      return true;
    });
  }, [chatRuns, goals, jobs]);
}
