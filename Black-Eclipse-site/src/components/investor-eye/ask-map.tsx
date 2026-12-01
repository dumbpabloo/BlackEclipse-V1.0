'use client';

// Two answer surfaces over the same map:
//   MAP  — deterministic, instant, every sentence assembled from observed counts.
//   AI   — the shared read-only agent over server-built event records + tools,
//          with validated citations. Clearly labelled "not verified".
//
// The AI path never receives raw client event text as evidence: the server
// reloads the scoped events, resolves [E#] references back to real ids, and
// drops invented references.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, ScanEye, X } from '@/lib/icons';
import { answerMapQuestion, type AskAnswer, type AskContext } from '@/lib/investor-eye/ask-map';
import { LAYER_META } from '@/lib/investor-eye/layers';
import { openSettingsSection } from '@/lib/investor-eye/navigation';
import type { AskAiCitation } from '@/lib/investor-eye/ask-ai';
import type { NormalizedEvent } from '@/lib/investor-eye/types';

const MAP_EXAMPLES = [
  'What is shipping risk in the Red Sea?',
  'What is my portfolio exposed to?',
  'Energy pressure in Europe',
  'Satellites and cables over Taiwan',
  'What changed today?',
];

const AI_EXAMPLES = [
  'Why is Red Sea shipping risk rising?',
  'How could the Israel–Iran conflict reach my book?',
  'Which conflict matters most for my portfolio this week?',
];

type Mode = 'map' | 'ai';

interface AiState {
  loading: boolean;
  answer: string | null;
  citations: AskAiCitation[];
  error: string | null;
  hint: string | null;
  toolCalls: number;
}

const EMPTY_AI: AiState = { loading: false, answer: null, citations: [], error: null, hint: null, toolCalls: 0 };

