'use client';

// ── PersonalityEditor ────────────────────────────────────────────────────────
// Compact, frosted-glass Personality Studio shared by Create Bot and Bot Detail.
// Lets users pick one of 10 distinct archetypes (or auto-match a famous investor
// preset), tune 6 behavioral sliders, choose format/room role, add custom quirks,
// and poke the live preview card before saving.

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ChevronDown, Sparkles } from '@/lib/icons';
import {
  FORMAT_STYLE_LABELS,
  PERSONALITY_ARCHETYPES,
  ROOM_ROLE_LABELS,
  cloneArchetypePersonality,
  investorPersonalityFor,
  personalityBadges,
  pickQuip,
  type BotPersonality,
  type PersonalityTraits,
  type ResponseFormatStyle,
  type RoomRole,
} from '@/lib/bots/personality';

const TRAIT_SLIDERS: ReadonlyArray<{
  key: keyof PersonalityTraits;
  label: string;
  low: string;
  high: string;
}> = [
  { key: 'casualness', label: 'Tone', low: 'Formal', high: 'Casual' },
  { key: 'humor', label: 'Wit', low: 'Serious', high: 'Playful' },
  { key: 'skepticism', label: 'Skepticism', low: 'Open', high: 'Contrarian' },
  { key: 'energy', label: 'Energy', low: 'Calm', high: 'Kinetic' },
  { key: 'verbosity', label: 'Length', low: 'Terse', high: 'Detailed' },
  { key: 'conviction', label: 'Conviction', low: 'Balanced', high: 'Bold' },
];

export interface PersonalityEditorProps {
  value: BotPersonality;
  onChange: (next: BotPersonality) => void;
  /** Optional likenessId from the Pixel Investor gallery to offer a 1-click match. */
  investorLikenessId?: string;
  /** Optional compact label override. */
  compact?: boolean;
}

