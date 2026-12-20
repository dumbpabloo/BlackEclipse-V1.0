// ── HD 128×128 Pixel Portrait Composer ───────────────────────────────────────
// Compiles a `PixelSpec` into crisp hi-bit 128×128 layered offscreen canvases:
//   - baseBody  (outfit, hairBack, neck/face, hair, facialHair, chest, jewelry, headset)
//   - brows     (moves independently on thinking/working/happy)
//   - eyes      (open eyes + iris, shifted subtly for pointer gaze)
//   - eyelids   (skin-toned blink frames for true pixel blinking)
//   - nose      (static nose layer)
//   - mouth     (resting mouth + talk/smile/frown frames)
//   - eyewear   (expanded crisp 128×128 frames incl. gold wire, thick dark, rimless, shades)
//   - overlay   (user-painted freehand 128×128 pixels)
//
// Also produces a flattened static 128×128 bitmap cached by `pixelSpecKey` for
// cheap list rows, picker tiles, and 512px PNG exports.

import {
  PIXEL_GRID,
  PIXEL_HD_GRID,
  pixelLayers,
  pixelSpecKey,
  type PixelLayer,
  type PixelSpec,
} from '../pixel';

const INK = '#241f31';
const DARK_LINE = '#171422';

export function shadeHex(hex: string, factor: number): string {
  const value = hex.replace('#', '');
  if (value.length !== 6) return hex;
  const n = Number.parseInt(value, 16);
  if (!Number.isFinite(n)) return hex;
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * factor)));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

