'use client';

// ── BotFunModes ──────────────────────────────────────────────────────────────
// One-click playful interaction modes displayed as subtle frosted-glass pills
// above the bot composer. Each mode injects a transient directive for the next
// turn without changing the bot's permanent objective.

import { cn } from '@/lib/utils';

export type FunModeId = 'hot-take' | 'roast' | 'conviction' | 'wildcard';

export interface FunModeSpec {
  id: FunModeId;
  emoji: string;
  label: string;
  hint: string;
  directive: string;
  includeStance?: boolean;
}

export const FUN_MODES: ReadonlyArray<FunModeSpec> = [
  {
    id: 'hot-take',
    emoji: '🔥',
    label: 'Hot Take',
    hint: '3 punchy sentences strictly in character',
    directive:
      'FUN MODE — HOT TAKE: Answer in 3 sharp, punchy sentences strictly in your own voice. ' +
      'Take a clear angle, stay 100% honest about any UNAVAILABLE data, and skip filler.',
    includeStance: true,
  },
  {
    id: 'roast',
    emoji: '🛡️',
    label: 'Roast / Stress-Test',
    hint: 'Find the 3 biggest blind spots in my idea',
    directive:
      'FUN MODE — STRESS-TEST: Playfully but incisively tear apart the idea or position in the user message. ' +
      'Surface the 3 sharpest blind spots or failure modes using only verified facts (mark missing data UNAVAILABLE).',
    includeStance: true,
  },
  {
    id: 'conviction',
    emoji: '🎯',
    label: 'Conviction Check',
    hint: 'Emit a live Stance + Conviction meter card',
    directive:
      'FUN MODE — CONVICTION CHECK: Give your concise verdict, what confirms your thesis, and what invalidates it. ' +
      'End with a single line: [STANCE: BULLISH|BEARISH|SKEPTICAL|WATCH|NEUTRAL | CONVICTION: 0-100 | MOOD: excited|skeptical|smug|thinking|happy]',
    includeStance: true,
  },
  {
    id: 'wildcard',
    emoji: '🎲',
    label: 'Surprise Me',
    hint: 'An unexpected angle in your voice',
    directive:
      'FUN MODE — WILDCARD: Bring an unexpected, sharp second-order angle strictly through your persona lens. ' +
      'Keep it crisp, grounded in real facts, and genuinely thought-provoking.',
    includeStance: true,
  },
];

export interface BotFunModesProps {
  active: FunModeId | null;
  onSelect: (mode: FunModeId | null) => void;
}

export function BotFunModes({ active, onSelect }: BotFunModesProps) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-1 pb-1.5" role="group" aria-label="Fun interaction modes">
      {FUN_MODES.map((m) => {
        const isActive = active === m.id;
        return (
          <button
            key={m.id}
            type="button"
            title={m.hint}
            aria-pressed={isActive}
            onClick={() => onSelect(isActive ? null : m.id)}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
              isActive
                ? 'border-primary/60 bg-primary/20 text-foreground'
                : 'border-border/35 bg-white/[0.03] text-muted-foreground hover:border-border/60 hover:bg-white/[0.06] hover:text-foreground',
            )}
          >
            <span aria-hidden="true">{m.emoji}</span>
            <span>{m.label}</span>
          </button>
        );
      })}
    </div>
  );
}
