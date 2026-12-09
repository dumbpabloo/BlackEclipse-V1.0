// ?? Pixel art grids ?????????????????????????????????????????????????????????
// 64?64 role-grid authoring for the corporate portrait. The model (types,
// palettes, templates, determinism, normalization) lives in `pixel-model.ts`;
// `pixel.ts` is the barrel both the UI and tests import.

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
  PIXEL_PATTERN_COUNT,
  PIXEL_PRESENTATION_COUNT,
  type PixelSpec,
} from './pixel-model';

// ── Authoring grids ──────────────────────────────────────────────────────────
// A layer is a 64×64 grid of role characters:
//   S skin · N skin shadow · H hair · X hair shadow · B beard
//   O outfit · D outfit shadow · W shirt · C shirt shadow
//   A accent · E ink · M mouth · K dark line
// The component resolves each character to a colour.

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

function faceGrid(spec: PixelSpec): Grid {
  const g = emptyGrid();
  const face = clampIndex(spec.face, PIXEL_FACE_COUNT, DEFAULT_PIXEL_SPEC.face);
  const presentation = clampIndex(spec.presentation, PIXEL_PRESENTATION_COUNT, DEFAULT_PIXEL_SPEC.presentation);
  const young = spec.age === 2 ? -2 : spec.age === 1 ? -1 : 0;
  const jaw = (presentation === 1 ? -2 : presentation === 2 ? 1 : 0) + young;

  band(g, 8, 28, 35, 'S');
  band(g, 9, 25, 38, 'S');
  band(g, 10, 23, 40, 'S');
  band(g, 11, 22, 41, 'S');
  for (let y = 12; y <= 34; y += 1) band(g, y, 21, 42, 'S');

  if (face === 1) { // square
    band(g, 35, 22 - jaw, 41 + jaw, 'S');
    band(g, 36, 23 - jaw, 40 + jaw, 'S');
    band(g, 37, 25 - jaw, 38 + jaw, 'S');
    band(g, 38, 27 - jaw, 36 + jaw, 'S');
    band(g, 39, 29, 34, 'S');
  } else if (face === 2) { // round
    band(g, 35, 23 - jaw, 40 + jaw, 'S');
    band(g, 36, 25 - jaw, 38 + jaw, 'S');
    band(g, 37, 27 - jaw, 36 + jaw, 'S');
    band(g, 38, 29 - jaw, 34 + jaw, 'S');
    band(g, 39, 31, 32, 'S');
  } else if (face === 3) { // angular
    band(g, 35, 22 - jaw, 41 + jaw, 'S');
    band(g, 36, 24 - jaw, 39 + jaw, 'S');
    band(g, 37, 26 - jaw, 37 + jaw, 'S');
    band(g, 38, 28 - jaw, 35 + jaw, 'S');
    band(g, 39, 30, 33, 'S');
  } else if (face === 4) { // heart — wide cheeks, pointed chin
    band(g, 35, 22 - jaw, 41 + jaw, 'S');
    band(g, 36, 23 - jaw, 40 + jaw, 'S');
    band(g, 37, 25 - jaw, 38 + jaw, 'S');
    band(g, 38, 29 - jaw, 34 + jaw, 'S');
    band(g, 39, 31, 32, 'S');
  } else if (face === 5) { // long — narrow, longer chin
    band(g, 35, 23 - jaw, 40 + jaw, 'S');
    band(g, 36, 24 - jaw, 39 + jaw, 'S');
    band(g, 37, 25 - jaw, 38 + jaw, 'S');
    band(g, 38, 27 - jaw, 36 + jaw, 'S');
    band(g, 39, 28, 35, 'S');
  } else { // oval
    band(g, 35, 23 - jaw, 40 + jaw, 'S');
    band(g, 36, 24 - jaw, 39 + jaw, 'S');
    band(g, 37, 26 - jaw, 37 + jaw, 'S');
    band(g, 38, 28 - jaw, 35 + jaw, 'S');
    band(g, 39, 30, 33, 'S');
  }

  // Ears: one subtle pixel column, tucked under the hair curtain.
  for (let y = 27; y <= 31; y += 1) {
    paint(g, 20, y, 'S');
    paint(g, 43, y, 'S');
  }
  paint(g, 26, 20, 'N');
  paint(g, 26, 43, 'N');
  paint(g, 32, 20, 'N');
  paint(g, 32, 43, 'N');

  // Neck.
  for (let y = 40; y <= 45; y += 1) band(g, y, 30, 33, 'S');
  band(g, 40, 29, 30, 'N');
  band(g, 40, 33, 34, 'N');
  // Shadow under the jaw separates the head from the neck, so the portrait does
  // not read as a head resting directly on the shoulders.
  band(g, 41, 30, 33, 'N');
  band(g, 45, 30, 33, 'N');

  // Soft light on the forehead and cheekbones, plus a warm blush for feminine
  // presets. They give the flat skin block a face rather than a mask.
  band(g, 11, 25, 38, 'L');
  band(g, 29, 24, 27, 'L');
  band(g, 29, 36, 39, 'L');
  if (presentation === 1) {
    paint(g, 24, 31, 'Q'); paint(g, 25, 31, 'Q');
    paint(g, 38, 31, 'Q'); paint(g, 39, 31, 'Q');
  }

  // Temples, cheekbones, jaw and under-eye shadow.
  band(g, 13, 21, 22, 'N'); band(g, 13, 41, 42, 'N');
  band(g, 14, 21, 22, 'N'); band(g, 14, 41, 42, 'N');
  // A single soft contour down each cheek, then the jaw.
  band(g, 29, 21, 22, 'N'); band(g, 29, 41, 42, 'N');
  band(g, 30, 21, 22, 'N'); band(g, 30, 41, 42, 'N');
  band(g, 31, 22, 22, 'N'); band(g, 31, 41, 41, 'N');
  band(g, 32, 22, 23, 'N'); band(g, 32, 40, 41, 'N');
  band(g, 33, 23, 23, 'N'); band(g, 33, 40, 40, 'N');
  band(g, 34, 24, 25, 'N'); band(g, 34, 38, 39, 'N');
  band(g, 35, 25, 26, 'N'); band(g, 35, 37, 38, 'N');
  band(g, 36, 27, 28, 'N'); band(g, 36, 35, 36, 'N');
  band(g, 37, 29, 34, 'N');
  band(g, 38, 30, 33, 'N');
  band(g, 25, 24, 29, 'N'); band(g, 25, 34, 39, 'N');
  band(g, 33, 25, 26, 'N'); band(g, 33, 37, 38, 'N');
  band(g, 34, 25, 26, 'N'); band(g, 34, 37, 38, 'N');
  return g;
}

