import { describe, expect, it } from 'vitest';
import {
  buildMaritimeLayer, maritimeSeverity, maritimeStatus, maritimeStatusColor,
  type MaritimeNode,
} from './maritime';
import { INFRASTRUCTURE_ATTRIBUTION, INFRASTRUCTURE_NODES } from './infrastructure-data';

const node = (overrides: Partial<MaritimeNode> = {}): MaritimeNode => ({
  id: 'chokepoint1',
  kind: 'chokepoint',
  name: 'Suez Canal',
  country: 'Egypt',
  lon: 32.4,
  lat: 30.5,
  latest: 42,
  date: '2026-11-29',
  avg7: 45,
  prior7: 60,
  changePct: -25,
  status: 'constricted',
  annualVessels: 19787,
  industries: ['Mineral Products'],
  capacity: 2_000_000,
  capacityTanker: 500_000,
  ...overrides,
});

describe('maritime status', () => {
  it('maps observed change to honest status thresholds', () => {
    expect(maritimeStatus(null)).toBe('unavailable');
    expect(maritimeStatus(-30)).toBe('constricted');
    expect(maritimeStatus(-15)).toBe('watch');
    expect(maritimeStatus(-2)).toBe('normal');
    expect(maritimeStatus(25)).toBe('surging');
  });

  it('maps status to the shared severity palette', () => {
    expect(maritimeSeverity('constricted')).toBe('critical');
    expect(maritimeSeverity('watch')).toBe('high');
    expect(maritimeSeverity('surging')).toBe('medium');
    expect(maritimeStatusColor('constricted')).toBeTruthy();
  });

  it('builds one map layer per kind and never mixes ports in', () => {
    const chokepoints = buildMaritimeLayer(
      [node(), node({ id: 'port1201', kind: 'port', name: 'Singapore' })],
      'chokepoint',
    );
    expect(chokepoints.id).toBe('chokepoints');
    expect(chokepoints.data()).toHaveLength(1);
    expect(chokepoints.data()[0].label).toBe('Suez Canal');
    expect(chokepoints.data()[0].severity).toBe('critical');
    expect(chokepoints.tooltip?.(chokepoints.data()[0]).note).toMatch(/not a live vessel count/i);
  });
});

describe('infrastructure catalogue', () => {
  it('has both datacenters and dams with valid coordinates', () => {
    const datacenters = INFRASTRUCTURE_NODES.filter((n) => n.kind === 'datacenter');
    const dams = INFRASTRUCTURE_NODES.filter((n) => n.kind === 'dam');
    expect(datacenters.length).toBeGreaterThan(100);
    expect(dams.length).toBeGreaterThan(100);
    for (const n of INFRASTRUCTURE_NODES) {
      expect(Number.isFinite(n.lon)).toBe(true);
      expect(Number.isFinite(n.lat)).toBe(true);
      expect(n.lon).toBeGreaterThanOrEqual(-180);
      expect(n.lon).toBeLessThanOrEqual(180);
      expect(n.lat).toBeGreaterThanOrEqual(-90);
      expect(n.lat).toBeLessThanOrEqual(90);
    }
    expect(dams.every((d) => (d.capacityMw ?? 0) >= 20)).toBe(true);
    expect(INFRASTRUCTURE_ATTRIBUTION).toMatch(/OpenStreetMap/);
    expect(INFRASTRUCTURE_ATTRIBUTION).toMatch(/ODbL/);
  });
});
