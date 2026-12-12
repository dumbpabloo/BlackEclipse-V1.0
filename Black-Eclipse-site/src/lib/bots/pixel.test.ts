import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PIXEL_SPEC,
  PIXEL_AGE_COUNT,
  PIXEL_BROW_COUNT,
  PIXEL_BUILD_COUNT,
  PIXEL_CHEST_COUNT,
  PIXEL_EYE_COLORS,
  PIXEL_EYE_COUNT,
  PIXEL_EYEWEAR_COUNT,
  PIXEL_FACE_COUNT,
  PIXEL_FACIAL_HAIR_COUNT,
  PIXEL_FEMININE_HAIR_STYLES,
  PIXEL_FEMININE_DEFAULT_HAIR,
  PIXEL_GRID,
  PIXEL_HAIR_COUNT,
  PIXEL_HAIR_LABELS,
  PIXEL_HEADSET_COUNT,
  PIXEL_JEWELRY_COUNT,
  PIXEL_MOUTH_COUNT,
  PIXEL_NOSE_COUNT,
  PIXEL_OUTFIT_COLORS,
  PIXEL_OUTFIT_COUNT,
  PIXEL_OUTFIT_LABELS,
  PIXEL_OUTFIT_PRESETS,
  PIXEL_PATTERN_COUNT,
  PIXEL_PRESENTATION_COUNT,
  PIXEL_PRESENTATION_FEMININE,
  PIXEL_ROLE_GROUPS,
  PIXEL_SKIN_TONES,
  PIXEL_TEMPLATES,
  createRng,
  isFeminineHairStyle,
  normalizePixelSpec,
  pixelLayers,
  pixelRoleGroup,
  pixelSpecFromId,
  pixelSpecFromLegacy,
  pixelSpecKey,
  randomPixelSpec,
  withPixelPresentation,
} from './pixel';

describe('randomPixelSpec', () => {
  it('keeps every index inside its authored range', () => {
    for (let seed = 0; seed < 400; seed += 1) {
      const spec = randomPixelSpec(createRng(seed));
      expect(spec.build).toBeGreaterThanOrEqual(0);
      expect(spec.build).toBeLessThan(PIXEL_BUILD_COUNT);
      expect(spec.age).toBeGreaterThanOrEqual(0);
      expect(spec.age).toBeLessThan(PIXEL_AGE_COUNT);
      expect(spec.presentation).toBeGreaterThanOrEqual(0);
      expect(spec.presentation).toBeLessThan(PIXEL_PRESENTATION_COUNT);
      expect(spec.face).toBeGreaterThanOrEqual(0);
      expect(spec.face).toBeLessThan(PIXEL_FACE_COUNT);
      expect(spec.hair).toBeGreaterThanOrEqual(0);
      expect(spec.hair).toBeLessThan(PIXEL_HAIR_COUNT);
      expect(spec.brows).toBeGreaterThanOrEqual(0);
      expect(spec.brows).toBeLessThan(PIXEL_BROW_COUNT);
      expect(spec.eyes).toBeGreaterThanOrEqual(0);
      expect(spec.eyes).toBeLessThan(PIXEL_EYE_COUNT);
      expect(spec.eyeColor).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.nose).toBeGreaterThanOrEqual(0);
      expect(spec.nose).toBeLessThan(PIXEL_NOSE_COUNT);
      expect(spec.mouth).toBeGreaterThanOrEqual(0);
      expect(spec.mouth).toBeLessThan(PIXEL_MOUTH_COUNT);
      expect(spec.facialHair).toBeGreaterThanOrEqual(0);
      expect(spec.facialHair).toBeLessThan(PIXEL_FACIAL_HAIR_COUNT);
      expect(spec.outfit).toBeGreaterThanOrEqual(0);
      expect(spec.outfit).toBeLessThan(PIXEL_OUTFIT_COUNT);
      expect(spec.pattern).toBeGreaterThanOrEqual(0);
      expect(spec.pattern).toBeLessThan(PIXEL_PATTERN_COUNT);
      expect(spec.eyewear).toBeGreaterThanOrEqual(0);
      expect(spec.eyewear).toBeLessThan(PIXEL_EYEWEAR_COUNT);
      expect(spec.headset).toBeGreaterThanOrEqual(0);
      expect(spec.headset).toBeLessThan(PIXEL_HEADSET_COUNT);
      expect(spec.chest).toBeGreaterThanOrEqual(0);
      expect(spec.chest).toBeLessThan(PIXEL_CHEST_COUNT);
      expect(spec.jewelry).toBeGreaterThanOrEqual(0);
      expect(spec.jewelry).toBeLessThan(PIXEL_JEWELRY_COUNT);
      expect(spec.skinColor).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.hairColor).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.shirtColor).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.outfitColor).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.accentColor).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('is deterministic for a fixed seed', () => {
    expect(randomPixelSpec(createRng(17))).toEqual(randomPixelSpec(createRng(17)));
  });

  it('pairs a random suit index with its own cloth palette', () => {
    for (let seed = 0; seed < 80; seed += 1) {
      const spec = randomPixelSpec(createRng(seed));
      const preset = PIXEL_OUTFIT_PRESETS[spec.outfit];
      expect(spec.outfitColor).toBe(preset.jacket);
      expect(spec.shirtColor).toBe(preset.shirt);
      expect(spec.accentColor).toBe(preset.accent);
      expect(spec.pattern).toBe(preset.pattern);
    }
  });

  it('gives every feminine character a feminine hairstyle and no facial hair', () => {
    for (let seed = 0; seed < 400; seed += 1) {
      const spec = randomPixelSpec(createRng(seed));
      if (spec.presentation !== PIXEL_PRESENTATION_FEMININE) continue;
      expect(isFeminineHairStyle(spec.hair), `seed ${seed} got hair ${spec.hair}`).toBe(true);
      expect(spec.facialHair).toBe(0);
    }
  });
});

