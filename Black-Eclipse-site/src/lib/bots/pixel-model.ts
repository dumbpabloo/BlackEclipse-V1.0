// ── Pixel character model ────────────────────────────────────────────────────
// Bot mode's identity is a professional corporate portrait, not a ghost and not
// a mascot. The model is pure data: every part is a closed, authored option set,
// so a custom character can never render broken. A bot id always produces the
// same character, and a stored spec round-trips through JSON.
//
// Rendering is handled by `components/bots/pixel-avatar.tsx`. It draws smooth
// vector portraits (128×128 viewBox) directly from this spec: the part indices
// select face/hair/eye/outfit geometry rather than a bitmap. The 64×64 role
// grids in `pixel-art.ts` remain as the authoring/determinism test surface but
// are no longer what the UI paints. No artwork files are loaded, so the portrait
// works anywhere a bot appears and costs no image request.

import { createRng, hashString, mulberry32 } from './ghost';

export { createRng } from './ghost';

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
}

export const PIXEL_GRID = 64;

export const PIXEL_BUILD_COUNT = 4;
export const PIXEL_AGE_COUNT = 3;
export const PIXEL_PRESENTATION_COUNT = 3;
export const PIXEL_FACE_COUNT = 6;
export const PIXEL_HAIR_COUNT = 11;
export const PIXEL_BROW_COUNT = 5;
export const PIXEL_EYE_COUNT = 8;
export const PIXEL_NOSE_COUNT = 5;
export const PIXEL_MOUTH_COUNT = 5;
export const PIXEL_FACIAL_HAIR_COUNT = 6;
export const PIXEL_OUTFIT_COUNT = 8;
export const PIXEL_PATTERN_COUNT = 4;
export const PIXEL_EYEWEAR_COUNT = 3;
export const PIXEL_HEADSET_COUNT = 4;
export const PIXEL_CHEST_COUNT = 5;
export const PIXEL_JEWELRY_COUNT = 5;

export const PIXEL_BUILD_LABELS = ['Slim', 'Standard', 'Broad', 'Tall'] as const;
export const PIXEL_AGE_LABELS = ['Adult', 'Young adult', 'Teen'] as const;
export const PIXEL_PRESENTATION_LABELS = ['Neutral', 'Feminine', 'Masculine'] as const;
export const PIXEL_FACE_LABELS = ['Oval', 'Square', 'Round', 'Angular', 'Heart', 'Long'] as const;
export const PIXEL_HAIR_LABELS = [
  'Bald', 'Short', 'Side part', 'Slick back', 'Undercut', 'Bob',
  'Bun', 'Ponytail', 'Long', 'Curly', 'Afro',
] as const;
export const PIXEL_BROW_LABELS = ['Natural', 'Straight', 'Arched', 'Thick', 'Concerned'] as const;
export const PIXEL_EYE_LABELS = ['Neutral', 'Anime', 'Sharp', 'Soft', 'Cat', 'Wide', 'Tired', 'Almond'] as const;
export const PIXEL_NOSE_LABELS = ['Small', 'Straight', 'Broad', 'Button', 'Long'] as const;
export const PIXEL_MOUTH_LABELS = ['Neutral', 'Slight smile', 'Serious', 'Pursed', 'Frown'] as const;
export const PIXEL_FACIAL_HAIR_LABELS = [
  'Clean', 'Stubble', 'Moustache', 'Goatee', 'Short beard', 'Full beard',
] as const;
export const PIXEL_OUTFIT_LABELS = [
  'Suit', 'Shirt + tie', 'Blazer', 'Waistcoat', 'Turtleneck',
  'Cardigan', 'Quarter-zip', 'Blouse',
] as const;
export const PIXEL_PATTERN_LABELS = ['Solid', 'Pinstripe', 'Windowpane', 'Herringbone'] as const;
export const PIXEL_EYEWEAR_LABELS = ['None', 'Round glasses', 'Rectangular glasses'] as const;
export const PIXEL_HEADSET_LABELS = ['None', 'Headphones', 'Headset', 'Earpiece'] as const;
export const PIXEL_CHEST_LABELS = ['None', 'Lanyard', 'Badge', 'Pocket square', 'Lapel pin'] as const;
export const PIXEL_JEWELRY_LABELS = ['None', 'Studs', 'Hoops', 'Necklace', 'Studs + necklace'] as const;

/** Curated skin tones, light to deep. The first is porcelain and the last is
 *  ebony, so both a white and a black character are one click away. */