export function mixHex(a: string, b: string, t: number): string {
  const parse = (hex: string): [number, number, number] => {
    const value = hex.replace('#', '');
    if (value.length !== 6) return [0, 0, 0];
    const n = Number.parseInt(value, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [ar, ag, ab] = parse(a);
  const [br, bg, bb] = parse(b);
  const c = (x: number, y: number): number => Math.round(x + (y - x) * t);
  return `#${((c(ar, br) << 16) | (c(ag, bg) << 8) | c(ab, bb)).toString(16).padStart(6, '0')}`;
}

export function pixelColorFor(ch: string, spec: PixelSpec): string | null {
  switch (ch) {
    case 'S': return spec.skinColor;
    case 'N': return shadeHex(spec.skinColor, 0.84);
    case 'H': return spec.hairColor;
    case 'X': return shadeHex(spec.hairColor, 0.72);
    case 'R': return mixHex(spec.hairColor, '#ffffff', 0.24);
    case 'L': return mixHex(spec.skinColor, '#ffffff', 0.18);
    case 'Q': return mixHex(spec.skinColor, '#c85e62', 0.3);
    case 'B': return shadeHex(spec.hairColor, 0.9);
    case 'O': return spec.outfitColor;
    case 'D': return shadeHex(spec.outfitColor, 0.76);
    case 'W': return spec.shirtColor;
    case 'C': return shadeHex(spec.shirtColor, 0.86);
    case 'A': return spec.accentColor;
    case 'J': return spec.accentColor;
    case 'I': return spec.eyeColor;
    case 'G': return '#2b2b2b';
    case 'V': return '#f4f5f7';
    case 'E': return INK;
    case 'M': return mixHex(spec.skinColor, '#a8434c', 0.44);
    case 'K': return DARK_LINE;
    default: return null;
  }
}

export interface HdPortraitBundle {
  key: string;
  spec: PixelSpec;
  hasEyewear: boolean;
  /** Full flattened 128×128 portrait for static tiles & PNG export. */
  flat: HTMLCanvasElement;
  /** Z1 — Torso / shoulders / outfit / chest (subtle yaw anchor). */
  torso: HTMLCanvasElement;
  /** Z2 — Back hair (shifts opposite to yaw so it tucks behind the head). */
  hairBack: HTMLCanvasElement;
  /** Z3 — Head base + face details + senior lines (cylindrical center plane). */
  face: HTMLCanvasElement;
  /** Z6 — Front hair / bangs (secondary spring follow-through bounce). */
  hairFront: HTMLCanvasElement;
  /** Z5 — Independent left & right brows for skeptic/thinking raises. */
  browL: HTMLCanvasElement;
  browR: HTMLCanvasElement;
  /** Z4 — Animated eye layer (shifts with pointer gaze & saccades). */
  eyes: HTMLCanvasElement;
  /** Z5 — Nose layer (strongest 3D parallax depth cue). */
  nose: HTMLCanvasElement;
  /** Z5 — Resting mouth layer. */
  mouth: HTMLCanvasElement;
  /** Z7 — Eyewear layer (floats forward + receives dynamic lens glint). */
  eyewear: HTMLCanvasElement;
  /** Z6 — Front accessories (facial hair, headset, chest, jewelry, likeness accents). */
  frontAcc: HTMLCanvasElement;
  /** Z7 — User custom freehand overlay (128×128). */
  overlay: HTMLCanvasElement;
  /** Legacy combined body reference (kept for compatibility). */
  body: HTMLCanvasElement;
  /** Computed rim highlight colour for HD post-lighting. */
  rimColor: string;
  /** Skin tone for crisp eyelid/blink rendering. */
  skinColor: string;
}

function makeCanvas(w = PIXEL_HD_GRID, h = PIXEL_HD_GRID): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function fillPx(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

/** Paint a 64×64 role grid onto a 128×128 HD canvas (2×2 crisp cells) with subtle
 *  hi-bit tonal beveling so hair, skin, and suits have richer 5-tone depth. */
function drawRoleGridHD(ctx: CanvasRenderingContext2D, layer: PixelLayer, spec: PixelSpec, bevel = true): void {
  const grid = layer.grid;
  const rows = grid.length;
  for (let y = 0; y < rows; y += 1) {
    const row = grid[y];
    const cols = row.length;
    for (let x = 0; x < cols; x += 1) {
      const ch = row[x];
      const base = pixelColorFor(ch, spec);
      if (!base) continue;
      const hx = x * 2;
      const hy = y * 2;
      ctx.fillStyle = base;
      ctx.fillRect(hx, hy, 2, 2);

      if (!bevel) continue;
      // Subtle top-left highlight & bottom-right shadow along exposed edges
      // for genuine 128×128 hi-bit depth without losing pixel crispness.
      if (ch === 'S' || ch === 'H' || ch === 'O' || ch === 'W' || ch === 'A' || ch === 'B') {
        const upEmpty = y === 0 || row[x] !== grid[y - 1][x] && grid[y - 1][x] === '.';
        const leftEmpty = x === 0 || row[x - 1] === '.';
        const downEmpty = y === rows - 1 || grid[y + 1][x] === '.';
        const rightEmpty = x === cols - 1 || row[x + 1] === '.';
        if (upEmpty || leftEmpty) {
          ctx.fillStyle = mixHex(base, '#ffffff', ch === 'H' ? 0.14 : 0.1);
          ctx.fillRect(hx, hy, upEmpty ? 2 : 1, 1);
          if (leftEmpty) ctx.fillRect(hx, hy, 1, 2);
        }
        if (downEmpty || rightEmpty) {
          ctx.fillStyle = shadeHex(base, 0.86);
          if (downEmpty) ctx.fillRect(hx, hy + 1, 2, 1);
          if (rightEmpty) ctx.fillRect(hx + 1, hy, 1, 2);
        }
      }
    }
  }
}

/** Add subtle hi-bit specular catchlights to the eye layer so animated faces pop. */
function enhanceEyesHD(ctx: CanvasRenderingContext2D, spec: PixelSpec): void {
  // Subtle crisp 1px bright catchlights inside standard/anime/almond/soft eye band
  const yBase = spec.eyes === 6 ? 49 : 46;
  ctx.fillStyle = '#ffffff';
  ctx.globalAlpha = 0.92;
  ctx.fillRect(45, yBase, 2, 2);
  ctx.fillRect(77, yBase, 2, 2);
  ctx.globalAlpha = 0.45;
  ctx.fillRect(48, yBase + 4, 1, 1);
  ctx.fillRect(80, yBase + 4, 1, 1);
  ctx.globalAlpha = 1;
}

/** Add character skin details & senior age lines at true 128×128 resolution. */
function drawDetailsHD(ctx: CanvasRenderingContext2D, spec: PixelSpec): void {
  const shadow = shadeHex(spec.skinColor, 0.78);
  const softShadow = mixHex(spec.skinColor, shadow, 0.55);
  const detail = spec.detail ?? 0;

  // Senior age tier (age === 3) adds subtle, dignified forehead/under-eye lines.
  if (spec.age === 3 || detail === 4) {
    // Gentle forehead creases
    fillPx(ctx, 48, 30, 32, 1, softShadow);
    fillPx(ctx, 52, 34, 24, 1, softShadow);
    // Subtle crow's feet at outer eye corners
    fillPx(ctx, 37, 46, 2, 1, softShadow);
    fillPx(ctx, 36, 48, 2, 1, softShadow);
    fillPx(ctx, 89, 46, 2, 1, softShadow);
    fillPx(ctx, 90, 48, 2, 1, softShadow);
    // Nasolabial soft folds
    fillPx(ctx, 52, 62, 1, 3, softShadow);
    fillPx(ctx, 51, 65, 1, 4, softShadow);
    fillPx(ctx, 75, 62, 1, 3, softShadow);
    fillPx(ctx, 76, 65, 1, 4, softShadow);
  }

  if (detail === 1) {
    // Warm laugh lines
    fillPx(ctx, 37, 48, 2, 1, softShadow);
    fillPx(ctx, 89, 48, 2, 1, softShadow);
    fillPx(ctx, 52, 65, 1, 3, softShadow);
    fillPx(ctx, 75, 65, 1, 3, softShadow);
  } else if (detail === 2) {
    // Subtle freckles across cheeks/nose bridge
    const freckle = mixHex(spec.skinColor, '#8b5a3c', 0.45);
    const pts = [
      [44, 56], [48, 58], [52, 55], [46, 60],
      [76, 55], [80, 58], [84, 56], [82, 60],
      [62, 56], [66, 56],
    ];
    for (const [fx, fy] of pts) fillPx(ctx, fx, fy, 1, 1, freckle);
  } else if (detail === 3) {
    // Classic beauty mark
    fillPx(ctx, 79, 64, 2, 2, '#3b2416');
  }
}

/** Draw expanded crisp 128×128 eyewear styles (3..6) when selected. */
function drawExpandedEyewearHD(ctx: CanvasRenderingContext2D, spec: PixelSpec): void {
  const glassTint = 'rgba(205, 232, 255, 0.14)';
  const style = spec.eyewear;
  if (style === 3) {
    // Gold wire-rim (Warren Buffett / George Soros)
    const gold = '#d4af37';
    const goldDk = '#9e7c1c';
    ctx.fillStyle = glassTint;
    ctx.fillRect(39, 45, 20, 12);
    ctx.fillRect(69, 45, 20, 12);
    fillPx(ctx, 38, 44, 22, 1, gold);
    fillPx(ctx, 38, 57, 22, 1, goldDk);
    fillPx(ctx, 38, 45, 1, 12, gold);
    fillPx(ctx, 59, 45, 1, 12, goldDk);
    fillPx(ctx, 68, 44, 22, 1, gold);
    fillPx(ctx, 68, 57, 22, 1, goldDk);
    fillPx(ctx, 68, 45, 1, 12, gold);
    fillPx(ctx, 89, 45, 1, 12, goldDk);
    fillPx(ctx, 60, 48, 8, 1, gold);
    fillPx(ctx, 32, 47, 6, 1, goldDk);
    fillPx(ctx, 90, 47, 6, 1, goldDk);
  } else if (style === 4) {
    // Thick dark horn-rim frames (Charlie Munger / Cathie Wood)
    const frame = '#1e1b26';
    const shine = '#474354';
    ctx.fillStyle = glassTint;
    ctx.fillRect(39, 45, 21, 12);
    ctx.fillRect(68, 45, 21, 12);
    fillPx(ctx, 36, 42, 26, 3, frame);
    fillPx(ctx, 37, 42, 10, 1, shine);
    fillPx(ctx, 36, 57, 26, 2, frame);
    fillPx(ctx, 36, 45, 3, 12, frame);
    fillPx(ctx, 59, 45, 3, 12, frame);
    fillPx(ctx, 66, 42, 26, 3, frame);
    fillPx(ctx, 67, 42, 10, 1, shine);
    fillPx(ctx, 66, 57, 26, 2, frame);
    fillPx(ctx, 66, 45, 3, 12, frame);
    fillPx(ctx, 89, 45, 3, 12, frame);
    fillPx(ctx, 62, 46, 4, 2, frame);
    fillPx(ctx, 31, 44, 5, 2, frame);
    fillPx(ctx, 92, 44, 5, 2, frame);
  } else if (style === 5) {
    // Rimless executive glasses (Li Lu)
    const edge = 'rgba(220, 232, 245, 0.55)';
    const silver = '#aeb9c7';
    ctx.fillStyle = glassTint;
    ctx.fillRect(40, 46, 19, 10);
    ctx.fillRect(69, 46, 19, 10);
    fillPx(ctx, 40, 46, 19, 1, edge);
    fillPx(ctx, 40, 56, 19, 1, edge);
    fillPx(ctx, 69, 46, 19, 1, edge);
    fillPx(ctx, 69, 56, 19, 1, edge);
    fillPx(ctx, 59, 49, 10, 1, silver);
    fillPx(ctx, 32, 48, 8, 1, silver);
    fillPx(ctx, 88, 48, 8, 1, silver);
  } else if (style === 6) {
    // Sleek cat-eye / shades
    const frame = '#14151c';
    const lens = 'rgba(18, 22, 34, 0.86)';
    const glint = 'rgba(255, 255, 255, 0.22)';
    fillPx(ctx, 36, 43, 25, 2, frame);
    fillPx(ctx, 34, 42, 4, 2, frame);
    fillPx(ctx, 67, 43, 25, 2, frame);
    fillPx(ctx, 90, 42, 4, 2, frame);
    fillPx(ctx, 37, 45, 23, 12, lens);
    fillPx(ctx, 68, 45, 23, 12, lens);
    fillPx(ctx, 36, 45, 1, 12, frame);
    fillPx(ctx, 60, 45, 1, 12, frame);
    fillPx(ctx, 67, 45, 1, 12, frame);
    fillPx(ctx, 91, 45, 1, 12, frame);
    fillPx(ctx, 37, 57, 23, 1, frame);
    fillPx(ctx, 68, 57, 23, 1, frame);
    fillPx(ctx, 61, 46, 6, 2, frame);
    fillPx(ctx, 41, 47, 5, 2, glint);
    fillPx(ctx, 72, 47, 5, 2, glint);
  }
}

/** Curated HD likeness detail accents so famous investors read unmistakably. */
function drawLikenessDetailHD(
  bodyCtx: CanvasRenderingContext2D,
  frontCtx: CanvasRenderingContext2D,
  spec: PixelSpec,
): void {
  const id = spec.likenessId;
  if (!id) return;
  const silverSide = '#b9c2cc';
  const silverLight = '#e5e7eb';

  switch (id) {
    case 'charlie-munger':
      // Classic bald crown with silver side tufts & subtle scalp sheen
      fillPx(bodyCtx, 50, 18, 28, 3, mixHex(spec.skinColor, '#ffffff', 0.25));
      fillPx(frontCtx, 31, 40, 5, 14, silverSide);
      fillPx(frontCtx, 32, 34, 4, 6, silverLight);
      fillPx(frontCtx, 92, 40, 5, 14, silverSide);
      fillPx(frontCtx, 92, 34, 4, 6, silverLight);
      break;
    case 'warren-buffett':
      // Signature crimson tie accent + slight silver side-part highlight
      fillPx(frontCtx, 61, 98, 6, 22, '#991b1b');
      fillPx(frontCtx, 62, 98, 2, 22, '#b91c1c');
      fillPx(frontCtx, 42, 22, 20, 2, '#f1f5f9');
      break;
    case 'jim-simons':
      // Distinct crisp white beard & moustache halo
      fillPx(frontCtx, 46, 70, 36, 4, '#eef2f6');
      fillPx(frontCtx, 44, 74, 40, 8, '#e2e8f0');
      fillPx(frontCtx, 50, 82, 28, 4, '#cbd5e1');
      fillPx(frontCtx, 56, 65, 16, 3, '#f8fafc');
      break;
    case 'christine-lagarde':
      // Signature chic teal silk scarf
      fillPx(frontCtx, 48, 92, 32, 8, '#0f766e');
      fillPx(frontCtx, 50, 94, 28, 2, '#2dd4bf');
      fillPx(frontCtx, 58, 100, 12, 16, '#0d9488');
      fillPx(frontCtx, 60, 100, 3, 14, '#5eead4');
      break;
    case 'jensen-huang':
      // Signature black leather jacket zip/collar sheen + subtle green accent
      fillPx(frontCtx, 44, 96, 8, 24, '#272a30');
      fillPx(frontCtx, 76, 96, 8, 24, '#272a30');
      fillPx(frontCtx, 63, 98, 2, 28, '#94a3b8');
      fillPx(frontCtx, 48, 108, 4, 3, '#76b900');
      break;
    case 'elon-musk':
      // Sleek dark jacket collar highlight + sharp cyan accent dot
      fillPx(frontCtx, 46, 95, 6, 20, '#2a2e38');
      fillPx(frontCtx, 76, 95, 6, 20, '#2a2e38');
      fillPx(frontCtx, 54, 98, 20, 10, '#0f1116');
      break;
    case 'jerome-powell':
      // Signature Fed purple tie
      fillPx(frontCtx, 61, 98, 6, 24, '#6d28d9');
      fillPx(frontCtx, 62, 98, 2, 24, '#8b5cf6');
      break;
    case 'janet-yellen':
      // Iconic upturned blazer collar
      fillPx(frontCtx, 44, 88, 6, 12, '#374151');
      fillPx(frontCtx, 78, 88, 6, 12, '#374151');
      fillPx(frontCtx, 48, 96, 32, 3, '#e5e7eb');
      break;
    case 'cathie-wood':
      // Modern purple/violet lapel highlight + bright blonde hair shine
      fillPx(frontCtx, 46, 22, 18, 2, '#f5d98a');
      fillPx(frontCtx, 49, 104, 5, 3, '#a855f7');
      break;
    case 'chamath-palihapitiya':
      // Tech-investor fleece vest zipper & stand collar
      fillPx(frontCtx, 44, 92, 40, 6, '#334155');
      fillPx(frontCtx, 63, 94, 2, 34, '#cbd5e1');
      break;
    case 'mary-meeker':
      // Minimalist black turtleneck neck
      fillPx(frontCtx, 54, 84, 20, 14, '#111827');
      fillPx(frontCtx, 56, 86, 16, 2, '#272c36');
      break;
    case 'mellody-hobson':
    case 'geraldine-weiss':
    case 'abigail-johnson':
    case 'jane-fraser':
      // Crisp pearl necklace shimmer
      for (let px = 50; px <= 78; px += 4) {
        const py = 91 + Math.round(Math.sin(((px - 50) / 28) * Math.PI) * 5);
        fillPx(frontCtx, px, py, 2, 2, '#f8fafc');
        fillPx(frontCtx, px, py, 1, 1, '#ffffff');
      }
      break;
    default:
      break;
  }
}

const BUNDLE_CACHE = new Map<string, HdPortraitBundle>();
const BUNDLE_CACHE_MAX = 256;

export function getHdPortraitBundle(spec: PixelSpec): HdPortraitBundle | null {
  if (typeof document === 'undefined') return null;
  const key = pixelSpecKey(spec);
  const hit = BUNDLE_CACHE.get(key);
  if (hit) return hit;

  const layers = pixelLayers(spec);
  const byKey = new Map(layers.map((layer) => [layer.key, layer]));

  const torso = makeCanvas();
  const torsoCtx = torso.getContext('2d')!;
  const hairBack = makeCanvas();
  const hairBackCtx = hairBack.getContext('2d')!;
  const face = makeCanvas();
  const faceCtx = face.getContext('2d')!;
  const hairFront = makeCanvas();
  const hairFrontCtx = hairFront.getContext('2d')!;
  const browFull = makeCanvas();
  const browFullCtx = browFull.getContext('2d')!;
  const browL = makeCanvas();
  const browLCtx = browL.getContext('2d')!;
  const browR = makeCanvas();
  const browRCtx = browR.getContext('2d')!;
  const eyes = makeCanvas();
  const eyesCtx = eyes.getContext('2d')!;
  const nose = makeCanvas();
  const noseCtx = nose.getContext('2d')!;
  const mouth = makeCanvas();
  const mouthCtx = mouth.getContext('2d')!;
  const eyewear = makeCanvas();
  const eyewearCtx = eyewear.getContext('2d')!;
  const frontAcc = makeCanvas();
  const frontAccCtx = frontAcc.getContext('2d')!;
  const overlay = makeCanvas();
  const overlayCtx = overlay.getContext('2d')!;

  const draw = (ctx: CanvasRenderingContext2D, layerKey: PixelLayer['key'], bevel = true) => {
    const l = byKey.get(layerKey);
    if (l) drawRoleGridHD(ctx, l, spec, bevel);
  };

  draw(torsoCtx, 'outfit', true);
  draw(torsoCtx, 'chest', true);
  draw(hairBackCtx, 'hairBack', true);
  draw(faceCtx, 'face', true);
  drawDetailsHD(faceCtx, spec);
  draw(hairFrontCtx, 'hair', true);

  // Split brows into independent Left/Right planes at x=64 for asymmetric raises.
  draw(browFullCtx, 'brows', false);
  browLCtx.drawImage(browFull, 0, 0, 64, 128, 0, 0, 64, 128);
  browRCtx.drawImage(browFull, 64, 0, 64, 128, 64, 0, 64, 128);

  draw(eyesCtx, 'eyes', false);
  enhanceEyesHD(eyesCtx, spec);
  draw(noseCtx, 'nose', false);
  draw(mouthCtx, 'mouth', false);

  draw(frontAccCtx, 'facialHair', true);
  draw(frontAccCtx, 'headset', true);
  draw(frontAccCtx, 'jewelry', false);

  if (spec.eyewear === 1 || spec.eyewear === 2) {
    draw(eyewearCtx, 'eyewear', false);
  } else if (spec.eyewear >= 3) {
    drawExpandedEyewearHD(eyewearCtx, spec);
  }

  drawLikenessDetailHD(faceCtx, frontAccCtx, spec);

  if (spec.customOverlay && spec.customOverlay.length > 0) {
    for (const [x, y, hex] of spec.customOverlay) {
      if (x >= 0 && x < PIXEL_HD_GRID && y >= 0 && y < PIXEL_HD_GRID) {
        fillPx(overlayCtx, x, y, 1, 1, hex);
      }
    }
  }

  // Combined body reference (back-compat).
  const body = makeCanvas();
  const bodyCtx = body.getContext('2d')!;
  bodyCtx.imageSmoothingEnabled = false;
  bodyCtx.drawImage(torso, 0, 0);
  bodyCtx.drawImage(hairBack, 0, 0);
  bodyCtx.drawImage(face, 0, 0);
  bodyCtx.drawImage(hairFront, 0, 0);

  // Flatten static preview canvas (128×128).
  const flat = makeCanvas();
  const flatCtx = flat.getContext('2d')!;
  flatCtx.imageSmoothingEnabled = false;
  flatCtx.drawImage(torso, 0, 0);
  flatCtx.drawImage(hairBack, 0, 0);
  flatCtx.drawImage(face, 0, 0);
  flatCtx.drawImage(hairFront, 0, 0);
  flatCtx.drawImage(browL, 0, 0);
  flatCtx.drawImage(browR, 0, 0);
  flatCtx.drawImage(eyes, 0, 0);
  flatCtx.drawImage(nose, 0, 0);
  flatCtx.drawImage(mouth, 0, 0);
  flatCtx.drawImage(frontAcc, 0, 0);
  flatCtx.drawImage(eyewear, 0, 0);
  flatCtx.drawImage(overlay, 0, 0);

  const rimColor = mixHex(spec.accentColor, '#ffffff', 0.42);
  const bundle: HdPortraitBundle = {
    key,
    spec,
    hasEyewear: spec.eyewear > 0,
    flat,
    torso,
    hairBack,
    face,
    hairFront,
    browL,
    browR,
    eyes,
    nose,
    mouth,
    eyewear,
    frontAcc,
    overlay,
    body,
    rimColor,
    skinColor: spec.skinColor,
  };

  if (BUNDLE_CACHE.size >= BUNDLE_CACHE_MAX) BUNDLE_CACHE.clear();
  BUNDLE_CACHE.set(key, bundle);
  return bundle;
}

export const HD_HEAD_CROP_RECT = { x: 20, y: 0, w: 88, h: 88 } as const;
export const HD_FULL_RECT = { x: 0, y: 0, w: PIXEL_HD_GRID, h: PIXEL_HD_GRID } as const;
export const HD_SCALE_FROM_LEGACY = PIXEL_HD_GRID / PIXEL_GRID;