function outfitGrid(spec: PixelSpec): Grid {
  const g = emptyGrid();
  const rawBuild = clampIndex(spec.build, PIXEL_BUILD_COUNT, DEFAULT_PIXEL_SPEC.build);
  const build = Math.max(0, rawBuild - (spec.age === 2 ? 2 : spec.age === 1 ? 1 : 0));
  band(g, 43, 27, 36, 'O');
  band(g, 44, 24 - build, 39 + build, 'O');
  band(g, 45, 18 - build, 45 + build, 'O');
  band(g, 46, 12 - build, 51 + build, 'O');
  band(g, 47, 8 - build, 55 + build, 'O');
  for (let y = 48; y < PIXEL_GRID; y += 1) band(g, y, 6 - build, 57 + build, 'O');

  // Fabric pattern, drawn before collar/lapels so details stay readable.
  const pattern = clampIndex(spec.pattern, PIXEL_PATTERN_COUNT, DEFAULT_PIXEL_SPEC.pattern);
  if (pattern === 1) { // pinstripe
    for (let x = 9; x < 56; x += 8) {
      for (let y = 45; y < PIXEL_GRID; y += 1) if (g[y][x] === 'O') paint(g, x, y, 'D');
    }
  } else if (pattern === 2) { // windowpane
    for (let x = 9; x < 56; x += 10) {
      for (let y = 45; y < PIXEL_GRID; y += 1) if (g[y][x] === 'O') paint(g, x, y, 'D');
    }
    for (let y = 49; y < PIXEL_GRID; y += 7) {
      for (let x = 4; x < 60; x += 1) if (g[y][x] === 'O') paint(g, x, y, 'D');
    }
  } else if (pattern === 3) { // herringbone
    for (let y = 45; y < PIXEL_GRID; y += 2) {
      const offset = (y % 4 === 0) ? 0 : 5;
      for (let x = 8 + offset; x < 57; x += 10) if (g[y][x] === 'O') paint(g, x, y, 'D');
    }
  }

  switch (clampIndex(spec.outfit, PIXEL_OUTFIT_COUNT, DEFAULT_PIXEL_SPEC.outfit)) {
    case 0: // suit — shirt V, tie, lapels, pocket square, buttons
      band(g, 43, 28, 35, 'W');
      band(g, 44, 28, 35, 'W');
      band(g, 45, 29, 34, 'W');
      band(g, 46, 29, 34, 'A');
      band(g, 47, 29, 34, 'A');
      band(g, 48, 30, 33, 'A');
      band(g, 49, 30, 33, 'A');
      band(g, 50, 30, 33, 'A');
      band(g, 51, 30, 33, 'A');
      band(g, 52, 30, 33, 'A');
      band(g, 53, 30, 33, 'A');
      band(g, 54, 30, 33, 'A');
      band(g, 55, 30, 33, 'A');
      band(g, 56, 30, 33, 'A');
      band(g, 57, 30, 33, 'A');
      band(g, 58, 30, 33, 'A');
      band(g, 59, 30, 33, 'A');
      band(g, 60, 30, 33, 'A');
      band(g, 61, 30, 33, 'A');
      band(g, 62, 31, 32, 'A');
      band(g, 45, 24, 28, 'D');
      band(g, 46, 24, 29, 'D');
      band(g, 47, 24, 29, 'D');
      band(g, 45, 35, 39, 'D');
      band(g, 46, 34, 39, 'D');
      band(g, 47, 34, 39, 'D');
      box(g, 43, 53, 47, 55, 'A');
      paint(g, 32, 57, 'A');
      paint(g, 32, 61, 'A');
      break;
    case 1: // shirt + tie — no jacket
      box(g, 24, 43, 39, 63, 'W');
      band(g, 43, 27, 36, 'W');
      band(g, 44, 29, 34, 'A');
      band(g, 45, 29, 34, 'A');
      band(g, 46, 30, 33, 'A');
      for (let y = 47; y <= 62; y += 1) band(g, y, 30, 33, 'A');
      band(g, 43, 27, 28, 'C');
      band(g, 43, 35, 36, 'C');
      band(g, 44, 24, 26, 'C');
      band(g, 44, 37, 39, 'C');
      break;
    case 2: // blazer — shirt V, lapels, pocket square
      box(g, 26, 44, 37, 55, 'W');
      band(g, 45, 24, 29, 'D');
      band(g, 46, 24, 30, 'D');
      band(g, 47, 24, 30, 'D');
      band(g, 45, 34, 39, 'D');
      band(g, 46, 33, 39, 'D');
      band(g, 47, 33, 39, 'D');
      box(g, 43, 53, 47, 55, 'A');
      paint(g, 32, 57, 'A');
      paint(g, 32, 61, 'A');
      break;
    case 3: // waistcoat — shirt, tie, buttons
      box(g, 24, 44, 39, 63, 'W');
      band(g, 43, 27, 36, 'W');
      band(g, 44, 29, 34, 'A');
      band(g, 45, 29, 34, 'A');
      for (let y = 46; y <= 62; y += 1) band(g, y, 30, 33, 'A');
      band(g, 44, 20, 25, 'O');
      band(g, 45, 20, 25, 'O');
      band(g, 46, 20, 25, 'O');
      band(g, 44, 38, 43, 'O');
      band(g, 45, 38, 43, 'O');
      band(g, 46, 38, 43, 'O');
      paint(g, 32, 55, 'A');
      paint(g, 32, 59, 'A');
      break;
    case 4: // turtleneck — high collar, no shirt
      band(g, 43, 26, 37, 'D');
      band(g, 44, 26, 37, 'O');
      band(g, 45, 27, 36, 'D');
      band(g, 46, 27, 36, 'O');
      break;
    case 5: // cardigan — open front, shirt, buttons
      box(g, 26, 45, 37, 63, 'W');
      for (let y = 44; y < PIXEL_GRID; y += 1) {
        paint(g, 22, y, 'O');
        paint(g, 23, y, 'O');
        paint(g, 40, y, 'O');
        paint(g, 41, y, 'O');
      }
      paint(g, 45, 31, 'A'); paint(g, 45, 32, 'A');
      paint(g, 50, 31, 'A'); paint(g, 50, 32, 'A');
      paint(g, 55, 31, 'A'); paint(g, 55, 32, 'A');
      paint(g, 60, 31, 'A'); paint(g, 60, 32, 'A');
      break;
    case 6: // quarter-zip — collar, zipper, chest seam
      band(g, 43, 27, 36, 'D');
      band(g, 44, 29, 34, 'O');
      band(g, 45, 31, 32, 'K');
      for (let y = 46; y < PIXEL_GRID; y += 1) paint(g, 31, y, 'K');
      band(g, 53, 16, 25, 'D');
      band(g, 53, 38, 47, 'D');
      break;
    case 7: // blouse — soft collar, concealed placket
      box(g, 24, 44, 39, 63, 'W');
      band(g, 43, 27, 36, 'W');
      band(g, 44, 25, 28, 'C');
      band(g, 44, 35, 38, 'C');
      for (let y = 47; y <= 62; y += 4) paint(g, 31, y, 'C');
      break;
    default:
      break;
  }
  return g;
}

