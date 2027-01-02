'use client';

// ── Split drop preview ───────────────────────────────────────────────────────
// Fixed overlay that paints the exact region a dragged tab/chat/project will
// occupy when released over a pane edge (or the whole pane for center). Reads
// the shared drag session; pointer-events none so it never steals hit testing.

import { useDragSession } from '@/lib/desktop/drag-session';
import { dropPreviewRect } from '@/lib/desktop/split-drop';

export function SplitDropOverlay() {
  const drag = useDragSession();
  const target = drag.target;
  if (!drag.payload || !target) return null;
  const preview = dropPreviewRect(target.rect, target.zone);
  const label =
    drag.payload.kind === 'tab'
      ? drag.payload.label || 'Tab'
      : drag.payload.kind === 'chat'
        ? drag.payload.label || 'Chat'
        : drag.payload.label || 'Project';
  return (
    <div
      data-split-drop-overlay=""
      className="pointer-events-none fixed z-[210] rounded-lg border-2 border-primary/70 bg-primary/15 shadow-[inset_0_0_0_1px_rgba(120,180,255,0.25)] transition-[left,top,width,height] duration-75"
      style={{ left: preview.left, top: preview.top, width: preview.width, height: preview.height }}
    >
      <span className="absolute left-1/2 top-2 -translate-x-1/2 rounded-full bg-primary/20 px-2.5 py-0.5 text-[11px] font-medium text-primary">
        {target.zone === 'center' ? `Open ${label} here` : `Split ${target.zone} · ${label}`}
      </span>
    </div>
  );
}
