// Row drag / click arbitration for the history panel (QA O3).
//
// A history row both opens on click and starts a drag-and-drop on pointerdown.
// The click is suppressed ONLY when the pointer actually completed a drop onto a
// droppable target. Setting the "drag happened" flag as soon as the pointer
// crossed the movement threshold swallowed legitimate clicks whenever a tiny
// trackpad movement crossed 6 px but the pointer was released without a drop
// (the row stayed unselected — "click sometimes does nothing").

export const ROW_DRAG_THRESHOLD_PX = 6;

/** Did a pointer move cross the drag threshold from its pointerdown origin? */
export function isRowDragMove(
  startX: number,
  startY: number,
  x: number,
  y: number,
  threshold = ROW_DRAG_THRESHOLD_PX,
): boolean {
  return Math.hypot(x - startX, y - startY) >= threshold;
}

/**
 * Final drag outcome on pointerup: a drop only happens when the drag was active
 * and the pointer is over a droppable target, and only a real drop suppresses
 * the follow-up click on the row.
 */
export function rowDragOutcome(
  active: boolean,
  dropKey: string | null | undefined,
): { drop: boolean; suppressClick: boolean } {
  const drop = active && Boolean(dropKey);
  return { drop, suppressClick: drop };
}