function hairGrid(spec: PixelSpec): Grid {
  const g = emptyGrid();
  const style = clampIndex(spec.hair, PIXEL_HAIR_COUNT, DEFAULT_PIXEL_SPEC.hair);

  // One continuous dome: the hairline is the last row of the dome, so there is
  // never a skin gap between the cap and the forehead (the old two-piece cap
  // looked like a hat floating above the head).
  const cap = (): void => {
    band(g, 0, 30, 33, 'H');
    band(g, 1, 28, 35, 'H');
    band(g, 2, 24, 39, 'H');
    band(g, 3, 21, 42, 'H');
    band(g, 4, 19, 44, 'H');
    band(g, 5, 18, 45, 'H');
    band(g, 6, 18, 45, 'H');
    band(g, 7, 18, 45, 'H');
    band(g, 8, 19, 44, 'H');
    band(g, 9, 20, 43, 'H');
    band(g, 10, 22, 41, 'H');
  };
  // A soft side curtain that follows the cheek and tapers at the end.
  const curtain = (inner: number, bottom: number, side: 1 | -1, shade = true): void => {
    for (let y = 9; y <= bottom; y += 1) {
      const t = Math.min(1, (y - 9) / 10);
      const width = y >= bottom - 2 ? 2 : 3 + Math.round(t);
      for (let i = 0; i < width; i += 1) {
        paint(g, inner + side * i, y, i === 0 && shade ? 'X' : 'H');
      }
    }
    // rounded tip
    paint(g, inner + side, bottom + 1, 'X');
  };

  switch (style) {
    case 1: // short
      cap();
      for (let y = 10; y <= 17; y += 1) {
        paint(g, 18, y, 'H'); paint(g, 19, y, 'H');
        paint(g, 44, y, 'H'); paint(g, 45, y, 'H');
      }
      band(g, 9, 20, 43, 'X');
      break;
    case 2: // side part
      cap();
      band(g, 3, 20, 33, 'X');
      band(g, 4, 20, 30, 'X');
      band(g, 5, 20, 27, 'X');
      for (let y = 10; y <= 19; y += 1) {
        paint(g, 18, y, 'H'); paint(g, 19, y, 'H');
        paint(g, 44, y, 'H'); paint(g, 45, y, 'H');
      }
      break;
    case 3: // slick back
      band(g, 0, 28, 35, 'H');
      band(g, 1, 24, 39, 'H');
      band(g, 2, 21, 42, 'H');
      band(g, 3, 19, 44, 'H');
      band(g, 4, 18, 45, 'H');
      band(g, 5, 18, 45, 'H');
      band(g, 6, 18, 45, 'H');
      band(g, 7, 19, 44, 'H');
      band(g, 8, 20, 43, 'H');
      band(g, 9, 21, 42, 'H');
      for (let x = 22; x <= 41; x += 5) {
        paint(g, x, 2, 'X'); paint(g, x + 1, 3, 'X'); paint(g, x + 1, 4, 'X');
      }
      break;
    case 4: // undercut — tight cap, shaved sides
      band(g, 1, 26, 37, 'H');
      band(g, 2, 22, 41, 'H');
      band(g, 3, 20, 43, 'H');
      band(g, 4, 19, 44, 'H');
      band(g, 5, 19, 44, 'H');
      band(g, 6, 20, 43, 'H');
      band(g, 7, 21, 42, 'H');
      band(g, 8, 22, 41, 'H');
      band(g, 4, 20, 43, 'X');
      band(g, 9, 21, 42, 'X');
      break;
    case 5: // bob — chin-length curtain, rounded at the ends
      cap();
      curtain(20, 35, -1);
      curtain(43, 35, 1);
      break;
    case 6: // bun — a real top knot, so the cap starts lower and the knot shows
      box(g, 27, 0, 36, 2, 'H');
      band(g, 3, 28, 35, 'X');
      band(g, 4, 24, 39, 'H');
      band(g, 5, 19, 44, 'H');
      band(g, 6, 18, 45, 'H');
      band(g, 7, 18, 45, 'H');
      band(g, 8, 19, 44, 'H');
      band(g, 9, 20, 43, 'H');
      band(g, 10, 22, 41, 'H');
      curtain(20, 17, -1);
      curtain(43, 17, 1);
      break;
    case 7: // ponytail — tail clear of the head
      cap();
      curtain(20, 16, -1);
      curtain(43, 16, 1, false);
      box(g, 46, 11, 53, 14, 'H');
      for (let y = 15; y <= 32; y += 1) {
        const w = y < 26 ? 6 : 4;
        band(g, y, 47, 47 + w, 'H');
      }
      band(g, 33, 48, 51, 'X');
      band(g, 34, 49, 50, 'X');
      break;
    case 8: // long — reaches the shoulders
      cap();
      curtain(20, 44, -1);
      curtain(43, 44, 1);
      break;
    case 9: // curly
      cap();
      for (let x = 18; x <= 45; x += 4) {
        paint(g, x, 0, 'H'); paint(g, x, 1, 'X');
      }
      for (let y = 9; y <= 22; y += 1) {
        paint(g, 16, y, 'X'); paint(g, 17, y, 'H'); paint(g, 18, y, 'H');
        paint(g, 45, y, 'H'); paint(g, 46, y, 'H'); paint(g, 47, y, 'X');
      }
      break;
    case 10: // afro
      band(g, 0, 26, 37, 'H');
      band(g, 1, 20, 43, 'H');
      band(g, 2, 15, 48, 'H');
      band(g, 3, 11, 52, 'H');
      band(g, 4, 9, 54, 'H');
      band(g, 5, 9, 54, 'H');
      band(g, 6, 10, 53, 'H');
      band(g, 7, 12, 51, 'H');
      band(g, 8, 16, 47, 'H');
      band(g, 9, 19, 44, 'H');
      band(g, 10, 22, 41, 'H');
      for (let y = 8; y <= 20; y += 1) {
        paint(g, 12, y, 'X'); paint(g, 13, y, 'H'); paint(g, 14, y, 'H');
        paint(g, 49, y, 'H'); paint(g, 50, y, 'H'); paint(g, 51, y, 'X');
      }
      break;
    default:
      break;
  }
  // A single light streak across the crown reads as hair volume and makes dark
  // hair legible on the dark glass cards without changing the chosen colour.
  if (style !== 0) {
    band(g, 3, 28, 35, 'R');
    band(g, 4, 24, 28, 'R');
  }
  return g;
}

