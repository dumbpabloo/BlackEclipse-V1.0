import { describe, expect, it } from 'vitest';
import { aisStatusLabel, buildAisLayer, type AisNode } from './ais';

const vessel = (overrides: Partial<AisNode> = {}): AisNode => ({
  mmsi: '123456789',
  name: 'MAERSK TEST',
  lat: 26.1,
  lon: 56.2,
  sog: 12.4,
  cog: 180,
  heading: 181,
  navStatus: 0,
  time: '2026-11-30T10:00:00Z',
  ...overrides,
});

describe('live AIS', () => {
  it('labels AIS navigational status codes honestly', () => {
    expect(aisStatusLabel(0)).toBe('Under way using engine');
    expect(aisStatusLabel(5)).toBe('Moored');
    expect(aisStatusLabel(99)).toBe('Status 99');
    expect(aisStatusLabel(null)).toBe('Unknown');
  });

  it('drops positions that are not finite or are out of range', () => {
    const layer = buildAisLayer([
      vessel(),
      vessel({ mmsi: 'bad', lat: Number.NaN }),
      vessel({ mmsi: 'bad2', lat: 120 }),
    ]);
    const data = layer.data();
    expect(data).toHaveLength(1);
    expect(data[0].id).toBe('123456789');
  });

  it('scales marker severity from real speed over ground', () => {
    const layer = buildAisLayer([
      vessel({ mmsi: 'fast', sog: 14 }),
      vessel({ mmsi: 'slow', sog: 3 }),
      vessel({ mmsi: 'moored', sog: 0.2, navStatus: 5 }),
    ]);
    const byId = new Map(layer.data().map((d) => [d.id, d]));
    expect(byId.get('fast')?.severity).toBe('high');
    expect(byId.get('slow')?.severity).toBe('medium');
    expect(byId.get('moored')?.severity).toBe('low');
  });

  it('describes the sample as partial, not a census', () => {
    const layer = buildAisLayer([vessel()]);
    const tip = layer.tooltip?.(layer.data()[0]);
    expect(tip?.title).toContain('MAERSK');
    expect(tip?.note).toMatch(/partial coverage/i);
    expect(tip?.rows?.find((r) => r.label === 'Speed')?.value).toContain('kn');
  });
});
