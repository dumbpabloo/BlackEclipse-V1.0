// ── Pixel character studio ───────────────────────────────────────────────────
// A pixel-art character creator studio. The left stage keeps a live animated
// portrait visible with backdrop/crop/mood/size previews, undo/redo history,
// and PNG/JSON export. The right inspector organizes presets, base geometry,
// skin, face, hair, outfit, and accessories into labeled visual tiles.
// Every part is a closed option set from `lib/bots/pixel`, so a custom
// character can never render broken. Controlled: the parent owns `spec`.

'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  Briefcase,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Gem,
  Grid3x3,
  Palette,
  PenTool,
  Redo2,
  RotateCcw,
  Scissors,
  Search,
  Shuffle,
  Sparkles,
  Star,
  Undo2,
  Upload,
  User,
  WandSparkles,
} from '@/lib/icons';
import { useT } from '@/lib/i18n';
import type { TranslationKey } from '@/lib/i18n';
import type { GhostMood } from '@/lib/bots/ghost-mood';
import { PixelAvatar } from './pixel-avatar';
import { LivePixelAvatar, type LivePixelAvatarHandle } from './live-pixel-avatar';
import { InvestorGallery, SavedFacesPanel } from './pixel-investor-gallery';
import { PixelPaintOverlay } from './pixel-paint-overlay';
import { getHdPortraitBundle } from '@/lib/bots/pixel-engine/pixel-hd-composer';
import type { PixelEmote } from '@/lib/bots/pixel-engine/pixel-mood-params';
import { useBotAvatarStore } from '@/lib/bots/avatar-store';
import {
  PIXEL_ACCENT_COLORS,
  PIXEL_AGE_COUNT,
  PIXEL_AGE_LABELS,
  PIXEL_BROW_COUNT,
  PIXEL_BROW_LABELS,
  PIXEL_BUILD_COUNT,
  PIXEL_BUILD_LABELS,
  PIXEL_CHEST_COUNT,
  PIXEL_CHEST_LABELS,
  PIXEL_DETAIL_COUNT,
  PIXEL_DETAIL_LABELS,
  PIXEL_EYE_COLORS,
  PIXEL_EYE_COUNT,
  PIXEL_EYE_LABELS,
  PIXEL_EYEWEAR_COUNT,
  PIXEL_EYEWEAR_LABELS,
  PIXEL_FACE_COUNT,
  PIXEL_FACE_LABELS,
  PIXEL_FACIAL_HAIR_COUNT,
  PIXEL_FACIAL_HAIR_LABELS,
  PIXEL_FEMININE_HAIR_STYLES,
  PIXEL_HAIR_COLORS,
  PIXEL_HAIR_COUNT,
  PIXEL_HAIR_LABELS,
  PIXEL_HEADSET_COUNT,
  PIXEL_HEADSET_LABELS,
  PIXEL_JEWELRY_COUNT,
  PIXEL_JEWELRY_LABELS,
  PIXEL_MOTION_LABELS,
  PIXEL_MOTION_STYLES,
  PIXEL_MOUTH_COUNT,
  PIXEL_MOUTH_LABELS,
  PIXEL_NOSE_COUNT,
  PIXEL_NOSE_LABELS,
  PIXEL_OUTFIT_COLORS,
  PIXEL_OUTFIT_COUNT,
  PIXEL_OUTFIT_LABELS,
  PIXEL_OUTFIT_PRESETS,
  PIXEL_PATTERN_COUNT,
  PIXEL_PATTERN_LABELS,
  PIXEL_PRESENTATION_COUNT,
  PIXEL_PRESENTATION_FEMININE,
  PIXEL_PRESENTATION_LABELS,
  PIXEL_ROLE_GROUPS,
  PIXEL_SHIRT_COLORS,
  PIXEL_SKIN_TONES,
  PIXEL_TEMPLATES,
  normalizePixelSpec,
  pixelRoleGroup,
  pixelSpecKey,
  withPixelPresentation,
  type PixelSpec,
} from '@/lib/bots/pixel';

export interface PixelCustomizerProps {
  spec: PixelSpec;
  onChange: (spec: PixelSpec) => void;
  onRandomize: () => void;
  onReset: () => void;
  /** Optional close action for the final wizard step. */
  onDone?: () => void;
  className?: string;
}

