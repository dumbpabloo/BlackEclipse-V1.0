'use client';

// A small, deterministic "Ask the map" surface. Unlike God's Eye's model-backed
// planet chat, every sentence here is assembled from observed counts already in
// the workbench, and the answer is paired with the exact layers/countries it
// annotated. That makes the map answer reproducible and auditable.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ScanEye, X } from '@/lib/icons';
import { answerMapQuestion, type AskAnswer, type AskContext } from '@/lib/investor-eye/ask-map';
import { LAYER_META } from '@/lib/investor-eye/layers';

const EXAMPLES = [
  'What is shipping risk in the Red Sea?',
  'What is my portfolio exposed to?',
  'Energy pressure in Europe',
  'Satellites and cables over Taiwan',
  'What changed today?',
];

export function AskMap({
  open, onClose, context, onApply,
}: {
  open: boolean;
  onClose: () => void;
  context: AskContext;
  onApply: (answer: AskAnswer) => void;
}) {
  const [query, setQuery] = useState('');
  const [answer, setAnswer] = useState<AskAnswer | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setAnswer(null);
      setQuery('');
      const id = window.setTimeout(() => inputRef.current?.focus(), 40);
      return () => window.clearTimeout(id);
    }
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

  const run = (text: string) => {
    const next = answerMapQuestion(text, context);
    setAnswer(next);
    onApply(next);
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-start justify-center bg-black/55 px-3 pt-[12vh] backdrop-blur-sm">
      <div className="w-full max-w-[680px] overflow-hidden rounded-2xl border border-white/12 bg-[#06080a]/95 shadow-[0_30px_100px_rgba(0,0,0,0.8)]">
        <div className="flex items-center gap-2 border-b border-white/[0.07] px-3 py-2.5">
          <ScanEye size={13} className="text-primary" />
          <span className="font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-foreground">Ask the map</span>
          <span className="ml-auto font-mono text-[7px] uppercase tracking-wider text-muted-foreground/45">observed data only</span>
          <button type="button" onClick={onClose} className="ml-1 text-muted-foreground hover:text-foreground cursor-pointer" aria-label="Close ask the map">
            <X size={12} />
          </button>
        </div>

        <form
          className="flex items-center gap-2 border-b border-white/[0.07] px-3 py-2"
          onSubmit={(e) => { e.preventDefault(); if (query.trim()) run(query); }}
        >
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask about a country, channel, your book, or a layer…"
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-foreground placeholder:text-muted-foreground/45 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded border border-primary/35 bg-primary/10 px-2 py-1 font-mono text-[8px] font-bold uppercase tracking-wider text-primary hover:bg-primary/20 cursor-pointer"
          >
            Ask
          </button>
        </form>

        <div className="max-h-[52vh] overflow-y-auto px-3 py-2.5 scrollbar-hide">
          {!answer && (
            <div className="space-y-1">
              <p className="text-[10px] leading-relaxed text-muted-foreground/70">
                Answers are built from the events, exposure rows and portfolio currently on this map. The parser enables the layers and highlights the countries it used.
              </p>
              <div className="mt-2 flex flex-wrap gap-1">
                {EXAMPLES.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => { setQuery(example); run(example); }}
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
      </div>
    </div>,
    document.body,
  );
}
