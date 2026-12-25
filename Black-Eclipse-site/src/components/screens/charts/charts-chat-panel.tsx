'use client';

// ── Charts AI Copilot (QuantPad-style) ───────────────────────────────────────
// Docked right-side chatbot on Terminal › Charts. Reuses the same
// conversation-scoped run engine (`useAgentRun`), `ChatHistory`, and `ChatInput`
// as every other chat surface in Black Eclipse, with:
//   - private chart-copilot session id (persisted in localStorage)
//   - live chart context summary + immediate state flush before every turn
//   - instant `onToolsChanged` callback when chart_tool_* / chart_layout_* run
//   - mode chips & starter prompts for creating/modifying indicators & analysis

import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquareText, RotateCcw } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useAgentRun } from '@/lib/agent/use-agent-run';
import { turnText } from '@/lib/agent/response-model';
import type { Message } from '@/types/chat';
import { ChatHistory } from '@/components/chat/chat-history';
import { ChatInput } from '@/components/chat/chat-input';

const SESSION_KEY = 'be_charts_ai_session_v1';
const MESSAGES_KEY = 'be_charts_ai_messages_v1';

const MODE_CHIPS = [
  { id: 'model', label: 'Build Model', prompt: 'Build a full Python quantitative model for this chart: ' },
  { id: 'backtest', label: 'Backtest', prompt: 'Build and backtest a quantitative strategy on this chart with entry/exit arrows, equity curve, and Sharpe/DD KPIs: ' },
  { id: 'regime', label: 'Regimes & Vol', prompt: 'Build a market regime or volatility envelope Python model for ' },
  { id: 'edit', label: 'Edit Active', prompt: 'Modify the active model/tool on this chart: ' },
  { id: 'levels', label: 'Levels', prompt: 'Identify key support, resistance, and invalidation levels and plot them with chart_drawings_patch for ' },
] as const;

const STARTER_PROMPTS = [
  'Attach a Kalman filter trend with 2σ uncertainty bands and innovation z-score pane',
  'Build a Z-score mean-reversion strategy with backtest equity curve and trade arrows',
  'Create a 3-state market regime detector shading Bull, Chop, and High-Vol regimes',
  'Add a GARCH(1,1) conditional volatility envelope with realized vs conditional vol pane',
];

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function loadSessionId(): string {
  if (typeof window === 'undefined') return 'charts-ai-temp';
  try {
    const existing = window.localStorage.getItem(SESSION_KEY);
    if (existing && /^[A-Za-z0-9_-]{1,64}$/.test(existing)) return existing;
    const created = `charts-ai-${Date.now().toString(36)}`;
    window.localStorage.setItem(SESSION_KEY, created);
    return created;
  } catch {
    return `charts-ai-${Date.now().toString(36)}`;
  }
}

function loadMessages(): Message[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(MESSAGES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is Message =>
        m && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
    );
  } catch {
    return [];
  }
}

function saveMessages(messages: Message[]): void {
  try {
    window.localStorage.setItem(MESSAGES_KEY, JSON.stringify(messages.slice(-40)));
  } catch {
    /* best effort */
  }
}

export interface ChartsChatPanelProps {
  symbol: string;
  market: string;
  timeframe: string;
  indicatorCount: number;
  toolCount: number;
  drawingCount: number;
  barCount?: number;
  activeModels?: Array<{ instanceId: string; slug: string; title: string }>;
  initialDraft?: string | null;
  onDraftConsumed?: () => void;
  /** Flush the current chart state to the Python harness before a turn starts. */
  onFlushState?: () => Promise<void> | void;
  /** Called immediately when the agent calls chart_tool_* / chart_model_* / chart_layout_* / chart_drawings_* or finishes. */
  onToolsChanged?: () => void;
  onClose?: () => void;
}