type PartKey =
  | 'build' | 'age' | 'presentation' | 'face' | 'hair' | 'brows' | 'eyes' | 'nose' | 'mouth'
  | 'detail' | 'facialHair' | 'outfit' | 'pattern' | 'eyewear' | 'headset' | 'chest' | 'jewelry';

type StepId = 'investors' | 'myfaces' | 'base' | 'skin' | 'face' | 'hair' | 'outfit' | 'accessories';

interface Step {
  id: StepId;
  labelKey?: TranslationKey;
  label?: string;
  parts: Array<{ key: PartKey; count: number; labelKey?: TranslationKey; label?: string }>;
}

const STEPS: Step[] = [
  { id: 'investors', label: 'Investors', parts: [] },
  { id: 'myfaces', label: 'My Faces', parts: [] },
  {
    id: 'base',
    labelKey: 'bots.pixel.step.base',
    parts: [
      { key: 'build', count: PIXEL_BUILD_COUNT, labelKey: 'bots.pixel.build' },
      { key: 'age', count: PIXEL_AGE_COUNT, labelKey: 'bots.pixel.age' },
      { key: 'presentation', count: PIXEL_PRESENTATION_COUNT, labelKey: 'bots.pixel.presentation' },
      { key: 'face', count: PIXEL_FACE_COUNT, labelKey: 'bots.pixel.face' },
    ],
  },
  { id: 'skin', labelKey: 'bots.pixel.step.skin', parts: [] },
  {
    id: 'face',
    labelKey: 'bots.pixel.step.face',
    parts: [
      { key: 'brows', count: PIXEL_BROW_COUNT, labelKey: 'bots.pixel.brows' },
      { key: 'eyes', count: PIXEL_EYE_COUNT, labelKey: 'bots.pixel.eyes' },
      { key: 'nose', count: PIXEL_NOSE_COUNT, labelKey: 'bots.pixel.nose' },
      { key: 'mouth', count: PIXEL_MOUTH_COUNT, labelKey: 'bots.pixel.mouth' },
      { key: 'detail', count: PIXEL_DETAIL_COUNT, label: 'Character detail' },
      { key: 'facialHair', count: PIXEL_FACIAL_HAIR_COUNT, labelKey: 'bots.pixel.facialHair' },
    ],
  },
  { id: 'hair', labelKey: 'bots.pixel.step.hair', parts: [] },
  { id: 'outfit', labelKey: 'bots.pixel.step.outfit', parts: [] },
  {
    id: 'accessories',
    labelKey: 'bots.pixel.step.accessories',
    parts: [
      { key: 'eyewear', count: PIXEL_EYEWEAR_COUNT, labelKey: 'bots.pixel.eyewear' },
      { key: 'headset', count: PIXEL_HEADSET_COUNT, labelKey: 'bots.pixel.headset' },
      { key: 'chest', count: PIXEL_CHEST_COUNT, labelKey: 'bots.pixel.chest' },
      { key: 'jewelry', count: PIXEL_JEWELRY_COUNT, labelKey: 'bots.pixel.jewelry' },
    ],
  },
];

const STEP_ICONS: Record<StepId, typeof User> = {
  investors: Star,
  myfaces: Sparkles,
  base: User,
  skin: Palette,
  face: Eye,
  hair: Scissors,
  outfit: Briefcase,
  accessories: Gem,
};

/** Human names per part, shown on the tile and tooltip. */
const PART_NAMES: Partial<Record<PartKey, ReadonlyArray<string>>> = {
  build: PIXEL_BUILD_LABELS,
  age: PIXEL_AGE_LABELS,
  presentation: PIXEL_PRESENTATION_LABELS,
  face: PIXEL_FACE_LABELS,
  hair: PIXEL_HAIR_LABELS,
  brows: PIXEL_BROW_LABELS,
  eyes: PIXEL_EYE_LABELS,
  nose: PIXEL_NOSE_LABELS,
  mouth: PIXEL_MOUTH_LABELS,
  detail: PIXEL_DETAIL_LABELS,
  facialHair: PIXEL_FACIAL_HAIR_LABELS,
  outfit: PIXEL_OUTFIT_LABELS,
  pattern: PIXEL_PATTERN_LABELS,
  eyewear: PIXEL_EYEWEAR_LABELS,
  headset: PIXEL_HEADSET_LABELS,
  chest: PIXEL_CHEST_LABELS,
  jewelry: PIXEL_JEWELRY_LABELS,
};

type StageBackdrop = 'glass' | 'checker' | 'dark' | 'light';
type RoleFilter = 'all' | 'women' | 'men' | 'young' | 'teen';

