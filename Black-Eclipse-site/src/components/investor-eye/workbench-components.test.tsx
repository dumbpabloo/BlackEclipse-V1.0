import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExposureTable } from './exposure-table';
import { SignalBoard } from './signal-board';
import { ScenarioBoard } from './scenario-board';
import { AnalysisRail } from './analysis-rail';
import { LayerStack } from './layer-stack';
import { ALL_LAYER_IDS } from '@/lib/investor-eye/layers';
import type { CountryExposure, Scenario, Signal } from '@/lib/investor-eye/exposure';
import type { NormalizedEvent, InvestorEyeState } from '@/lib/investor-eye/types';

const event: NormalizedEvent = {
  dedupKey: 'e1',
  title: 'Pipeline halt raises European gas risk',
  eventType: 'energy',
  severity: 'high',
  channels: ['Energy'],
  commodities: ['Natural Gas'],
  sectors: ['Energy'],
  securities: [],
  countries: ['DE', 'NL'],
  lon: 9,
  lat: 52,
  confidence: 0.8,
  sourceCount: 3,
  sources: [],
  primarySource: 'test',
  publishedAt: new Date().toISOString(),
  relevance: 0.9,
};

const row: CountryExposure = {
  iso2: 'DE',
  name: 'Germany',
  region: 'Europe',
  lon: 10.5,
  lat: 51.2,
  eventCount: 2,
  highCount: 2,
  criticalCount: 0,
  corroboratedCount: 1,
  weightedSeverity: 1.5,
  severityScore: 0.31,
  relevanceScore: 0.9,
  portfolioWeight: 0.4,
  marketSymbol: 'DAX',
  marketChangePct: -1.2,
  exposureScore: 0.42,
  topChannels: [{ channel: 'Energy', count: 2 }],
  drivers: ['2 events', '40.0% of portfolio'],
};

const signal: Signal = {
  event,
  score: 1.2,
  reasons: ['high severity', '3 independent sources', '40.0% portfolio overlap'],
  affected: [{ iso2: 'DE', name: 'Germany', portfolioWeight: 0.4 }],
};

const scenario: Scenario = {
  id: 'energy',
  label: 'Energy shock',
  description: 'Oil, gas and power events that can reprice energy inputs.',
  status: 'observed',
  matched: [event],
  matchedCount: 1,
  intensity: 0.5,
  affected: [row],
  portfolioExposure: 0.4,
  drivers: ['1 matching event', '40.0% portfolio overlap'],
  caveat: 'Observed event pressure only — not a probability or recommendation.',
};

describe('workbench components render without a browser', () => {  it('renders the exposure table with its evidence and disclaimer', () => {
    const html = renderToStaticMarkup(
      <ExposureTable rows={[row]} selectedIso="DE" onSelect={() => {}} portfolioCountries={1} />,
    );
    expect(html).toContain('Germany');
    expect(html).toContain('40.0%');
    expect(html).toContain('Descriptive only');
  });

  it('renders a ranked signal with its reasons', () => {
    const html = renderToStaticMarkup(
      <SignalBoard signals={[signal]} onSelect={() => {}} onFocusCountry={() => {}} />,
    );
    expect(html).toContain('Pipeline halt');
    expect(html).toContain('3 independent sources');
  });

  it('renders a scenario with its caveat, not just a score', () => {
    const html = renderToStaticMarkup(
      <ScenarioBoard scenarios={[scenario]} onFocusCountry={() => {}} />,
    );
    expect(html).toContain('Energy shock');
    expect(html).toContain('1 matching event');
    expect(html).toContain('not a probability');
  });

  it('renders explicit empty states', () => {
    expect(renderToStaticMarkup(<SignalBoard signals={[]} onSelect={() => {}} />))
      .toContain('does not invent signals');
    expect(renderToStaticMarkup(
      <ExposureTable rows={[]} selectedIso={null} onSelect={() => {}} />,
    )).toContain('No country matches');
  });

  it('renders the analysis rail in Brief mode', () => {
    const state: InvestorEyeState = {
      generatedAt: new Date().toISOString(),
      windowHours: 24,
      events: [event],
      countries: [{
        iso2: 'DE', name: 'Germany', region: 'Europe', lon: 10.5, lat: 51.2,
        eventCount: 1, markets: [],
      }],
      markets: [],
      status: { provenance: 'LIVE', updatedAt: new Date().toISOString(), label: 'LIVE', sources: [] },
    };
    const props = {
      state, loading: false, unavailable: false, hours: 24,
      rows: [row], signals: [signal], scenarios: [scenario],
      portfolioCountries: 1, radiusKm: 500, radiusEventCount: 1,
      maritime: null, maritimeLoading: false,
      ais: null, aisLoading: false,
      satellites: null, satellitePositions: [], flights: null, focus: null,
      globeBrightness: 'standard' as const, onGlobeBrightness: () => {},
      onSelectCountry: () => {}, onSelectEvent: () => {}, onOpenEvent: () => {},
      onOpenDossier: () => {},
    };
    const html = renderToStaticMarkup(<AnalysisRail {...props} />);
    expect(html).toContain('Signals');
    expect(html).toContain('Channel scenarios');
  });

  it('renders the layer rail with group solo and the heat control', () => {
    const html = renderToStaticMarkup(
      <LayerStack
        active={ALL_LAYER_IDS.slice(0, 3)}
        onToggle={() => {}}
        available={new Set(ALL_LAYER_IDS)}
      />,
    );
    expect(html).toContain('Layers');
    expect(html).toContain('SOLO');
    expect(html).toContain('Heat intensity');
  });
});