const CLOSED_EYES: ReadonlySet<number> = new Set();

function browsGrid(style: number, presentation = 0): Grid {
  const g = emptyGrid();
  const s = clampIndex(style, PIXEL_BROW_COUNT, DEFAULT_PIXEL_SPEC.brows);
  const brow = (y: number, x1: number, x2: number): void => band(g, y, x1, x2, 'X');
  switch (s) {
    case 1: // straight
      brow(17, 23, 29); brow(17, 34, 40);
      break;
    case 2: // arched
      brow(16, 25, 27); brow(17, 23, 29);
      brow(16, 36, 38); brow(17, 34, 40);
      break;
    case 3: // thick
      brow(16, 23, 29); brow(17, 23, 29);
      brow(16, 34, 40); brow(17, 34, 40);
      break;
    case 4: // concerned
      brow(16, 26, 29); brow(17, 23, 26);
      brow(16, 34, 37); brow(17, 37, 40);
      break;
    default: // natural
      brow(17, 23, 29); brow(16, 24, 27);
      brow(17, 34, 40); brow(16, 36, 39);
      break;
  }
  // Feminine brows are a single soft arc, one pixel shorter at each end.
  if (presentation === 1) {
    for (let x = 0; x < PIXEL_GRID; x += 1) paint(g, x, 16, '.');
    for (const [from, to, side] of [[20, 31, 'left'], [32, 44, 'right']] as const) {
      for (let y = 15; y <= 18; y += 1) {
        if (side === 'left') {
          for (let x = from; x <= to; x += 1) {
            if (g[y][x] === 'X') { paint(g, x, y, '.'); break; }
          }
        } else {
          for (let x = to; x >= from; x -= 1) {
            if (g[y][x] === 'X') { paint(g, x, y, '.'); break; }
          }
        }
      }
    }
  }
  return g;
}

