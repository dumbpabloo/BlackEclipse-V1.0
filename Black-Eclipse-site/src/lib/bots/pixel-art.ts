// ── Pixel portrait grids ─────────────────────────────────────────────────────
// 64×64 bust crop. The head is 32×36 (x16–47, y6–42) so the face gets roughly
// twice the pixels of the old 22×32 head, while the canvas stays 64 so the pixel
// look and the existing spec stay intact. Shoulders start at y48 and the torso
// runs to the bottom edge.
//
// Role characters:
//   S skin · N skin shadow · L skin light · Q blush
//   H hair · X hair shadow · R hair shine · B beard
//   O outfit · D outfit shadow · W shirt · C shirt shadow
//   A accent · G metal · E ink · V eye white · I iris · K dark line
//   M lip tint

import {
  DEFAULT_PIXEL_SPEC,
  clampIndex,
  PIXEL_BUILD_COUNT,
  PIXEL_BROW_COUNT,
  PIXEL_CHEST_COUNT,
  PIXEL_EYE_COUNT,
  PIXEL_EYEWEAR_COUNT,
  PIXEL_FACE_COUNT,
  PIXEL_FACIAL_HAIR_COUNT,
  PIXEL_GRID,
  PIXEL_HAIR_COUNT,
  PIXEL_HEADSET_COUNT,
  PIXEL_JEWELRY_COUNT,
  PIXEL_MOUTH_COUNT,
  PIXEL_NOSE_COUNT,
  PIXEL_OUTFIT_COUNT,
  PIXEL_OUTFIT_PRESETS,
  PIXEL_PATTERN_COUNT,
  PIXEL_PRESENTATION_COUNT,
  pixelSpecKey,
  type PixelSpec,
} from './pixel-model';

type Grid = string[][];

function emptyGrid(): Grid {
  return Array.from({ length: PIXEL_GRID }, () => Array<string>(PIXEL_GRID).fill('.'));
}

function paint(grid: Grid, x: number, y: number, ch: string): void {
  if (x < 0 || x >= PIXEL_GRID || y < 0 || y >= PIXEL_GRID) return;
  grid[y][x] = ch;
}

function band(grid: Grid, y: number, x1: number, x2: number, ch: string): void {
  for (let x = x1; x <= x2; x += 1) paint(grid, x, y, ch);
}

function box(grid: Grid, x1: number, y1: number, x2: number, y2: number, ch: string): void {
  for (let y = y1; y <= y2; y += 1) band(grid, y, x1, x2, ch);
}

// ── Head ─────────────────────────────────────────────────────────────────────
// One silhouette for every preset; the face index only changes the jaw/chin.
const HEAD_TOP: ReadonlyArray<[number, number, number]> = [
  [6, 27, 36],
  [7, 23, 40],
  [8, 20, 43],
  [9, 18, 45],
  [10, 17, 46],
];

function faceGrid(spec: PixelSpec): Grid {
  const g = emptyGrid();
  const face = clampIndex(spec.face, PIXEL_FACE_COUNT, DEFAULT_PIXEL_SPEC.face);
  const presentation = clampIndex(spec.presentation, PIXEL_PRESENTATION_COUNT, DEFAULT_PIXEL_SPEC.presentation);
  const teen = spec.age === 2;
  const jaw = (presentation === 1 ? -1 : presentation === 2 ? 1 : 0) + (teen ? -1 : 0);

  for (const [y, x1, x2] of HEAD_TOP) band(g, y, x1, x2, 'S');
  for (let y = 11; y <= 36; y += 1) band(g, y, 16, 47, 'S');

  // Jaw rows (y37–42) per face shape. `jaw` narrows (feminine/teen) or widens
  // (masculine) the taper by a pixel.
  const jaws: Record<number, ReadonlyArray<[number, number, number]>> = {
    1: [[37, 17, 46], [38, 18, 45], [39, 20, 43], [40, 22, 41], [41, 25, 38], [42, 27, 36]], // square
    2: [[37, 19, 44], [38, 22, 41], [39, 25, 38], [40, 28, 35], [41, 30, 33], [42, 31, 32]], // round
    3: [[37, 17, 46], [38, 19, 44], [39, 22, 41], [40, 25, 38], [41, 28, 35], [42, 30, 33]], // angular
    4: [[37, 17, 46], [38, 18, 45], [39, 21, 42], [40, 26, 37], [41, 30, 33], [42, 31, 32]], // heart
    5: [[37, 19, 44], [38, 21, 42], [39, 23, 40], [40, 25, 38], [41, 27, 36], [42, 28, 35]], // long
    0: [[37, 18, 45], [38, 20, 43], [39, 22, 41], [40, 24, 39], [41, 27, 36], [42, 29, 34]], // oval
  };
  for (const [y, x1, x2] of jaws[face] ?? jaws[0]) {
    band(g, y, x1 - (jaw < 0 ? 1 : 0), x2 + (jaw > 0 ? 1 : 0), 'S');
  }

  // Ears with subtle inner-ear shadow and top/bottom rim depth.
  for (let y = 26; y <= 32; y += 1) {
    paint(g, 15, y, 'S');
    paint(g, 48, y, 'S');
  }
  paint(g, 15, 25, 'N'); paint(g, 15, 33, 'N');
  paint(g, 48, 25, 'N'); paint(g, 48, 33, 'N');
  paint(g, 15, 28, 'N'); paint(g, 15, 29, 'N');
  paint(g, 48, 28, 'N'); paint(g, 48, 29, 'N');

  // Neck: 8px wide, with a curved jaw cast-shadow so the head sits naturally.
  for (let y = 42; y <= 48; y += 1) band(g, y, 28, 35, 'S');
  band(g, 42, 27, 28, 'N'); band(g, 42, 35, 36, 'N');
  band(g, 43, 28, 35, 'N');
  band(g, 44, 29, 34, 'N');
  band(g, 46, 30, 33, 'L');
  band(g, 48, 28, 35, 'N');

  // Light: forehead, brow ridge, cheekbones, and chin highlight.
  band(g, 13, 22, 41, 'L');
  band(g, 14, 25, 38, 'L');
  band(g, 27, 19, 22, 'L');
  band(g, 28, 19, 21, 'L');
  band(g, 27, 41, 44, 'L');
  band(g, 28, 42, 44, 'L');
  band(g, 39, 30, 33, 'L');
  if (presentation === 1 || teen) {
    band(g, 31, 20, 22, 'Q');
    band(g, 32, 20, 23, 'Q');
    band(g, 31, 41, 43, 'Q');
    band(g, 32, 40, 43, 'Q');
  }

  // Temples + a single cheek contour down to the jaw.
  band(g, 15, 16, 17, 'N'); band(g, 15, 46, 47, 'N');
  band(g, 16, 16, 17, 'N'); band(g, 16, 46, 47, 'N');
  band(g, 33, 16, 17, 'N'); band(g, 33, 46, 47, 'N');
  band(g, 34, 17, 18, 'N'); band(g, 34, 45, 46, 'N');
  band(g, 35, 18, 19, 'N'); band(g, 35, 44, 45, 'N');
  band(g, 36, 19, 20, 'N'); band(g, 36, 43, 44, 'N');
  band(g, 37, 20, 21, 'N'); band(g, 37, 42, 43, 'N');
  band(g, 38, 22, 23, 'N'); band(g, 38, 40, 41, 'N');
  band(g, 39, 24, 25, 'N'); band(g, 39, 38, 39, 'N');
  band(g, 40, 27, 36, 'N');
  band(g, 41, 29, 34, 'N');
  return g;
}

