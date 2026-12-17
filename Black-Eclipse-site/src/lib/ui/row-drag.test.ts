import { describe, expect, it } from "vitest";

import { ROW_DRAG_THRESHOLD_PX, isRowDragMove, rowDragOutcome } from "./row-drag";

describe("row drag vs click arbitration (QA O3)", () => {
  it("does not call a click a drag under the threshold", () => {
    expect(isRowDragMove(10, 10, 12, 12)).toBe(false); // ~2.8 px
    expect(isRowDragMove(10, 10, 10 + ROW_DRAG_THRESHOLD_PX - 1, 10)).toBe(false);
  });

  it("activates a drag once the pointer crosses the threshold", () => {
    expect(isRowDragMove(10, 10, 10 + ROW_DRAG_THRESHOLD_PX, 10)).toBe(true);
    expect(isRowDragMove(10, 10, 30, 40)).toBe(true);
  });

  it("does NOT suppress the click when the pointer moved but released over nothing", () => {
    // Trackpad jitter crossed 6 px, the user did not drop on any droppable target:
    // the row must still select on click.
    expect(rowDragOutcome(true, null)).toEqual({ drop: false, suppressClick: false });
    expect(rowDragOutcome(true, "")).toEqual({ drop: false, suppressClick: false });
  });

  it("suppresses the click only after a real drop", () => {
    expect(rowDragOutcome(true, "folder:abc")).toEqual({ drop: true, suppressClick: true });
  });

  it("never drops or suppresses when the drag never became active", () => {
    expect(rowDragOutcome(false, "folder:abc")).toEqual({ drop: false, suppressClick: false });
  });
});
