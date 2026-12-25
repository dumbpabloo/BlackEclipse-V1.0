// ── Ghost Studio Editor ──────────────────────────────────────────────────────
// visi-inspired full ghost studio editor: live HD WebGL stage with Undo/Redo,
// backdrop switcher, PNG/JSON export, Ghost/Orb form toggle, 7 mood pills,
// 6 one-shot gesture buttons, scale previews, and 5 inspector tabs (Shape,
// Face, Color, Motion & FX, Personality).

'use client';

import { useCallback, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  Activity,
  Check,
  Copy,
  Download,
  Eye,
  Grid3x3,
  Heart,
  Palette,
  Redo2,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Undo2,
} from '@/lib/icons';
import { useT } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import {
  GHOST_PALETTE,
  ghostSpecKey,
  resolveGhostTuning,
  type GhostGesture,
  type GhostSpec,
  type GhostTuning,
} from '@/lib/bots/ghost';
import type { GhostMood } from '@/lib/bots/ghost-mood';
import { GhostAvatar } from './ghost-avatar';
import { GhostStudioTabBody, type GhostStudioTab } from './ghost-studio-tabs';

export interface GhostCustomizerProps {
  spec: GhostSpec;
  onChange: (spec: GhostSpec) => void;
  onRandomize: () => void;
  onReset: () => void;
  className?: string;
}

type StageBackdrop = 'obsidian' | 'glass' | 'checker' | 'light';

const BACKDROP_STYLES: Record<StageBackdrop, string> = {
  obsidian: 'border border-white/10 bg-[radial-gradient(circle_at_50%_38%,rgba(30,34,58,0.92),rgba(8,10,16,0.96))]',
  glass: 'glass-card-subtle',
  checker: 'border border-white/10 bg-[linear-gradient(45deg,rgba(255,255,255,0.06)_25%,transparent_25%,transparent_75%,rgba(255,255,255,0.06)_75%),linear-gradient(45deg,rgba(255,255,255,0.06)_25%,transparent_25%,transparent_75%,rgba(255,255,255,0.06)_75%)] bg-[length:16px_16px] bg-[position:0_0,8px_8px]',
  light: 'border border-black/10 bg-[#ece8df]',
};

const MOOD_OPTIONS: ReadonlyArray<{ id: GhostMood; label: string }> = [
  { id: 'idle', label: 'Idle' },
  { id: 'thinking', label: 'Think' },
  { id: 'working', label: 'Work' },
  { id: 'speaking', label: 'Speak' },
  { id: 'waiting', label: 'Wait' },
  { id: 'happy', label: 'Happy' },
  { id: 'sad', label: 'Fail' },
];

const GESTURE_OPTIONS: ReadonlyArray<{ id: GhostGesture; label: string }> = [
  { id: 'soft-nod', label: 'Soft Nod' },
  { id: 'hard-nod', label: 'Hard Nod' },
  { id: 'up-nod', label: 'Up Nod' },
  { id: 'tilt', label: 'Tilt' },
  { id: 'shake', label: 'Shake' },
  { id: 'glance', label: 'Glance' },
  { id: 'hop', label: 'Hop' },
  { id: 'wink', label: 'Wink' },
  { id: 'double-take', label: 'Double-Take' },
  { id: 'spin', label: 'Spin' },
];

const TABS: ReadonlyArray<{ id: GhostStudioTab; label: string; icon: typeof Eye }> = [
  { id: 'shape', label: 'Shape', icon: SlidersHorizontal },
  { id: 'face', label: 'Face', icon: Eye },
  { id: 'color', label: 'Color', icon: Palette },
  { id: 'motion', label: 'Motion', icon: Activity },
  { id: 'personality', label: 'Mood', icon: Heart },
];