// ── Hair ─────────────────────────────────────────────────────────────────────
// Crown + two curtains. Every style shares the same hairline curve so the
// forehead never shows a gap, and gets a shine + inner shadow for volume.
function hairGrid(spec: PixelSpec): Grid {
  const g = emptyGrid();
  const style = clampIndex(spec.hair, PIXEL_HAIR_COUNT, DEFAULT_PIXEL_SPEC.hair);

  const crown = (top = 2): void => {
    // Follow the skull: the old dome reached full width four rows from the top,
    // which made every hairstyle overhang the head like a mushroom cap.
    band(g, top, 27, 36, 'H');
    band(g, top + 1, 24, 39, 'H');
    band(g, top + 2, 21, 42, 'H');
    band(g, top + 3, 19, 44, 'H');
    band(g, top + 4, 17, 46, 'H');
    band(g, top + 5, 16, 47, 'H');
    band(g, top + 6, 15, 48, 'H');
    band(g, top + 7, 15, 48, 'H');
    band(g, top + 8, 16, 47, 'H');
    band(g, top + 9, 18, 45, 'H');
    band(g, top + 10, 21, 42, 'H');
  };
  /** Fill the forehead hairline so the crown never floats above a bare scalp.
   *  `rounded` adds two stepped rows below the authored fringe: without them the
   *  hair stops in a flat band and the face reads as a cap on a huge forehead. */
  const hairline = (
    rows: ReadonlyArray<readonly [number, number, number]>,
    rounded = true,
  ): void => {
    if (rows.length === 0) return;
    const topY = rows.reduce((min, [y]) => Math.min(min, y), Number.POSITIVE_INFINITY);
    const bottomRow = rows.reduce((a, b) => (b[0] > a[0] ? b : a));
    const botY = bottomRow[0];
    if (rounded) {
      // Full-width fringe for its whole depth. Any row narrower than the face
      // edge left a skin notch at the temple (the side hair then looked like a
      // detached blob); a straight bottom edge is the honest pixel-art shape.
      for (let y = Math.max(0, topY - 1); y <= botY + 2; y += 1) band(g, y, 16, 47, 'H');
    } else {
      for (const [y, x1, x2] of rows) band(g, y, x1, x2, 'H');
      for (let y = topY; y <= botY; y += 1) {
        paint(g, 16, y, 'H');
        paint(g, 17, y, 'H');
        paint(g, 46, y, 'H');
        paint(g, 47, y, 'H');
      }
    }
  };
  /** Wavy side curtain: a solid lock with a soft wave on its outer edge. */
  const wavy = (side: -1 | 1, top: number, bottom: number, width: number): void => {
    const inner = side === -1 ? 15 : 48;
    for (let y = top; y <= bottom; y += 1) {
      const wave = Math.sin((y - top) / 2.1) > 0.25 ? 1 : 0;
      const len = width + wave - (y > bottom - 4 ? 1 : 0);
      for (let i = 0; i < len; i += 1) paint(g, inner + side * i, y, i === 0 ? 'X' : 'H');
    }
  };
  const bun = (cx: number, cy: number, r = 5): void => {
    for (let y = 0; y <= r; y += 1) {
      const half = Math.round(Math.sqrt(Math.max(0, r * r - (y - r / 2) ** 2)));
      band(g, cy + y, cx - half, cx + half, y >= r - 1 ? 'X' : 'H');
    }
  };
  const tail = (x1: number, x2: number, y1: number, y2: number): void => {
    for (let y = y1; y <= y2; y += 1) {
      const taper = y > y1 + (y2 - y1) * 0.6 ? 1 : 0;
      band(g, y, x1 + taper, x2 - taper, 'H');
    }
    band(g, y2, x1 + 1, x2 - 1, 'X');
  };
  const braid = (x: number): void => {
    for (let y = 14; y <= 42; y += 3) {
      const wobble = (y / 3) % 2 === 0 ? 0 : 1;
      box(g, x - wobble, y, x + 3, y + 2, 'H');
      band(g, y, x - wobble, x + 3, 'X');
    }
  };
  const dreads = (): void => {
    // Four continuous, separated strands per side. A dotted pattern reads as
    // noise, not hair: each lock is a solid 2px column with a dark seam.
    for (let i = 0; i < 4; i += 1) {
      const lx = 8 + i * 2;
      const rx = 53 - i * 2;
      for (let y = 12; y <= 46; y += 1) {
        paint(g, lx, y, 'X');
        paint(g, lx + 1, y, 'H');
        paint(g, rx - 1, y, 'H');
        paint(g, rx, y, 'X');
      }
    }
  };
  const curls = (cx: number, cy: number, r: number): void => {
    // Solid volume with a chequered highlight — gaps every other row made the
    // curls look like a dotted outline.
    for (let y = -r; y <= r; y += 1) {
      const half = Math.round(Math.sqrt(Math.max(0, r * r - y * y)));
      for (let x = -half; x <= half; x += 1) {
        paint(g, cx + x, cy + y, (x + y) % 4 === 0 ? 'X' : 'H');
      }
    }
  };
  /**
   * Side/back hair volume. Long styles used to be only the 2–4px `curtain`
   * strip hugging the cheek, which read as two dangling side locks. This adds a
   * solid mass outside the face that widens toward the ends and is clipped
   * behind the head, so bob/long/ponytail/twin/braid styles look like hair.
   */
  const spikes = (baseY: number, tall: boolean): void => {
    const xs = tall ? [17, 23, 29, 35, 41, 46] : [18, 24, 30, 36, 42];
    xs.forEach((x, i) => {
      const h = tall ? (i % 2 === 0 ? 7 : 4) : 3 + (i % 2);
      for (let y = 0; y < h; y += 1) {
        const half = Math.floor((h - y) / 2);
        band(g, baseY - h + y, x - half, x + half, 'H');
      }
    });
  };

  switch (style) {
    case 1: // Short Crop
      crown();
      hairline([[11, 18, 45], [12, 21, 42]]);
      break;
    case 2: // Side Part
      crown();
      hairline([[11, 16, 44], [12, 19, 42]]);
      band(g, 3, 17, 30, 'X');
      band(g, 4, 17, 27, 'X');
      band(g, 5, 18, 24, 'X');
      break;
    case 3: // Pompadour
      crown(0);
      hairline([[11, 16, 44], [12, 18, 45], [13, 22, 41]]);
      band(g, 0, 24, 37, 'H');
      band(g, 1, 21, 40, 'H');
      band(g, 2, 19, 42, 'H');
      break;
    case 4: // Bob Cut
      crown();
      hairline([[11, 17, 46], [12, 18, 45], [13, 20, 43]]);
      break;
    case 5: // Pixie Cut
      crown();
      hairline([[11, 18, 45], [12, 20, 42]]);
      paint(g, 14, 20, 'H'); paint(g, 49, 20, 'H');
      break;
    case 6: // Slick Back
      crown(3);
      hairline([[11, 18, 45], [12, 20, 43]]);
      for (let x = 19; x <= 44; x += 5) {
        paint(g, x, 2, 'X'); paint(g, x + 1, 3, 'X'); paint(g, x + 1, 4, 'X');
      }
      break;
    case 7: // Undercut
      band(g, 4, 26, 37, 'H');
      band(g, 5, 22, 41, 'H');
      band(g, 6, 19, 44, 'H');
      band(g, 7, 18, 45, 'H');
      band(g, 8, 19, 44, 'H');
      band(g, 9, 21, 42, 'H');
      band(g, 10, 24, 39, 'H');
      hairline([[11, 25, 38], [12, 27, 36]]);
      band(g, 8, 16, 47, 'X');
      band(g, 9, 16, 47, 'X');
      break;
    case 8: // Ponytail
      crown();
      hairline([[11, 18, 45], [12, 21, 42]]);
      // A real tail hanging behind the shoulder, not a nub at the temple.
      tail(49, 56, 14, 50);
      box(g, 47, 13, 52, 15, 'X');
      break;
    case 9: // Curly Afro
      crown();
      hairline([[11, 17, 46], [12, 19, 44]]);
      // A ring of curl clusters around the crown, not three bumps on top.
      const curls9: ReadonlyArray<readonly [number, number, number]> = [
        [18, 8, 6], [24, 3, 7], [32, 1, 7], [40, 3, 7], [46, 8, 6],
        [15, 14, 5], [49, 14, 5], [21, 14, 5], [43, 14, 5],
      ];
      for (const [cx, cy, r] of curls9) curls(cx, cy, r);
      for (let y = 11; y <= 26; y += 1) {
        paint(g, 13, y, 'H'); paint(g, 14, y, 'X'); paint(g, 15, y, 'H');
        paint(g, 48, y, 'H'); paint(g, 49, y, 'X'); paint(g, 50, y, 'H');
      }
      break;
    case 10: // Wavy Lob
      crown();
      hairline([[11, 17, 46], [12, 18, 45], [13, 20, 43]]);
      wavy(-1, 14, 36, 4);
      wavy(1, 14, 36, 4);
      break;
    case 11: // Spiky Hair
      crown();
      hairline([[11, 17, 46], [12, 20, 43]]);
      spikes(6, false);
      break;
    case 12: // Classic Bun
      bun(31, -4, 7);
      crown(1);
      hairline([[11, 19, 44], [12, 22, 41]]);
      band(g, 4, 27, 36, 'X');
      break;
    case 13: // Messy Shag
      crown();
      hairline([[11, 17, 46], [12, 19, 44], [13, 21, 42]]);
      spikes(5, false);
      spikes(7, false);
      band(g, 12, 15, 16, 'X'); band(g, 13, 47, 48, 'X');
      break;
    case 14: // Buzz Cut
      band(g, 5, 21, 42, 'H');
      band(g, 6, 18, 45, 'H');
      band(g, 7, 16, 47, 'H');
      band(g, 8, 16, 47, 'H');
      band(g, 9, 18, 45, 'H');
      band(g, 10, 22, 41, 'H');
      hairline([[11, 21, 42], [12, 24, 39], [13, 27, 36]]);
      band(g, 9, 16, 17, 'X'); band(g, 9, 46, 47, 'X');
      break;
    case 15: // French Braid
      crown();
      hairline([[11, 17, 46], [12, 19, 44]]);
      braid(48);
      break;
    case 16: // Long Waves
      crown();
      hairline([[11, 17, 46], [12, 18, 45], [13, 20, 43]]);
      wavy(-1, 14, 54, 4);
      wavy(1, 14, 54, 4);
      break;
    case 17: // Side Sweep
      crown(0);
      hairline([[11, 17, 45], [12, 21, 46], [13, 26, 46]]);
      band(g, 1, 22, 38, 'H');
      band(g, 2, 20, 42, 'H');
      band(g, 3, 19, 44, 'X');
      break;
    case 18: // High Fade
      band(g, 3, 27, 36, 'H');
      band(g, 4, 23, 40, 'H');
      band(g, 5, 20, 43, 'H');
      band(g, 6, 19, 44, 'H');
      band(g, 7, 18, 45, 'H');
      band(g, 8, 19, 44, 'H');
      band(g, 9, 21, 42, 'H');
      hairline([[10, 21, 42], [11, 23, 40], [12, 26, 37], [13, 29, 34]]);
      band(g, 7, 16, 18, 'X'); band(g, 8, 16, 18, 'X');
      band(g, 7, 45, 47, 'X'); band(g, 8, 45, 47, 'X');
      break;
    case 19: // Double Buns
      bun(21, -3, 6);
      bun(42, -3, 6);
      crown(1);
      hairline([[11, 19, 44], [12, 22, 41]]);
      break;
    case 20: // Short Curls
      crown();
      hairline([[11, 17, 46], [12, 19, 44]]);
      curls(22, 4, 5);
      curls(41, 4, 5);
      curls(31, 2, 6);
      for (let y = 11; y <= 24; y += 1) {
        if (y % 2 === 0) { paint(g, 13, y, 'H'); paint(g, 49, y, 'H'); }
        paint(g, 14, y, 'X'); paint(g, 48, y, 'X');
      }
      break;
    case 21: // Curtain Bangs
      crown();
      hairline(
        [[11, 17, 33], [11, 34, 46], [12, 18, 30], [12, 37, 45], [13, 20, 27], [13, 40, 43]],
        false,
      );
      paint(g, 31, 11, '.'); paint(g, 32, 11, '.'); paint(g, 31, 12, '.'); paint(g, 32, 12, '.');
      break;
    case 22: // Silver Mature
      crown(4);
      hairline([[11, 18, 44], [12, 22, 41]]);
      band(g, 11, 16, 19, 'X'); band(g, 12, 16, 18, 'X');
      band(g, 11, 44, 47, 'X'); band(g, 12, 45, 47, 'X');
      break;
    case 23: // Short Bob
      crown();
      hairline([[11, 17, 46], [12, 18, 45], [13, 20, 43]]);
      break;
    case 24: // Dreadlocks
      crown();
      hairline([[11, 17, 46], [12, 19, 44]]);
      dreads();
      break;
    case 25: // Swept Up
      crown(0);
      hairline([[11, 16, 45], [12, 20, 46], [13, 25, 46]]);
      band(g, 0, 26, 37, 'H');
      band(g, 1, 23, 40, 'H');
      band(g, 2, 21, 43, 'H');
      break;
    case 26: // Twin Tails
      crown();
      hairline([[11, 18, 45], [12, 20, 42]]);
      tail(5, 13, 14, 48);
      tail(50, 58, 14, 48);
      paint(g, 12, 13, 'X'); paint(g, 51, 13, 'X');
      break;
    case 27: // Combover
      crown(3);
      hairline([[11, 16, 45], [12, 20, 42]]);
      for (let x = 18; x <= 43; x += 4) {
        band(g, 2, x, x + 2, 'X');
        band(g, 4, x + 1, x + 3, 'X');
      }
      band(g, 10, 16, 20, 'X');
      break;
    case 28: { // Afro Puff
      // Fill every row (the old two-row loop left blank stripes), stop above
      // the hairline so the fringe keeps a rounded lower edge, and never spill
      // onto the forehead.
      const halfAt = (y: number): number => Math.min(18, 10 + y);
      for (let y = 0; y <= 10; y += 1) {
        const half = halfAt(y);
        band(g, y, 32 - half, 31 + half, 'H');
      }
      // Curl texture on the outer edge only.
      for (let y = 1; y <= 9; y += 3) {
        const half = halfAt(y);
        band(g, y, 31 - half, 30 - half, 'X');
        band(g, y, 32 + half, 31 + half, 'X');
      }
      // Bumpy top edge instead of a perfect arc.
      for (let x = 20; x <= 44; x += 5) {
        paint(g, x, 0, 'H');
        paint(g, x + 1, 0, 'H');
      }
      hairline([[11, 17, 46], [12, 19, 44]]);
      break;
    }
    case 29: // Wavy Medium
      crown();
      hairline([[11, 17, 46], [12, 18, 45], [13, 20, 43]]);
      wavy(-1, 14, 40, 4);
      wavy(1, 14, 40, 4);
      break;
    case 30: // Eclipse Spikes
      crown();
      hairline([[11, 17, 46], [12, 20, 43]]);
      spikes(7, true);
      band(g, 12, 15, 16, 'X'); band(g, 12, 47, 48, 'X');
      break;
    default:
      break;
  }

  // Subtle specular shine band across the upper crown for volume.
  if (style !== 0) {
    const shineArc: ReadonlyArray<[number, number, number]> = [
      [5, 22, 28],
      [6, 20, 26],
      [5, 36, 40],
      [6, 38, 42],
    ];
    for (const [y, x1, x2] of shineArc) {
      for (let x = x1; x <= x2; x += 1) {
        if (g[y]?.[x] === 'H') paint(g, x, y, 'R');
      }
    }
  }

  return g;
}

