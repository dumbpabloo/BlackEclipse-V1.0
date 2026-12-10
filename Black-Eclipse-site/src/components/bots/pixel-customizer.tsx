// ── Pixel character wizard ───────────────────────────────────────────────────
// A game-style, step-by-step corporate portrait creator. The preview stays
// visible while the operator moves through Base → Skin → Face → Hair → Outfit →
// Accessories. Every part is a closed option set from `lib/bots/pixel`, so a
// custom character can never render broken. Controlled: the parent owns `spec`.

'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { ChevronLeft, ChevronRight, Shuffle } from '@/lib/icons';
import { useT } from '@/lib/i18n';
import type { TranslationKey } from '@/lib/i18n';
import { PixelAvatar } from './pixel-avatar';
import { LivePixelAvatar } from './live-pixel-avatar';
import {
  PIXEL_ACCENT_COLORS,
  PIXEL_AGE_COUNT,
  PIXEL_AGE_LABELS,
  PIXEL_BROW_COUNT,
  PIXEL_BROW_LABELS,
  PIXEL_BUILD_LABELS,
  PIXEL_CHEST_LABELS,
  PIXEL_EYE_LABELS,
  PIXEL_EYEWEAR_LABELS,
  PIXEL_FACE_LABELS,
  PIXEL_FACIAL_HAIR_LABELS,
  PIXEL_HAIR_LABELS,
  PIXEL_HEADSET_LABELS,
  PIXEL_JEWELRY_LABELS,
  PIXEL_MOUTH_LABELS,
  PIXEL_NOSE_LABELS,
  PIXEL_OUTFIT_LABELS,
  PIXEL_PATTERN_LABELS,
  PIXEL_PRESENTATION_LABELS,
  PIXEL_BUILD_COUNT,
  PIXEL_CHEST_COUNT,
  PIXEL_EYE_COLORS,
  PIXEL_EYE_COUNT,
  PIXEL_EYEWEAR_COUNT,
  PIXEL_FACE_COUNT,
  PIXEL_FACIAL_HAIR_COUNT,
  PIXEL_HAIR_COLORS,
  PIXEL_HAIR_COUNT,
  PIXEL_HEADSET_COUNT,
  PIXEL_JEWELRY_COUNT,
  PIXEL_MOUTH_COUNT,
  PIXEL_NOSE_COUNT,
  PIXEL_OUTFIT_COLORS,
  PIXEL_OUTFIT_COUNT,
  PIXEL_OUTFIT_PRESETS,
  PIXEL_PATTERN_COUNT,
  PIXEL_PRESENTATION_COUNT,
  PIXEL_ROLE_GROUPS,
  PIXEL_SHIRT_COLORS,
  PIXEL_SKIN_TONES,
  PIXEL_TEMPLATES,
  pixelRoleGroup,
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
  | 'facialHair' | 'outfit' | 'pattern' | 'eyewear' | 'headset' | 'chest' | 'jewelry';

interface Step {
  id: string;
  labelKey: TranslationKey;
  parts: Array<{ key: PartKey; count: number; labelKey: TranslationKey }>;
}

const STEPS: Step[] = [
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

/** Human names per part, shown as the tile tooltip. */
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
  facialHair: PIXEL_FACIAL_HAIR_LABELS,
  outfit: PIXEL_OUTFIT_LABELS,
  pattern: PIXEL_PATTERN_LABELS,
  eyewear: PIXEL_EYEWEAR_LABELS,
  headset: PIXEL_HEADSET_LABELS,
  chest: PIXEL_CHEST_LABELS,
  jewelry: PIXEL_JEWELRY_LABELS,
};

function OptionStrip({
  label,
  count,
  selected,
  spec,
  part,
  onSelect,
  crop = 'head',
  preview,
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
}) {
  const names = PART_NAMES[part];
  return (
    <div className="space-y-2">
      <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {Array.from({ length: count }, (_, i) => {
          const active = selected === i;
          return (
            <button
              key={i}
              type="button"
              onClick={() => onSelect(i)}
              aria-pressed={active}
              aria-label={names?.[i] ?? `${label} ${i + 1}`}
              title={names?.[i] ?? `${label} ${i + 1}`}
              className={cn(
                'flex h-14 w-14 items-center justify-center rounded-xl border transition-colors cursor-pointer',
                active
                  ? 'border-white/40 bg-white/[0.10]'
                  : 'border-transparent bg-white/[0.03] hover:bg-white/[0.07]',
              )}
            >
              <PixelAvatar
                spec={preview ? preview(i) : { ...spec, [part]: i }}
                size={46}
                crop={crop}
              />
            </button>
          );
        })}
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
  return (
    <div className="space-y-2">
      <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {options.map(({ name, color }) => {
          const active = color.toLowerCase() === value.toLowerCase();
          return (
            <button
              key={color}
              type="button"
              onClick={() => onPick(color)}
              aria-pressed={active}
              aria-label={name}
              title={name}
              className={cn(
                'h-7 w-7 rounded-full border transition-transform cursor-pointer',
                active ? 'scale-110 border-white/70' : 'border-white/20',
              )}
              style={{ backgroundColor: color }}
            />
          );
        })}
        <label
          className="relative ml-1 inline-flex h-7 w-7 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-white/25"
          style={{ backgroundColor: value }}
          title={`${label} — custom`}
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

export function PixelCustomizer({ spec, onChange, onRandomize, onReset, onDone, className }: PixelCustomizerProps) {
  const t = useT();
  const [step, setStep] = useState(0);
  const current = STEPS[step];
  const last = step === STEPS.length - 1;

  return (
    <div className={cn('glass-card rounded-2xl p-4', className)}>
      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="flex shrink-0 flex-col items-center gap-3">
          <div className="glass-card-subtle flex h-44 w-44 items-center justify-center rounded-2xl">
            <LivePixelAvatar spec={spec} size={176} interactive />
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={onRandomize}
              className="glass-card-subtle inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:text-foreground cursor-pointer"
            >
              <Shuffle size={13} /> {t('bots.randomize')}
            </button>
            <button
              type="button"
              onClick={onReset}
              className="glass-card-subtle rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
            >
              {t('common.reset')}
            </button>
          </div>
        </div>

        <div className="min-w-0 flex-1 space-y-4">
          <div className="flex flex-wrap gap-1">
            {STEPS.map((s, i) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStep(i)}
                className={cn(
                  'rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer',
                  i === step
                    ? 'bg-white/[0.10] text-foreground'
                    : 'text-muted-foreground hover:bg-white/[0.05] hover:text-foreground',
                )}
              >
                {i + 1}. {t(s.labelKey)}
              </button>
            ))}
          </div>

          {current.id === 'base' && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold tracking-wide text-muted-foreground">
                {t('bots.pixel.roles')}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {PIXEL_ROLE_GROUPS.flatMap((group) =>
                  PIXEL_TEMPLATES.filter(
                    (template) => pixelRoleGroup(template.spec) === group,
                  ).map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      onClick={() => onChange({ ...template.spec })}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-transparent bg-white/[0.03] px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground cursor-pointer"
                    >
                      <PixelAvatar spec={template.spec} size={24} />
                      {template.name}
                    </button>
                  )),
                )}
              </div>
            </div>
          )}

          {current.id === 'skin' && (
            <ColorRow
              label={t('bots.pixel.skinColor')}
              value={spec.skinColor}
              options={PIXEL_SKIN_TONES}
              onPick={(hex) => onChange({ ...spec, skinColor: hex })}
            />
          )}

          {current.id === 'hair' && (
            <>
              <ColorRow
                label={t('bots.pixel.hairColor')}
                value={spec.hairColor}
                options={PIXEL_HAIR_COLORS}
                onPick={(hex) => onChange({ ...spec, hairColor: hex })}
              />
              <OptionStrip
                label={t('bots.pixel.hair')}
                count={PIXEL_HAIR_COUNT}
                selected={spec.hair}
                spec={spec}
                part="hair"
                onSelect={(index) => onChange({ ...spec, hair: index })}
              />
            </>
          )}

          {current.id === 'outfit' && (
            <>
              <OptionStrip
                label={t('bots.pixel.outfit')}
                count={PIXEL_OUTFIT_COUNT}
                selected={spec.outfit}
                spec={spec}
                part="outfit"
                crop="full"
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
                  // Picking one of the 30 reference suits also applies its cloth
                  // colours and fabric; the colour rows below can then override them.
                  const preset = PIXEL_OUTFIT_PRESETS[index];
                  onChange({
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
                onSelect={(index) => onChange({ ...spec, pattern: index })}
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <ColorRow
                  label={t('bots.pixel.shirtColor')}
                  value={spec.shirtColor}
                  options={PIXEL_SHIRT_COLORS}
                  onPick={(hex) => onChange({ ...spec, shirtColor: hex })}
                />
                <ColorRow
                  label={t('bots.pixel.outfitColor')}
                  value={spec.outfitColor}
                  options={PIXEL_OUTFIT_COLORS}
                  onPick={(hex) => onChange({ ...spec, outfitColor: hex })}
                />
                <ColorRow
                  label={t('bots.pixel.accentColor')}
                  value={spec.accentColor}
                  options={PIXEL_ACCENT_COLORS}
                  onPick={(hex) => onChange({ ...spec, accentColor: hex })}
                />
              </div>
            </>
          )}

          {current.id === 'face' && (
            <ColorRow
              label={t('bots.pixel.eyeColor')}
              value={spec.eyeColor}
              options={PIXEL_EYE_COLORS}
              onPick={(hex) => onChange({ ...spec, eyeColor: hex })}
            />
          )}

          {current.parts.map(({ key, count, labelKey }) => (
            <OptionStrip
              key={key}
              label={t(labelKey)}
              count={count}
              selected={spec[key]}
              spec={spec}
              part={key}
              onSelect={(index) =>
                onChange(
                  key === 'presentation'
                    ? withPixelPresentation(spec, index)
                    : { ...spec, [key]: index },
                )
              }
            />
          ))}

          <div className="flex items-center justify-between border-t border-border/10 pt-3">
            <button
              type="button"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-white/[0.06] hover:text-foreground disabled:opacity-30 cursor-pointer"
            >
              <ChevronLeft size={13} /> {t('bots.pixel.back')}
            </button>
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
