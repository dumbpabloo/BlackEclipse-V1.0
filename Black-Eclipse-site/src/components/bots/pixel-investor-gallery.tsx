// ── Investor Preset Gallery & Saved Custom Faces ─────────────────────────────
// Compact sub-panels used inside `PixelCustomizer`:
//   1. `InvestorGallery`: 30 famous investor presets (17 men, 13 women) with
//      category pills, Women/Men filter, and search.
//   2. `SavedFacesPanel`: "My Faces" library with save, apply, duplicate, and
//      delete — backed by `useBotAvatarStore.customFaces` (mirrored to BotState).

'use client';

import { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { Copy, Plus, Search, Sparkles, Trash2 } from '@/lib/icons';
import {
  INVESTOR_CATEGORIES,
  INVESTOR_CATEGORY_LABELS,
  PIXEL_INVESTOR_PRESETS,
  pixelSpecKey,
  type InvestorCategory,
  type PixelSpec,
} from '@/lib/bots/pixel';
import { useBotAvatarStore } from '@/lib/bots/avatar-store';
import { PixelAvatar } from './pixel-avatar';

type GenderFilter = 'all' | 'female' | 'male';

export interface InvestorGalleryProps {
  currentSpecKey: string;
  onSelect: (spec: PixelSpec) => void;
}

export function InvestorGallery({ currentSpecKey, onSelect }: InvestorGalleryProps) {
  const [category, setCategory] = useState<InvestorCategory | 'all'>('all');
  const [gender, setGender] = useState<GenderFilter>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PIXEL_INVESTOR_PRESETS.filter((preset) => {
      if (category !== 'all' && preset.category !== category) return false;
      if (gender !== 'all' && preset.gender !== gender) return false;
      if (!q) return true;
      return (
        preset.name.toLowerCase().includes(q)
        || preset.tagline.toLowerCase().includes(q)
        || preset.signature.toLowerCase().includes(q)
      );
    });
  }, [category, gender, query]);

  return (
    <div className="space-y-3">
      {/* Search + Gender toggle */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[160px] flex-1">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Buffett, Cathie, Jim, Elon…"
            className="w-full rounded-lg border border-white/10 bg-white/[0.04] py-1.5 pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-white/25 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-white/[0.06] bg-white/[0.03] p-0.5">
          {([
            { id: 'all', label: 'All' },
            { id: 'female', label: 'Women' },
            { id: 'male', label: 'Men' },
          ] as const).map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => setGender(g.id)}
              className={cn(
                'rounded-md px-2 py-1 text-[10px] font-semibold transition-colors cursor-pointer',
                gender === g.id
                  ? 'bg-white/[0.14] text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {g.label}
            </button>
          ))}
        </div>
      </div>

      {/* Category pills */}
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          onClick={() => setCategory('all')}
          className={cn(
            'rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
            category === 'all'
              ? 'bg-white/[0.14] text-foreground'
              : 'bg-white/[0.03] text-muted-foreground hover:bg-white/[0.08] hover:text-foreground',
          )}
        >
          All ({PIXEL_INVESTOR_PRESETS.length})
        </button>
        {INVESTOR_CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategory(cat)}
            className={cn(
              'rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer',
              category === cat
                ? 'bg-white/[0.14] text-foreground'
                : 'bg-white/[0.03] text-muted-foreground hover:bg-white/[0.08] hover:text-foreground',
            )}
          >
            {INVESTOR_CATEGORY_LABELS[cat]}
          </button>
        ))}
      </div>

      {/* Portrait grid */}
      <div className="grid max-h-[300px] grid-cols-2 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-3 md:grid-cols-4">
        {filtered.map((preset) => {
          const active = pixelSpecKey(preset.spec) === currentSpecKey;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelect({ ...preset.spec })}
              aria-pressed={active}
              title={preset.signature}
              className={cn(
                'group flex flex-col items-center gap-1 rounded-xl border p-2 text-center transition-all cursor-pointer',
                active
                  ? 'border-white/45 bg-white/[0.12] text-foreground shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]'
                  : 'border-white/[0.05] bg-white/[0.03] text-muted-foreground hover:border-white/15 hover:bg-white/[0.07] hover:text-foreground',
              )}
            >
              <div className="relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-lg bg-white/[0.04]">
                <PixelAvatar spec={preset.spec} size={46} crop="full" />
              </div>
              <span className="w-full truncate text-[11px] font-semibold leading-tight text-foreground">
                {preset.name}
              </span>
              <span className="w-full truncate text-[9px] leading-tight text-muted-foreground">
                {preset.tagline}
              </span>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <div className="col-span-full py-6 text-center text-xs text-muted-foreground">
            No matching investor presets
          </div>
        )}
      </div>
    </div>
  );
}

