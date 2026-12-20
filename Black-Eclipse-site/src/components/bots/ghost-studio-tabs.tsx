// ── Ghost Studio Inspector Tabs ──────────────────────────────────────────────
// Extracted from `ghost-customizer.tsx` to keep both files small and readable.
// Implements the 5 visi-inspired studio tabs: Shape, Face, Color, Motion & FX,
// and Personality (PAD resting mood + behavior toggles).

'use client';

import { cn } from '@/lib/utils';
import {
  GHOST_PALETTE,
  type GhostSpec,
  type GhostTuning,
} from '@/lib/bots/ghost';
import { GhostAvatar } from './ghost-avatar';

export type GhostStudioTab = 'shape' | 'face' | 'color' | 'motion' | 'personality';

const VARIANT_LABELS = ['Classic', 'Wide', 'Tall', 'Slim'] as const;
const EYE_LABELS = ['Pill', 'Oval', 'Happy', 'Star', 'Sleepy', 'Sparkle'] as const;
const MOUTH_LABELS = ['None', 'Smile', 'Open', 'Calm', 'Oh!', 'Cat :3'] as const;
const ACCESSORY_LABELS = ['None', 'Antenna', 'Sprout', 'Halo', 'Horns', 'Phones', 'Crown'] as const;
const PATTERN_LABELS = [
  'Curtains', 'Stipple', 'Embers', 'Helix', 'Caustics', 'Solar', 'Nebula', 'Holo',
] as const;

const PAD_PRESETS: ReadonlyArray<{ label: string; p: number; a: number; d: number }> = [
  { label: 'Neutral', p: 0, a: 0, d: 0 },
  { label: 'Calm', p: 0.7, a: -0.8, d: 0.4 },
  { label: 'Warm', p: 0.5, a: 0.1, d: 0.25 },
  { label: 'Curious', p: 0.9, a: 0.8, d: -0.6 },
  { label: 'Delighted', p: 1, a: 1, d: 0.9 },
  { label: 'Sleepy', p: -0.4, a: -0.9, d: -0.5 },
];

function StudioSlider({
  label,
  value,
  min,
  max,
  step = 0.05,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block space-y-1">
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="font-medium">{label}</span>
        <span className="font-mono text-[10px] text-foreground/80">
          {format ? format(value) : value.toFixed(2)}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-primary"
      />
    </label>
  );
}