describe('withPixelPresentation', () => {
  it('replaces a masculine-only cut and clears facial hair when switching to feminine', () => {
    const base = { ...DEFAULT_PIXEL_SPEC, hair: 27, facialHair: 5 };
    const next = withPixelPresentation(base, PIXEL_PRESENTATION_FEMININE);
    expect(next.presentation).toBe(PIXEL_PRESENTATION_FEMININE);
    expect(next.hair).toBe(PIXEL_FEMININE_DEFAULT_HAIR);
    expect(next.facialHair).toBe(0);
  });

  it('keeps an already-feminine cut and leaves other presentations untouched', () => {
    const feminine = { ...DEFAULT_PIXEL_SPEC, hair: 16 };
    expect(withPixelPresentation(feminine, PIXEL_PRESENTATION_FEMININE).hair).toBe(16);
    const masculine = { ...DEFAULT_PIXEL_SPEC, hair: 27, facialHair: 5 };
    const next = withPixelPresentation(masculine, 2);
    expect(next.hair).toBe(27);
    expect(next.facialHair).toBe(5);
  });
});

describe('pixelSpecFromId', () => {
  it('is stable and id-dependent', () => {
    expect(pixelSpecFromId('abc')).toEqual(pixelSpecFromId('abc'));
    expect(pixelSpecKey(pixelSpecFromId('abc'))).not.toBe(pixelSpecKey(pixelSpecFromId('xyz')));
  });

  it('falls back to the default for an empty id', () => {
    expect(pixelSpecFromId('')).toEqual(DEFAULT_PIXEL_SPEC);
  });
});