const MOOD_OPTIONS: ReadonlyArray<{ id: GhostMood; label: string }> = [
  { id: 'idle', label: 'Idle' },
  { id: 'thinking', label: 'Think' },
  { id: 'working', label: 'Work' },
  { id: 'speaking', label: 'Speak' },
  { id: 'waiting', label: 'Wait' },
  { id: 'happy', label: 'Happy' },
  { id: 'sad', label: 'Sad' },
];

const BACKDROP_STYLES: Record<StageBackdrop, string> = {
  glass: 'glass-card-subtle',
  checker: 'border border-white/10 bg-[linear-gradient(45deg,rgba(255,255,255,0.06)_25%,transparent_25%,transparent_75%,rgba(255,255,255,0.06)_75%),linear-gradient(45deg,rgba(255,255,255,0.06)_25%,transparent_25%,transparent_75%,rgba(255,255,255,0.06)_75%)] bg-[length:16px_16px] bg-[position:0_0,8px_8px]',
  dark: 'border border-white/10 bg-[#0b0d12]',
  light: 'border border-black/10 bg-[#ece8df]',
};

function pickRandom(max: number): number {
  return Math.floor(Math.random() * max);
}

function randomizeCategory(spec: PixelSpec, stepId: StepId): PixelSpec {
  switch (stepId) {
    case 'investors':
    case 'myfaces':
      return spec;
    case 'base': {
      const presentation = pickRandom(PIXEL_PRESENTATION_COUNT);
      return withPixelPresentation(
        {
          ...spec,
          build: pickRandom(PIXEL_BUILD_COUNT),
          age: pickRandom(PIXEL_AGE_COUNT),
          face: pickRandom(PIXEL_FACE_COUNT),
        },
        presentation,
      );
    }
    case 'skin':
      return {
        ...spec,
        skinColor: PIXEL_SKIN_TONES[pickRandom(PIXEL_SKIN_TONES.length)].color,
      };
    case 'face':
      return {
        ...spec,
        brows: pickRandom(PIXEL_BROW_COUNT),
        eyes: pickRandom(PIXEL_EYE_COUNT),
        eyeColor: PIXEL_EYE_COLORS[pickRandom(PIXEL_EYE_COLORS.length)].color,
        nose: pickRandom(PIXEL_NOSE_COUNT),
        mouth: pickRandom(PIXEL_MOUTH_COUNT),
        facialHair:
          spec.presentation === PIXEL_PRESENTATION_FEMININE
            ? 0
            : Math.random() < 0.35
              ? pickRandom(PIXEL_FACIAL_HAIR_COUNT)
              : 0,
      };
    case 'hair': {
      const hair =
        spec.presentation === PIXEL_PRESENTATION_FEMININE
          ? PIXEL_FEMININE_HAIR_STYLES[pickRandom(PIXEL_FEMININE_HAIR_STYLES.length)]
          : pickRandom(PIXEL_HAIR_COUNT);
      return {
        ...spec,
        hair,
        hairColor: PIXEL_HAIR_COLORS[pickRandom(PIXEL_HAIR_COLORS.length)].color,
      };
    }
    case 'outfit': {
      const outfit = pickRandom(PIXEL_OUTFIT_COUNT);
      const preset = PIXEL_OUTFIT_PRESETS[outfit] ?? PIXEL_OUTFIT_PRESETS[0];
      return {
        ...spec,
        outfit,
        pattern: preset.pattern,
        outfitColor: preset.jacket,
        shirtColor: preset.shirt,
        accentColor: preset.accent,
      };
    }
    case 'accessories':
      return {
        ...spec,
        eyewear: Math.random() < 0.5 ? pickRandom(PIXEL_EYEWEAR_COUNT) : 0,
        headset: Math.random() < 0.35 ? pickRandom(PIXEL_HEADSET_COUNT) : 0,
        chest: Math.random() < 0.5 ? pickRandom(PIXEL_CHEST_COUNT) : 0,
        jewelry: Math.random() < 0.4 ? pickRandom(PIXEL_JEWELRY_COUNT) : 0,
      };
  }
}