export const PIXEL_SKIN_TONES: ReadonlyArray<{ name: string; color: string }> = [
  { name: 'Porcelain', color: '#f6d7c3' },
  { name: 'Fair', color: '#efc49a' },
  { name: 'Light', color: '#dfae7c' },
  { name: 'Warm', color: '#cf9a6c' },
  { name: 'Tan', color: '#bd8355' },
  { name: 'Golden', color: '#a86f46' },
  { name: 'Brown', color: '#8a5638' },
  { name: 'Deep brown', color: '#6b422b' },
  { name: 'Rich ebony', color: '#543322' },
  { name: 'Espresso', color: '#42291b' },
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

/** Ready-made hedge-fund roles. The create dialog shows these first so a new
 *  bot starts from a believable professional rather than a random mascot. */
const TEMPLATE_SPECS: ReadonlyArray<{ id: string; name: string; spec: PixelSpec }> = [
  {
    id: 'analyst',
    name: 'Research Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 0,
      face: 0,
      hair: 2,
      brows: 1,
      eyes: 1,
      nose: 1,
      mouth: 1,
      outfit: 1,
      pattern: 0,
      eyewear: 2,
      chest: 1,
      skinColor: '#dfae7c',
      hairColor: '#3b2a20',
      shirtColor: '#f8fafc',
      outfitColor: '#1e3a8a',
      accentColor: '#7f1d1d',
    },
  },
  {
    id: 'trader',
    name: 'Quant Trader',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 2,
      face: 3,
      hair: 4,
      brows: 3,
      eyes: 2,
      nose: 1,
      mouth: 2,
      facialHair: 1,
      outfit: 3,
      pattern: 1,
      eyewear: 0,
      headset: 1,
      chest: 0,
      skinColor: '#bd8355',
      hairColor: '#151515',
      shirtColor: '#dbeafe',
      outfitColor: '#334155',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'pm',
    name: 'Portfolio Manager',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 3,
      face: 1,
      hair: 3,
      brows: 2,
      eyes: 4,
      nose: 2,
      mouth: 1,
      outfit: 0,
      pattern: 2,
      eyewear: 1,
      chest: 3,
      skinColor: '#543322',
      hairColor: '#9aa3ad',
      shirtColor: '#f8fafc',
      outfitColor: '#1e3a8a',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'risk',
    name: 'Risk Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 1,
      face: 2,
      hair: 5,
      brows: 4,
      eyes: 1,
      nose: 3,
      mouth: 2,
      outfit: 5,
      pattern: 0,
      eyewear: 1,
      chest: 1,
      skinColor: '#6b422b',
      hairColor: '#151515',
      shirtColor: '#f5ecd8',
      outfitColor: '#7f1d1d',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'developer',
    name: 'Developer',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 0,
      face: 0,
      hair: 9,
      brows: 0,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 6,
      pattern: 0,
      eyewear: 0,
      headset: 1,
      chest: 0,
      skinColor: '#8a5638',
      hairColor: '#3b2a20',
      shirtColor: '#f8fafc',
      outfitColor: '#0f766e',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'researcher',
    name: 'Financial Researcher',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 2,
      face: 0,
      hair: 8,
      brows: 1,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 4,
      pattern: 0,
      eyewear: 1,
      chest: 0,
      skinColor: '#f6d7c3',
      hairColor: '#6b7280',
      shirtColor: '#f8fafc',
      outfitColor: '#111827',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'sales',
    name: 'Sales Trader',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 2,
      face: 1,
      hair: 1,
      brows: 3,
      eyes: 1,
      nose: 1,
      mouth: 1,
      facialHair: 4,
      outfit: 2,
      pattern: 1,
      eyewear: 0,
      headset: 2,
      chest: 0,
      skinColor: '#efc49a',
      hairColor: '#8a5634',
      shirtColor: '#dbeafe',
      outfitColor: '#111827',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'compliance',
    name: 'Compliance Officer',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 1,
      presentation: 1,
      face: 0,
      hair: 7,
      brows: 2,
      eyes: 1,
      nose: 1,
      mouth: 3,
      outfit: 2,
      pattern: 0,
      eyewear: 1,
      chest: 1,
      skinColor: '#42291b',
      hairColor: '#1c1f2a',
      shirtColor: '#f8fafc',
      outfitColor: '#334155',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'investment-analyst',
    name: 'Investment Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 0,
      presentation: 1,
      face: 0,
      hair: 8,
      brows: 2,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 2,
      pattern: 0,
      eyewear: 1,
      chest: 0,
      skinColor: '#efc49a',
      hairColor: '#6b4a2f',
      shirtColor: '#f8fafc',
      outfitColor: '#1e3a8a',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'quant-researcher',
    name: 'Quant Researcher',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 0,
      presentation: 1,
      face: 2,
      hair: 6,
      brows: 3,
      eyes: 2,
      nose: 1,
      mouth: 2,
      outfit: 4,
      pattern: 0,
      eyewear: 1,
      chest: 0,
      skinColor: '#6b422b',
      hairColor: '#151515',
      shirtColor: '#f8fafc',
      outfitColor: '#334155',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'risk-manager',
    name: 'Risk Manager',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 1,
      presentation: 1,
      face: 0,
      hair: 5,
      brows: 2,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 5,
      pattern: 0,
      eyewear: 1,
      chest: 1,
      skinColor: '#bd8355',
      hairColor: '#3b2a20',
      shirtColor: '#f5ecd8',
      outfitColor: '#7f1d1d',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'esg-analyst',
    name: 'ESG Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 0,
      presentation: 1,
      face: 2,
      hair: 9,
      brows: 1,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 7,
      pattern: 0,
      eyewear: 0,
      chest: 3,
      skinColor: '#8a5638',
      hairColor: '#1c1f2a',
      shirtColor: '#f8fafc',
      outfitColor: '#0f766e',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'portfolio-strategist',
    name: 'Portfolio Strategist',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 1,
      presentation: 1,
      face: 0,
      hair: 8,
      brows: 2,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 2,
      pattern: 0,
      eyewear: 1,
      chest: 0,
      skinColor: '#dfae7c',
      hairColor: '#3b2a20',
      shirtColor: '#f8fafc',
      outfitColor: '#1e3a8a',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'credit-analyst',
    name: 'Credit Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 1,
      presentation: 1,
      face: 2,
      hair: 5,
      brows: 3,
      eyes: 3,
      nose: 1,
      mouth: 1,
      outfit: 5,
      pattern: 0,
      eyewear: 1,
      chest: 1,
      skinColor: '#6b422b',
      hairColor: '#151515',
      shirtColor: '#f5ecd8',
      outfitColor: '#334155',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'data-scientist',
    name: 'Data Scientist',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 0,
      presentation: 1,
      face: 0,
      hair: 9,
      brows: 1,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 6,
      pattern: 0,
      eyewear: 1,
      headset: 1,
      chest: 0,
      skinColor: '#8a5638',
      hairColor: '#1c1f2a',
      shirtColor: '#dbeafe',
      outfitColor: '#0f766e',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'client-advisor',
    name: 'Client Advisor',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 1,
      presentation: 1,
      face: 0,
      hair: 7,
      brows: 2,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 7,
      pattern: 0,
      eyewear: 1,
      chest: 3,
      skinColor: '#efc49a',
      hairColor: '#8a5634',
      shirtColor: '#f8fafc',
      outfitColor: '#7f1d1d',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'portfolio-analyst',
    name: 'Portfolio Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 1,
      presentation: 1,
      face: 1,
      hair: 7,
      brows: 2,
      eyes: 3,
      nose: 0,
      mouth: 1,
      outfit: 7,
      eyewear: 1,
      skinColor: '#bd8355',
      hairColor: '#3b2a20',
      shirtColor: '#f8fafc',
      outfitColor: '#1e3a8a',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'treasury-analyst',
    name: 'Treasury Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 0,
      presentation: 1,
      face: 2,
      hair: 5,
      brows: 3,
      eyes: 7,
      nose: 1,
      mouth: 1,
      outfit: 2,
      eyewear: 1,
      skinColor: '#6b422b',
      hairColor: '#151515',
      shirtColor: '#f5ecd8',
      outfitColor: '#334155',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'operations-analyst',
    name: 'Operations Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      build: 1,
      presentation: 1,
      face: 4,
      hair: 9,
      brows: 2,
      eyes: 5,
      nose: 0,
      mouth: 1,
      outfit: 5,
      eyewear: 1,
      skinColor: '#8a5638',
      hairColor: '#6b4a2f',
      shirtColor: '#f8fafc',
      outfitColor: '#0f766e',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'junior-analyst',
    name: 'Junior Analyst',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 1,
      build: 0,
      presentation: 0,
      face: 0,
      hair: 1,
      brows: 1,
      eyes: 3,
      nose: 0,
      mouth: 1,
      outfit: 2,
      skinColor: '#efc49a',
      hairColor: '#6b4a2f',
      shirtColor: '#dbeafe',
      outfitColor: '#1e3a8a',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'graduate-trader',
    name: 'Graduate Trader',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 1,
      build: 0,
      presentation: 1,
      face: 2,
      hair: 7,
      brows: 2,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 5,
      skinColor: '#a86f46',
      hairColor: '#3b2a20',
      shirtColor: '#f8fafc',
      outfitColor: '#334155',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'research-assistant',
    name: 'Research Assistant',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 1,
      build: 0,
      presentation: 1,
      face: 0,
      hair: 8,
      brows: 1,
      eyes: 3,
      nose: 0,
      mouth: 1,
      outfit: 7,
      eyewear: 2,
      skinColor: '#dfae7c',
      hairColor: '#8a5634',
      shirtColor: '#f8fafc',
      outfitColor: '#0f766e',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'risk-intern',
    name: 'Risk Intern',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 1,
      build: 0,
      presentation: 0,
      face: 1,
      hair: 3,
      brows: 3,
      eyes: 2,
      nose: 1,
      mouth: 2,
      outfit: 6,
      skinColor: '#bd8355',
      hairColor: '#151515',
      shirtColor: '#dbeafe',
      outfitColor: '#334155',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'data-intern',
    name: 'Data Intern',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 1,
      build: 0,
      presentation: 1,
      face: 4,
      hair: 9,
      brows: 1,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 6,
      headset: 1,
      skinColor: '#543322',
      hairColor: '#1c1f2a',
      shirtColor: '#dbeafe',
      outfitColor: '#0f766e',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'client-associate',
    name: 'Client Associate',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 1,
      build: 0,
      presentation: 0,
      face: 0,
      hair: 2,
      brows: 1,
      eyes: 3,
      nose: 0,
      mouth: 1,
      outfit: 2,
      eyewear: 1,
      chest: 3,
      skinColor: '#cf9a6c',
      hairColor: '#8a5634',
      shirtColor: '#f8fafc',
      outfitColor: '#111827',
      accentColor: '#d4a017',
    },
  },
  // ── Teen starters: visibly younger faces (rounder jaw, larger eyes) split
  //    into girls and boys so the roster covers every age/presentation pair.
  {
    id: 'teen-quant-intern',
    name: 'Quant Intern',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 2,
      build: 0,
      presentation: 1,
      face: 2,
      hair: 5,
      brows: 2,
      eyes: 5,
      nose: 0,
      mouth: 1,
      outfit: 2,
      skinColor: '#efc49a',
      hairColor: '#3b2a20',
      shirtColor: '#f8fafc',
      outfitColor: '#1e3a8a',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'teen-trading-intern',
    name: 'Trading Intern',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 2,
      build: 0,
      presentation: 1,
      face: 0,
      hair: 7,
      brows: 1,
      eyes: 3,
      nose: 1,
      mouth: 1,
      outfit: 7,
      skinColor: '#6b422b',
      hairColor: '#1c1f2a',
      shirtColor: '#f5ecd8',
      outfitColor: '#334155',
      accentColor: '#d4a017',
    },
  },
  {
    id: 'teen-research-intern',
    name: 'Research Intern',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 2,
      build: 0,
      presentation: 1,
      face: 4,
      hair: 9,
      brows: 2,
      eyes: 1,
      nose: 0,
      mouth: 1,
      outfit: 5,
      headset: 1,
      skinColor: '#bd8355',
      hairColor: '#151515',
      shirtColor: '#dbeafe',
      outfitColor: '#0f766e',
      accentColor: '#2dd4bf',
    },
  },
  {
    id: 'teen-dev-intern',
    name: 'Dev Intern',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 2,
      build: 0,
      presentation: 0,
      face: 2,
      hair: 9,
      brows: 0,
      eyes: 5,
      nose: 0,
      mouth: 1,
      outfit: 6,
      headset: 1,
      skinColor: '#dfae7c',
      hairColor: '#6b4a2f',
      shirtColor: '#dbeafe',
      outfitColor: '#111827',
      accentColor: '#2dd4bf',
    },
  },
  {
    id: 'teen-ops-intern',
    name: 'Ops Intern',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 2,
      build: 0,
      presentation: 0,
      face: 1,
      hair: 1,
      brows: 1,
      eyes: 3,
      nose: 1,
      mouth: 1,
      outfit: 2,
      eyewear: 1,
      chest: 1,
      skinColor: '#8a5638',
      hairColor: '#151515',
      shirtColor: '#f8fafc',
      outfitColor: '#334155',
      accentColor: '#94a3b8',
    },
  },
  {
    id: 'teen-client-intern',
    name: 'Client Intern',
    spec: {
      ...DEFAULT_PIXEL_SPEC,
      age: 2,
      build: 0,
      presentation: 0,
      face: 0,
      hair: 2,
      brows: 3,
      eyes: 7,
      nose: 0,
      mouth: 1,
      outfit: 2,
      chest: 3,
      skinColor: '#a86f46',
      hairColor: '#8a5634',
      shirtColor: '#f8fafc',
      outfitColor: '#7f1d1d',
      accentColor: '#d4a017',
    },
  },
];

