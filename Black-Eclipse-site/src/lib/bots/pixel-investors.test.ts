import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PIXEL_SPEC,
  INVESTOR_CATEGORIES,
  PIXEL_EYEWEAR_COUNT,
  PIXEL_INVESTOR_PRESETS,
  PIXEL_PRESENTATION_FEMININE,
  investorPresetById,
  normalizePixelSpec,
  pixelSpecKey,
} from './pixel';
import {
  MAX_CUSTOM_FACES,
  createCustomFace,
  normalizeCustomFaceList,
  upsertCustomFace,
} from './custom-faces';

describe('PIXEL_INVESTOR_PRESETS', () => {
  it('ships 30 unique famous investor presets (17 men, 13 women)', () => {
    expect(PIXEL_INVESTOR_PRESETS).toHaveLength(30);
    expect(new Set(PIXEL_INVESTOR_PRESETS.map((p) => p.id)).size).toBe(30);
    expect(new Set(PIXEL_INVESTOR_PRESETS.map((p) => p.name)).size).toBe(30);

    const women = PIXEL_INVESTOR_PRESETS.filter((p) => p.gender === 'female');
    const men = PIXEL_INVESTOR_PRESETS.filter((p) => p.gender === 'male');
    expect(women).toHaveLength(13);
    expect(men).toHaveLength(17);
  });

  it('covers every investor category and includes key legends', () => {
    const categories = new Set(PIXEL_INVESTOR_PRESETS.map((p) => p.category));
    for (const cat of INVESTOR_CATEGORIES) {
      expect(categories.has(cat)).toBe(true);
    }
    expect(investorPresetById('warren-buffett')?.name).toBe('Warren Buffett');
    expect(investorPresetById('charlie-munger')?.name).toBe('Charlie Munger');
    expect(investorPresetById('elon-musk')?.name).toBe('Elon Musk');
    expect(investorPresetById('jim-simons')?.name).toBe('Jim Simons');
    expect(investorPresetById('cathie-wood')?.gender).toBe('female');
    expect(investorPresetById('christine-lagarde')?.gender).toBe('female');
    expect(investorPresetById('janet-yellen')?.gender).toBe('female');
  });

  it('every preset is a valid PixelSpec that round-trips through normalizePixelSpec', () => {
    for (const preset of PIXEL_INVESTOR_PRESETS) {
      expect(normalizePixelSpec(preset.spec), preset.name).toEqual(preset.spec);
      if (preset.gender === 'female') {
        expect(preset.spec.presentation, preset.name).toBe(PIXEL_PRESENTATION_FEMININE);
        expect(preset.spec.facialHair, preset.name).toBe(0);
      }
    }
  });
});

describe('PixelSpec HD extensions', () => {
  it('supports expanded eyewear (7 styles), detail, likenessId, and customOverlay', () => {
    expect(PIXEL_EYEWEAR_COUNT).toBe(7);
    const spec = normalizePixelSpec({
      ...DEFAULT_PIXEL_SPEC,
      age: 3,
      eyewear: 4,
      detail: 2,
      likenessId: 'Warren-Buffett',
      customOverlay: [
        [10, 12, '#AABBCC'],
        [999, 1, '#000000'],
        [10, 12, '#112233'],
      ],
    });
    expect(spec.age).toBe(3);
    expect(spec.eyewear).toBe(4);
    expect(spec.detail).toBe(2);
    expect(spec.likenessId).toBe('warren-buffett');
    expect(spec.customOverlay).toEqual([[10, 12, '#112233']]);
    expect(pixelSpecKey(spec)).not.toBe(pixelSpecKey(DEFAULT_PIXEL_SPEC));
  });
});

describe('custom faces helpers', () => {
  it('creates, upserts, deduplicates, and caps saved custom faces', () => {
    const faceA = createCustomFace('My Buffett', PIXEL_INVESTOR_PRESETS[0].spec);
    const faceB = createCustomFace('Quant Boss', DEFAULT_PIXEL_SPEC);
    let list = upsertCustomFace([], faceA);
    list = upsertCustomFace(list, faceB);
    expect(list.map((f) => f.id)).toEqual([faceB.id, faceA.id]);

    const updated = { ...faceA, name: 'Cyber Buffett' };
    list = upsertCustomFace(list, updated);
    expect(list.find((f) => f.id === faceA.id)?.name).toBe('Cyber Buffett');

    const normalized = normalizeCustomFaceList([faceA, faceA, { invalid: true }]);
    expect(normalized).toHaveLength(1);
    expect(MAX_CUSTOM_FACES).toBeGreaterThanOrEqual(30);
  });
});
