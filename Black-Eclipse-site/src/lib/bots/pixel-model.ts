// ── Pixel character model ────────────────────────────────────────────────────
// Bot mode's identity is a professional corporate portrait, not a ghost and not
// a mascot. The model is pure data: every part is a closed, authored option set,
// so a custom character can never render broken. A bot id always produces the
// same character, and a stored spec round-trips through JSON.
//
// Rendering is handled by `components/bots/pixel-avatar.tsx`, which compiles
// the 64×64 role grids in `pixel-art.ts` into crisp per-colour SVG paths. No
// artwork files are loaded, so the portrait works anywhere a bot appears and
// costs no image request.

import { createRng, hashString, mulberry32 } from './ghost';

export { createRng } from './ghost';

export type PixelMotionStyle = 'calm' | 'lively' | 'expressive' | 'minimal';

export const PIXEL_MOTION_STYLES: ReadonlyArray<PixelMotionStyle> = [
  'calm',
  'lively',
  'expressive',
  'minimal',
];

export const PIXEL_MOTION_LABELS: Record<PixelMotionStyle, string> = {
  calm: 'Calm',
  lively: 'Lively',
  expressive: 'Expressive',
  minimal: 'Minimal',
};

/** A bot's pixel identity. All part indices are closed option sets. */
export interface PixelSpec {
  /** Shoulder/body silhouette (0..PIXEL_BUILD_COUNT-1). */
  build: number;
  /** Age group (0..PIXEL_AGE_COUNT-1): adult or young professional. */
  age: number;
  /** Presentation / face structure (0..PIXEL_PRESENTATION_COUNT-1). */
  presentation: number;
  /** Face shape (0..PIXEL_FACE_COUNT-1). */
  face: number;
  /** Hair style (0..PIXEL_HAIR_COUNT-1); 0 is bald. */
  hair: number;
  /** Eyebrow style (0..PIXEL_BROW_COUNT-1). */
  brows: number;
  /** Eye style (0..PIXEL_EYE_COUNT-1). */
  eyes: number;
  /** Iris colour (hex). */
  eyeColor: string;
  /** Nose style (0..PIXEL_NOSE_COUNT-1). */
  nose: number;
  /** Mouth / expression (0..PIXEL_MOUTH_COUNT-1). */
  mouth: number;
  /** Facial hair (0..PIXEL_FACIAL_HAIR_COUNT-1); 0 is clean-shaven. */
  facialHair: number;
  /** Outfit style (0..PIXEL_OUTFIT_COUNT-1). */
  outfit: number;
  /** Fabric pattern (0..PIXEL_PATTERN_COUNT-1). */
  pattern: number;
  /** Glasses / eyewear (0..PIXEL_EYEWEAR_COUNT-1); 0 is none. */
  eyewear: number;
  /** Headphones / headset (0..PIXEL_HEADSET_COUNT-1); 0 is none. */
  headset: number;
  /** Chest accessory (0..PIXEL_CHEST_COUNT-1); 0 is none. */
  chest: number;
  /** Jewellery (0..PIXEL_JEWELRY_COUNT-1); 0 is none. */
  jewelry: number;
  /** Skin tone (hex). Includes porcelain through ebony. */
  skinColor: string;
  /** Hair colour (hex). Natural and silver/white only. */
  hairColor: string;
  /** Shirt colour (hex). */
  shirtColor: string;
  /** Jacket / outfit colour (hex). */
  outfitColor: string;
  /** Accent colour for ties, glasses, headsets, badges (hex). */
  accentColor: string;
  /** Optional character detail (0=none, 1=laugh lines, 2=freckles, 3=beauty mark, 4=mature lines). */
  detail?: number;
  /** Optional famous investor likeness id for curated HD facial-detail rendering. */
  likenessId?: string;
  /** Optional sparse custom pixel overrides on the 128×128 HD canvas: [x, y, hex]. */
  customOverlay?: Array<[number, number, string]>;
  /** Optional 3D animation personality (defaults to 'lively' when absent). */
  motionStyle?: PixelMotionStyle;
}

export const PIXEL_GRID = 64;
export const PIXEL_HD_GRID = 128;

