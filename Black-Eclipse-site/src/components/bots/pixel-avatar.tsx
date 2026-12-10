// ── PixelAvatar ──────────────────────────────────────────────────────────────
// Renders a bot's pixel character as a self-contained SVG. Pure and
// deterministic: the same `PixelSpec` always draws the same person, at any size,
// in both themes. The 64×64 role grids are compiled into one path per colour,
// so an avatar is a handful of DOM nodes rather than hundreds of rects — and the
// art stays true pixel art (hard edges, integer cells), not a vector portrait.
//
// Small surfaces (list rows, chat chips) switch to a head-only crop so the face
// stays legible instead of shrinking to an unreadable speck.

'use client';

import React, { useMemo } from 'react';
import { cn } from '@/lib/utils';
import {
  PIXEL_CLOSED_EYES,
  PIXEL_GRID,
  pixelLayers,
  pixelSpecKey,
  type PixelLayer,
  type PixelSpec,
} from '@/lib/bots/pixel';
import type { GhostMood } from '@/lib/bots/ghost-mood';

const INK = '#241f31';
const DARK_LINE = '#171422';

/** Below this rendered size a full bust loses the face, so crop to the head. */
const HEAD_CROP_BELOW = 44;

function shade(hex: string, factor: number): string {
  const value = hex.replace('#', '');
  if (value.length !== 6) return hex;
  const n = Number.parseInt(value, 16);
  if (!Number.isFinite(n)) return hex;
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * factor)));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

/** Mix two #rrggbb colours; used for the feminine lip tint so it follows the
 *  skin tone (a fixed pink looks painted-on on deep complexions). */
