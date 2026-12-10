// ── Group avatar geometry ────────────────────────────────────────────────────
// Pure layout maths for the group identity picture, kept out of the React
// component so it can be unit-tested without a DOM. A room is a set of people,
// so its face is a compact stack of member portraits (plus a "+N" chip) rather
// than one invented person. Tiny surfaces and empty rooms fall back to a glyph.

export interface GroupAvatarLayout {
  /** Member portraits actually drawn. */
  shown: number;
  /** Members represented by the "+N" badge (0 when none). */
  extra: number;
  /** Rendered size of each member portrait. */
  avatarSize: number;
  /** How many pixels each successive portrait is pulled over the previous one. */
  overlap: number;
  /** Width of the whole stack (the tile's diameter, within a pixel). */
  width: number;
}

/** Fit a member stack into a target diameter. Portraits are sized so the stack
 *  is exactly as wide as the tile; a second/third face is revealed by a 50%
 *  overlap rather than by overflowing the row. Small surfaces show fewer faces
 *  because a 20px portrait cannot hold a readable third member. */
export function groupAvatarLayout(size: number, total: number): GroupAvatarLayout {
  if (total <= 0) return { shown: 0, extra: 0, avatarSize: 0, overlap: 0, width: 0 };
  const maxShown = size >= 56 ? 3 : size >= 24 ? 2 : 1;
  const shown = Math.min(maxShown, total);
  const extra = total - shown;
  const avatarSize = Math.max(14, Math.round(size / (1 + (shown - 1) * 0.5)));
  const overlap = Math.round(avatarSize * 0.5);
  const width = avatarSize + (shown - 1) * (avatarSize - overlap);
  return { shown, extra, avatarSize, overlap, width };
}

/** Below this diameter a face stack is illegible, so draw the group glyph. */
export function groupAvatarPrefersGlyph(size: number, total: number): boolean {
  return total <= 0 || size < 20;
}

/** Stable hue (0–359) for a group's glyph tile. Derived from the id, so the
 *  same room is the same colour on every device and after a reload. */
export function groupHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 360;
  }
  return hash;
}