function OptionStrip({
  label,
  count,
  selected,
  spec,
  part,
  onSelect,
  crop = 'head',
  preview,
  filter = '',
  scrollable = false,
}: {
  label: string;
  count: number;
  selected: number;
  spec: PixelSpec;
  part: PartKey;
  onSelect: (index: number) => void;
  /** Head crop keeps hair/eye/nose differences readable in a small tile. */
  crop?: 'head' | 'full';
  /** Optional tile-spec builder (outfits must show their own palette). */
  preview?: (index: number) => PixelSpec;
  filter?: string;
  scrollable?: boolean;
}) {
  const names = PART_NAMES[part];
  const query = filter.trim().toLowerCase();
  const indices = useMemo(() => {
    const all = Array.from({ length: count }, (_, i) => i);
    if (!query) return all;
    return all.filter((i) => (names?.[i] ?? `${label} ${i + 1}`).toLowerCase().includes(query));
  }, [count, label, names, query]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[11px] font-semibold tracking-wide text-muted-foreground">
        <span>{label}</span>
        <span className="font-normal text-muted-foreground/70">
          {names?.[selected] ?? `#${selected + 1}`}
        </span>
      </div>
      <div
        className={cn(
          'grid grid-cols-3 gap-1.5 sm:grid-cols-4 md:grid-cols-5',
          scrollable && 'max-h-52 overflow-y-auto pr-1',
        )}
      >
        {indices.map((i) => {
          const active = selected === i;
          const tileName = names?.[i] ?? `${label} ${i + 1}`;
          return (
            <button
              key={i}
              type="button"
              onClick={() => onSelect(i)}
              aria-pressed={active}
              aria-label={tileName}
              title={tileName}
              className={cn(
                'group flex flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-2 transition-all cursor-pointer',
                active
                  ? 'border-white/45 bg-white/[0.11] text-foreground shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]'
                  : 'border-white/[0.04] bg-white/[0.03] text-muted-foreground hover:border-white/15 hover:bg-white/[0.07] hover:text-foreground',
              )}
            >
              <PixelAvatar
                spec={preview ? preview(i) : { ...spec, [part]: i }}
                size={44}
                crop={crop}
              />
              <span className="w-full truncate text-center text-[10px] font-medium leading-tight">
                {tileName}
              </span>
            </button>
          );
        })}
        {indices.length === 0 && (
          <div className="col-span-full py-4 text-center text-xs text-muted-foreground">
            No matching styles
          </div>
        )}
      </div>
    </div>
  );
}

function ColorRow({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ name: string; color: string }>;
  onPick: (hex: string) => void;
}) {
  const activeOption = options.find((o) => o.color.toLowerCase() === value.toLowerCase());
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[11px] font-semibold tracking-wide text-muted-foreground">
        <span>{label}</span>
        <span className="font-mono text-[10px] font-normal text-muted-foreground/80">
          {activeOption ? `${activeOption.name} · ` : ''}
          {value.toUpperCase()}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {options.map(({ name, color }) => {
          const active = color.toLowerCase() === value.toLowerCase();
          return (
            <button
              key={color}
              type="button"
              onClick={() => onPick(color)}
              aria-pressed={active}
              aria-label={name}
              title={`${name} (${color})`}
              className={cn(
                'h-7 w-7 rounded-full border transition-transform cursor-pointer',
                active
                  ? 'scale-110 border-white ring-2 ring-white/30'
                  : 'border-white/20 hover:scale-105',
              )}
              style={{ backgroundColor: color }}
            />
          );
        })}
        <label
          className="relative ml-1 inline-flex h-7 w-7 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-dashed border-white/35 transition-transform hover:scale-105"
          style={{ backgroundColor: value }}
          title={`${label} — custom hex`}
        >
          <input
            type="color"
            value={value}
            onChange={(e) => onPick(e.target.value)}
            aria-label={`${label} — custom`}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
      </div>
    </div>
  );
}

const EMOTE_OPTIONS: ReadonlyArray<{ id: PixelEmote; label: string }> = [
  { id: 'nod', label: 'Nod' },
  { id: 'wink', label: 'Wink' },
  { id: 'glint', label: 'Glint' },
  { id: 'poke', label: 'Poke' },
  { id: 'shake', label: 'Shake' },
  { id: 'signature', label: 'Emote' },
];