describe('normalizePixelSpec', () => {
  it('rejects out-of-range indices and bad colors', () => {
    const spec = normalizePixelSpec({
      build: 99,
      age: 9,
      presentation: 9,
      face: -1,
      hair: 2.5,
      brows: 4,
      eyes: 8,
      eyeColor: 'not-a-color',
      nose: 999,
      mouth: 7,
      facialHair: 6,
      outfit: 99,
      pattern: 4,
      eyewear: 3,
      headset: 2,
      chest: 5,
      jewelry: 9,
      skinColor: 'not-a-color',
      hairColor: '#AABBCC',
      shirtColor: '#DBEAFE',
      outfitColor: '#f8fafc',
      accentColor: '#2DD4BF',
    });
    expect(spec.build).toBe(DEFAULT_PIXEL_SPEC.build);
    expect(spec.age).toBe(DEFAULT_PIXEL_SPEC.age);
    expect(spec.presentation).toBe(DEFAULT_PIXEL_SPEC.presentation);
    expect(spec.face).toBe(DEFAULT_PIXEL_SPEC.face);
    expect(spec.hair).toBe(DEFAULT_PIXEL_SPEC.hair);
    expect(spec.brows).toBe(4);
    expect(spec.eyes).toBe(DEFAULT_PIXEL_SPEC.eyes);
    expect(spec.eyeColor).toBe(DEFAULT_PIXEL_SPEC.eyeColor);
    expect(spec.nose).toBe(DEFAULT_PIXEL_SPEC.nose);
    expect(spec.mouth).toBe(DEFAULT_PIXEL_SPEC.mouth);
    expect(spec.facialHair).toBe(DEFAULT_PIXEL_SPEC.facialHair);
    expect(spec.outfit).toBe(DEFAULT_PIXEL_SPEC.outfit);
    expect(spec.pattern).toBe(DEFAULT_PIXEL_SPEC.pattern);
    expect(spec.eyewear).toBe(DEFAULT_PIXEL_SPEC.eyewear);
    expect(spec.headset).toBe(2);
    expect(spec.chest).toBe(DEFAULT_PIXEL_SPEC.chest);
    expect(spec.jewelry).toBe(DEFAULT_PIXEL_SPEC.jewelry);
    expect(spec.skinColor).toBe(DEFAULT_PIXEL_SPEC.skinColor);
    expect(spec.hairColor).toBe('#aabbcc');
    expect(spec.shirtColor).toBe('#dbeafe');
    expect(spec.outfitColor).toBe('#f8fafc');
    expect(spec.accentColor).toBe('#2dd4bf');
  });

  it('returns the default for non-object input', () => {
    expect(normalizePixelSpec(null)).toEqual(DEFAULT_PIXEL_SPEC);
    expect(normalizePixelSpec('nope')).toEqual(DEFAULT_PIXEL_SPEC);
  });
});

describe('pixelSpecFromLegacy', () => {
  it('maps ghost colors into the pixel model', () => {
    const spec = pixelSpecFromLegacy({
      variant: 2,
      eyes: 3,
      mouth: 1,
      accessory: 4,
      pattern: 2,
      bodyColor: '#123456',
      accentColor: '#abcdef',
    });
    expect(spec.build).toBe(2);
    expect(spec.eyes).toBe(3);
    expect(spec.mouth).toBe(1);
    expect(spec.outfitColor).toBe('#123456');
    expect(spec.accentColor).toBe('#abcdef');
  });
});