export function AskMap({
  open, onClose, context, onApply, windowHours, iso2, onOpenEvent,
}: {
  open: boolean;
  onClose: () => void;
  context: AskContext;
  onApply: (answer: AskAnswer) => void;
  windowHours: number;
  iso2: string | null;
  onOpenEvent?: (event: NormalizedEvent) => void;
}) {
  const [mode, setMode] = useState<Mode>('map');
  const [query, setQuery] = useState('');
  const [answer, setAnswer] = useState<AskAnswer | null>(null);
  const [ai, setAi] = useState<AiState>(EMPTY_AI);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setAnswer(null);
      setAi(EMPTY_AI);
      setQuery('');
      const id = window.setTimeout(() => inputRef.current?.focus(), 40);
      return () => window.clearTimeout(id);
    }
    abortRef.current?.abort();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const runMap = (text: string) => {
    const next = answerMapQuestion(text, context);
    setAnswer(next);
    onApply(next);
  };

  const runAi = async (text: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setAi({ ...EMPTY_AI, loading: true });
    try {
      const res = await fetch('/api/investor-eye/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: text,
          windowHours,
          iso2,
          portfolioWeights: context.weights,
        }),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as {
        answer?: string; citations?: AskAiCitation[]; error?: string; hint?: string; toolCalls?: number;
      };
      if (!res.ok) {
        setAi({
          ...EMPTY_AI,
          error: data.error ?? `AI request failed (${res.status})`,
          hint: data.hint ?? null,
        });
        return;
      }
      setAi({
        loading: false,
        answer: data.answer ?? 'The model returned no answer.',
        citations: Array.isArray(data.citations) ? data.citations : [],
        error: null,
        hint: null,
        toolCalls: data.toolCalls ?? 0,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      setAi({ ...EMPTY_AI, error: err instanceof Error ? err.message : 'AI request failed' });
    }
  };

  const submit = () => {
    const text = query.trim();
    if (!text) return;
    if (mode === 'map') runMap(text);
    else void runAi(text);
  };

  const openCitation = (citation: AskAiCitation) => {
    const event = context.events.find((e) => String(e.id ?? e.dedupKey) === citation.id);
    if (event && onOpenEvent) {
      onOpenEvent(event);
      onClose();
      return;
    }
    if (citation.url) window.open(citation.url, '_blank', 'noopener,noreferrer');
  };

  const examples = mode === 'map' ? MAP_EXAMPLES : AI_EXAMPLES;
  const busy = mode === 'ai' && ai.loading;

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-start justify-center bg-black/55 px-3 pt-[10vh] backdrop-blur-sm">
      <div className="w-full max-w-[720px] overflow-hidden rounded-2xl border border-white/12 bg-[#06080a]/95 shadow-[0_30px_100px_rgba(0,0,0,0.8)]">
        <div className="flex items-center gap-2 border-b border-white/[0.07] px-3 py-2.5">
          <ScanEye size={13} className="text-primary" />
          <span className="font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-foreground">Ask the map</span>
          <div className="ml-2 flex rounded-md border border-white/10 p-0.5">
            {(['map', 'ai'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                aria-pressed={mode === m}
                className={
                  mode === m
                    ? 'rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[7.5px] uppercase tracking-wider text-primary'
                    : 'rounded px-1.5 py-0.5 font-mono text-[7.5px] uppercase tracking-wider text-muted-foreground hover:text-foreground'
                }
              >
                {m === 'map' ? 'Map' : 'AI analyst'}
              </button>
            ))}
          </div>
          <span className="ml-auto font-mono text-[7px] uppercase tracking-wider text-muted-foreground/45">
            {mode === 'map' ? 'observed data only' : 'AI · not verified'}
          </span>
          <button type="button" onClick={onClose} className="ml-1 text-muted-foreground hover:text-foreground cursor-pointer" aria-label="Close ask the map">
            <X size={12} />
          </button>
        </div>

        <form
          className="flex items-center gap-2 border-b border-white/[0.07] px-3 py-2"
          onSubmit={(e) => { e.preventDefault(); submit(); }}
        >
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={mode === 'map'
              ? 'Ask about a country, channel, your book, or a layer…'
              : 'Ask a conflict question — evidence and uncertainty required…'}
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-foreground placeholder:text-muted-foreground/45 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || !query.trim()}
            className="flex items-center gap-1 rounded border border-primary/35 bg-primary/10 px-2 py-1 font-mono text-[8px] font-bold uppercase tracking-wider text-primary hover:bg-primary/20 disabled:opacity-40 cursor-pointer"
          >
            {busy && <Loader2 size={9} className="animate-spin" />}
            {mode === 'map' ? 'Ask' : busy ? 'Thinking' : 'Ask AI'}
          </button>
        </form>

        <div className="max-h-[56vh] overflow-y-auto px-3 py-2.5 scrollbar-hide">
          {/* ---------------------------- AI answer ---------------------------- */}
          {mode === 'ai' && (
            <div className="space-y-2">
              {!ai.answer && !ai.error && !ai.loading && (
                <div className="space-y-1">
                  <p className="text-[10px] leading-relaxed text-muted-foreground/70">
                    The AI analyst reads the same observed events as the map plus read-only retrieval tools. It cites the events it used and separates observed facts from background and inference. Answers are not verified.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {examples.map((example) => (
                      <button
                        key={example}
                        type="button"
                        onClick={() => { setQuery(example); void runAi(example); }}
                        className="rounded border border-white/10 px-1.5 py-0.5 text-[8px] text-muted-foreground hover:border-primary/30 hover:text-foreground cursor-pointer"
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {ai.loading && (
                <div className="flex items-center gap-2 py-6 text-[10px] text-muted-foreground/70">
                  <Loader2 size={12} className="animate-spin text-primary" />
                  Reading the scoped events and tools…
                </div>
              )}

              {ai.error && (
                <div className="rounded-lg border border-red-400/20 bg-red-400/[0.05] px-2 py-2 text-[10px] leading-relaxed text-red-200/90">
                  <div className="font-semibold">{ai.error}</div>
                  {ai.hint && <div className="mt-1 text-[9px] text-red-200/70">{ai.hint}</div>}
                  <button
                    type="button"
                    onClick={() => openSettingsSection('ai')}
                    className="mt-1.5 rounded border border-red-300/30 px-1.5 py-0.5 font-mono text-[7.5px] uppercase tracking-wider text-red-100 hover:bg-red-300/10 cursor-pointer"
                  >
                    Open AI settings
                  </button>
                </div>
              )}

              {ai.answer && (
                <div className="space-y-2">
                  <div className="whitespace-pre-wrap text-[10.5px] leading-relaxed text-foreground/90">{ai.answer}</div>
                  {ai.citations.length > 0 && (
                    <div className="border-t border-white/[0.06] pt-2">
                      <div className="mb-1 font-mono text-[7.5px] uppercase tracking-wider text-muted-foreground/50">
                        Cited events
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {ai.citations.map((c) => (
                          <button
                            key={`${c.id}:${c.title}`}
                            type="button"
                            onClick={() => openCitation(c)}
                            title={c.source}
                            className="max-w-full truncate rounded border border-white/12 bg-white/[0.03] px-1.5 py-0.5 text-left text-[8px] text-muted-foreground hover:border-primary/35 hover:text-foreground cursor-pointer"
                          >
                            {c.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 border-t border-white/[0.06] pt-2">
                    <button
                      type="button"
                      onClick={() => { setAi(EMPTY_AI); setQuery(''); inputRef.current?.focus(); }}
                      className="rounded border border-white/10 px-2 py-1 font-mono text-[7.5px] uppercase tracking-wider text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      Ask again
                    </button>
                    <span className="ml-auto font-mono text-[7px] text-muted-foreground/40">
                      {ai.toolCalls} tool call{ai.toolCalls === 1 ? '' : 's'} · not a forecast · not advice
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* --------------------------- Map answer --------------------------- */}
          {mode === 'map' && (
            <div className="space-y-2">
              {!answer && (
                <div className="space-y-1">
                  <p className="text-[10px] leading-relaxed text-muted-foreground/70">
                    Answers are built from the events, exposure rows and portfolio currently on this map. The parser enables the layers and highlights the countries it used.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {examples.map((example) => (
                      <button
                        key={example}
                        type="button"
                        onClick={() => { setQuery(example); runMap(example); }}
                        className="rounded border border-white/10 px-1.5 py-0.5 text-[8px] text-muted-foreground hover:border-primary/30 hover:text-foreground cursor-pointer"
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {answer && (
                <div className="space-y-2">
                  <p className="text-[10.5px] leading-relaxed text-foreground/90">{answer.answer}</p>
                  {(answer.layers.length > 0 || answer.highlights.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1">
                      {answer.layers.map((id) => (
                        <span key={id} className="rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 font-mono text-[7.5px] uppercase tracking-wider text-primary">
                          + {LAYER_META[id]?.name ?? id}
                        </span>
                      ))}
                      {answer.highlights.length > 0 && (
                        <span className="rounded border border-white/10 px-1.5 py-0.5 font-mono text-[7.5px] uppercase tracking-wider text-muted-foreground">
                          {answer.highlights.join(' · ')} highlighted
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 border-t border-white/[0.06] pt-2">
                    <button
                      type="button"
                      onClick={() => { setAnswer(null); setQuery(''); inputRef.current?.focus(); }}
                      className="rounded border border-white/10 px-2 py-1 font-mono text-[7.5px] uppercase tracking-wider text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      Ask again
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded border border-primary/30 bg-primary/10 px-2 py-1 font-mono text-[7.5px] uppercase tracking-wider text-primary hover:bg-primary/20 cursor-pointer"
                    >
                      Keep annotation
                    </button>
                    <span className="ml-auto font-mono text-[7px] text-muted-foreground/40">no model · no forecast</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
