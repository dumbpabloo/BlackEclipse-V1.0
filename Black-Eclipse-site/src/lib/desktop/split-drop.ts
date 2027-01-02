// ── Split drop-zone geometry (pure) ──────────────────────────────────────────
// Where a dragged tab/chat would land inside a pane rect. Edge bands split on
// that side; the middle opens in the pane itself. Shared by the drag preview
// overlay and the drop commit so the highlight always matches the result.

import type { SplitSide } from './split-layout';

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Fraction of the pane (from each edge) that counts as a split band. */
export const DROP_EDGE_FRACTION = 0.25;

export function dropZoneFor(
  rect: RectLike,
  x: number,
  y: number,
  edgeFraction = DROP_EDGE_FRACTION,
): SplitSide {
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  const distances: Array<{ side: Exclude<SplitSide, 'center'>; ratio: number }> = [
    { side: 'left', ratio: (x - rect.left) / width },
    { side: 'right', ratio: (rect.left + width - x) / width },
    { side: 'top', ratio: (y - rect.top) / height },
    { side: 'bottom', ratio: (rect.top + height - y) / height },
  ];
  let best: { side: Exclude<SplitSide, 'center'>; ratio: number } | null = null;
  for (const item of distances) {
    if (!best || item.ratio < best.ratio) best = item;
  }
  if (best && best.ratio <= edgeFraction) return best.side;
  return 'center';
}

/** The preview rectangle inside `rect` for a drop zone. */
export function dropPreviewRect(rect: RectLike, zone: SplitSide): RectLike {
  if (zone === 'center') return rect;
  const halfW = rect.width / 2;
  const halfH = rect.height / 2;
  switch (zone) {
    case 'left':
      return { left: rect.left, top: rect.top, width: halfW, height: rect.height };
    case 'right':
      return { left: rect.left + halfW, top: rect.top, width: halfW, height: rect.height };
    case 'top':
      return { left: rect.left, top: rect.top, width: rect.width, height: halfH };
    case 'bottom':
      return { left: rect.left, top: rect.top + halfH, width: rect.width, height: halfH };
  }
}