function ChipRow({
  label,
  items,
  selected,
  onPick,
}: {
  label: string;
  items: ReadonlyArray<string>;
  selected: number;
  onPick: (index: number) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] font-semibold tracking-wide text-muted-foreground">
        <span>{label}</span>
        <span className="font-normal text-muted-foreground/70">{items[selected] ?? items[0]}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((name, i) => {
          const active = selected === i;
          return (
            <button
              key={name}
              type="button"
              onClick={() => onPick(i)}
              className={cn(
                'rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                active
                  ? 'border-white/45 bg-white/[0.14] text-foreground'
                  : 'border-white/[0.06] bg-white/[0.03] text-muted-foreground hover:border-white/15 hover:bg-white/[0.08] hover:text-foreground',
              )}
            >
              {name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      aria-pressed={checked}
      className="glass-card-subtle flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs text-foreground cursor-pointer"
    >
      <span>{label}</span>
      <span
        className={cn(
          'inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors',
          checked ? 'bg-primary' : 'bg-white/15',
        )}
      >
        <span
          className={cn(
            'h-4 w-4 rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-4' : 'translate-x-0',
          )}
        />
      </span>
    </button>
  );
}

export function GhostStudioTabBody({
  tab,
  spec,
  tune,
  onSpec,
  onTune,
}: {
  tab: GhostStudioTab;
  spec: GhostSpec;
  tune: GhostTuning;
  onSpec: (patch: Partial<GhostSpec>) => void;
  onTune: (patch: Partial<GhostTuning>) => void;
}) {
  if (tab === 'shape') {
    return (
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-semibold tracking-wide text-muted-foreground">
            <span>Silhouette</span>
            <span className="font-normal text-muted-foreground/70">{VARIANT_LABELS[spec.variant]}</span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {VARIANT_LABELS.map((label, i) => {
              const active = spec.variant === i;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => onSpec({ variant: i })}
                  className={cn(
                    'flex flex-col items-center gap-1 rounded-xl border px-2 py-2 transition-colors cursor-pointer',
                    active
                      ? 'border-white/45 bg-white/[0.12] text-foreground'
                      : 'border-white/[0.06] bg-white/[0.03] text-muted-foreground hover:border-white/15 hover:bg-white/[0.08] hover:text-foreground',
                  )}
                >
                  <GhostAvatar spec={{ ...spec, variant: i }} size={38} live />
                  <span className="text-[10px] font-medium">{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StudioSlider label="Width" value={tune.widthScale} min={0.75} max={1.25} step={0.02} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onTune({ widthScale: v })} />
          <StudioSlider label="Height" value={tune.heightScale} min={0.75} max={1.25} step={0.02} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onTune({ heightScale: v })} />
          <StudioSlider label="Skirt flare" value={tune.skirtFlare} min={0} max={1.8} onChange={(v) => onTune({ skirtFlare: v })} />
          <StudioSlider label="Wave count" value={tune.waveCount} min={2} max={5} step={1} format={(v) => `${v}`} onChange={(v) => onTune({ waveCount: v })} />
          <StudioSlider label="Wave depth" value={tune.waveDepth} min={0.2} max={1.8} onChange={(v) => onTune({ waveDepth: v })} />
          <StudioSlider label="Orb size" value={tune.orbSize} min={0.75} max={1.25} step={0.02} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onTune({ orbSize: v })} />
        </div>
      </div>
    );
  }

  if (tab === 'face') {
    return (
      <div className="space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">Eye mode</span>
          <div className="inline-flex rounded-lg glass-card-subtle p-0.5">
            {(['glossy', 'luminous'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onTune({ eyeMode: mode })}
                className={cn(
                  'rounded-md px-2.5 py-1 text-[11px] font-medium capitalize transition-colors cursor-pointer',
                  tune.eyeMode === mode ? 'bg-white/[0.14] text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {mode === 'glossy' ? 'Glossy Dark' : 'Luminous'}
              </button>
            ))}
          </div>
        </div>

        <ChipRow label="Eyes" items={EYE_LABELS} selected={spec.eyes} onPick={(i) => onSpec({ eyes: i })} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StudioSlider label="Eye size" value={tune.eyeSize} min={0.65} max={1.45} step={0.02} onChange={(v) => onTune({ eyeSize: v })} />
          <StudioSlider label="Eye spacing" value={tune.eyeSpacing} min={0.7} max={1.35} step={0.02} onChange={(v) => onTune({ eyeSpacing: v })} />
          <StudioSlider label="Eye tilt" value={tune.eyeTilt} min={-0.4} max={0.4} step={0.02} format={(v) => `${Math.round((v * 180) / Math.PI)}°`} onChange={(v) => onTune({ eyeTilt: v })} />
          <StudioSlider label="Blush" value={tune.blushIntensity} min={0} max={1} step={0.02} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onTune({ blushIntensity: v })} />
        </div>
        <ChipRow label="Mouth" items={MOUTH_LABELS} selected={spec.mouth} onPick={(i) => onSpec({ mouth: i })} />
        <ChipRow label="Accessory" items={ACCESSORY_LABELS} selected={spec.accessory} onPick={(i) => onSpec({ accessory: i })} />
      </div>
    );
  }

  if (tab === 'color') {
    const midValue = spec.midColor ?? spec.bodyColor;
    return (
      <div className="space-y-3.5">
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">Vibrant palettes</div>
          <div className="flex flex-wrap items-center gap-2">
            {GHOST_PALETTE.map((pair, idx) => {
              const active =
                spec.bodyColor.toLowerCase() === pair.body.toLowerCase() &&
                spec.accentColor.toLowerCase() === pair.accent.toLowerCase() &&
                (spec.midColor ?? '').toLowerCase() === (pair.mid ?? '').toLowerCase();
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onSpec({ bodyColor: pair.body, accentColor: pair.accent, midColor: pair.mid })}
                  aria-pressed={active}
                  className={cn(
                    'h-7 w-7 rounded-full border transition-transform cursor-pointer',
                    active ? 'scale-110 border-white ring-2 ring-white/35' : 'border-white/25 hover:scale-105',
                  )}
                  style={{
                    background: `linear-gradient(135deg, ${pair.body} 0%, ${pair.mid ?? pair.body} 50%, ${pair.accent} 100%)`,
                  }}
                />
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <label className="glass-card-subtle flex items-center justify-between rounded-xl px-2.5 py-1.5 text-[11px] text-muted-foreground cursor-pointer">
            <span>Crown</span>
            <input type="color" value={spec.bodyColor} onChange={(e) => onSpec({ bodyColor: e.target.value })} className="h-5 w-5 cursor-pointer rounded border-0 bg-transparent p-0" />
          </label>
          <label className="glass-card-subtle flex items-center justify-between rounded-xl px-2.5 py-1.5 text-[11px] text-muted-foreground cursor-pointer">
            <span>Core</span>
            <input type="color" value={midValue} onChange={(e) => onSpec({ midColor: e.target.value })} className="h-5 w-5 cursor-pointer rounded border-0 bg-transparent p-0" />
          </label>
          <label className="glass-card-subtle flex items-center justify-between rounded-xl px-2.5 py-1.5 text-[11px] text-muted-foreground cursor-pointer">
            <span>Hem</span>
            <input type="color" value={spec.accentColor} onChange={(e) => onSpec({ accentColor: e.target.value })} className="h-5 w-5 cursor-pointer rounded border-0 bg-transparent p-0" />
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StudioSlider label="Hue wheel turn" value={tune.hueShift} min={-180} max={180} step={1} format={(v) => `${v > 0 ? '+' : ''}${Math.round(v)}°`} onChange={(v) => onTune({ hueShift: v })} />
          <StudioSlider label="Saturation" value={tune.saturation} min={0.5} max={1.8} step={0.02} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onTune({ saturation: v })} />
          <StudioSlider label="Outer aura glow" value={tune.auraGlow} min={0} max={1.8} onChange={(v) => onTune({ auraGlow: v })} />
          <StudioSlider label="Tint strength" value={tune.tintStrength} min={0} max={0.75} step={0.02} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onTune({ tintStrength: v })} />
        </div>

        <label className="glass-card-subtle flex items-center justify-between rounded-xl px-3 py-1.5 text-[11px] text-muted-foreground cursor-pointer">
          <span>Global tint color</span>
          <span className="flex items-center gap-2 font-mono text-[10px] text-foreground/80">
            {tune.tintColor.toUpperCase()}
            <input type="color" value={tune.tintColor} onChange={(e) => onTune({ tintColor: e.target.value })} className="h-5 w-5 cursor-pointer rounded border-0 bg-transparent p-0" />
          </span>
        </label>
      </div>
    );
  }

  if (tab === 'motion') {
    return (
      <div className="space-y-4">
        <ChipRow label="Aurora FX" items={PATTERN_LABELS} selected={spec.pattern} onPick={(i) => onSpec({ pattern: i })} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <StudioSlider label="Aurora intensity" value={tune.auroraIntensity} min={0} max={2} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onTune({ auroraIntensity: v })} />
          <StudioSlider label="Iridescent rim" value={tune.rimIridescence} min={0} max={2} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onTune({ rimIridescence: v })} />
          <StudioSlider label="Aurora flow speed" value={tune.flowSpeed} min={0.2} max={2.5} onChange={(v) => onTune({ flowSpeed: v })} />
          <StudioSlider label="Swirl" value={tune.swirl} min={0} max={2} onChange={(v) => onTune({ swirl: v })} />
          <StudioSlider label="Shimmer / spikes" value={tune.spikiness} min={0} max={1.8} onChange={(v) => onTune({ spikiness: v })} />
          <StudioSlider label="Float speed" value={tune.floatSpeed} min={0.2} max={2.2} onChange={(v) => onTune({ floatSpeed: v })} />
          <StudioSlider label="Float height" value={tune.floatHeight} min={0} max={2} onChange={(v) => onTune({ floatHeight: v })} />
          <StudioSlider label="Gloss shine" value={tune.gloss} min={0} max={2} onChange={(v) => onTune({ gloss: v })} />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">Resting mood preset (PAD)</div>
        <div className="flex flex-wrap gap-1.5">
          {PAD_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => onTune({ pleasure: preset.p, arousal: preset.a, dominance: preset.d })}
              className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-white/20 hover:bg-white/[0.09] hover:text-foreground cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <StudioSlider label="Pleasure" value={tune.pleasure} min={-1} max={1} step={0.05} onChange={(v) => onTune({ pleasure: v })} />
        <StudioSlider label="Arousal" value={tune.arousal} min={-1} max={1} step={0.05} onChange={(v) => onTune({ arousal: v })} />
        <StudioSlider label="Dominance" value={tune.dominance} min={-1} max={1} step={0.05} onChange={(v) => onTune({ dominance: v })} />
      </div>

      <div className="space-y-2 pt-1">
        <ToggleRow label="Follow cursor gaze" checked={tune.followPointer} onChange={(v) => onTune({ followPointer: v })} />
        <ToggleRow label="Morph into orb while working" checked={tune.orbWhileWorking} onChange={(v) => onTune({ orbWhileWorking: v })} />
      </div>
    </div>
  );
}