export function PixelCustomizer({ spec, onChange, onRandomize, onReset, onDone, className }: PixelCustomizerProps) {
  const t = useT();
  const saveCustomFace = useBotAvatarStore((s) => s.saveCustomFace);
  const [step, setStep] = useState(0);
  const [backdrop, setBackdrop] = useState<StageBackdrop>('glass');
  const [stageCrop, setStageCrop] = useState<'full' | 'head'>('full');
  const [mood, setMood] = useState<GhostMood>('idle');
  const [paintMode, setPaintMode] = useState(false);
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [hairSearch, setHairSearch] = useState('');
  const [outfitSearch, setOutfitSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const liveRef = useRef<LivePixelAvatarHandle>(null);

  // Local undo/redo history stack so creators can experiment freely.
  const [past, setPast] = useState<PixelSpec[]>([]);
  const [future, setFuture] = useState<PixelSpec[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);

  const commitChange = useCallback(
    (next: PixelSpec) => {
      if (pixelSpecKey(next) === pixelSpecKey(spec)) return;
      setPast((prev) => [...prev.slice(-29), spec]);
      setFuture([]);
      onChange(next);
    },
    [onChange, spec],
  );

  const handleUndo = useCallback(() => {
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    setPast((prev) => prev.slice(0, -1));
    setFuture((prev) => [spec, ...prev.slice(0, 29)]);
    onChange(previous);
  }, [onChange, past, spec]);

  const handleRedo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((prev) => prev.slice(1));
    setPast((prev) => [...prev.slice(-29), spec]);
    onChange(next);
  }, [future, onChange, spec]);

  const handleCopySpec = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(spec, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }, [spec]);

  const handleDownloadPng = useCallback(() => {
    const bundle = getHdPortraitBundle(spec);
    if (!bundle) return;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bundle.flat, 0, 0, 512, 512);
    const link = document.createElement('a');
    link.download = spec.likenessId ? `eclipse-${spec.likenessId}.png` : 'eclipse-hd-pixel-bot.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  }, [spec]);

  const handleQuickSaveFace = useCallback(() => {
    const defaultLabel = spec.likenessId
      ? `${spec.likenessId.replace(/-/g, ' ')} remix`
      : 'Custom Face';
    saveCustomFace(defaultLabel, spec);
    setSavedToast(true);
    window.setTimeout(() => setSavedToast(false), 1600);
  }, [saveCustomFace, spec]);

  const handleImportJson = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      void file.text().then((text) => {
        try {
          const parsed = JSON.parse(text) as unknown;
          commitChange(normalizePixelSpec(parsed));
        } catch {
          // Ignore invalid JSON file.
        }
      });
      e.target.value = '';
    },
    [commitChange],
  );

  const current = STEPS[step];
  const last = step === STEPS.length - 1;

  const filteredTemplates = useMemo(() => {
    const ordered = PIXEL_ROLE_GROUPS.flatMap((group) =>
      PIXEL_TEMPLATES.filter((template) => pixelRoleGroup(template.spec) === group),
    );
    if (roleFilter === 'all') return ordered;
    return ordered.filter((template) => {
      const g = pixelRoleGroup(template.spec);
      if (roleFilter === 'women') return g === 'women';
      if (roleFilter === 'men') return g === 'men';
      if (roleFilter === 'young') return g === 'youngWomen' || g === 'youngMen';
      return g === 'girls' || g === 'boys';
    });
  }, [roleFilter]);

  const currentSpecKey = pixelSpecKey(spec);

  return (
    <div className={cn('glass-card rounded-2xl p-4', className)}>
      <div className="flex flex-col gap-5 lg:flex-row">
        {/* ── Left: Character Studio Stage ────────────────────────────────── */}
        <div className="flex shrink-0 flex-col items-center gap-3 lg:w-56">
          {/* Stage top controls: Undo/Redo + Crop + Backdrop */}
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
                onClick={() => setPaintMode((v) => !v)}
                title={paintMode ? 'Exit pixel paint mode' : 'Freehand 128×128 pixel paint touch-up'}
                aria-pressed={paintMode}
                className={cn(
                  'glass-card-subtle inline-flex h-7 w-7 items-center justify-center rounded-lg cursor-pointer',
                  paintMode ? 'bg-white/[0.16] text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <PenTool size={12} />
              </button>
              <button
                type="button"
                onClick={() => setStageCrop((c) => (c === 'full' ? 'head' : 'full'))}
                title={stageCrop === 'full' ? 'Zoom to portrait' : 'Show full bust'}
                className="glass-card-subtle rounded-lg px-2 py-1 text-[10px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
              >
                {stageCrop === 'full' ? 'Bust' : 'Face'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setBackdrop((b) =>
                    b === 'glass' ? 'checker' : b === 'checker' ? 'dark' : b === 'dark' ? 'light' : 'glass',
                  )
                }
                title="Cycle stage backdrop"
                aria-label="Cycle stage backdrop"
                className="glass-card-subtle inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <Grid3x3 size={13} />
              </button>
            </div>
          </div>

          {/* Main pixel preview canvas */}
          <div
            ref={stageRef}
            className={cn(
              'relative mt-1 flex h-52 w-52 items-center justify-center rounded-2xl transition-colors',
              BACKDROP_STYLES[backdrop],
            )}
          >
            <LivePixelAvatar
              ref={liveRef}
              spec={spec}
              size={196}
              crop={paintMode ? 'full' : stageCrop}
              mood={mood}
              interactive={!paintMode}
              still={paintMode}
            />
            {paintMode && (
              <PixelPaintOverlay
                overlay={spec.customOverlay}
                onChange={(nextOverlay) => commitChange({ ...spec, customOverlay: nextOverlay })}
              />
            )}
            <span className="pointer-events-none absolute bottom-1.5 right-2 rounded bg-black/45 px-1.5 py-0.5 font-mono text-[9px] text-white/75">
              3D · 128×128
            </span>
          </div>

          {/* Live mood / animation tester */}
          <div className="flex w-full flex-wrap justify-center gap-1">
            {MOOD_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMood(m.id)}
                className={cn(
                  'rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
                  mood === m.id
                    ? 'bg-white/[0.14] text-foreground'
                    : 'text-muted-foreground hover:bg-white/[0.06] hover:text-foreground',
                )}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Emote & interaction tester */}
          <div className="flex w-full flex-wrap justify-center gap-1">
            {EMOTE_OPTIONS.map((em) => (
              <button
                key={em.id}
                type="button"
                onClick={() => liveRef.current?.emote(em.id)}
                title={`Trigger ${em.label} (or drag/double-click portrait)`}
                className="glass-card-subtle rounded-md px-1.5 py-0.5 text-[9px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
              >
                {em.label}
              </button>
            ))}
          </div>

          {/* 3D motion personality selector */}
          <div className="flex w-full items-center justify-center gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.03] p-0.5">
            {PIXEL_MOTION_STYLES.map((style) => {
              const active = (spec.motionStyle ?? 'lively') === style;
              return (
                <button
                  key={style}
                  type="button"
                  onClick={() => commitChange({ ...spec, motionStyle: style === 'lively' ? undefined : style })}
                  className={cn(
                    'flex-1 rounded-md px-1 py-0.5 text-[9px] font-semibold transition-colors cursor-pointer',
                    active ? 'bg-white/[0.14] text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {PIXEL_MOTION_LABELS[style]}
                </button>
              );
            })}
          </div>

          {/* In-app scale preview (32px chat chip + 48px card) */}
          <div className="glass-card-subtle flex w-full items-center justify-center gap-3 rounded-xl px-3 py-2">
            <div className="flex items-center gap-1.5">
              <div className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-white/[0.06]">
                <PixelAvatar spec={spec} size={32} crop="head" />
              </div>
              <span className="text-[10px] text-muted-foreground">Chat</span>
            </div>
            <div className="h-5 w-px bg-white/10" />
            <div className="flex items-center gap-1.5">
              <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl bg-white/[0.06]">
                <PixelAvatar spec={spec} size={40} crop="full" />
              </div>
              <span className="text-[10px] text-muted-foreground">Card</span>
            </div>
          </div>

          {/* Randomize / Reset / Export actions */}
          <div className="grid w-full grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPast((prev) => [...prev.slice(-29), spec]);
                setFuture([]);
                onRandomize();
              }}
              className="glass-card-subtle inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:text-foreground cursor-pointer"
            >
              <Shuffle size={13} /> {t('bots.randomize')}
            </button>
            <button
              type="button"
              onClick={() => commitChange(randomizeCategory(spec, current.id))}
              title={`Randomize ${current.labelKey ? t(current.labelKey) : current.label ?? ''}`}
              className="glass-card-subtle inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <WandSparkles size={13} /> Tab
            </button>
            <button
              type="button"
              onClick={handleQuickSaveFace}
              title="Save to My Faces"
              className="glass-card-subtle inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              {savedToast ? <Check size={12} /> : <Sparkles size={12} />} {savedToast ? 'Saved' : 'Save'}
            </button>
            <button
              type="button"
              onClick={handleDownloadPng}
              title="Download 512×512 HD crisp PNG"
              className="glass-card-subtle inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <Download size={12} /> PNG
            </button>
            <button
              type="button"
              onClick={handleCopySpec}
              title="Copy character JSON spec"
              className="glass-card-subtle inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'JSON'}
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              title="Import character JSON spec"
              className="glass-card-subtle inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <Upload size={12} /> Import
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={handleImportJson}
            />
          </div>

          <button
            type="button"
            onClick={() => {
              setPast((prev) => [...prev.slice(-29), spec]);
              setFuture([]);
              onReset();
            }}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground/80 hover:text-foreground cursor-pointer"
          >
            <RotateCcw size={11} /> {t('common.reset')}
          </button>
        </div>

        {/* ── Right: Category Inspector ───────────────────────────────────── */}
        <div className="min-w-0 flex-1 space-y-4">
          {/* Category Tabs */}
          <div className="flex flex-wrap gap-1 border-b border-border/10 pb-2.5">
            {STEPS.map((s, i) => {
              const Icon = STEP_ICONS[s.id];
              const active = i === step;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStep(i)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer',
                    active
                      ? 'bg-white/[0.12] text-foreground'
                      : 'text-muted-foreground hover:bg-white/[0.05] hover:text-foreground',
                  )}
                >
                  <Icon size={13} />
                  {s.labelKey ? t(s.labelKey) : s.label}
                </button>
              );
            })}
          </div>

          {/* Step: Famous Investor Icons (30 presets, women & men) */}
          {current.id === 'investors' && (
            <InvestorGallery
              currentSpecKey={currentSpecKey}
              onSelect={(next) => commitChange(next)}
            />
          )}

          {/* Step: Saved Custom Faces ("My Faces") */}
          {current.id === 'myfaces' && (
            <SavedFacesPanel
              currentSpec={spec}
              currentSpecKey={currentSpecKey}
              onSelect={(next) => commitChange(next)}
            />
          )}

          {/* Step: Base (Presets + Build/Age/Presentation/Face shape) */}
          {current.id === 'base' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
                  <Sparkles size={12} /> {t('bots.pixel.roles')}
                </div>
                <div className="flex flex-wrap gap-1">
                  {(['all', 'women', 'men', 'young', 'teen'] as const).map((group) => (
                    <button
                      key={group}
                      type="button"
                      onClick={() => setRoleFilter(group)}
                      className={cn(
                        'rounded-md px-2 py-0.5 text-[10px] font-medium capitalize transition-colors cursor-pointer',
                        roleFilter === group
                          ? 'bg-white/[0.12] text-foreground'
                          : 'text-muted-foreground hover:bg-white/[0.05] hover:text-foreground',
                      )}
                    >
                      {group}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pr-1">
                {filteredTemplates.map((template) => {
                  const active = pixelSpecKey(template.spec) === currentSpecKey;
                  return (
                    <button
                      key={template.id}
                      type="button"
                      onClick={() => commitChange({ ...template.spec })}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-xl border px-2 py-1 text-[10px] font-medium transition-colors cursor-pointer',
                        active
                          ? 'border-white/40 bg-white/[0.12] text-foreground'
                          : 'border-transparent bg-white/[0.03] text-muted-foreground hover:bg-white/[0.07] hover:text-foreground',
                      )}
                    >
                      <PixelAvatar spec={template.spec} size={24} />
                      {template.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step: Skin */}
          {current.id === 'skin' && (
            <ColorRow
              label={t('bots.pixel.skinColor')}
              value={spec.skinColor}
              options={PIXEL_SKIN_TONES}
              onPick={(hex) => commitChange({ ...spec, skinColor: hex })}
            />
          )}

          {/* Step: Hair */}
          {current.id === 'hair' && (
            <>
              <ColorRow
                label={t('bots.pixel.hairColor')}
                value={spec.hairColor}
                options={PIXEL_HAIR_COLORS}
                onPick={(hex) => commitChange({ ...spec, hairColor: hex })}
              />
              <div className="relative">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={hairSearch}
                  onChange={(e) => setHairSearch(e.target.value)}
                  placeholder="Filter 31 hairstyles…"
                  className="w-full rounded-lg border border-white/10 bg-white/[0.04] py-1.5 pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-white/25 focus:outline-none"
                />
              </div>
              <OptionStrip
                label={t('bots.pixel.hair')}
                count={PIXEL_HAIR_COUNT}
                selected={spec.hair}
                spec={spec}
                part="hair"
                filter={hairSearch}
                scrollable
                onSelect={(index) => commitChange({ ...spec, hair: index })}
              />
            </>
          )}

          {/* Step: Outfit */}
          {current.id === 'outfit' && (
            <>
              <div className="relative">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={outfitSearch}
                  onChange={(e) => setOutfitSearch(e.target.value)}
                  placeholder="Filter 30 outfits…"
                  className="w-full rounded-lg border border-white/10 bg-white/[0.04] py-1.5 pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-white/25 focus:outline-none"
                />
              </div>
              <OptionStrip
                label={t('bots.pixel.outfit')}
                count={PIXEL_OUTFIT_COUNT}
                selected={spec.outfit}
                spec={spec}
                part="outfit"
                crop="full"
                filter={outfitSearch}
                scrollable
                preview={(index) => {
                  const preset = PIXEL_OUTFIT_PRESETS[index];
                  return preset
                    ? {
                        ...spec,
                        outfit: index,
                        outfitColor: preset.jacket,
                        shirtColor: preset.shirt,
                        accentColor: preset.accent,
                        pattern: preset.pattern,
                      }
                    : { ...spec, outfit: index };
                }}
                onSelect={(index) => {
                  const preset = PIXEL_OUTFIT_PRESETS[index];
                  commitChange({
                    ...spec,
                    outfit: index,
                    ...(preset
                      ? {
                          outfitColor: preset.jacket,
                          shirtColor: preset.shirt,
                          accentColor: preset.accent,
                          pattern: preset.pattern,
                        }
                      : {}),
                  });
                }}
              />
              <OptionStrip
                label={t('bots.pixel.pattern')}
                count={PIXEL_PATTERN_COUNT}
                selected={spec.pattern}
                spec={spec}
                part="pattern"
                crop="full"
                onSelect={(index) => commitChange({ ...spec, pattern: index })}
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <ColorRow
                  label={t('bots.pixel.shirtColor')}
                  value={spec.shirtColor}
                  options={PIXEL_SHIRT_COLORS}
                  onPick={(hex) => commitChange({ ...spec, shirtColor: hex })}
                />
                <ColorRow
                  label={t('bots.pixel.outfitColor')}
                  value={spec.outfitColor}
                  options={PIXEL_OUTFIT_COLORS}
                  onPick={(hex) => commitChange({ ...spec, outfitColor: hex })}
                />
                <ColorRow
                  label={t('bots.pixel.accentColor')}
                  value={spec.accentColor}
                  options={PIXEL_ACCENT_COLORS}
                  onPick={(hex) => commitChange({ ...spec, accentColor: hex })}
                />
              </div>
            </>
          )}

          {/* Step: Face */}
          {current.id === 'face' && (
            <ColorRow
              label={t('bots.pixel.eyeColor')}
              value={spec.eyeColor}
              options={PIXEL_EYE_COLORS}
              onPick={(hex) => commitChange({ ...spec, eyeColor: hex })}
            />
          )}

          {/* Shared part strips for current step */}
          {current.parts.map(({ key, count, labelKey, label }) => (
            <OptionStrip
              key={key}
              label={labelKey ? t(labelKey) : label ?? key}
              count={count}
              selected={key === 'detail' ? (spec.detail ?? 0) : spec[key]}
              spec={spec}
              part={key}
              onSelect={(index) =>
                commitChange(
                  key === 'presentation'
                    ? withPixelPresentation(spec, index)
                    : { ...spec, [key]: index },
                )
              }
            />
          ))}

          {/* Footer navigation */}
          <div className="flex items-center justify-between border-t border-border/10 pt-3">
            <button
              type="button"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-white/[0.06] hover:text-foreground disabled:opacity-30 cursor-pointer"
            >
              <ChevronLeft size={13} /> {t('bots.pixel.back')}
            </button>
            <span className="text-[11px] text-muted-foreground/70">
              {step + 1} / {STEPS.length}
            </span>
            <button
              type="button"
              onClick={() => {
                if (!last) setStep((s) => Math.min(STEPS.length - 1, s + 1));
                else onDone?.();
              }}
              disabled={last && !onDone}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer',
                last && !onDone
                  ? 'text-muted-foreground opacity-60'
                  : 'bg-white/[0.10] text-foreground hover:bg-white/[0.14]',
              )}
            >
              {last ? t('bots.pixel.done') : t('bots.pixel.next')} <ChevronRight size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