function mixHex(a: string, b: string, t: number): string {
  const parse = (hex: string): [number, number, number] => {
    const value = hex.replace('#', '');
    if (value.length !== 6) return [0, 0, 0];
    const n = Number.parseInt(value, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [ar, ag, ab] = parse(a);
  const [br, bg, bb] = parse(b);
  const c = (x: number, y: number): number => Math.round(x + (y - x) * t);
  return `#${((c(ar, br) << 16) | (c(ag, bg) << 8) | c(ab, bb)).toString(16).padStart(6, '0')}`;
}

function colorFor(ch: string, spec: PixelSpec): string | null {
  switch (ch) {
    case 'S': return spec.skinColor;
    case 'N': return shade(spec.skinColor, 0.84);
    case 'H': return spec.hairColor;
    case 'X': return shade(spec.hairColor, 0.72);
    case 'R': return mixHex(spec.hairColor, '#ffffff', 0.2);
    case 'L': return mixHex(spec.skinColor, '#ffffff', 0.16);
    case 'Q': return mixHex(spec.skinColor, '#c25b5b', 0.3);
    case 'B': return shade(spec.hairColor, 0.9);
    case 'O': return spec.outfitColor;
    case 'D': return shade(spec.outfitColor, 0.78);
    case 'W': return spec.shirtColor;
    case 'C': return shade(spec.shirtColor, 0.86);
    case 'A': return spec.accentColor;
    case 'J': return spec.accentColor;
    case 'I': return spec.eyeColor;
    case 'G': return '#2b2b2b';
    case 'V': return '#f4f5f7';
    case 'E': return INK;
    case 'M': return mixHex(spec.skinColor, '#a3434c', 0.42);
    case 'K': return DARK_LINE;
    default: return null;
  }
}

/** Compile one role grid into a path per resolved colour.
 *  Runs of equal cells become one rect, so a layer is a few dozen commands. */
function pathsForLayer(layer: PixelLayer, spec: PixelSpec): Array<{ color: string; d: string }> {
  const byColor = new Map<string, string[]>();
  for (let y = 0; y < layer.grid.length; y += 1) {
    const row = layer.grid[y];
    let x = 0;
    while (x < row.length) {
      const color = colorFor(row[x], spec);
      if (!color) {
        x += 1;
        continue;
      }
      let end = x + 1;
      while (end < row.length && colorFor(row[end], spec) === color) end += 1;
      const parts = byColor.get(color) ?? [];
      const len = end - x;
      parts.push(`M${x} ${y}h${len}v1h-${len}z`);
      byColor.set(color, parts);
      x = end;
    }
  }
  return [...byColor.entries()].map(([color, parts]) => ({ color, d: parts.join('') }));
}

/** Compiled paths are immutable for a spec, so keep recent characters hot. The
 *  customizer renders ~60 tiles at once; without this every selection change
 *  would re-walk 12 × 64×64 grids for each tile. */
const PATH_CACHE = new Map<string, Array<{ color: string; d: string }>>();
const PATH_CACHE_MAX = 4096;

function cachedPathsForLayer(layer: PixelLayer, spec: PixelSpec): Array<{ color: string; d: string }> {
  const key = `${layer.key}|${pixelSpecKey(spec)}`;
  const hit = PATH_CACHE.get(key);
  if (hit) return hit;
  const paths = pathsForLayer(layer, spec);
  if (PATH_CACHE.size >= PATH_CACHE_MAX) PATH_CACHE.clear();
  PATH_CACHE.set(key, paths);
  return paths;
}

function LayerPaths({ layer, spec }: { layer: PixelLayer; spec: PixelSpec }) {
  const paths = useMemo(() => cachedPathsForLayer(layer, spec), [layer, spec]);
  return (
    <>
      {paths.map(({ color, d }) => (
        <path key={color} d={d} fill={color} />
      ))}
    </>
  );
}

export interface PixelAvatarProps {
  spec: PixelSpec;
  /** Rendered pixel size (square). Defaults to 48. */
  size?: number;
  className?: string;
  /** Accessible label; when set the SVG exposes an image role. */
  title?: string;
  /** Expression the live wrapper animates. Absent = no mood attribute. */
  mood?: GhostMood;
  /**
   * `auto` crops to the head below 44px so small avatars stay readable;
   * `head` always crops; `full` always draws the whole bust.
   */
  crop?: 'auto' | 'full' | 'head';
}

export function PixelAvatar({
  spec,
  size = 48,
  className,
  title,
  mood,
  crop = 'auto',
}: PixelAvatarProps) {
  const layers = useMemo(() => pixelLayers(spec), [spec]);
  const byKey = useMemo(() => new Map(layers.map((layer) => [layer.key, layer])), [layers]);
  const eyesClosed = PIXEL_CLOSED_EYES.has(spec.eyes);
  const layer = (key: PixelLayer['key']) => byKey.get(key);
  const headOnly = crop === 'head' || (crop === 'auto' && size < HEAD_CROP_BELOW);
  const viewBox = headOnly ? '10 0 44 44' : `0 0 ${PIXEL_GRID} ${PIXEL_GRID}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      className={cn('be-pixel shrink-0 select-none', className)}
      shapeRendering="crispEdges"
      role={title ? 'img' : 'presentation'}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      {...(eyesClosed ? { 'data-eyes-closed': '' } : {})}
      {...(mood && mood !== 'idle' ? { 'data-mood': mood } : {})}
    >
      <g className="be-pixel__body">
        {layer('outfit') && <LayerPaths layer={layer('outfit')!} spec={spec} />}
        {layer('hairBack') && <LayerPaths layer={layer('hairBack')!} spec={spec} />}
        {layer('face') && <LayerPaths layer={layer('face')!} spec={spec} />}
        {layer('hair') && <LayerPaths layer={layer('hair')!} spec={spec} />}
        {layer('brows') && <LayerPaths layer={layer('brows')!} spec={spec} />}
        <g className="be-pixel__eyes">
          {layer('eyes') && <LayerPaths layer={layer('eyes')!} spec={spec} />}
        </g>
        {layer('nose') && <LayerPaths layer={layer('nose')!} spec={spec} />}
        <g className="be-pixel__mouth">
          {layer('mouth') && <LayerPaths layer={layer('mouth')!} spec={spec} />}
        </g>
        {layer('facialHair') && <LayerPaths layer={layer('facialHair')!} spec={spec} />}
        {layer('eyewear') && <LayerPaths layer={layer('eyewear')!} spec={spec} />}
        {layer('headset') && <LayerPaths layer={layer('headset')!} spec={spec} />}
        {layer('chest') && <LayerPaths layer={layer('chest')!} spec={spec} />}
        {layer('jewelry') && <LayerPaths layer={layer('jewelry')!} spec={spec} />}
      </g>
    </svg>
  );
}
