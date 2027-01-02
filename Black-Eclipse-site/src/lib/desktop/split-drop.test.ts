import { describe, expect, it } from 'vitest';
import { dropPreviewRect, dropZoneFor } from './split-drop';

const rect = { left: 100, top: 100, width: 400, height: 200 };

describe('split drop zones', () => {
  it('maps pane edges to split sides and the middle to center', () => {
    expect(dropZoneFor(rect, 110, 200)).toBe('left');
    expect(dropZoneFor(rect, 490, 200)).toBe('right');
    expect(dropZoneFor(rect, 300, 110)).toBe('top');
    expect(dropZoneFor(rect, 300, 290)).toBe('bottom');
    expect(dropZoneFor(rect, 300, 200)).toBe('center');
  });

  it('picks the nearest edge in a corner', () => {
    // Closer to the left edge than the top edge.
    expect(dropZoneFor(rect, 110, 130)).toBe('left');
    expect(dropZoneFor(rect, 130, 110)).toBe('top');
  });

  it('returns the half rect for edges and the full rect for center', () => {
    expect(dropPreviewRect(rect, 'left')).toEqual({ left: 100, top: 100, width: 200, height: 200 });
    expect(dropPreviewRect(rect, 'right')).toEqual({ left: 300, top: 100, width: 200, height: 200 });
    expect(dropPreviewRect(rect, 'top')).toEqual({ left: 100, top: 100, width: 400, height: 100 });
    expect(dropPreviewRect(rect, 'bottom')).toEqual({ left: 100, top: 200, width: 400, height: 100 });
    expect(dropPreviewRect(rect, 'center')).toEqual(rect);
  });
});