const CLOSED_EYES: ReadonlySet<number> = new Set();

// ── Brows ────────────────────────────────────────────────────────────────────
function browsGrid(style: number, presentation = 0): Grid {
  const g = emptyGrid();
  const s = clampIndex(style, PIXEL_BROW_COUNT, DEFAULT_PIXEL_SPEC.brows);
  const brow = (y: number, x1: number, x2: number): void => band(g, y, x1, x2, 'X');
  if (presentation === 1) {
    // Refined, slimmer feminine brows — still distinct for every style.
    switch (s) {
      case 1: // straight
        brow(20, 21, 26); brow(20, 37, 42);
        break;
      case 2: // arched
        brow(20, 21, 22); brow(19, 23, 25); paint(g, 26, 20, 'X');
        paint(g, 37, 20, 'X'); brow(19, 38, 40); brow(20, 41, 42);
        break;
      case 3: // thick
        brow(19, 22, 26); brow(20, 21, 26);
        brow(19, 37, 41); brow(20, 37, 42);
        break;
      case 4: // concerned
        brow(19, 24, 26); brow(20, 21, 23);
        brow(19, 37, 39); brow(20, 40, 42);
        break;
      default: // natural
        brow(20, 21, 26); paint(g, 23, 19, 'X'); paint(g, 24, 19, 'X');
        brow(20, 37, 42); paint(g, 39, 19, 'X'); paint(g, 40, 19, 'X');
        break;
    }
    return g;
  }

  switch (s) {
    case 1: // straight
      brow(20, 20, 27); brow(20, 36, 43);
      break;
    case 2: // arched
      brow(20, 20, 22); brow(19, 22, 25); brow(20, 25, 27);
      brow(20, 36, 38); brow(19, 38, 41); brow(20, 41, 43);
      break;
    case 3: // thick
      brow(19, 20, 27); brow(20, 20, 27);
      brow(19, 36, 43); brow(20, 36, 43);
      break;
    case 4: // concerned
      brow(19, 24, 27); brow(20, 20, 24);
      brow(19, 36, 39); brow(20, 39, 43);
      break;
    default: // natural
      brow(20, 20, 27); brow(19, 22, 25);
      brow(20, 36, 43); brow(19, 38, 41);
      break;
  }
  return g;
}