describe('pixelLayers', () => {
  it('always returns thirteen 64×64 layers for every authored option', () => {
    for (let seed = 0; seed < 18; seed += 1) {
      const layers = pixelLayers(randomPixelSpec(createRng(seed)));
      expect(layers.map((l) => l.key)).toEqual([
        'outfit', 'hairBack', 'face', 'hair', 'brows', 'eyes', 'nose', 'mouth',
        'facialHair', 'eyewear', 'headset', 'chest', 'jewelry',
      ]);
      for (const layer of layers) {
        expect(layer.grid).toHaveLength(PIXEL_GRID);
        for (const row of layer.grid) {
          expect(row).toHaveLength(PIXEL_GRID);
        }
      }
    }
  });

  it('renders a visible body and face on the default character', () => {
    const layers = pixelLayers(DEFAULT_PIXEL_SPEC);
    const cells = layers.flatMap((layer) => layer.grid.flat());
    expect(cells.filter((c) => c === 'S').length).toBeGreaterThan(50);
    expect(cells.filter((c) => c === 'H').length).toBeGreaterThan(20);
    expect(cells.filter((c) => c === 'O').length).toBeGreaterThan(60);
    expect(cells.filter((c) => c === 'W').length).toBeGreaterThan(10);
    expect(cells.filter((c) => c === 'E').length).toBeGreaterThan(4);
  });

  it('draws every one of the 31 hairstyles, each a distinct silhouette', () => {
    const signature = (hair: number): string => {
      const layers = pixelLayers({ ...DEFAULT_PIXEL_SPEC, hair });
      return ['hairBack', 'hair']
        .map((key) => layers.find((layer) => layer.key === key)!.grid.map((row) => row.join('')).join('\n'))
        .join('|');
    };
    const seen = new Set<string>();
    for (let hair = 1; hair < PIXEL_HAIR_COUNT; hair += 1) {
      const grid = signature(hair);
      expect(grid, `hair ${hair} is empty`).toMatch(/[HXR]/);
      seen.add(grid);
    }
    expect(seen.size).toBe(PIXEL_HAIR_COUNT - 1);
  });

  it('maps every one of the 30 outfits to a shipped silhouette', () => {
    const silhouettes = new Set<string>();
    for (let outfit = 0; outfit < PIXEL_OUTFIT_COUNT; outfit += 1) {
      const grid = pixelLayers({ ...DEFAULT_PIXEL_SPEC, outfit })
        .find((layer) => layer.key === 'outfit')!
        .grid.flat();
      expect(grid.some((c) => c === 'O' || c === 'D')).toBe(true);
      silhouettes.add(PIXEL_OUTFIT_PRESETS[outfit].silhouette);
    }
    expect(silhouettes.size).toBeGreaterThanOrEqual(10);
  });
});