export function ChartsChatPanel({
  symbol,
  market,
  timeframe,
  indicatorCount,
  toolCount,
  drawingCount,
  barCount = 0,
  activeModels = [],
  initialDraft = null,
  onDraftConsumed,
  onFlushState,
  onToolsChanged,
  onClose,
}: ChartsChatPanelProps) {
  const [sessionId, setSessionId] = useState('charts-ai-temp');
  const [messages, setMessages] = useState<Message[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastSyncRef = useRef<number>(0);

  useEffect(() => {
    setSessionId(loadSessionId());
    setMessages(loadMessages());
  }, []);

  useEffect(() => {
    if (!initialDraft) return;
    setQuery(initialDraft);
    onDraftConsumed?.();
  }, [initialDraft, onDraftConsumed]);

  const agentRun = useAgentRun({ chatId: sessionId });
  useEffect(() => setBusy(agentRun.active), [agentRun.active]);

  const append = useCallback((next: Message[]) => {
    messagesRef.current = next;
    setMessages(next);
    saveMessages(next);
  }, []);

  const triggerSync = useCallback((force = false) => {
    if (!onToolsChanged) return;
    const now = Date.now();
    if (!force && now - lastSyncRef.current < 350) return;
    lastSyncRef.current = now;
    onToolsChanged();
  }, [onToolsChanged]);

  const resetChat = useCallback(() => {
    if (busy) agentRun.cancel();
    const created = `charts-ai-${Date.now().toString(36)}`;
    try { window.localStorage.setItem(SESSION_KEY, created); } catch { /* ignore */ }
    setSessionId(created);
    append([]);
  }, [agentRun, append, busy]);

  const sendText = useCallback(async (rawText: string) => {
    const text = rawText.trim();
    if (!text || busy) return;
    setQuery('');
    const history = messagesRef.current.map((m) => ({ role: m.role, content: m.content }));
    const userMsg: Message = { id: newId(), role: 'user', content: text };
    const assistantId = newId();
    append([
      ...messagesRef.current,
      userMsg,
      { id: assistantId, role: 'assistant', content: '', status: 'queued', activities: [] },
    ]);
    setBusy(true);

    // Build a concise context prefix so the agent always knows the live chart.
    const modelNames = activeModels.map((m) => m.slug).join(', ');
    const chartContext = [
      `[Chart context: ${symbol} (${market}) · ${timeframe} · ${barCount} bars · ${indicatorCount} built-in indicators · ${toolCount} chart tools · ${drawingCount} drawings${modelNames ? ` · active models: ${modelNames}` : ''}]`,
      'For full quantitative models (Kalman, GARCH, HMM/regimes, OLS, ML, backtests), use `chart_model_create` with `def run(ctx):` (eclipse_quant SDK: `ctx.bars_df()`, `ctx.overlay.{line,band,regime,markers}`, `ctx.pane()`, `ctx.monitor.{kpis,table,gauge}`, `ctx.backtest()`). For standard TA use `chart_layout_update`. For simple expressions use `chart_tool_create`. For levels/zones use `chart_drawings_patch`. Always call `chart_get_state` first and report simulated/unavailable data honestly.',
      '',
      text,
    ].join('\n');

    try {
      await onFlushState?.();
      await agentRun.start({
        history,
        userText: chartContext,
        chatId: sessionId,
        onTurn: (turn) => {
          const next = messagesRef.current.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content: turnText(turn),
                  status: turn.status,
                  activities: turn.activities,
                  error: turn.error,
                  runId: turn.runId,
                  model: turn.model,
                }
              : m,
          );
          messagesRef.current = next;
          setMessages(next);

          // Sync the chart immediately when chart tools mutate state.
          const touchedChart = (turn.activities ?? []).some((a) => {
            const label = String((a as { name?: string; tool?: string; label?: string }).name
              ?? (a as { tool?: string }).tool
              ?? (a as { label?: string }).label
              ?? '');
            return /chart_tool_|chart_model_|chart_layout_|chart_drawings_/.test(label);
          });
          if (touchedChart) triggerSync(false);
          if (turn.done) {
            saveMessages(next);
            triggerSync(true);
          }
        },
      });
    } catch {
      /* the run hook records the error on the turn */
    } finally {
      setBusy(false);
      saveMessages(messagesRef.current);
      triggerSync(true);
    }
  }, [agentRun, append, busy, drawingCount, indicatorCount, market, onFlushState, sessionId, symbol, timeframe, toolCount, triggerSync]);

  return (
    <aside
      className="glass-card flex h-full min-h-0 flex-col border border-[var(--ct-line)]"
      data-charts-chat-panel
    >
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--ct-line)] px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-white/15 bg-white/[0.06] text-foreground">
            <MessageSquareText size={11} />
          </span>
          <div className="min-w-0">
            <h2 className="truncate font-mono text-[11px] font-semibold text-foreground">Chart Copilot</h2>
            <p className="truncate font-mono text-[9px] text-muted-foreground/70">
              {symbol} · {timeframe} · {indicatorCount} ind · {toolCount} tools
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={resetChat}
            title="New chart copilot conversation"
            aria-label="New chat"
            className="rounded p-1 text-muted-foreground hover:bg-accent/60 hover:text-foreground cursor-pointer"
          >
            <RotateCcw size={12} />
          </button>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              title="Close panel"
              aria-label="Close AI copilot"
              className="rounded px-1.5 py-0.5 text-[12px] text-muted-foreground hover:bg-accent/60 hover:text-foreground cursor-pointer"
            >
              ×
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--ct-line)] px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {MODE_CHIPS.map((chip) => (
          <button
            key={chip.id}
            type="button"
            onClick={() => {
              const suffix = chip.id === 'regime' || chip.id === 'levels' ? `${symbol} on ${timeframe}` : '';
              setQuery(`${chip.prompt}${suffix}`);
            }}
            className={cn(
              'shrink-0 rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground cursor-pointer',
            )}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {activeModels.length > 0 && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--ct-line)] bg-sky-500/[0.04] px-2 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {activeModels.map((m) => (
            <button
              key={m.instanceId}
              type="button"
              onClick={() => setQuery(`Modify the active model "${m.slug}": `)}
              title={`Click to edit ${m.title}`}
              className="shrink-0 rounded border border-sky-400/25 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[9px] text-sky-200 hover:bg-sky-500/20 cursor-pointer"
            >
              {m.title}
            </button>
          ))}
        </div>
      )}

      {messages.length === 0 && !busy ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center gap-3 overflow-y-auto px-3 py-4">
          <div className="text-center">
            <p className="text-xs font-semibold text-foreground">Build &amp; analyze on this chart</p>
            <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
              Ask to create custom indicators, tweak active parameters, or analyze {symbol} on {timeframe}. Changes apply directly to the canvas.
            </p>
          </div>
          <div className="space-y-1.5">
            {STARTER_PROMPTS.map((starter) => (
              <button
                key={starter}
                type="button"
                onClick={() => void sendText(starter)}
                className="w-full rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-2 text-left text-[10px] leading-snug text-muted-foreground transition-colors hover:border-white/20 hover:bg-white/[0.07] hover:text-foreground cursor-pointer"
              >
                {starter}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <ChatHistory messages={messages} compact scrollRef={scrollRef} bottomInset={0} />
        </div>
      )}

      <div className="shrink-0 border-t border-[var(--ct-line)] p-2">
        <ChatInput
          query={query}
          setQuery={setQuery}
          onSend={() => void sendText(query)}
          placeholder={`Ask about ${symbol} or create an indicator…`}
          showProvider={false}
          busy={busy}
          onCancel={agentRun.cancel}
        />
      </div>
    </aside>
  );
}