export const PIXEL_BUILD_COUNT = 4;
export const PIXEL_AGE_COUNT = 4;
export const PIXEL_PRESENTATION_COUNT = 3;
export const PIXEL_FACE_COUNT = 6;
export const PIXEL_HAIR_COUNT = 31;
export const PIXEL_BROW_COUNT = 5;
export const PIXEL_EYE_COUNT = 8;
export const PIXEL_NOSE_COUNT = 5;
export const PIXEL_MOUTH_COUNT = 5;
export const PIXEL_FACIAL_HAIR_COUNT = 6;
export const PIXEL_OUTFIT_COUNT = 30;
export const PIXEL_PATTERN_COUNT = 4;
export const PIXEL_EYEWEAR_COUNT = 7;
export const PIXEL_HEADSET_COUNT = 4;
export const PIXEL_CHEST_COUNT = 5;
export const PIXEL_JEWELRY_COUNT = 5;
export const PIXEL_DETAIL_COUNT = 5;

export const PIXEL_BUILD_LABELS = ['Slim', 'Standard', 'Broad', 'Tall'] as const;
export const PIXEL_AGE_LABELS = ['Adult', 'Young adult', 'Teen', 'Senior'] as const;
export const PIXEL_PRESENTATION_LABELS = ['Neutral', 'Feminine', 'Masculine'] as const;
export const PIXEL_FACE_LABELS = ['Oval', 'Square', 'Round', 'Angular', 'Heart', 'Long'] as const;
export const PIXEL_DETAIL_LABELS = ['None', 'Laugh lines', 'Freckles', 'Beauty mark', 'Mature lines'] as const;
export const PIXEL_HAIR_LABELS = [
  'Bald',
  'Short Crop', 'Side Part', 'Pompadour', 'Bob Cut', 'Pixie Cut', 'Slick Back',
  'Undercut', 'Ponytail', 'Curly Afro', 'Wavy Lob', 'Spiky Hair', 'Classic Bun',
  'Messy Shag', 'Buzz Cut', 'French Braid', 'Long Waves', 'Side Sweep', 'High Fade',
  'Double Buns', 'Short Curls', 'Curtain Bangs', 'Silver Mature', 'Short Bob',
  'Dreadlocks', 'Swept Up', 'Twin Tails', 'Combover', 'Afro Puff', 'Wavy Medium',
  'Eclipse Spikes',
] as const;
/** Presentation index for a feminine character (labels: Neutral, Feminine,
 *  Masculine). Kept as a named constant so hair/expression rules never drift. */
export const PIXEL_PRESENTATION_FEMININE = 1;

/** Hairstyles that read as feminine: bob/pixie/long/wavy/bun/braid/tails and
 *  their curly, coiled and locked variations. Bald and the barbered short cuts
 *  (buzz, fade, combover, pompadour, undercut, slick/swept back) are excluded so
 *  a generated woman never comes out with a man's barbered cut. The customizer
 *  still offers every style as an explicit override. */
export const PIXEL_FEMININE_HAIR_STYLES: readonly number[] = [
  4, 5, 8, 9, 10, 12, 13, 15, 16, 19, 20, 21, 22, 23, 24, 26, 28, 29,
];

/** A safe feminine cut used when presentation changes to Feminine and the
 *  current style is a masculine-only one (Bob Cut). */
export const PIXEL_FEMININE_DEFAULT_HAIR = 4;

export function isFeminineHairStyle(index: number): boolean {
  return PIXEL_FEMININE_HAIR_STYLES.includes(index);
}

export const PIXEL_BROW_LABELS = ['Natural', 'Straight', 'Arched', 'Thick', 'Concerned'] as const;
export const PIXEL_EYE_LABELS = ['Neutral', 'Anime', 'Sharp', 'Soft', 'Cat', 'Wide', 'Tired', 'Almond'] as const;
export const PIXEL_NOSE_LABELS = ['Small', 'Straight', 'Broad', 'Button', 'Long'] as const;
export const PIXEL_MOUTH_LABELS = ['Neutral', 'Slight smile', 'Serious', 'Pursed', 'Frown'] as const;
export const PIXEL_FACIAL_HAIR_LABELS = [
  'Clean', 'Stubble', 'Moustache', 'Goatee', 'Short beard', 'Full beard',
] as const;
export const PIXEL_OUTFIT_LABELS = [
  'Navy Suit', 'Charcoal Suit', 'Black Suit', 'Pindot Suit', 'Grey Blazer',
  'Pinstripe Suit', 'Double-Breasted', 'Brown Tweed', 'Tan Suit', 'Teal Blazer',
  'Burgundy Blazer', 'Olive Suit', 'Vest & Tie', 'Navy Vest', 'Three-Piece Suit',
  'Tuxedo Suit', 'Striped Shirt & Tie', 'Cardigan Suit', 'Office Blazer',
  'Banker Suit', 'Investor Suit', 'Auditor Tweed', 'Founder Blazer',
  'Executive Suit', 'Junior Suit', 'Senior Suit', 'Cream Blazer',
  'Chevron Suit', 'Trader Shirt & Vest', 'Eclipse Suit',
] as const;