/** One eye: a 9px lash, a white sclera block and a 3px iris with a pupil and
 *  catch-light. `dir` is -1 for the left eye and +1 for the right so the outer
 *  lash wing points away from the nose. */
function drawEye(
  g: Grid,
  x: number,
  dir: -1 | 1,
  height: number,
  irisHeight: number,
  opts: { wing?: boolean; droop?: boolean; big?: boolean; outerLash?: boolean } = {},
): void {
  const top = 19;
  band(g, top, x, x + 8, 'E');
  for (let r = 1; r <= height; r += 1) band(g, top + r, x + 1, x + 8, 'V');
  // Lid shadow across the top of the sclera: too much pure white reads as a
  // startled stare, and the shadow makes the eye look lidded and soft.
  band(g, top + 1, x + 1, x + 8, 'N');
  const ix = x + 3;
  const iy = top + 1 + Math.ceil((height - irisHeight) / 2);
  box(g, ix, iy, ix + 3, iy + irisHeight - 1, 'I');
  for (let y = iy + 1; y <= iy + irisHeight - 2; y += 1) {
    paint(g, ix + 1, y, 'E');
    paint(g, ix + 2, y, 'E');
  }
  paint(g, ix, iy, 'V');
  if (opts.big) paint(g, ix + 3, iy + irisHeight - 1, 'V');
  if (opts.droop) band(g, top + 1, x + 1, x + 8, 'E');
  if (opts.outerLash) paint(g, dir === -1 ? x - 1 : x + 9, top + 2, 'E');
  band(g, top + height + 1, x + 1, x + 8, 'N');
  if (opts.wing) {
    // Outer corner: the left eye wings left, the right eye wings right.
    const ox = dir === -1 ? x - 1 : x + 9;
    paint(g, ox, top, 'E');
    paint(g, ox, top - 1, 'E');
  }
}