function randomizeTab(spec: GhostSpec, tab: GhostStudioTab): GhostSpec {
  const t = resolveGhostTuning(spec.tuning);
  if (tab === 'shape') {
    return {
      ...spec,
      variant: Math.floor(Math.random() * 4),
      tuning: {
        ...t,
        widthScale: +(0.86 + Math.random() * 0.28).toFixed(2),
        heightScale: +(0.86 + Math.random() * 0.28).toFixed(2),
        skirtFlare: +(0.5 + Math.random() * 1.1).toFixed(2),
        waveCount: 2 + Math.floor(Math.random() * 4),
        waveDepth: +(0.6 + Math.random() * 0.9).toFixed(2),
      },
    };
  }
  if (tab === 'face') {
    return {
      ...spec,
      eyes: Math.floor(Math.random() * 6),
      mouth: Math.random() < 0.65 ? Math.floor(Math.random() * 6) : 0,
      accessory: Math.random() < 0.65 ? Math.floor(Math.random() * 7) : 0,
      tuning: { ...t, eyeMode: Math.random() < 0.35 ? 'luminous' : 'glossy' },
    };
  }
  if (tab === 'color') {
    const p = GHOST_PALETTE[Math.floor(Math.random() * GHOST_PALETTE.length)];
    return {
      ...spec,
      bodyColor: p.body,
      accentColor: p.accent,
      midColor: p.mid,
      tuning: { ...t, hueShift: 0, tintStrength: 0 },
    };
  }
  if (tab === 'motion') {
    return {
      ...spec,
      pattern: Math.floor(Math.random() * 8),
      tuning: {
        ...t,
        auroraIntensity: +(1.0 + Math.random() * 0.8).toFixed(2),
        rimIridescence: +(0.8 + Math.random() * 1.0).toFixed(2),
        flowSpeed: +(0.7 + Math.random() * 1.3).toFixed(2),
        swirl: +(0.4 + Math.random() * 1.3).toFixed(2),
        spikiness: +(0.5 + Math.random() * 1.1).toFixed(2),
      },
    };
  }
  return spec;
}