export type PixelOutfitSilhouette =
  | 'suit' | 'shirtTie' | 'vestTie' | 'vest' | 'threePiece'
  | 'tuxedo' | 'double' | 'cardigan' | 'shirtVest' | 'blazer';

/** The 30 reference suits: silhouette + default cloth colours + fabric. */
export const PIXEL_OUTFIT_PRESETS: ReadonlyArray<{
  silhouette: PixelOutfitSilhouette;
  jacket: string;
  shirt: string;
  accent: string;
  pattern: number;
}> = [
  { silhouette: 'suit', jacket: '#1f3a5f', shirt: '#f8fafc', accent: '#7f1d1d', pattern: 0 },      // Navy
  { silhouette: 'suit', jacket: '#33363d', shirt: '#f8fafc', accent: '#2f4f7f', pattern: 0 },      // Charcoal
  { silhouette: 'suit', jacket: '#15171c', shirt: '#f8fafc', accent: '#111827', pattern: 0 },      // Black
  { silhouette: 'suit', jacket: '#2b3340', shirt: '#f8fafc', accent: '#d4a017', pattern: 1 },      // Pindot
  { silhouette: 'blazer', jacket: '#6b7280', shirt: '#f8fafc', accent: '#d4a017', pattern: 0 },    // Grey blazer
  { silhouette: 'suit', jacket: '#243447', shirt: '#f8fafc', accent: '#2f4f7f', pattern: 1 },      // Pinstripe
  { silhouette: 'double', jacket: '#1e2a44', shirt: '#f8fafc', accent: '#7f1d1d', pattern: 0 },    // Double-breasted
  { silhouette: 'suit', jacket: '#6b4a2f', shirt: '#f5ecd8', accent: '#8a5634', pattern: 2 },      // Brown tweed
  { silhouette: 'suit', jacket: '#b08968', shirt: '#f8fafc', accent: '#6b4a2f', pattern: 0 },      // Tan
  { silhouette: 'blazer', jacket: '#0f5f56', shirt: '#f8fafc', accent: '#d4a017', pattern: 0 },    // Teal blazer
  { silhouette: 'blazer', jacket: '#7f1d1d', shirt: '#f8fafc', accent: '#d4a017', pattern: 0 },    // Burgundy
  { silhouette: 'suit', jacket: '#4d5a2f', shirt: '#f5ecd8', accent: '#3f4a26', pattern: 0 },      // Olive
  { silhouette: 'vestTie', jacket: '#3b3f46', shirt: '#f8fafc', accent: '#7f1d1d', pattern: 0 },   // Vest & tie
  { silhouette: 'vest', jacket: '#1f3a5f', shirt: '#dbeafe', accent: '#2f4f7f', pattern: 0 },      // Navy vest
  { silhouette: 'threePiece', jacket: '#2b2f36', shirt: '#f8fafc', accent: '#111827', pattern: 0 },// Three-piece
  { silhouette: 'tuxedo', jacket: '#15171c', shirt: '#f8fafc', accent: '#111827', pattern: 0 },    // Tuxedo
  { silhouette: 'shirtTie', jacket: '#dbeafe', shirt: '#dbeafe', accent: '#2f4f7f', pattern: 1 },  // Striped shirt
  { silhouette: 'cardigan', jacket: '#4b5563', shirt: '#f8fafc', accent: '#d4a017', pattern: 0 },  // Cardigan
  { silhouette: 'blazer', jacket: '#2b2f36', shirt: '#f8fafc', accent: '#d4a017', pattern: 0 },    // Office blazer
  { silhouette: 'suit', jacket: '#1e3a5f', shirt: '#f8fafc', accent: '#d4a017', pattern: 0 },      // Banker
  { silhouette: 'suit', jacket: '#2f3a4a', shirt: '#dbeafe', accent: '#94a3b8', pattern: 1 },      // Investor
  { silhouette: 'suit', jacket: '#5b5343', shirt: '#f5ecd8', accent: '#3f3a2f', pattern: 2 },      // Auditor tweed
  { silhouette: 'blazer', jacket: '#3b2f5f', shirt: '#f8fafc', accent: '#d4a017', pattern: 0 },    // Founder
  { silhouette: 'suit', jacket: '#22262e', shirt: '#f8fafc', accent: '#7f1d1d', pattern: 0 },      // Executive
  { silhouette: 'suit', jacket: '#4b5563', shirt: '#f8fafc', accent: '#2f4f7f', pattern: 0 },      // Junior
  { silhouette: 'suit', jacket: '#1c2430', shirt: '#f8fafc', accent: '#7f1d1d', pattern: 0 },      // Senior
  { silhouette: 'blazer', jacket: '#e8dcc3', shirt: '#f8fafc', accent: '#b08968', pattern: 0 },    // Cream blazer
  { silhouette: 'suit', jacket: '#2a3340', shirt: '#f8fafc', accent: '#94a3b8', pattern: 2 },      // Chevron
  { silhouette: 'shirtVest', jacket: '#3b3f46', shirt: '#dbeafe', accent: '#111827', pattern: 0 }, // Trader
  { silhouette: 'suit', jacket: '#11151c', shirt: '#f8fafc', accent: '#d4a017', pattern: 0 },      // Eclipse
];
export const PIXEL_PATTERN_LABELS = ['Solid', 'Pinstripe', 'Windowpane', 'Herringbone'] as const;
export const PIXEL_EYEWEAR_LABELS = [
  'None',
  'Round glasses',
  'Rectangular glasses',
  'Gold wire-rim',
  'Thick dark frames',
  'Rimless glasses',
  'Cat-eye / shades',
] as const;
export const PIXEL_HEADSET_LABELS = ['None', 'Headphones', 'Headset', 'Earpiece'] as const;
export const PIXEL_CHEST_LABELS = ['None', 'Lanyard', 'Badge', 'Pocket square', 'Lapel pin'] as const;
export const PIXEL_JEWELRY_LABELS = ['None', 'Studs', 'Hoops', 'Necklace', 'Studs + necklace'] as const;

