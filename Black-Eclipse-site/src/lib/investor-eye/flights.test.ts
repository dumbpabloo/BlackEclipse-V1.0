import { describe, expect, it } from 'vitest';
import { buildFlightsLayer, type FlightState } from './flights';

const flight = (overrides: Partial<FlightState> = {}): FlightState => ({
  icao24: 'abc123',
  callsign: 'TEST123',
  originCountry: 'Germany',
  lon: 8.5,
  lat: 50.1,
  altitudeM: 11_000,
  velocityMs: 240,
  heading: 90,
  onGround: false,
  observedAt: Date.now(),
  ...overrides,
});

describe('flights layer', () => {
  it('renders callsign, altitude and a sample caveat', () => {
    const layer = buildFlightsLayer([flight()]);
    const data = layer.data();
    expect(layer.id).toBe('flights');
    expect(data).toHaveLength(1);
    const tip = layer.tooltip?.(data[0]);
    expect(tip?.title).toBe('TEST123');
    expect(tip?.rows?.find((r) => r.label === 'Altitude')?.value).toContain('m');
    expect(tip?.note).toMatch(/not radar/i);
  });

  it('uses a brighter accent for high-altitude aircraft', () => {
    const layer = buildFlightsLayer([flight(), flight({ icao24: 'low', altitudeM: 900 })]);
    const byId = new Map(layer.data().map((d) => [d.id, d]));
    expect(byId.get('abc123')?.color).not.toBe(byId.get('low')?.color);
  });
});