// ── Eyes ─────────────────────────────────────────────────────────────────────
interface EyeShapeOpts {
  height: number;
  topOffset?: number;
  thickUpper?: boolean;
  taperCorners?: boolean;
  winged?: boolean;
  softDroop?: boolean;
  tired?: boolean;
  sharp?: boolean;
  almond?: boolean;
  bigCatchlight?: boolean;
  feminine?: boolean;
}

function drawEye(g: Grid, x: number, dir: -1 | 1, opts: EyeShapeOpts): void {
  const top = 24 + (opts.topOffset ?? 0);
  const h = opts.height;
  const outerX = dir === -1 ? x : x + 9;
  const innerX = dir === -1 ? x + 9 : x;

  // Upper lash line
  if (opts.almond) {
    band(g, top, x + 2, x + 7, 'E');
    paint(g, x + 1, top + 1, 'E');
    paint(g, x + 8, top + 1, 'E');
    paint(g, outerX, top + 2, 'E');
    paint(g, innerX, top + 2, 'E');
  } else if (opts.taperCorners) {
    band(g, top, x + 1, x + 8, 'E');
    paint(g, outerX, top + 1, 'E');
    paint(g, innerX, top + 1, 'E');
  } else if (opts.sharp) {
    band(g, top, x + 1, x + 8, 'E');
    paint(g, outerX, top, 'E');
    paint(g, innerX, top + 1, 'E');
  } else if (opts.softDroop) {
    band(g, top, x + 1, x + 8, 'E');
    paint(g, outerX, top + 2, 'E');
    paint(g, innerX, top + 1, 'E');
  } else {
    band(g, top, x + 1, x + 8, 'E');
    paint(g, outerX, top + 1, 'E');
  }

  if (opts.thickUpper) {
    band(g, top - 1, x + 2, x + 7, 'E');
  }

  // Sclera (eye white) with rounded corners
  for (let r = 1; r <= h; r += 1) {
    const inset = (r === 1 || r === h) && (opts.taperCorners || h >= 5) ? 2 : 1;
    band(g, top + r, x + inset, x + 9 - inset, 'V');
  }

  // Upper lid shadow over sclera
  band(g, top + 1, x + 1, x + 8, opts.tired ? 'E' : 'N');
  if (opts.tired) {
    band(g, top + 2, x + 1, x + 8, 'N');
  }

  // Iris & pupil — centred slightly inward for a focused gaze
  const ix = x + 3;
  const iy = top + 1 + (opts.tired ? 1 : 0);
  const ih = Math.max(2, Math.min(opts.tired ? h - 1 : h, h >= 5 ? 4 : 3));
  box(g, ix, iy, ix + 3, iy + ih - 1, 'I');

  // Pupil core
  const py = iy + Math.floor((ih - 1) / 2);
  paint(g, ix + 1, py, 'E');
  paint(g, ix + 2, py, 'E');
  if (ih >= 4) {
    paint(g, ix + 1, py + 1, 'E');
    paint(g, ix + 2, py + 1, 'E');
  }

  // Specular catchlights
  paint(g, ix, iy, 'V');
  if (opts.bigCatchlight) {
    paint(g, ix + 3, iy + ih - 1, 'V');
  }

  // Lower lid contour
  band(g, top + h + 1, x + 2, x + 7, 'N');
  if (opts.tired) {
    band(g, top + h + 2, x + 2, x + 7, 'N');
  }

  // Winged / feminine lash flicks
  if (opts.winged) {
    paint(g, outerX + dir, top, 'E');
    paint(g, outerX + dir * 2, top - 1, 'E');
  } else if (opts.feminine) {
    paint(g, outerX + dir, top + 1, 'E');
  }
}

