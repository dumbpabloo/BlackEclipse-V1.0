'use client';

// ── Workbench — Side Question ────────────────────────────────────────────────
// A docked side chat with its own conversation, so asking "what does this mean?"
// never disturbs the ChatBot tab or the floating assistant. It reuses the SAME
// conversation-scoped run manager, transcript renderer and composer as every
// other chat surface; only the session id is private to this panel.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatsCircle } from '@/lib/icons';
import { useAgentRun } from '@/lib/agent/use-agent-run';
import { turnText } from '@/lib/agent/response-model';
import type { Message } from '@/types/chat';
import { ChatHistory } from '@/components/chat/chat-history';
import { ChatInput } from '@/components/chat/chat-input';

const SESSION_KEY = 'be_workbench_side_session_v1';
const MESSAGES_KEY = 'be_workbench_side_chat_v1';

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function loadSessionId(): string {
  if (typeof window === 'undefined') return 'side-temp';
  try {
    const existing = window.localStorage.getItem(SESSION_KEY);
    if (existing && /^[A-Za-z0-9_-]{1,64}$/.test(existing)) return existing;
    const created = `side-${Date.now().toString(36)}`;
    window.localStorage.setItem(SESSION_KEY, created);
    return created;
  } catch {
    return `side-${Date.now().toString(36)}`;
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

export function SideQuestionPanel() {
  const [sessionId, setSessionId] = useState('side-temp');
  const [messages, setMessages] = useState<Message[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSessionId(loadSessionId());
    setMessages(loadMessages());
  }, []);

  const agentRun = useAgentRun({ chatId: sessionId });
  useEffect(() => setBusy(agentRun.active), [agentRun.active]);

  const append = useCallback((next: Message[]) => {
    messagesRef.current = next;
    setMessages(next);
    saveMessages(next);
  }, []);

  const send = useCallback(async () => {
    const text = query.trim();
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
    try {
      await agentRun.start({
        history,
        userText: text,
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
          if (turn.done) saveMessages(next);
        },
      });
    } catch {
      /* the run hook records the error on the turn */
    } finally {
      setBusy(false);
      saveMessages(messagesRef.current);
    }
  }, [agentRun, append, busy, query, sessionId]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {messages.length === 0 && !busy ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 text-center">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
            <ChatsCircle size={17} />
          </span>
          <p className="text-sm font-semibold text-foreground">Ask a side question</p>
          <p className="max-w-[30ch] text-xs leading-relaxed text-muted-foreground">
            This chat is separate from the main conversation. The agent still sees the current run&apos;s context.
          </p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <ChatHistory messages={messages} compact scrollRef={scrollRef} bottomInset={0} />
        </div>
      )}
      <div className="shrink-0 border-t border-border/10 p-2">
        <ChatInput
          query={query}
          setQuery={setQuery}
          onSend={() => void send()}
          placeholder="Ask a side question…"
          showProvider={false}
          busy={busy}
          onCancel={agentRun.cancel}
        />
      </div>
    </div>
  );
}
