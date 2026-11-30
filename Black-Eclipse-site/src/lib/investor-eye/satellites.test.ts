import { describe, expect, it } from 'vitest';
import {
  SATELLITE_CATEGORY_COLOR, buildSatelliteLayer, buildSatellitePositions,
  satellitePosition, type SatelliteTle,
} from './satellites';

const iss: SatelliteTle = {
  id: '25544',
  name: 'ISS (ZARYA)',
  category: 'stations',
  line1: '1 25544U 98067A   26334.10394021  .00004567  00000+0  88986-4 0  9992',
  line2: '2 25544  51.6306 198.9947 0003702 148.9016 211.2302 15.49982759540950',
};

describe('satellite propagation', () => {
  it('propagates a real TLE to a valid sub-point', () => {
    const pos = satellitePosition(iss, new Date('2026-11-30T12:00:00Z'));
    expect(pos).not.toBeNull();
    expect(pos!.lon).toBeGreaterThanOrEqual(-180);
    expect(pos!.lon).toBeLessThanOrEqual(180);
    expect(pos!.lat).toBeGreaterThanOrEqual(-90);
    expect(pos!.lat).toBeLessThanOrEqual(90);
    expect(pos!.altitudeKm).toBeGreaterThan(300);
    expect(pos!.altitudeKm).toBeLessThan(600);
    expect(pos!.velocityKmS).toBeGreaterThan(7);
  });

  it('returns null for a broken element set instead of a fake position', () => {
    expect(satellitePosition({ ...iss, line1: 'nope', line2: 'nope' }, new Date())).toBeNull();
  });

  it('dedupes nothing and keeps every valid satellite', () => {
    const positions = buildSatellitePositions([iss, { ...iss, id: 'x', name: 'Second' }], new Date('2026-11-30T12:00:00Z'));
    expect(positions).toHaveLength(2);
  });

  it('builds a mixed-category layer with per-point colour', () => {
    const layer = buildSatelliteLayer(buildSatellitePositions([iss], new Date('2026-11-30T12:00:00Z')));
    const data = layer.data();
    expect(layer.id).toBe('satellites');
    expect(data[0].color).toBe(SATELLITE_CATEGORY_COLOR.stations);
    expect(layer.tooltip?.(data[0]).note).toMatch(/approximate/i);
  });
});