function eyesGrid(style: number, presentation = 0): Grid {
  const g = emptyGrid();
  const s = clampIndex(style, PIXEL_EYE_COUNT, DEFAULT_PIXEL_SPEC.eyes);
  const feminine = presentation === 1;
  const presets: Record<number, EyeShapeOpts> = {
    0: { height: 4, taperCorners: true, feminine },                                        // Neutral
    1: { height: 6, topOffset: -1, thickUpper: true, bigCatchlight: true, feminine },      // Anime
    2: { height: 3, sharp: true, feminine },                                               // Sharp
    3: { height: 5, softDroop: true, bigCatchlight: true, feminine },                      // Soft
    4: { height: 4, taperCorners: true, winged: true, feminine },                          // Cat
    5: { height: 6, topOffset: -1, bigCatchlight: true, feminine },                        // Wide
    6: { height: 4, tired: true, feminine },                                               // Tired
    7: { height: 4, almond: true, taperCorners: true, feminine },                          // Almond
  };
  const opts = presets[s] ?? presets[0];
  drawEye(g, 19, -1, opts);
  drawEye(g, 35, 1, opts);
  return g;
}

// ── Nose & mouth ─────────────────────────────────────────────────────────────
function noseGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_NOSE_COUNT, DEFAULT_PIXEL_SPEC.nose)) {
    case 1: // straight
      paint(g, 31, 29, 'L');
      paint(g, 31, 30, 'L');
      paint(g, 31, 31, 'L');
      paint(g, 32, 30, 'N');
      paint(g, 32, 31, 'N');
      band(g, 32, 31, 32, 'N');
      band(g, 33, 30, 33, 'N');
      break;
    case 2: // broad
      band(g, 31, 31, 32, 'L');
      band(g, 32, 30, 33, 'N');
      paint(g, 29, 33, 'N');
      band(g, 33, 30, 33, 'N');
      paint(g, 34, 33, 'N');
      break;
    case 3: // button
      band(g, 31, 31, 32, 'L');
      paint(g, 30, 32, 'N');
      band(g, 32, 31, 32, 'L');
      paint(g, 33, 32, 'N');
      band(g, 33, 31, 32, 'N');
      break;
    case 4: // long
      paint(g, 31, 28, 'L');
      paint(g, 31, 29, 'L');
      paint(g, 31, 30, 'L');
      paint(g, 31, 31, 'L');
      paint(g, 32, 29, 'N');
      paint(g, 32, 30, 'N');
      paint(g, 32, 31, 'N');
      paint(g, 32, 32, 'N');
      band(g, 33, 30, 33, 'N');
      break;
    default: // small
      paint(g, 31, 31, 'L');
      band(g, 32, 31, 32, 'N');
      break;
  }
  return g;
}

function mouthGrid(style: number, presentation = 0): Grid {
  const g = emptyGrid();
  const feminine = presentation === 1;
  const ink = feminine ? 'M' : 'E';
  switch (clampIndex(style, PIXEL_MOUTH_COUNT, DEFAULT_PIXEL_SPEC.mouth)) {
    case 1: // slight smile
      band(g, 36, 28, 35, ink);
      paint(g, 27, 35, ink);
      paint(g, 36, 35, ink);
      band(g, 37, 30, 33, feminine ? 'M' : 'N');
      break;
    case 2: // serious
      band(g, 36, 28, 35, ink);
      band(g, 37, 30, 33, feminine ? 'M' : 'N');
      break;
    case 3: // pursed
      band(g, 35, 30, 33, ink);
      band(g, 36, 29, 34, ink);
      band(g, 37, 31, 32, feminine ? 'M' : 'N');
      break;
    case 4: // frown
      band(g, 35, 29, 34, ink);
      paint(g, 28, 36, ink);
      paint(g, 35, 36, ink);
      band(g, 37, 30, 33, 'N');
      break;
    default: // neutral
      band(g, 36, 29, 34, ink);
      band(g, 37, 30, 33, feminine ? 'M' : 'N');
      break;
  }
  if (feminine) {
    // Subtle lower-lip shine on feminine mouths
    paint(g, 31, 37, 'L');
  }
  return g;
}

function facialHairGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_FACIAL_HAIR_COUNT, DEFAULT_PIXEL_SPEC.facialHair)) {
    case 1: // stubble
      for (let y = 36; y <= 42; y += 1) {
        for (let x = 19 + (y % 2); x <= 44; x += 2) paint(g, x, y, 'B');
      }
      break;
    case 2: // moustache
      band(g, 34, 29, 34, 'B');
      band(g, 33, 30, 33, 'B');
      break;
    case 3: // goatee
      band(g, 34, 30, 33, 'B');
      box(g, 29, 37, 34, 40, 'B');
      break;
    case 4: // short beard
      for (let y = 35; y <= 42; y += 1) band(g, y, 18, 45, 'B');
      band(g, 34, 29, 34, 'B');
      band(g, 36, 29, 34, 'S');
      band(g, 35, 29, 34, 'S');
      break;
    case 5: // full beard
      for (let y = 32; y <= 43; y += 1) band(g, y, 17, 46, 'B');
      band(g, 34, 29, 34, 'B');
      band(g, 35, 29, 34, 'S');
      box(g, 28, 36, 35, 37, 'S');
      break;
    default:
      break;
  }
  return g;
}

// ── Accessories ──────────────────────────────────────────────────────────────
function eyewearGrid(style: number): Grid {
  const g = emptyGrid();
  const s = clampIndex(style, PIXEL_EYEWEAR_COUNT, DEFAULT_PIXEL_SPEC.eyewear);
  if (s === 1) { // round
    band(g, 23, 20, 27, 'G'); band(g, 30, 20, 27, 'G');
    band(g, 24, 19, 19, 'G'); band(g, 24, 28, 28, 'G');
    band(g, 25, 19, 19, 'G'); band(g, 25, 28, 28, 'G');
    band(g, 26, 19, 19, 'G'); band(g, 26, 28, 28, 'G');
    band(g, 27, 19, 19, 'G'); band(g, 27, 28, 28, 'G');
    band(g, 28, 19, 19, 'G'); band(g, 28, 28, 28, 'G');
    band(g, 29, 19, 19, 'G'); band(g, 29, 28, 28, 'G');
    band(g, 23, 36, 43, 'G'); band(g, 30, 36, 43, 'G');
    band(g, 24, 35, 35, 'G'); band(g, 24, 44, 44, 'G');
    band(g, 25, 35, 35, 'G'); band(g, 25, 44, 44, 'G');
    band(g, 26, 35, 35, 'G'); band(g, 26, 44, 44, 'G');
    band(g, 27, 35, 35, 'G'); band(g, 27, 44, 44, 'G');
    band(g, 28, 35, 35, 'G'); band(g, 28, 44, 44, 'G');
    band(g, 29, 35, 35, 'G'); band(g, 29, 44, 44, 'G');
    band(g, 26, 29, 34, 'G');
    band(g, 26, 16, 18, 'G'); band(g, 26, 45, 47, 'G');
  } else if (s === 2) { // rectangular
    band(g, 23, 20, 27, 'G'); band(g, 30, 20, 27, 'G');
    band(g, 24, 19, 19, 'G'); band(g, 24, 28, 28, 'G');
    band(g, 25, 19, 19, 'G'); band(g, 25, 28, 28, 'G');
    band(g, 26, 19, 19, 'G'); band(g, 26, 28, 28, 'G');
    band(g, 29, 19, 19, 'G'); band(g, 29, 28, 28, 'G');
    band(g, 23, 36, 43, 'G'); band(g, 30, 36, 43, 'G');
    band(g, 24, 35, 35, 'G'); band(g, 24, 44, 44, 'G');
    band(g, 25, 35, 35, 'G'); band(g, 25, 44, 44, 'G');
    band(g, 26, 35, 35, 'G'); band(g, 26, 44, 44, 'G');
    band(g, 29, 35, 35, 'G'); band(g, 29, 44, 44, 'G');
    band(g, 26, 29, 34, 'G');
    band(g, 26, 16, 18, 'G'); band(g, 26, 45, 47, 'G');
  }
  return g;
}

function headsetGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_HEADSET_COUNT, DEFAULT_PIXEL_SPEC.headset)) {
    case 1: // headphones
      band(g, 2, 24, 39, 'G');
      band(g, 3, 20, 43, 'G');
      box(g, 11, 24, 15, 36, 'G');
      box(g, 48, 24, 52, 36, 'G');
      break;
    case 2: // headset + boom mic
      band(g, 2, 24, 39, 'G');
      band(g, 3, 20, 43, 'G');
      box(g, 11, 24, 15, 36, 'G');
      box(g, 48, 24, 52, 36, 'G');
      band(g, 40, 16, 26, 'G');
      paint(g, 26, 41, 'G');
      break;
    case 3: // earpiece
      box(g, 49, 27, 53, 33, 'G');
      paint(g, 48, 34, 'G');
      paint(g, 47, 35, 'G');
      break;
    default:
      break;
  }
  return g;
}

function chestGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_CHEST_COUNT, DEFAULT_PIXEL_SPEC.chest)) {
    case 1: // lanyard + badge
      band(g, 49, 29, 30, 'A');
      band(g, 50, 30, 31, 'A');
      band(g, 51, 31, 32, 'A');
      band(g, 52, 31, 32, 'A');
      band(g, 49, 33, 34, 'A');
      band(g, 50, 32, 33, 'A');
      band(g, 51, 31, 32, 'A');
      box(g, 27, 53, 34, 61, 'W');
      band(g, 53, 28, 33, 'A');
      paint(g, 29, 57, 'A'); paint(g, 31, 59, 'A');
      break;
    case 2: // badge
      box(g, 38, 53, 45, 61, 'W');
      band(g, 55, 39, 44, 'A');
      paint(g, 40, 58, 'A');
      break;
    case 3: // pocket square
      band(g, 52, 38, 43, 'A');
      band(g, 53, 39, 42, 'A');
      break;
    case 4: // lapel pin
      paint(g, 22, 54, 'A');
      break;
    default:
      break;
  }
  return g;
}

function jewelryGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_JEWELRY_COUNT, DEFAULT_PIXEL_SPEC.jewelry)) {
    case 1: // studs
      paint(g, 15, 34, 'A'); paint(g, 48, 34, 'A');
      break;
    case 2: // hoops
      band(g, 34, 15, 15, 'A'); band(g, 35, 14, 15, 'A'); band(g, 36, 15, 15, 'A');
      band(g, 34, 48, 48, 'A'); band(g, 35, 48, 49, 'A'); band(g, 36, 48, 48, 'A');
      break;
    case 3: // necklace
      band(g, 48, 28, 35, 'A');
      band(g, 49, 29, 34, 'A');
      paint(g, 50, 31, 'A');
      break;
    case 4: // studs + necklace
      paint(g, 15, 34, 'A'); paint(g, 48, 34, 'A');
      band(g, 48, 28, 35, 'A');
      band(g, 49, 29, 34, 'A');
      paint(g, 50, 31, 'A');
      break;
    default:
      break;
  }
  return g;
}

// ── Outfit ───────────────────────────────────────────────────────────────────
function outfitGrid(spec: PixelSpec): Grid {
  const g = emptyGrid();
  const rawBuild = clampIndex(spec.build, PIXEL_BUILD_COUNT, DEFAULT_PIXEL_SPEC.build);
  const build = Math.max(0, rawBuild - (spec.age === 2 ? 2 : spec.age === 1 ? 1 : 0));

  band(g, 48, 27, 36, 'O');
  band(g, 49, 22 - build, 41 + build, 'O');
  band(g, 50, 17 - build, 46 + build, 'O');
  band(g, 51, 12 - build, 51 + build, 'O');
  band(g, 52, 8 - build, 55 + build, 'O');
  band(g, 53, 5 - build, 58 + build, 'O');
  for (let y = 54; y < PIXEL_GRID; y += 1) band(g, y, 4 - build, 59 + build, 'O');

  const pattern = clampIndex(spec.pattern, PIXEL_PATTERN_COUNT, DEFAULT_PIXEL_SPEC.pattern);
  if (pattern === 1) {
    for (let x = 9; x < 56; x += 7) {
      for (let y = 50; y < PIXEL_GRID; y += 1) if (g[y][x] === 'O') paint(g, x, y, 'D');
    }
  } else if (pattern === 2) {
    for (let x = 10; x < 56; x += 9) {
      for (let y = 50; y < PIXEL_GRID; y += 1) if (g[y][x] === 'O') paint(g, x, y, 'D');
    }
    for (let y = 53; y < PIXEL_GRID; y += 8) {
      for (let x = 4; x < 60; x += 1) if (g[y][x] === 'O') paint(g, x, y, 'D');
    }
  } else if (pattern === 3) {
    for (let y = 50; y < PIXEL_GRID; y += 2) {
      const offset = y % 4 === 0 ? 0 : 4;
      for (let x = 8 + offset; x < 57; x += 9) if (g[y][x] === 'O') paint(g, x, y, 'D');
    }
  }

  const preset =
    PIXEL_OUTFIT_PRESETS[clampIndex(spec.outfit, PIXEL_OUTFIT_COUNT, DEFAULT_PIXEL_SPEC.outfit)] ??
    PIXEL_OUTFIT_PRESETS[0];

  switch (preset.silhouette) {
    case 'shirtTie':
      box(g, 10, 48, 53, 63, 'W');
      band(g, 48, 27, 36, 'W');
      band(g, 49, 29, 34, 'A');
      band(g, 50, 30, 33, 'A');
      for (let y = 51; y <= 63; y += 1) band(g, y, 30, 33, 'A');
      band(g, 48, 27, 28, 'C'); band(g, 48, 35, 36, 'C');
      band(g, 49, 24, 26, 'C'); band(g, 49, 37, 39, 'C');
      break;
    case 'blazer':
      box(g, 18, 48, 45, 53, 'W');
      band(g, 48, 29, 34, 'W');
      band(g, 49, 29, 34, 'W');
      band(g, 49, 25, 28, 'D'); band(g, 49, 35, 38, 'D');
      band(g, 50, 23, 26, 'D'); band(g, 50, 37, 40, 'D');
      band(g, 51, 21, 24, 'D'); band(g, 51, 39, 42, 'D');
      band(g, 54, 39, 44, 'A');
      band(g, 48, 27, 28, 'C'); band(g, 48, 35, 36, 'C');
      break;
    case 'vestTie':
      box(g, 12, 48, 51, 63, 'W');
      band(g, 48, 29, 34, 'W');
      band(g, 49, 29, 34, 'A');
      for (let y = 50; y <= 63; y += 1) band(g, y, 30, 33, 'A');
      band(g, 49, 20, 24, 'O'); band(g, 50, 19, 23, 'O'); band(g, 51, 18, 22, 'O');
      band(g, 49, 39, 43, 'O'); band(g, 50, 40, 44, 'O'); band(g, 51, 41, 45, 'O');
      paint(g, 31, 56, 'A'); paint(g, 31, 60, 'A');
      break;
    case 'vest':
      box(g, 12, 48, 51, 63, 'W');
      band(g, 48, 29, 34, 'W');
      for (let y = 50; y <= 63; y += 1) {
        const half = Math.min(4, Math.max(0, 5 - Math.floor((y - 50) / 4)));
        band(g, y, 31 - half, 32 + half, 'O');
      }
      paint(g, 31, 56, 'A'); paint(g, 31, 61, 'A');
      band(g, 50, 24, 26, 'D'); band(g, 51, 23, 25, 'D');
      band(g, 50, 37, 39, 'D'); band(g, 51, 38, 40, 'D');
      break;
    case 'threePiece':
      band(g, 48, 29, 34, 'W');
      band(g, 49, 29, 34, 'W');
      for (let y = 50; y <= 63; y += 1) band(g, y, 30, 33, 'A');
      for (let y = 50; y <= 63; y += 1) {
        const half = Math.min(5, Math.max(0, 6 - Math.floor((y - 50) / 3)));
        band(g, y, 31 - half, 30 - half, 'O');
        band(g, y, 34 + half, 33 + half, 'O');
      }
      band(g, 48, 27, 28, 'C'); band(g, 48, 35, 36, 'C');
      band(g, 54, 39, 44, 'A');
      paint(g, 31, 58, 'A'); paint(g, 31, 62, 'A');
      break;
    case 'tuxedo':
      band(g, 48, 29, 34, 'W');
      band(g, 49, 29, 34, 'W');
      band(g, 50, 30, 33, 'W');
      band(g, 49, 28, 30, 'K'); band(g, 49, 33, 35, 'K');
      band(g, 50, 31, 32, 'K');
      band(g, 49, 25, 28, 'D'); band(g, 49, 35, 38, 'D');
      band(g, 50, 23, 26, 'D'); band(g, 50, 37, 40, 'D');
      band(g, 51, 21, 24, 'D'); band(g, 51, 39, 42, 'D');
      band(g, 52, 19, 22, 'D'); band(g, 52, 41, 44, 'D');
      band(g, 54, 39, 44, 'W');
      break;
    case 'double':
      band(g, 48, 29, 34, 'W');
      band(g, 49, 29, 34, 'W');
      band(g, 50, 30, 33, 'A');
      for (let y = 51; y <= 63; y += 1) band(g, y, 31, 32, 'A');
      for (let y = 55; y <= 63; y += 4) {
        paint(g, 24, y, 'A'); paint(g, 39, y, 'A');
      }
      band(g, 49, 25, 28, 'D'); band(g, 49, 35, 38, 'D');
      band(g, 50, 23, 26, 'D'); band(g, 50, 37, 40, 'D');
      band(g, 51, 21, 24, 'D'); band(g, 51, 39, 42, 'D');
      band(g, 48, 27, 28, 'C'); band(g, 48, 35, 36, 'C');
      break;
    case 'cardigan':
      box(g, 16, 48, 47, 63, 'W');
      band(g, 48, 29, 34, 'W');
      for (let y = 48; y < PIXEL_GRID; y += 1) {
        band(g, y, 14, 22, 'O');
        band(g, y, 41, 49, 'O');
      }
      band(g, 49, 27, 30, 'O'); band(g, 49, 33, 36, 'O');
      paint(g, 31, 55, 'A'); paint(g, 31, 60, 'A');
      break;
    case 'shirtVest':
      box(g, 10, 48, 53, 63, 'W');
      band(g, 48, 29, 34, 'W');
      for (let y = 50; y <= 63; y += 1) {
        const half = Math.min(4, Math.max(0, 5 - Math.floor((y - 50) / 5)));
        band(g, y, 31 - half, 32 + half, 'O');
      }
      paint(g, 31, 56, 'A'); paint(g, 31, 61, 'A');
      band(g, 48, 27, 28, 'C'); band(g, 48, 35, 36, 'C');
      break;
    default: // suit
      band(g, 48, 29, 34, 'W');
      band(g, 49, 29, 34, 'W');
      band(g, 50, 30, 33, 'W');
      for (let y = 51; y <= 63; y += 1) band(g, y, 30, 33, 'A');
      band(g, 48, 27, 28, 'C'); band(g, 48, 35, 36, 'C');
      band(g, 49, 25, 28, 'D'); band(g, 49, 35, 38, 'D');
      band(g, 50, 23, 26, 'D'); band(g, 50, 37, 40, 'D');
      band(g, 51, 21, 24, 'D'); band(g, 51, 39, 42, 'D');
      band(g, 52, 19, 22, 'D'); band(g, 52, 41, 44, 'D');
      band(g, 54, 39, 44, 'A');
      paint(g, 31, 57, 'A'); paint(g, 31, 61, 'A');
      break;
  }
  return g;
}

