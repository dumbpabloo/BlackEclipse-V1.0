'use client';

// ── Forward wheel / trackpad scroll to a target scroll area ──────────────────
// The app shell is a fixed-height frame (`body { overflow: hidden }`) whose only
// vertical scroll area on the ChatBot page is the transcript. The header, the
// composer and the padding around the transcript are DOM siblings of it, so the
// browser's native wheel chaining never reaches the transcript: resting a mouse
// wheel or, especially, a laptop trackpad over that chrome did nothing.
//
// This installs ONE native, NON-PASSIVE wheel listener on the document and
// forwards the delta onto the transcript — unless the pointer is over something
// that genuinely scrolls itself (the transcript, a multi-line composer, a code
// block, an open palette, the sidebar list), in which case that element is left
// to handle its own scrolling.
//
// Things earlier versions got wrong, all fixed here:
//   * React registers `onWheel` as a PASSIVE listener, so `preventDefault()`
//     threw "Unable to preventDefault inside passive event listener invocation"
//     and could not stop the (non-existent) default chaining. A native
//     `{ passive: false }` listener can.
//   * `deltaY` was applied raw. Trackpads (and Firefox) can report
//     `deltaMode === DOM_DELTA_LINE` (1) or `DOM_DELTA_PAGE` (2), where a delta
//     of `3` means three LINES, not three pixels — applying it verbatim moved
//     the transcript a few pixels per event and read as "scroll is broken".
//     Deltas are normalised to pixels below.
//   * The delta was written straight into `scrollTop`, snapping the viewport by
//     a whole wheel notch per event. Wheel deltas now accumulate into a target
//     position and the viewport eases toward it each frame (a short exponential
//     ease-out), so both a mouse wheel and a trackpad glide instead of jumping.
//     The user's own momentum is preserved because deltas keep accumulating
//     mid-animation; `prefers-reduced-motion` users get the instant jump.

import { useEffect, type RefObject } from 'react';

/** Assumed px per line for `DOM_DELTA_LINE` wheel events. */
const LINE_HEIGHT = 16;
/** Fraction of the remaining distance covered per frame (~60 Hz). */
const EASE = 0.22;
/** Below this the animation snaps to the target and stops. */
const STOP_EPSILON = 0.4;

export function useForwardWheelScroll(
  targetRef: RefObject<HTMLDivElement | null>,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return;

    let frame = 0;
    // Where the viewport is heading. Wheel deltas accumulate here.
    let targetTop: number | null = null;
    let animating = false;

    const reduceMotion = () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const stop = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      animating = false;
    };

    const step = () => {
      frame = 0;
      const el = targetRef.current;
      if (!el || targetTop == null) {
        animating = false;
        return;
      }
      // Content can shrink (or an image collapse) mid-animation; never chase a
      // position the element can no longer reach, or the loop never settles.
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      if (targetTop > max) targetTop = max;
      const diff = targetTop - el.scrollTop;
      if (Math.abs(diff) < STOP_EPSILON) {
        el.scrollTop = targetTop;
        animating = false;
        return;
      }
      el.scrollTop = el.scrollTop + diff * EASE;
      frame = requestAnimationFrame(step);
    };

    const onWheel = (e: WheelEvent) => {
      // Browser zoom (pinch / ctrl+wheel) and anything that already handled the
      // event (a chart zoom, the 3D orbit control) must be left alone.
      if (e.ctrlKey || e.defaultPrevented) return;

      const target = targetRef.current;
      if (!target) return;

      // Walk up from the event target. If a DIFFERENT non-empty vertical
      // scroller is under the pointer (a code block, an open palette, the
      // sidebar list), let it scroll itself. If we reach the target transcript
      // we stop and drive it directly below — so the transcript scrolls even on
      // browsers/trackpads where user scrolling of a nested container is flaky.
      let node = e.target as HTMLElement | null;
      while (node && node !== document.body && node !== target) {
        const style = window.getComputedStyle(node);
        if (
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          node.scrollHeight > node.clientHeight + 1
        ) {
          return;
        }
        node = node.parentElement;
      }

      const unit =
        e.deltaMode === 1 ? LINE_HEIGHT : e.deltaMode === 2 ? target.clientHeight : 1;
      const delta = e.deltaY * unit;
      if (delta === 0) return;

      const max = target.scrollHeight - target.clientHeight;
      if (max <= 0) return;

      // If nothing is animating, trust the element's own position (the user may
      // have used the scrollbar, keyboard, or auto-follow moved it).
      if (!animating || targetTop == null) targetTop = target.scrollTop;
      const next = Math.min(max, Math.max(0, targetTop + delta));
      // Already at the end in this direction: leave the event alone so it can
      // chain to whatever else is listening.
      if (next === targetTop) return;
      targetTop = next;
      e.preventDefault();

      if (reduceMotion()) {
        stop();
        target.scrollTop = targetTop;
        targetTop = null;
        return;
      }
      if (!animating) {
        animating = true;
        frame = requestAnimationFrame(step);
      }
    };

    // Any scroll we did not produce (scrollbar drag, keyboard, anchor jump)
    // invalidates the animation target so the next wheel tick starts from where
    // the user actually is.
    const onAnyScroll = (e: Event) => {
      if (animating) return;
      if (targetRef.current && e.target === targetRef.current) targetTop = null;
    };

    document.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('scroll', onAnyScroll, true);
    return () => {
      stop();
      document.removeEventListener('wheel', onWheel);
      document.removeEventListener('scroll', onAnyScroll, true);
    };
  }, [targetRef, enabled]);
}