export function PersonalityEditor({
  value,
  onChange,
  investorLikenessId,
  compact = false,
}: PersonalityEditorProps) {
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [sampleQuip, setSampleQuip] = useState<string>('');

  const investorMatch = investorLikenessId && value.investorPresetId !== investorLikenessId
    ? investorPersonalityFor(investorLikenessId)
    : null;

  const selectArchetype = (id: BotPersonality['archetypeId']) => {
    const next = cloneArchetypePersonality(id);
    setSampleQuip(pickQuip(next.voice.quips.poke));
    onChange(next);
  };

  const updateTrait = (key: keyof PersonalityTraits, n: number) => {
    onChange({
      ...value,
      traits: { ...value.traits, [key]: Math.max(0, Math.min(100, Math.round(n))) },
      motion: {
        ...value.motion,
        arousal: Math.max(-1, Math.min(1, ((key === 'energy' ? n : value.traits.energy) - 50) / 50)),
        pleasure: Math.max(-1, Math.min(1, ((key === 'humor' ? n : value.traits.humor) - 45) / 55)),
        dominance: Math.max(-1, Math.min(1, ((key === 'conviction' ? n : value.traits.conviction) - 50) / 50)),
        motionStyle:
          (key === 'energy' ? n : value.traits.energy) >= 75
            ? 'expressive'
            : (key === 'energy' ? n : value.traits.energy) <= 30
              ? 'calm'
              : 'lively',
      },
    });
  };

  const badges = personalityBadges(value);

  return (
    <div className="space-y-3">
      {/* 1-click Investor Personality Match banner */}
      {investorMatch && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-xs">
          <div className="min-w-0">
            <span className="font-medium text-amber-200">Match investor personality</span>
            <p className="truncate text-[11px] text-amber-100/75">{investorMatch.voice.tagline}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 shrink-0 border-amber-300/30 bg-amber-400/15 text-[11px] text-amber-100 hover:bg-amber-400/25"
            onClick={() => {
              setSampleQuip(pickQuip(investorMatch.voice.greetings));
              onChange(investorMatch);
            }}
          >
            <Sparkles size={12} className="mr-1" />
            Apply
          </Button>
        </div>
      )}

      {/* Archetype Grid */}
      <div className={cn('grid gap-1.5', compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-5')}>
        {PERSONALITY_ARCHETYPES.map((arch) => {
          const active = value.archetypeId === arch.id && !value.investorPresetId;
          return (
            <button
              key={arch.id}
              type="button"
              onClick={() => selectArchetype(arch.id)}
              title={arch.shortDesc}
              className={cn(
                'flex flex-col items-start rounded-xl border px-2.5 py-2 text-left transition-colors',
                active
                  ? 'border-primary/60 bg-primary/15 text-foreground'
                  : 'border-border/30 bg-white/[0.03] text-muted-foreground hover:border-border/60 hover:bg-white/[0.06] hover:text-foreground',
              )}
            >
              <span className="text-sm leading-none">{arch.emoji}</span>
              <span className="mt-1.5 line-clamp-1 text-[11px] font-medium text-foreground">
                {arch.name}
              </span>
              <span className="line-clamp-1 text-[10px] opacity-75">{arch.shortDesc}</span>
            </button>
          );
        })}
      </div>

      {/* Live Preview Line + Badges */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/25 bg-white/[0.03] px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {badges.map((b) => (
              <span
                key={b}
                className="rounded-full border border-border/40 bg-white/[0.05] px-2 py-0.5 text-[10px] font-medium text-foreground/90"
              >
                {b}
              </span>
            ))}
            <span className="rounded-full border border-border/30 px-2 py-0.5 text-[10px] text-muted-foreground">
              Role: {ROOM_ROLE_LABELS[value.chemistry.roomRole]}
            </span>
          </div>
          <p className="mt-1 text-[11px] italic text-muted-foreground">
            “{sampleQuip || value.voice.greetings[0] || value.voice.tagline}”
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 text-[11px]"
          onClick={() => setSampleQuip(pickQuip(value.voice.quips.poke, sampleQuip))}
        >
          Test poke
        </Button>
      </div>

      {/* Collapsible Fine-Tune Controls */}
      <button
        type="button"
        onClick={() => setCustomizeOpen((v) => !v)}
        className="flex w-full items-center justify-between rounded-lg px-1 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
      >
        <span>Fine-tune voice, format & quirks</span>
        <ChevronDown size={14} className={cn('transition-transform', customizeOpen && 'rotate-180')} />
      </button>

      {customizeOpen && (
        <div className="space-y-3 rounded-xl border border-border/25 bg-white/[0.02] p-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {TRAIT_SLIDERS.map((s) => (
              <label key={s.key} className="block space-y-1">
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span className="font-medium text-foreground/90">{s.label}</span>
                  <span>{s.low} · {value.traits[s.key]} · {s.high}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={value.traits[s.key]}
                  onChange={(e) => updateTrait(s.key, Number(e.target.value))}
                  className="h-1.5 w-full cursor-pointer accent-primary"
                />
              </label>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block space-y-1 text-[11px]">
              <span className="text-muted-foreground">Reply format</span>
              <select
                value={value.voice.formatStyle}
                onChange={(e) =>
                  onChange({
                    ...value,
                    voice: { ...value.voice, formatStyle: e.target.value as ResponseFormatStyle },
                  })
                }
                className="w-full rounded-lg border border-border/40 bg-background/60 px-2.5 py-1.5 text-xs text-foreground"
              >
                {Object.entries(FORMAT_STYLE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-[11px]">
              <span className="text-muted-foreground">Group room role</span>
              <select
                value={value.chemistry.roomRole}
                onChange={(e) =>
                  onChange({
                    ...value,
                    chemistry: { ...value.chemistry, roomRole: e.target.value as RoomRole },
                  })
                }
                className="w-full rounded-lg border border-border/40 bg-background/60 px-2.5 py-1.5 text-xs text-foreground"
              >
                {Object.entries(ROOM_ROLE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1 text-[11px]">
            <span className="text-muted-foreground">Custom quirks & pet peeves</span>
            <Input
              value={value.customNotes ?? ''}
              onChange={(e) => onChange({ ...value, customNotes: e.target.value })}
              placeholder="e.g. Obsessed with free cash flow yield; teases overly optimistic targets."
              className="h-8 text-xs"
            />
          </label>
        </div>
      )}
    </div>
  );
}