/** Curated skin tones, light to deep. The first is porcelain and the last is
 *  ebony, so both a white and a black character are one click away. */
export const PIXEL_SKIN_TONES: ReadonlyArray<{ name: string; color: string }> = [
  { name: 'Porcelain', color: '#f0e0d1' },
  { name: 'Ivory', color: '#eddac9' },
  { name: 'Fair', color: '#e9d4c0' },
  { name: 'Light', color: '#e6ceb8' },
  { name: 'Warm', color: '#e3c8b0' },
  { name: 'Peach', color: '#dfc1a7' },
  { name: 'Sand', color: '#dcbb9f' },
  { name: 'Golden', color: '#d8b597' },
  { name: 'Honey', color: '#d5ae8f' },
  { name: 'Tan', color: '#d1a887' },
  { name: 'Bronze', color: '#cda17f' },
  { name: 'Copper', color: '#ca9a77' },
  { name: 'Amber', color: '#c69470' },
  { name: 'Sienna', color: '#c28d68' },
  { name: 'Chestnut', color: '#be8660' },
  { name: 'Caramel', color: '#ba7f59' },
  { name: 'Brown', color: '#b67851' },
  { name: 'Walnut', color: '#b0724b' },
  { name: 'Cocoa', color: '#a76c49' },
  { name: 'Mocha', color: '#9e6746' },
  { name: 'Coffee', color: '#966143' },
  { name: 'Espresso', color: '#8d5b40' },
  { name: 'Umber', color: '#85563d' },
  { name: 'Sable', color: '#7c503a' },
  { name: 'Mahogany', color: '#744b37' },
  { name: 'Deep Brown', color: '#6b4633' },
  { name: 'Ebony', color: '#634030' },
  { name: 'Rich Ebony', color: '#5b3b2d' },
  { name: 'Obsidian', color: '#533629' },
  { name: 'Onyx', color: '#4b3126' },
];

/** Natural hair colours. Black and platinum/white are first-class. */
export const PIXEL_HAIR_COLORS: ReadonlyArray<{ name: string; color: string }> = [
  // Not #151515: pure black hair disappears against the dark glass cards, so
  // "black" is the darkest tone that still shows its silhouette and rim.
  { name: 'Black', color: '#2b2420' },
  { name: 'Blue-black', color: '#2c3240' },
  { name: 'Dark brown', color: '#3b2a20' },
  { name: 'Brown', color: '#6b4a2f' },
  { name: 'Chestnut', color: '#8a5634' },
  { name: 'Auburn', color: '#a86b3c' },
  { name: 'Blonde', color: '#d9a441' },
  { name: 'Platinum', color: '#f2e6d0' },
  { name: 'Silver', color: '#9aa3ad' },
  { name: 'Grey', color: '#6b7280' },
];