/** Give each role a distinct face/eye combination and iris colour so the
 *  roster never reads as one face with different clothes. */
export const PIXEL_TEMPLATES: ReadonlyArray<{ id: string; name: string; spec: PixelSpec }> =
  TEMPLATE_SPECS.map((template, index) => ({
    ...template,
    spec: {
      ...template.spec,
      face: (template.spec.face + index) % PIXEL_FACE_COUNT,
      // Feminine presets keep their authored eye shape: rotating it landed
      // several women on the "tired"/bead styles, which erased the feminine
      // read. Masculine presets still rotate for variety.
      eyes: template.spec.presentation === 1
        ? template.spec.eyes
        : (template.spec.eyes + index) % PIXEL_EYE_COUNT,
      brows: (template.spec.brows + index) % PIXEL_BROW_COUNT,
      eyeColor: PIXEL_EYE_COLORS[index % PIXEL_EYE_COLORS.length].color,
      jewelry: template.spec.presentation === 1
        ? 1 + (index % Math.max(1, PIXEL_JEWELRY_COUNT - 1))
        : template.spec.jewelry,
    },
  }));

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

/** Coerce any stored value into a valid spec. Unknown indices fall back to the
 *  default character instead of throwing. */
export function normalizePixelSpec(input: unknown): PixelSpec {
  if (!input || typeof input !== 'object') return { ...DEFAULT_PIXEL_SPEC };
  const raw = input as Partial<PixelSpec>;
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
  return {
    build: pickIndex(rng, PIXEL_BUILD_COUNT),
    age: pickIndex(rng, PIXEL_AGE_COUNT),
    presentation,
    face: pickIndex(rng, PIXEL_FACE_COUNT),
    hair: pickIndex(rng, PIXEL_HAIR_COUNT),
    brows: pickIndex(rng, PIXEL_BROW_COUNT),
    eyes: pickIndex(rng, PIXEL_EYE_COUNT),
    eyeColor: PIXEL_EYE_COLORS[pickIndex(rng, PIXEL_EYE_COLORS.length)].color,
    nose: pickIndex(rng, PIXEL_NOSE_COUNT),
    mouth: pickIndex(rng, PIXEL_MOUTH_COUNT),
    facialHair: presentation === 1 ? 0 : rng() < 0.28 ? pickIndex(rng, PIXEL_FACIAL_HAIR_COUNT) : 0,
    outfit: pickIndex(rng, PIXEL_OUTFIT_COUNT),
    pattern: pickIndex(rng, PIXEL_PATTERN_COUNT),
    eyewear: rng() < 0.4 ? pickIndex(rng, PIXEL_EYEWEAR_COUNT) : 0,
    headset: rng() < 0.28 ? pickIndex(rng, PIXEL_HEADSET_COUNT) : 0,
    chest: rng() < 0.4 ? pickIndex(rng, PIXEL_CHEST_COUNT) : 0,
    jewelry: presentation === 1 && rng() < 0.45 ? 1 + pickIndex(rng, PIXEL_JEWELRY_COUNT - 1) : 0,
    skinColor: palette.skin,
    hairColor: palette.hair,
    shirtColor: palette.shirt,
    outfitColor: palette.outfit,
    accentColor: palette.accent,
  };
}

/** The deterministic character for a bot id — same id always yields the same
 *  portrait on every device. */
export function pixelSpecFromId(id: string): PixelSpec {
  if (!id) return { ...DEFAULT_PIXEL_SPEC };
  return randomPixelSpec(mulberry32(hashString(id)));
}

/** Stable string key for a spec, used by the creator to detect a selected
 *  candidate. */
export function pixelSpecKey(spec: PixelSpec): string {
  return [
    spec.build, spec.age, spec.presentation, spec.face, spec.hair, spec.brows, spec.eyes,
    spec.eyeColor, spec.nose, spec.mouth, spec.facialHair, spec.outfit, spec.pattern,
    spec.eyewear, spec.headset, spec.chest, spec.jewelry, spec.skinColor, spec.hairColor,
    spec.shirtColor, spec.outfitColor, spec.accentColor,
  ].join(':');
}