// ── Hair back ────────────────────────────────────────────────────────────────
// A solid silhouette behind the head. The face is painted over it, so only the
// rim and the length below the jaw are visible — this is what makes long/bob
// hair read as one mass around the skull instead of two strips beside the face.
// [bottom row, maximum half-width]
const HAIR_BACK: Record<number, readonly [number, number]> = {
  1: [20, 17], 2: [22, 18], 3: [18, 17], 4: [36, 20], 5: [20, 17], 6: [18, 17],
  7: [13, 16], 8: [30, 18], 9: [28, 22], 10: [36, 20], 11: [18, 17], 12: [22, 17],
  13: [30, 19], 14: [14, 16], 15: [40, 18], 16: [54, 21], 17: [18, 17], 18: [12, 16],
  19: [22, 17], 20: [24, 18], 21: [26, 18], 22: [18, 17], 23: [32, 19], 24: [46, 20],
  25: [18, 17], 26: [46, 18], 27: [17, 16], 28: [22, 22], 29: [40, 20], 30: [18, 17],
};

function hairBackGrid(spec: PixelSpec): Grid {
  const g = emptyGrid();
  const style = clampIndex(spec.hair, PIXEL_HAIR_COUNT, DEFAULT_PIXEL_SPEC.hair);
  if (style === 0) return g;
  const cfg = HAIR_BACK[style];
  if (!cfg) return g;
  const [bottom, maxHalf] = cfg;
  const top = 2;
  for (let y = top; y <= bottom; y += 1) {
    const u = (y - top) / Math.max(1, bottom - top);
    let half = Math.round(14 + (maxHalf - 14) * Math.min(1, u * 4));
    if (y > bottom - 3) half = Math.max(15, half - (y - (bottom - 3)) * 2);
    band(g, y, 32 - half, 31 + half, 'H');
    paint(g, 32 - half, y, 'X');
    paint(g, 31 + half, y, 'X');
  }
  return g;
}

// ── Layers ───────────────────────────────────────────────────────────────────
export type PixelLayerKey =
  | 'hairBack' | 'face' | 'outfit' | 'hair' | 'brows' | 'eyes' | 'nose' | 'mouth'
  | 'facialHair' | 'eyewear' | 'headset' | 'chest' | 'jewelry';

export interface PixelLayer { key: PixelLayerKey; grid: Grid }

/** Grids are immutable for a spec; cache recent characters so the wizard's
 *  many tiles and repeated list renders do not rebuild all twelve grids. */
const LAYER_CACHE = new Map<string, PixelLayer[]>();
const LAYER_CACHE_MAX = 512;

export function pixelLayers(spec: PixelSpec): PixelLayer[] {
  const key = pixelSpecKey(spec);
  const cached = LAYER_CACHE.get(key);
  if (cached) return cached;
  const layers = buildLayers(spec);
  if (LAYER_CACHE.size >= LAYER_CACHE_MAX) LAYER_CACHE.clear();
  LAYER_CACHE.set(key, layers);
  return layers;
}

function buildLayers(spec: PixelSpec): PixelLayer[] {
  return [
    { key: 'outfit', grid: outfitGrid(spec) },
    { key: 'hairBack', grid: hairBackGrid(spec) },
    { key: 'face', grid: faceGrid(spec) },
    { key: 'hair', grid: hairGrid(spec) },
    { key: 'brows', grid: browsGrid(spec.brows, spec.presentation) },
    { key: 'eyes', grid: eyesGrid(spec.eyes, spec.presentation) },
    { key: 'nose', grid: noseGrid(spec.nose) },
    { key: 'mouth', grid: mouthGrid(spec.mouth, spec.presentation) },
    { key: 'facialHair', grid: facialHairGrid(spec.facialHair) },
    { key: 'eyewear', grid: eyewearGrid(spec.eyewear) },
    { key: 'headset', grid: headsetGrid(spec.headset) },
    { key: 'chest', grid: chestGrid(spec.chest) },
    { key: 'jewelry', grid: jewelryGrid(spec.jewelry) },
  ];
}

export const PIXEL_CLOSED_EYES = CLOSED_EYES;