/** Iris colours for the anime eyes. */
export const PIXEL_EYE_COLORS: ReadonlyArray<{ name: string; color: string }> = [
  { name: 'Dark brown', color: '#3b2416' },
  { name: 'Brown', color: '#6b4a2f' },
  { name: 'Hazel', color: '#8a6a3c' },
  { name: 'Grey', color: '#7b8794' },
  { name: 'Blue', color: '#3b82f6' },
  { name: 'Green', color: '#22c55e' },
  { name: 'Amber', color: '#d4a017' },
  { name: 'Violet', color: '#8b5cf6' },
];

/** Shirt colours that read well under a jacket. */
export const PIXEL_SHIRT_COLORS: ReadonlyArray<{ name: string; color: string }> = [
  { name: 'White', color: '#f8fafc' },
  { name: 'Light blue', color: '#dbeafe' },
  { name: 'Cream', color: '#f5ecd8' },
  { name: 'Grey', color: '#cbd5e1' },
  { name: 'Black', color: '#111827' },
];

/** Professional jacket/outfit colours. */
export const PIXEL_OUTFIT_COLORS: ReadonlyArray<{ name: string; color: string }> = [
  { name: 'Black', color: '#111827' },
  { name: 'Navy', color: '#1e3a8a' },
  { name: 'Charcoal', color: '#334155' },
  { name: 'Slate', color: '#64748b' },
  { name: 'Teal', color: '#0f766e' },
  { name: 'Burgundy', color: '#7f1d1d' },
  { name: 'Forest', color: '#14532d' },
  { name: 'Camel', color: '#b45309' },
  { name: 'White', color: '#f8fafc' },
  { name: 'Brown', color: '#5b3a29' },
  { name: 'Olive', color: '#4d5d2a' },
];

/** Accent colours for ties, glasses, headsets, badges and pocket squares. */
export const PIXEL_ACCENT_COLORS: ReadonlyArray<{ name: string; color: string }> = [
  { name: 'Teal', color: '#2dd4bf' },
  { name: 'Gold', color: '#d4a017' },
  { name: 'Burgundy', color: '#7f1d1d' },
  { name: 'Blue', color: '#3b82f6' },
  { name: 'Silver', color: '#94a3b8' },
  { name: 'Black', color: '#111827' },
];

/** Curated combinations so a random character always looks intentional. */
export const PIXEL_PALETTE: ReadonlyArray<{
  skin: string;
  hair: string;
  shirt: string;
  outfit: string;
  accent: string;
}> = [
  { skin: '#f6d7c3', hair: '#3b2a20', shirt: '#f8fafc', outfit: '#1e3a8a', accent: '#7f1d1d' },
  { skin: '#42291b', hair: '#151515', shirt: '#dbeafe', outfit: '#111827', accent: '#d4a017' },
  { skin: '#dfae7c', hair: '#151515', shirt: '#f8fafc', outfit: '#334155', accent: '#94a3b8' },
  { skin: '#8a5638', hair: '#1c1f2a', shirt: '#f5ecd8', outfit: '#0f766e', accent: '#d4a017' },
  { skin: '#efc49a', hair: '#d9a441', shirt: '#f8fafc', outfit: '#7f1d1d', accent: '#d4a017' },
  { skin: '#6b422b', hair: '#f2e6d0', shirt: '#dbeafe', outfit: '#111827', accent: '#2dd4bf' },
  { skin: '#bd8355', hair: '#9aa3ad', shirt: '#f8fafc', outfit: '#b45309', accent: '#111827' },
  { skin: '#543322', hair: '#6b4a2f', shirt: '#f5ecd8', outfit: '#334155', accent: '#d4a017' },
  { skin: '#f6d7c3', hair: '#8a5634', shirt: '#f8fafc', outfit: '#0f766e', accent: '#111827' },
  { skin: '#42291b', hair: '#151515', shirt: '#dbeafe', outfit: '#1e3a8a', accent: '#2dd4bf' },
];

export const DEFAULT_PIXEL_SPEC: PixelSpec = {
  build: 1,
  age: 0,
  presentation: 0,
  face: 0,
  hair: 2,
  brows: 1,
  eyes: 1,
  eyeColor: PIXEL_EYE_COLORS[1].color,
  nose: 1,
  mouth: 1,
  facialHair: 0,
  outfit: 0,
  pattern: 1,
  eyewear: 2,
  headset: 0,
  chest: 1,
  jewelry: 0,
  skinColor: PIXEL_PALETTE[0].skin,
  hairColor: PIXEL_PALETTE[0].hair,
  shirtColor: PIXEL_PALETTE[0].shirt,
  outfitColor: PIXEL_PALETTE[0].outfit,
  accentColor: PIXEL_PALETTE[0].accent,
};