function eyesGrid(style: number, presentation = 0): Grid {
  const g = emptyGrid();
  const s = clampIndex(style, PIXEL_EYE_COUNT, DEFAULT_PIXEL_SPEC.eyes);
  const feminine = presentation === 1;
  const pair = (height: number, irisHeight: number, opts: { wing?: boolean; droop?: boolean; big?: boolean } = {}): void => {
    const merged = { ...opts, outerLash: feminine };
    drawEye(g, 22, -1, height, irisHeight, merged);
    drawEye(g, 33, 1, height, irisHeight, merged);
  };
  switch (s) {
    case 1: // anime — tall, double catch-light
      pair(5, 4, { big: true });
      break;
    case 2: // sharp — narrow, tucked lash
      pair(4, 2);
      break;
    case 3: // soft — round and gentle
      pair(5, 4, { big: true });
      break;
    case 4: // cat — upturned outer corner
      pair(5, 4);
      break;
    case 5: // wide — maximum expression
      pair(5, 4, { big: true });
      break;
    case 6: // tired — lowered lid
      pair(4, 2, { droop: true });
      break;
    case 7: // almond
      pair(4, 3);
      break;
    default: // neutral — clean and open, never beads
      pair(4, 3);
      break;
  }
  return g;
}

function noseGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_NOSE_COUNT, DEFAULT_PIXEL_SPEC.nose)) {
    case 1: // straight
      band(g, 25, 31, 32, 'N');
      band(g, 26, 31, 32, 'N');
      band(g, 27, 31, 32, 'N');
      band(g, 28, 31, 32, 'N');
      band(g, 29, 30, 33, 'N');
      band(g, 30, 30, 33, 'N');
      band(g, 31, 29, 34, 'N');
      paint(g, 30, 31, 'S'); paint(g, 33, 31, 'S');
      break;
    case 2: // broad
      band(g, 26, 30, 33, 'N');
      band(g, 27, 30, 33, 'N');
      band(g, 28, 30, 33, 'N');
      band(g, 29, 29, 34, 'N');
      band(g, 30, 29, 34, 'N');
      band(g, 31, 28, 35, 'N');
      paint(g, 29, 31, 'S'); paint(g, 34, 31, 'S');
      break;
    case 3: // button
      band(g, 28, 31, 32, 'N');
      band(g, 29, 30, 33, 'N');
      band(g, 30, 30, 33, 'N');
      band(g, 31, 29, 34, 'N');
      paint(g, 30, 31, 'S'); paint(g, 33, 31, 'S');
      break;
    case 4: // long
      band(g, 24, 31, 32, 'N');
      band(g, 25, 31, 32, 'N');
      band(g, 26, 31, 32, 'N');
      band(g, 27, 31, 32, 'N');
      band(g, 28, 31, 32, 'N');
      band(g, 29, 30, 33, 'N');
      band(g, 30, 30, 33, 'N');
      band(g, 31, 30, 34, 'N');
      break;
    default: // small
      band(g, 29, 31, 32, 'N');
      band(g, 30, 31, 32, 'N');
      band(g, 31, 30, 33, 'N');
      paint(g, 31, 29, 'S');
      break;
  }
  return g;
}