describe('templates and palette coverage', () => {
  it('every role template is a valid spec', () => {
    for (const template of PIXEL_TEMPLATES) {
      expect(normalizePixelSpec(template.spec)).toEqual(template.spec);
    }
  });

  it('offers 30 skin tones from porcelain to deep ebony, plus white and black outfits', () => {
    expect(PIXEL_SKIN_TONES).toHaveLength(30);
    expect(PIXEL_SKIN_TONES[0].color).toBe('#f0e0d1');
    expect(PIXEL_SKIN_TONES[PIXEL_SKIN_TONES.length - 1].color).toBe('#4b3126');
    expect(PIXEL_OUTFIT_COLORS.some((color) => color.color === '#f8fafc')).toBe(true);
    expect(PIXEL_OUTFIT_COLORS.some((color) => color.color === '#111827')).toBe(true);
  });

  it('ships bald plus the 30 reference hairstyles', () => {
    expect(PIXEL_HAIR_COUNT).toBe(31);
    expect(PIXEL_HAIR_LABELS).toHaveLength(31);
    expect(new Set(PIXEL_HAIR_LABELS).size).toBe(31);
  });

  it('ships the 30 reference suits with presets', () => {
    expect(PIXEL_OUTFIT_COUNT).toBe(30);
    expect(PIXEL_OUTFIT_LABELS).toHaveLength(30);
    expect(PIXEL_OUTFIT_PRESETS).toHaveLength(30);
    expect(new Set(PIXEL_OUTFIT_LABELS).size).toBe(30);
  });

  it('includes a strong feminine and young-professional roster', () => {
    const feminine = PIXEL_TEMPLATES.filter((template) => template.spec.presentation === 1);
    const young = PIXEL_TEMPLATES.filter((template) => template.spec.age === 1);
    expect(feminine.length).toBeGreaterThanOrEqual(12);
    expect(young.length).toBeGreaterThanOrEqual(6);
  });

  it('keeps every feminine role preset on a feminine hairstyle', () => {
    for (const template of PIXEL_TEMPLATES) {
      if (template.spec.presentation !== PIXEL_PRESENTATION_FEMININE) continue;
      expect(
        isFeminineHairStyle(template.spec.hair),
        `${template.name} has improper hair ${template.spec.hair}`,
      ).toBe(true);
      expect(template.spec.facialHair).toBe(0);
    }
  });

  it('covers women, men, young women, young men, teen girls and teen boys', () => {
    const groups = new Set(PIXEL_TEMPLATES.map((template) => pixelRoleGroup(template.spec)));
    for (const group of PIXEL_ROLE_GROUPS) {
      expect(groups.has(group), `missing roster group: ${group}`).toBe(true);
    }
    const girls = PIXEL_TEMPLATES.filter((template) => pixelRoleGroup(template.spec) === 'girls');
    const boys = PIXEL_TEMPLATES.filter((template) => pixelRoleGroup(template.spec) === 'boys');
    expect(girls.length).toBeGreaterThanOrEqual(3);
    expect(boys.length).toBeGreaterThanOrEqual(3);
  });

  it('gives feminine presets a lip tint that masculine presets do not get', () => {
    const mouth = (presentation: number) =>
      pixelLayers({ ...DEFAULT_PIXEL_SPEC, presentation })
        .find((layer) => layer.key === 'mouth')!
        .grid.flat()
        .join('');
    expect(mouth(1)).toContain('M');
    expect(mouth(0)).not.toContain('M');
  });

  it('keeps the darkest skin a rich brown, not near-black', () => {
    const darkest = PIXEL_SKIN_TONES[PIXEL_SKIN_TONES.length - 1].color;
    const rgb = Number.parseInt(darkest.slice(1), 16);
    const sum = ((rgb >> 16) & 255) + ((rgb >> 8) & 255) + (rgb & 255);
    expect(sum).toBeGreaterThan(120);
    expect(darkest).not.toBe('#2a1a12');
    expect(darkest).not.toBe('#1b120e');
  });

  it('gives the roster distinct faces and iris colours', () => {
    const faces = new Set(PIXEL_TEMPLATES.map((template) => template.spec.face));
    const eyes = new Set(PIXEL_TEMPLATES.map((template) => template.spec.eyes));
    const colors = new Set(PIXEL_TEMPLATES.map((template) => template.spec.eyeColor));
    expect(faces.size).toBeGreaterThanOrEqual(4);
    expect(eyes.size).toBeGreaterThanOrEqual(4);
    expect(colors.size).toBeGreaterThanOrEqual(4);
    expect(PIXEL_EYE_COLORS.length).toBeGreaterThanOrEqual(6);
  });

  it('renders distinct brows, eyes, noses and mouths across styles including feminine brows', () => {
    const layerSig = (spec: typeof DEFAULT_PIXEL_SPEC, key: string) =>
      pixelLayers(spec).find((l) => l.key === key)!.grid.map((r) => r.join('')).join('\n');

    const femBrows = new Set(
      Array.from({ length: PIXEL_BROW_COUNT }, (_, brows) =>
        layerSig({ ...DEFAULT_PIXEL_SPEC, presentation: PIXEL_PRESENTATION_FEMININE, brows }, 'brows'),
      ),
    );
    expect(femBrows.size).toBe(PIXEL_BROW_COUNT);

    const eyeStyles = new Set(
      Array.from({ length: PIXEL_EYE_COUNT }, (_, eyes) =>
        layerSig({ ...DEFAULT_PIXEL_SPEC, eyes }, 'eyes'),
      ),
    );
    expect(eyeStyles.size).toBe(PIXEL_EYE_COUNT);

    const noseStyles = new Set(
      Array.from({ length: PIXEL_NOSE_COUNT }, (_, nose) =>
        layerSig({ ...DEFAULT_PIXEL_SPEC, nose }, 'nose'),
      ),
    );
    expect(noseStyles.size).toBe(PIXEL_NOSE_COUNT);

    const mouthStyles = new Set(
      Array.from({ length: PIXEL_MOUTH_COUNT }, (_, mouth) =>
        layerSig({ ...DEFAULT_PIXEL_SPEC, mouth }, 'mouth'),
      ),
    );
    expect(mouthStyles.size).toBe(PIXEL_MOUTH_COUNT);
  });
});