export type PixelRoleGroup = 'women' | 'men' | 'youngWomen' | 'youngMen' | 'girls' | 'boys';

/** Roster buckets shown as headings above the role presets. Age and
 *  presentation are the only inputs: women/girls are the feminine presets at
 *  each age, men/boys the rest. */
export function pixelRoleGroup(spec: PixelSpec): PixelRoleGroup {
  const feminine = clampIndex(spec.presentation, PIXEL_PRESENTATION_COUNT, DEFAULT_PIXEL_SPEC.presentation) === 1;
  const age = clampIndex(spec.age, PIXEL_AGE_COUNT, DEFAULT_PIXEL_SPEC.age);
  if (age === 2) return feminine ? 'girls' : 'boys';
  if (age === 1) return feminine ? 'youngWomen' : 'youngMen';
  return feminine ? 'women' : 'men';
}

/** Display order for the role presets. There is deliberately no visible group
 *  heading in the wizard — the presets simply run women, men, young, teens. */
export const PIXEL_ROLE_GROUPS: ReadonlyArray<PixelRoleGroup> = [
  'women', 'men', 'youngWomen', 'youngMen', 'girls', 'boys',
];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function clampIndex(value: unknown, count: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  if (n < 0 || n >= count) return fallback;
  return n;
}

function clampHex(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_RE.test(value) ? value.toLowerCase() : fallback;
}

function pickIndex(rng: () => number, count: number): number {
  return Math.floor(rng() * count) % count;
}

export const PIXEL_MAX_OVERLAY_PIXELS = 2048;

function sanitizeOverlay(input: unknown): Array<[number, number, string]> | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined;
  const seen = new Map<string, [number, number, string]>();
  for (const item of input) {
    if (!Array.isArray(item) || item.length !== 3) continue;
    const [rawX, rawY, rawHex] = item;
    if (typeof rawX !== 'number' || typeof rawY !== 'number' || typeof rawHex !== 'string') continue;
    const x = Math.floor(rawX);
    const y = Math.floor(rawY);
    if (x < 0 || x >= PIXEL_HD_GRID || y < 0 || y >= PIXEL_HD_GRID) continue;
    if (!HEX_RE.test(rawHex)) continue;
    seen.set(`${x},${y}`, [x, y, rawHex.toLowerCase()]);
    if (seen.size >= PIXEL_MAX_OVERLAY_PIXELS) break;
  }
  return seen.size > 0 ? [...seen.values()] : undefined;
}

/** Coerce any stored value into a valid spec. Unknown indices fall back to the
 *  default character instead of throwing. */