export function GhostCustomizer({
  spec,
  onChange,
  onRandomize,
  onReset,
  className,
}: GhostCustomizerProps) {
  const t = useT();
  const [tab, setTab] = useState<GhostStudioTab>('shape');
  const [mood, setMood] = useState<GhostMood>('idle');
  const [formOrb, setFormOrb] = useState(false);
  const [backdrop, setBackdrop] = useState<StageBackdrop>('obsidian');
  const [gesture, setGesture] = useState<{ kind: GhostGesture; nonce: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [past, setPast] = useState<GhostSpec[]>([]);
  const [future, setFuture] = useState<GhostSpec[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);

  const tune = resolveGhostTuning(spec.tuning);
  const effectiveMood: GhostMood = formOrb ? 'working' : mood;

  const commit = useCallback(
    (next: GhostSpec) => {
      if (ghostSpecKey(next) === ghostSpecKey(spec)) return;
      setPast((prev) => [...prev.slice(-29), spec]);
      setFuture([]);
      onChange(next);
    },
    [onChange, spec],
  );

  const handleSpecPatch = useCallback(
    (patch: Partial<GhostSpec>) => commit({ ...spec, ...patch }),
    [commit, spec],
  );

  const handleTunePatch = useCallback(
    (patch: Partial<GhostTuning>) => commit({ ...spec, tuning: { ...tune, ...patch } }),
    [commit, spec, tune],
  );

  const handleUndo = useCallback(() => {
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setPast((list) => list.slice(0, -1));
    setFuture((list) => [spec, ...list.slice(0, 29)]);
    onChange(prev);
  }, [onChange, past, spec]);

  const handleRedo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((list) => list.slice(1));
    setPast((list) => [...list.slice(-29), spec]);
    onChange(next);
  }, [future, onChange, spec]);

  const handleCopyJson = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(spec, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard may be blocked */
    }
  }, [spec]);

  const handleDownloadPng = useCallback(() => {
    const canvas = stageRef.current?.querySelector('canvas');
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = 'eclipse-ghost.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  }, []);

  const triggerGesture = useCallback((kind: GhostGesture) => {
    setGesture((prev) => ({ kind, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  return (
    <div className={cn('glass-card rounded-2xl p-4', className)}>
      <div className="flex flex-col gap-5 lg:flex-row">
        {/* ── Left: Live HD WebGL Ghost Stage ────────────────────────────── */}
        <div className="flex shrink-0 flex-col items-center gap-2.5 lg:w-64">
          {/* Stage top controls */}
          <div className="flex w-full items-center justify-between gap-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleUndo}
                disabled={past.length === 0}
                title="Undo"
                aria-label="Undo"
                className="glass-card-subtle inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
              >
                <Undo2 size={13} />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={future.length === 0}
                title="Redo"
                aria-label="Redo"
                className="glass-card-subtle inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
              >
                <Redo2 size={13} />
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setFormOrb((v) => !v)}
                className="glass-card-subtle rounded-lg px-2 py-1 text-[10px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
              >
                {formOrb ? 'Orb' : 'Ghost'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setBackdrop((b) =>
                    b === 'obsidian' ? 'glass' : b === 'glass' ? 'checker' : b === 'checker' ? 'light' : 'obsidian',
                  )
                }
                title="Cycle backdrop"
                aria-label="Cycle backdrop"
                className="glass-card-subtle inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <Grid3x3 size={13} />
              </button>
            </div>
          </div>

          {/* Main HD Stage */}
          <div
            ref={stageRef}
            className={cn(
              'relative flex h-56 w-56 items-center justify-center overflow-hidden rounded-2xl shadow-inner transition-colors',
              BACKDROP_STYLES[backdrop],
            )}
          >
            <GhostAvatar spec={spec} size={208} mood={effectiveMood} gesture={gesture} live interactive />
            <span className="pointer-events-none absolute top-1.5 left-2 rounded bg-black/40 px-1.5 py-0.5 text-[9px] text-white/55">
              Pet · Poke · Drag
            </span>
            <span className="pointer-events-none absolute bottom-1.5 right-2 rounded bg-black/45 px-1.5 py-0.5 font-mono text-[9px] text-white/60">
              3D HD
            </span>
          </div>

          {/* Lifecycle Mood Pills */}
          <div className="flex w-full flex-wrap justify-center gap-1">
            {MOOD_OPTIONS.map((m) => {
              const active = !formOrb && mood === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setFormOrb(false);
                    setMood(m.id);
                  }}
                  className={cn(
                    'rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
                    active ? 'bg-white/[0.16] text-foreground' : 'text-muted-foreground hover:bg-white/[0.06] hover:text-foreground',
                  )}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {/* One-shot Gesture Triggers */}
          <div className="flex w-full flex-wrap justify-center gap-1">
            {GESTURE_OPTIONS.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => triggerGesture(g.id)}
                className="rounded-md bg-white/[0.035] px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground cursor-pointer"
              >
                {g.label}
              </button>
            ))}
          </div>

          {/* In-App Scale Previews */}
          <div className="glass-card-subtle flex w-full items-center justify-center gap-3 rounded-xl px-3 py-2">
            <div className="flex items-center gap-1">
              <GhostAvatar spec={spec} size={28} mood={effectiveMood} live />
              <span className="text-[10px] text-muted-foreground">Menu</span>
            </div>
            <div className="h-5 w-px bg-white/10" />
            <div className="flex items-center gap-1">
              <GhostAvatar spec={spec} size={36} mood={effectiveMood} live />
              <span className="text-[10px] text-muted-foreground">Chat</span>
            </div>
          </div>

          {/* Actions — one primary row, one compact utility row */}
          <div className="flex w-full flex-col gap-1.5">
            <div className="flex w-full gap-1.5">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setPast((prev) => [...prev.slice(-29), spec]);
                  setFuture([]);
                  onRandomize();
                }}
                className="h-8 flex-1 cursor-pointer gap-1.5 text-[11px]"
              >
                <Shuffle size={12} /> {t('bots.randomize')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => commit(randomizeTab(spec, tab))}
                title="Randomize the current step"
                className="h-8 cursor-pointer gap-1.5 text-[11px]"
              >
                <Shuffle size={12} /> Tab
              </Button>
            </div>
            <div className="flex w-full items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={handleDownloadPng}
                className="h-7 flex-1 cursor-pointer gap-1.5 text-[10.5px]"
              >
                <Download size={12} /> PNG
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={handleCopyJson}
                className="h-7 flex-1 cursor-pointer gap-1.5 text-[10.5px]"
              >
                {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'JSON'}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setPast((prev) => [...prev.slice(-29), spec]);
                  setFuture([]);
                  onReset();
                }}
                className="h-7 cursor-pointer gap-1.5 text-[10.5px] text-muted-foreground hover:text-foreground"
              >
                <RotateCcw size={11} /> {t('common.reset')}
              </Button>
            </div>
          </div>
        </div>

        {/* ── Right: 5-Tab Studio Inspector ──────────────────────────────── */}
        <div className="min-w-0 flex-1 space-y-4">
          <div className="flex flex-wrap gap-1 border-b border-border/10 pb-2.5">
            {TABS.map(({ id, label, icon: Icon }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer',
                    active
                      ? 'bg-white/[0.14] text-foreground'
                      : 'text-muted-foreground hover:bg-white/[0.06] hover:text-foreground',
                  )}
                >
                  <Icon size={13} />
                  {label}
                </button>
              );
            })}
          </div>

          <GhostStudioTabBody
            tab={tab}
            spec={spec}
            tune={tune}
            onSpec={handleSpecPatch}
            onTune={handleTunePatch}
          />
        </div>
      </div>
    </div>
  );
}
