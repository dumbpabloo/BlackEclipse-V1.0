'use client';

// ── Bot rail overview ────────────────────────────────────────────────────────
// Default tab of the Bots right rail: the next runs across jobs/monitors plus
// the latest terminal runs and teammate message. Everything is read from the
// real automation statuses and A2A feed; no speculative activity rows.

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, MessageSquare } from '@/lib/icons';
import { BotAvatar } from '@/components/bots/bot-avatar';
import { avatarFor, useBotAvatarStore } from '@/lib/bots/avatar-store';
import {
  isFailingBot,
  mergeRailActivity,
  railActivityTeamItem,
  railLastExecution,
  railRecentActivity,
  railUpcoming,
  type RailActivityItem,
} from '@/lib/bots/rail';
import { executionLabel, formatRelative, scheduleSummary } from '@/lib/bots/state';
import type {
  AutomationStatusSummaryView,
  AutomationView,
} from '@/lib/harness/clients/automation-browser';
import { listA2AAgents, listA2AMessages } from '@/lib/harness/clients/a2a-client';
import { Button } from '@/components/ui/button';

export interface BotRailOverviewProps {
  bots: AutomationView[];
  statusById: Record<string, AutomationStatusSummaryView>;
  onSelectBot: (id: string) => void;
  onOpenTeam: () => void;
}

function runLabel(state: RailActivityItem['state']): string {
  if (state === 'completed') return 'Run completed';
  if (state === 'failed') return 'Run failed';
  if (state === 'timed_out') return 'Run timed out';
  return state ? `Run ${executionLabel(state).toLowerCase()}` : 'Run';
}

export function BotRailOverview({ bots, statusById, onSelectBot, onOpenTeam }: BotRailOverviewProps) {
  const avatars = useBotAvatarStore((s) => s.avatars);
  const [teamItem, setTeamItem] = useState<RailActivityItem | null>(null);

  // Latest teammate message only — the full thread lives in the Team tab.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [messages, agents] = await Promise.all([listA2AMessages(8), listA2AAgents()]);
        if (cancelled) return;
        const latest = [...messages].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))[0];
        if (!latest) {
          setTeamItem(null);
          return;
        }
        const nameOf = (id?: string | null) => {
          if (!id) return 'all';
          return agents.find((agent) => agent.id === id)?.name || id;
        };
        const raw = latest.payload?.text;
        const text = typeof raw === 'string' && raw.trim()
          ? raw.trim()
          : latest.type.replaceAll('_', ' ').toLowerCase();
        const at = latest.timestamp
          ? new Date((latest.timestamp > 1e12 ? latest.timestamp : latest.timestamp * 1000)).toISOString()
          : null;
        setTeamItem(railActivityTeamItem({
          id: latest.id,
          at,
          sender: nameOf(latest.senderAgentId),
          recipient: nameOf(latest.recipientAgentId),
          text,
        }));
      } catch {
        /* keep the last known message; Team tab still has the full surface */
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const upcoming = useMemo(
    () => railUpcoming(bots, statusById, Date.now(), 3),
    [bots, statusById],
  );

  const activity = useMemo(() => {
    const runs = railRecentActivity(bots, statusById, 4);
    return mergeRailActivity(teamItem ? [...runs, teamItem] : runs, 4);
  }, [bots, statusById, teamItem]);

  return (
    <div className="flex flex-col gap-2.5">
      <section className="glass-card-subtle rounded-xl p-3">
        <header className="mb-1.5 flex items-baseline justify-between gap-2">
          <h3 className="text-[11px] font-semibold text-foreground">Up next</h3>
          <span className="font-mono text-[10px] text-muted-foreground/70">today</span>
        </header>
        {upcoming.length === 0 ? (
          <p className="text-[10.5px] text-muted-foreground/70">No upcoming runs.</p>
        ) : (
          <div className="divide-y divide-white/[0.05]">
            {upcoming.map(({ bot, nextRunAt }) => {
              const failing = isFailingBot(bot, statusById);
              const last = railLastExecution(bot, statusById);
              const relative = formatRelative(nextRunAt).replace(/^in /, '');
              return (
                <div key={bot.id} className="flex items-center gap-2.5 py-1.5 first:pt-0 last:pb-0">
                  <span className="w-10 shrink-0 font-mono text-[10px] text-muted-foreground/70">
                    {new Date(nextRunAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  <BotAvatar
                    botId={bot.id}
                    spec={avatarFor(avatars, bot.id)}
                    size={22}
                    title={bot.name}
                  />
                  <button
                    type="button"
                    onClick={() => onSelectBot(bot.id)}
                    className="min-w-0 flex-1 text-left"
                    title={bot.name}
                  >
                    <span className="block truncate text-[11.5px] font-medium text-foreground">{bot.name}</span>
                    <span className="block truncate text-[9.5px] text-muted-foreground">
                      {scheduleSummary(bot.trigger)}
                      {last ? ` · ${executionLabel(last.state)}` : ''}
                    </span>
                  </button>
                  {failing ? (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" aria-label="Last run failed" />
                  ) : (
                    <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground/70">{relative}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="glass-card-subtle rounded-xl p-3">
        <header className="mb-1 flex items-baseline justify-between gap-2">
          <h3 className="text-[11px] font-semibold text-foreground">Recent activity</h3>
          <span className="font-mono text-[10px] text-muted-foreground/70">latest</span>
        </header>
        {activity.length === 0 ? (
          <p className="text-[10.5px] text-muted-foreground/70">No recent runs or messages yet.</p>
        ) : (
          <div className="divide-y divide-white/[0.05]">
            {activity.map((item) => {
              const bad = item.state === 'failed' || item.state === 'timed_out';
              return (
                <div key={`${item.kind}:${item.id}`} className="flex gap-2.5 py-2 first:pt-1 last:pb-0">
                  {item.kind === 'team' ? (
                    <MessageSquare size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
                  ) : bad ? (
                    <AlertTriangle size={14} className="mt-0.5 shrink-0 text-rose-400" />
                  ) : (
                    <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">
                        {item.kind === 'team' ? 'Teammate message' : runLabel(item.state)}
                      </span>
                      <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground/70">
                        {formatRelative(item.at ?? undefined)}
                      </span>
                    </div>
                    <p className="mt-0.5 break-words text-[10.5px] leading-snug text-muted-foreground">
                      {item.kind === 'team' ? (
                        item.detail
                      ) : (
                        <>
                          <strong className="font-medium text-foreground/90">{item.name}</strong>
                          {' · '}
                          {item.detail}
                        </>
                      )}
                    </p>
                    {item.kind === 'team' ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="mt-1.5 h-6 px-2 text-[10px] text-muted-foreground"
                        onClick={onOpenTeam}
                      >
                        Open thread
                      </Button>
                    ) : item.state !== 'completed' && item.botId ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="mt-1.5 h-6 px-2 text-[10px] text-muted-foreground"
                        onClick={() => onSelectBot(item.botId as string)}
                      >
                        Open
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