export function normalizePixelSpec(input: unknown): PixelSpec {
  if (!input || typeof input !== 'object') return { ...DEFAULT_PIXEL_SPEC };
  const raw = input as Partial<PixelSpec>;
  const detail =
    typeof raw.detail === 'number' && Number.isFinite(raw.detail) && Math.floor(raw.detail) > 0 && Math.floor(raw.detail) < PIXEL_DETAIL_COUNT
      ? Math.floor(raw.detail)
      : undefined;
  const likenessId =
    typeof raw.likenessId === 'string' && raw.likenessId.trim().length > 0 && raw.likenessId.length <= 64
      ? raw.likenessId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')
      : undefined;
  const customOverlay = sanitizeOverlay(raw.customOverlay);
  const motionStyle: PixelMotionStyle | undefined =
    typeof raw.motionStyle === 'string' && (PIXEL_MOTION_STYLES as readonly string[]).includes(raw.motionStyle)
      ? (raw.motionStyle as PixelMotionStyle)
      : undefined;
  return {
    build: clampIndex(raw.build, PIXEL_BUILD_COUNT, DEFAULT_PIXEL_SPEC.build),
    age: clampIndex(raw.age, PIXEL_AGE_COUNT, DEFAULT_PIXEL_SPEC.age),
    presentation: clampIndex(raw.presentation, PIXEL_PRESENTATION_COUNT, DEFAULT_PIXEL_SPEC.presentation),
    face: clampIndex(raw.face, PIXEL_FACE_COUNT, DEFAULT_PIXEL_SPEC.face),
    hair: clampIndex(raw.hair, PIXEL_HAIR_COUNT, DEFAULT_PIXEL_SPEC.hair),
    brows: clampIndex(raw.brows, PIXEL_BROW_COUNT, DEFAULT_PIXEL_SPEC.brows),
    eyes: clampIndex(raw.eyes, PIXEL_EYE_COUNT, DEFAULT_PIXEL_SPEC.eyes),
    eyeColor: clampHex(raw.eyeColor, DEFAULT_PIXEL_SPEC.eyeColor),
    nose: clampIndex(raw.nose, PIXEL_NOSE_COUNT, DEFAULT_PIXEL_SPEC.nose),
    mouth: clampIndex(raw.mouth, PIXEL_MOUTH_COUNT, DEFAULT_PIXEL_SPEC.mouth),
    facialHair: clampIndex(raw.facialHair, PIXEL_FACIAL_HAIR_COUNT, DEFAULT_PIXEL_SPEC.facialHair),
    outfit: clampIndex(raw.outfit, PIXEL_OUTFIT_COUNT, DEFAULT_PIXEL_SPEC.outfit),
    pattern: clampIndex(raw.pattern, PIXEL_PATTERN_COUNT, DEFAULT_PIXEL_SPEC.pattern),
    eyewear: clampIndex(raw.eyewear, PIXEL_EYEWEAR_COUNT, DEFAULT_PIXEL_SPEC.eyewear),
    headset: clampIndex(raw.headset, PIXEL_HEADSET_COUNT, DEFAULT_PIXEL_SPEC.headset),
    chest: clampIndex(raw.chest, PIXEL_CHEST_COUNT, DEFAULT_PIXEL_SPEC.chest),
    jewelry: clampIndex(raw.jewelry, PIXEL_JEWELRY_COUNT, DEFAULT_PIXEL_SPEC.jewelry),
    skinColor: clampHex(raw.skinColor, DEFAULT_PIXEL_SPEC.skinColor),
    hairColor: clampHex(raw.hairColor, DEFAULT_PIXEL_SPEC.hairColor),
    shirtColor: clampHex(raw.shirtColor, DEFAULT_PIXEL_SPEC.shirtColor),
    outfitColor: clampHex(raw.outfitColor, DEFAULT_PIXEL_SPEC.outfitColor),
    accentColor: clampHex(raw.accentColor, DEFAULT_PIXEL_SPEC.accentColor),
    ...(detail !== undefined ? { detail } : {}),
    ...(likenessId ? { likenessId } : {}),
    ...(customOverlay ? { customOverlay } : {}),
    ...(motionStyle && motionStyle !== 'lively' ? { motionStyle } : {}),
  };
}

/** Read an old ghost face into the pixel model. Ghosts stored bodyColor and
 *  accentColor; those become the outfit and accent so an existing bot keeps a
 *  recognisable colour identity after the upgrade. */
export function pixelSpecFromLegacy(input: unknown): PixelSpec {
  if (!input || typeof input !== 'object') return { ...DEFAULT_PIXEL_SPEC };
  const raw = input as Record<string, unknown>;
  const hasPixelFields = 'skinColor' in raw || 'outfitColor' in raw || 'hairColor' in raw;
  if (hasPixelFields) return normalizePixelSpec(input);
  return normalizePixelSpec({
    ...DEFAULT_PIXEL_SPEC,
    build: raw.variant,
    hair: typeof raw.pattern === 'number' ? Math.max(1, raw.pattern + 1) : DEFAULT_PIXEL_SPEC.hair,
    eyes: raw.eyes,
    mouth: raw.mouth,
    outfit: DEFAULT_PIXEL_SPEC.outfit,
    eyewear: raw.accessory === 1 ? 1 : DEFAULT_PIXEL_SPEC.eyewear,
    headset: raw.accessory === 2 ? 2 : 0,
    chest: raw.accessory === 3 ? 1 : DEFAULT_PIXEL_SPEC.chest,
    outfitColor: raw.bodyColor,
    accentColor: raw.accentColor,
  });
}

