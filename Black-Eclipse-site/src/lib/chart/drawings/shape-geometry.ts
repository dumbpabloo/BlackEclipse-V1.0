// Shared screen-space outline points for the geometric drawing shapes.
// Pure math so both drawing renderers (ECharts overlay + canvas engine) agree.

export type ShapeType =
  | 'square' | 'circle' | 'oval' | 'triangle' | 'free-triangle'
  | 'parallelogram' | 'octagon' | 'diamond' | 'pentagon' | 'hexagon'
  | 'star' | 'cross' | 'arrow-block' | 'wedge' | 'heart';

/** Regular polygon / symbol outline points in screen coordinates. */
export function shapePolygon(type: string, cx: number, cy: number, rx: number, ry: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const poly = (sides: number, rotation = -Math.PI / 2): void => {
    for (let i = 0; i < sides; i++) {
      const a = rotation + (i / sides) * Math.PI * 2;
      out.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
  };
  switch (type) {
    case 'triangle':
      out.push([cx, cy - ry], [cx + rx, cy + ry], [cx - rx, cy + ry]);
      break;
    case 'free-triangle':
      out.push([cx, cy + ry], [cx + rx, cy - ry], [cx - rx, cy - ry]);
      break;
    case 'parallelogram':
      out.push([cx - rx * 0.6, cy - ry], [cx + rx, cy - ry], [cx + rx * 0.6, cy + ry], [cx - rx, cy + ry]);
      break;
    case 'octagon':
      poly(8, Math.PI / 8);
      break;
    case 'diamond':
      out.push([cx, cy - ry], [cx + rx, cy], [cx, cy + ry], [cx - rx, cy]);
      break;
    case 'pentagon':
      poly(5);
      break;
    case 'hexagon':
      poly(6);
      break;
    case 'star':
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i / 10) * Math.PI * 2;
        const scale = i % 2 === 0 ? 1 : 0.42;
        out.push([cx + Math.cos(a) * rx * scale, cy + Math.sin(a) * ry * scale]);
      }
      break;
    case 'cross': {
      const t = 0.3;
      out.push(
        [cx - rx * t, cy - ry], [cx + rx * t, cy - ry], [cx + rx * t, cy - ry * t],
        [cx + rx, cy - ry * t], [cx + rx, cy + ry * t], [cx + rx * t, cy + ry * t],
        [cx + rx * t, cy + ry], [cx - rx * t, cy + ry], [cx - rx * t, cy + ry * t],
        [cx - rx, cy + ry * t], [cx - rx, cy - ry * t], [cx - rx * t, cy - ry * t],
      );
      break;
    }
    case 'arrow-block':
      out.push(
        [cx - rx, cy - ry * 0.35], [cx + rx * 0.2, cy - ry * 0.35], [cx + rx * 0.2, cy - ry],
        [cx + rx, cy], [cx + rx * 0.2, cy + ry], [cx + rx * 0.2, cy + ry * 0.35],
        [cx - rx, cy + ry * 0.35],
      );
      break;
    case 'wedge':
      out.push([cx - rx, cy + ry], [cx + rx, cy - ry], [cx + rx, cy + ry * 0.5]);
      break;
    case 'heart': {
      for (let i = 0; i < 32; i++) {
        const t = (i / 32) * Math.PI * 2;
        const hx = 16 * Math.sin(t) ** 3;
        const hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
        out.push([cx + (hx / 17) * rx, cy + (hy / 17) * ry]);
      }
      break;
    }
    default:
      break;
  }
  return out;
}