export interface SavedFacesPanelProps {
  currentSpec: PixelSpec;
  currentSpecKey: string;
  onSelect: (spec: PixelSpec) => void;
}

export function SavedFacesPanel({ currentSpec, currentSpecKey, onSelect }: SavedFacesPanelProps) {
  const customFaces = useBotAvatarStore((s) => s.customFaces);
  const saveCustomFace = useBotAvatarStore((s) => s.saveCustomFace);
  const deleteCustomFace = useBotAvatarStore((s) => s.deleteCustomFace);
  const [name, setName] = useState('');

  const handleSave = () => {
    const label = name.trim() || `Custom Face ${customFaces.length + 1}`;
    saveCustomFace(label, currentSpec);
    setName('');
  };

  return (
    <div className="space-y-3">
      {/* Save current creation */}
      <div className="glass-card-subtle flex items-center gap-2 rounded-xl p-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleSave();
            }
          }}
          placeholder="Name current face to save…"
          maxLength={48}
          className="min-w-0 flex-1 bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
        />
        <button
          type="button"
          onClick={handleSave}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/[0.12] px-2.5 py-1.5 text-[11px] font-semibold text-foreground transition-colors hover:bg-white/[0.18] cursor-pointer"
        >
          <Plus size={12} /> Save face
        </button>
      </div>

      {/* Saved library grid */}
      {customFaces.length === 0 ? (
        <div className="glass-card-subtle flex flex-col items-center justify-center gap-1.5 rounded-xl px-4 py-8 text-center">
          <Sparkles size={18} className="text-muted-foreground/60" />
          <p className="text-xs font-medium text-foreground/85">No saved faces yet</p>
          <p className="max-w-[240px] text-[11px] text-muted-foreground">
            Customize a character or remix any famous investor preset, then save it here to reuse on any bot.
          </p>
        </div>
      ) : (
        <div className="grid max-h-[280px] grid-cols-2 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-3 md:grid-cols-4">
          {customFaces.map((face) => {
            const active = pixelSpecKey(face.spec) === currentSpecKey;
            return (
              <div
                key={face.id}
                className={cn(
                  'group relative flex flex-col items-center gap-1 rounded-xl border p-2 transition-all',
                  active
                    ? 'border-white/45 bg-white/[0.12]'
                    : 'border-white/[0.05] bg-white/[0.03] hover:border-white/15 hover:bg-white/[0.07]',
                )}
              >
                <button
                  type="button"
                  onClick={() => onSelect({ ...face.spec })}
                  className="flex w-full flex-col items-center gap-1 cursor-pointer"
                >
                  <PixelAvatar spec={face.spec} size={46} crop="full" />
                  <span className="w-full truncate text-center text-[11px] font-semibold text-foreground">
                    {face.name}
                  </span>
                </button>
                <div className="flex items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={() => saveCustomFace(`${face.name} copy`, face.spec)}
                    title="Duplicate saved face"
                    aria-label={`Duplicate ${face.name}`}
                    className="rounded p-1 text-muted-foreground hover:bg-white/[0.1] hover:text-foreground cursor-pointer"
                  >
                    <Copy size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteCustomFace(face.id)}
                    title="Delete saved face"
                    aria-label={`Delete ${face.name}`}
                    className="rounded p-1 text-muted-foreground hover:bg-red-500/20 hover:text-red-300 cursor-pointer"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