/** A fresh random character. Pass a seeded RNG for deterministic output. */
export function randomPixelSpec(rng: () => number = createRng()): PixelSpec {
  const palette = PIXEL_PALETTE[pickIndex(rng, PIXEL_PALETTE.length)];
  const presentation = pickIndex(rng, PIXEL_PRESENTATION_COUNT);
  // Pick the suit first, then take its cloth palette, so a random character
  // never reads as "navy suit" rendered in a random clashing colour.
  const outfit = pickIndex(rng, PIXEL_OUTFIT_COUNT);
  const suit = PIXEL_OUTFIT_PRESETS[outfit] ?? PIXEL_OUTFIT_PRESETS[0];
  return {
    build: pickIndex(rng, PIXEL_BUILD_COUNT),
    age: pickIndex(rng, PIXEL_AGE_COUNT),
    presentation,
    face: pickIndex(rng, PIXEL_FACE_COUNT),
    hair: presentation === PIXEL_PRESENTATION_FEMININE
      ? PIXEL_FEMININE_HAIR_STYLES[pickIndex(rng, PIXEL_FEMININE_HAIR_STYLES.length)]
      : pickIndex(rng, PIXEL_HAIR_COUNT),
    brows: pickIndex(rng, PIXEL_BROW_COUNT),
    eyes: pickIndex(rng, PIXEL_EYE_COUNT),
    eyeColor: PIXEL_EYE_COLORS[pickIndex(rng, PIXEL_EYE_COLORS.length)].color,
    nose: pickIndex(rng, PIXEL_NOSE_COUNT),
    mouth: pickIndex(rng, PIXEL_MOUTH_COUNT),
    facialHair: presentation === PIXEL_PRESENTATION_FEMININE ? 0 : rng() < 0.28 ? pickIndex(rng, PIXEL_FACIAL_HAIR_COUNT) : 0,
    outfit,
    pattern: suit.pattern,
    eyewear: rng() < 0.4 ? pickIndex(rng, PIXEL_EYEWEAR_COUNT) : 0,
    headset: rng() < 0.28 ? pickIndex(rng, PIXEL_HEADSET_COUNT) : 0,
    chest: rng() < 0.4 ? pickIndex(rng, PIXEL_CHEST_COUNT) : 0,
    jewelry: presentation === PIXEL_PRESENTATION_FEMININE && rng() < 0.45 ? 1 + pickIndex(rng, PIXEL_JEWELRY_COUNT - 1) : 0,
    skinColor: palette.skin,
    hairColor: palette.hair,
    shirtColor: suit.shirt,
    outfitColor: suit.jacket,
    accentColor: suit.accent,
  };
}

/** Apply a presentation change without leaving an improper combination: a
 *  feminine character never keeps a beard or a masculine-only haircut. Explicit
 *  hair choices made after this switch are still honoured by the customizer. */
export function withPixelPresentation(spec: PixelSpec, presentation: number): PixelSpec {
  const next = clampIndex(presentation, PIXEL_PRESENTATION_COUNT, spec.presentation);
  if (next !== PIXEL_PRESENTATION_FEMININE) return { ...spec, presentation: next };
  return {
    ...spec,
    presentation: next,
    hair: isFeminineHairStyle(spec.hair) ? spec.hair : PIXEL_FEMININE_DEFAULT_HAIR,
    facialHair: 0,
  };
}

/** The deterministic character for a bot id — same id always yields the same
 *  portrait on every device. Cached by id because list rows ask for it on every
 *  render and a spec is immutable (callers spread before editing). */
const ID_SPEC_CACHE = new Map<string, PixelSpec>();

export function pixelSpecFromId(id: string): PixelSpec {
  if (!id) return { ...DEFAULT_PIXEL_SPEC };
  const cached = ID_SPEC_CACHE.get(id);
  if (cached) return cached;
  const spec = randomPixelSpec(mulberry32(hashString(id)));
  if (ID_SPEC_CACHE.size >= 512) ID_SPEC_CACHE.clear();
  ID_SPEC_CACHE.set(id, spec);
  return spec;
}

/** Stable string key for a spec, used by the creator to detect a selected
 *  candidate and by the HD pixel bitmap cache. */
export function pixelSpecKey(spec: PixelSpec): string {
  const overlaySig =
    spec.customOverlay && spec.customOverlay.length > 0
      ? `ov:${spec.customOverlay.length}:${hashString(spec.customOverlay.map((p) => `${p[0]},${p[1]}${p[2]}`).join('|'))}`
      : '';
  return [
    spec.build, spec.age, spec.presentation, spec.face, spec.hair, spec.brows, spec.eyes,
    spec.eyeColor, spec.nose, spec.mouth, spec.facialHair, spec.outfit, spec.pattern,
    spec.eyewear, spec.headset, spec.chest, spec.jewelry, spec.skinColor, spec.hairColor,
    spec.shirtColor, spec.outfitColor, spec.accentColor,
    spec.detail ?? 0,
    spec.likenessId ?? '',
    spec.motionStyle ?? 'lively',
    overlaySig,
  ].join(':');
}