function mouthGrid(style: number, presentation = 0): Grid {
  const g = emptyGrid();
  const feminine = presentation === 1;
  const ink = feminine ? 'M' : 'E';
  switch (clampIndex(style, PIXEL_MOUTH_COUNT, DEFAULT_PIXEL_SPEC.mouth)) {
    case 1: // slight smile — corners lift
      band(g, 33, 28, 35, ink);
      paint(g, 27, 32, ink); paint(g, 36, 32, ink);
      break;
    case 2: // serious
      band(g, 33, 29, 34, ink);
      break;
    case 3: // pursed
      band(g, 33, 30, 33, ink);
      break;
    case 4: // frown
      band(g, 33, 29, 34, ink);
      paint(g, 28, 32, ink); paint(g, 35, 32, ink);
      break;
    default: // neutral
      band(g, 33, 29, 34, ink);
      break;
  }
  // One lower-lip row, not a block: a fuller mouth without the pink bar.
  if (feminine) band(g, 34, 30, 33, 'M');
  return g;
}

function facialHairGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_FACIAL_HAIR_COUNT, DEFAULT_PIXEL_SPEC.facialHair)) {
    case 1: // stubble
      for (let y = 32; y <= 39; y += 1) {
        for (let x = 22 + (y % 2); x <= 41; x += 2) paint(g, x, y, 'B');
      }
      break;
    case 2: // moustache
      band(g, 32, 29, 34, 'B');
      band(g, 31, 30, 33, 'B');
      break;
    case 3: // goatee
      band(g, 32, 30, 33, 'B');
      box(g, 30, 37, 33, 39, 'B');
      break;
    case 4: // short beard
      for (let y = 33; y <= 39; y += 1) band(g, y, 23, 40, 'B');
      band(g, 32, 29, 34, 'B');
      band(g, 34, 29, 34, 'S');
      break;
    case 5: // full beard
      for (let y = 30; y <= 40; y += 1) band(g, y, 21, 42, 'B');
      band(g, 32, 29, 34, 'B');
      band(g, 34, 29, 34, 'S');
      band(g, 35, 30, 33, 'S');
      break;
    default:
      break;
  }
  return g;
}

function eyewearGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_EYEWEAR_COUNT, DEFAULT_PIXEL_SPEC.eyewear)) {
    case 1: // round — thin wire
      band(g, 20, 24, 29, 'G');
      band(g, 25, 24, 29, 'G');
      paint(g, 23, 21, 'G'); paint(g, 23, 22, 'G'); paint(g, 23, 23, 'G'); paint(g, 23, 24, 'G');
      paint(g, 30, 21, 'G'); paint(g, 30, 22, 'G'); paint(g, 30, 23, 'G'); paint(g, 30, 24, 'G');
      band(g, 20, 34, 39, 'G');
      band(g, 25, 34, 39, 'G');
      paint(g, 33, 21, 'G'); paint(g, 33, 22, 'G'); paint(g, 33, 23, 'G'); paint(g, 33, 24, 'G');
      paint(g, 40, 21, 'G'); paint(g, 40, 22, 'G'); paint(g, 40, 23, 'G'); paint(g, 40, 24, 'G');
      band(g, 21, 31, 32, 'G');
      break;
    case 2: // rectangular — thin professional frame
      band(g, 20, 24, 29, 'G');
      band(g, 25, 24, 29, 'G');
      paint(g, 23, 21, 'G'); paint(g, 23, 22, 'G'); paint(g, 23, 23, 'G'); paint(g, 23, 24, 'G');
      paint(g, 30, 21, 'G'); paint(g, 30, 22, 'G'); paint(g, 30, 23, 'G'); paint(g, 30, 24, 'G');
      band(g, 20, 34, 39, 'G');
      band(g, 25, 34, 39, 'G');
      paint(g, 33, 21, 'G'); paint(g, 33, 22, 'G'); paint(g, 33, 23, 'G'); paint(g, 33, 24, 'G');
      paint(g, 40, 21, 'G'); paint(g, 40, 22, 'G'); paint(g, 40, 23, 'G'); paint(g, 40, 24, 'G');
      band(g, 21, 31, 32, 'G');
      break;
    default:
      break;
  }
  return g;
}

function headsetGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_HEADSET_COUNT, DEFAULT_PIXEL_SPEC.headset)) {
    case 1: // headphones
      band(g, 3, 24, 39, 'G');
      band(g, 4, 21, 42, 'G');
      box(g, 14, 22, 18, 34, 'G');
      box(g, 45, 22, 49, 34, 'G');
      break;
    case 2: // headset — headphones + boom mic
      band(g, 3, 24, 39, 'G');
      band(g, 4, 21, 42, 'G');
      box(g, 14, 22, 18, 34, 'G');
      box(g, 45, 22, 49, 34, 'G');
      band(g, 36, 19, 28, 'G');
      paint(g, 28, 35, 'G');
      paint(g, 27, 35, 'G');
      break;
    case 3: // earpiece
      box(g, 45, 24, 48, 29, 'G');
      paint(g, 44, 30, 'G');
      paint(g, 43, 31, 'G');
      break;
    default:
      break;
  }
  return g;
}

function chestGrid(style: number): Grid {
  const g = emptyGrid();
  switch (clampIndex(style, PIXEL_CHEST_COUNT, DEFAULT_PIXEL_SPEC.chest)) {
    case 1: // lanyard — a centred cord and badge, not floating dots
      band(g, 44, 27, 28, 'A');
      band(g, 45, 27, 28, 'A');
      band(g, 46, 28, 29, 'A');
      band(g, 47, 29, 30, 'A');
      band(g, 48, 30, 31, 'A');
      band(g, 49, 31, 32, 'A');
      band(g, 44, 35, 36, 'A');
      band(g, 45, 35, 36, 'A');
      band(g, 46, 34, 35, 'A');
      band(g, 47, 33, 34, 'A');
      band(g, 48, 32, 33, 'A');
      band(g, 49, 31, 32, 'A');
      box(g, 50, 30, 34, 57, 'W');
      band(g, 50, 31, 33, 'A');
      paint(g, 31, 53, 'A');
      paint(g, 32, 55, 'A');
      break;
    case 2: // badge
      box(g, 40, 52, 46, 59, 'W');
      band(g, 52, 41, 45, 'A');
      paint(g, 42, 55, 'A');
      paint(g, 43, 55, 'A');
      break;
    case 3: // pocket square — a small folded triangle, not three loose dots
      box(g, 50, 42, 44, 52, 'A');
      paint(g, 41, 49, 'A');
      paint(g, 45, 49, 'A');
      break;
    case 4: // lapel pin
      paint(g, 53, 41, 'A');
      paint(g, 54, 41, 'A');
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
      paint(g, 18, 33, 'J');
      paint(g, 45, 33, 'J');
      break;
    case 2: // hoops
      paint(g, 18, 33, 'J'); paint(g, 18, 34, 'J'); paint(g, 18, 35, 'J');
      paint(g, 45, 33, 'J'); paint(g, 45, 34, 'J'); paint(g, 45, 35, 'J');
      break;
    case 3: // necklace
      band(g, 42, 29, 34, 'J');
      paint(g, 31, 43, 'J');
      break;
    case 4: // studs + necklace
      paint(g, 18, 33, 'J');
      paint(g, 45, 33, 'J');
      band(g, 42, 29, 34, 'J');
      paint(g, 31, 43, 'J');
      break;
    default:
      break;
  }
  return g;
}

export type PixelLayerKey =
  | 'face' | 'outfit' | 'hair' | 'brows' | 'eyes' | 'nose' | 'mouth'
  | 'facialHair' | 'eyewear' | 'headset' | 'chest' | 'jewelry';

export interface PixelLayer {
  key: PixelLayerKey;
  grid: Grid;
}

/** The ordered layers for a spec. Face and outfit sit behind hair; facial
 *  details sit on the face; headset/eyewear/chest sit on top. */
export function pixelLayers(spec: PixelSpec): PixelLayer[] {
  return [
    { key: 'face', grid: faceGrid(spec) },
    { key: 'outfit', grid: outfitGrid(spec) },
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

/** Eye styles that already read as closed — the live avatar must not blink on
 *  them (it would look like a glitch, not a blink). */
export const PIXEL_CLOSED_EYES = CLOSED_EYES;
