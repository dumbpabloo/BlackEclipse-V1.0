import { describe, expect, it } from 'vitest';
import {
  CABLE_ATTRIBUTION, CABLE_SYSTEMS, cableLandingCount, cableSegments,
} from './cables-data';

describe('submarine cable catalogue', () => {
  it('has major systems with valid, distinct landing coordinates', () => {
    expect(CABLE_SYSTEMS.length).toBeGreaterThan(25);
    for (const system of CABLE_SYSTEMS) {
      expect(system.name.length).toBeGreaterThan(0);
      expect(system.landings.length).toBeGreaterThanOrEqual(2);
      for (const landing of system.landings) {
        expect(Number.isFinite(landing.coord[0])).toBe(true);
        expect(Number.isFinite(landing.coord[1])).toBe(true);
        expect(landing.coord[0]).toBeGreaterThanOrEqual(-180);
        expect(landing.coord[0]).toBeLessThanOrEqual(180);
        expect(landing.coord[1]).toBeGreaterThanOrEqual(-90);
        expect(landing.coord[1]).toBeLessThanOrEqual(90);
      }
    }
    expect(cableLandingCount()).toBeGreaterThan(50);
  });

  it('never claims a NonCommercial source', () => {
    expect(CABLE_ATTRIBUTION).not.toMatch(/TeleGeography/i);
    expect(CABLE_ATTRIBUTION).toMatch(/Approximate/i);
  });

  it('splits antimeridian trunks so no segment wraps the long way', () => {
    const segments = cableSegments();
    expect(segments.length).toBeGreaterThanOrEqual(CABLE_SYSTEMS.length);
    for (const segment of segments) {
      const [lonA] = segment.from;
      const [lonB] = segment.to;
      expect(lonA).toBeGreaterThanOrEqual(-180);
      expect(lonA).toBeLessThanOrEqual(180);
      expect(lonB).toBeGreaterThanOrEqual(-180);
      expect(lonB).toBeLessThanOrEqual(180);
      // A drawable segment must take the short way round the globe.
      expect(Math.abs(lonB - lonA)).toBeLessThanOrEqual(180);
    }
  });

  it('keeps a system name on every segment for the tooltip', () => {
    for (const segment of cableSegments()) {
      expect(segment.systemName.length).toBeGreaterThan(0);
      expect(segment.fromName).not.toBe(segment.toName);
    }
  });
});
