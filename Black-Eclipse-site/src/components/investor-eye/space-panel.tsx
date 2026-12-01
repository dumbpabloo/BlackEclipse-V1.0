'use client';

// ── Investor Eye — space & air ──────────────────────────────────────────────
// The finance-appropriate half of God's Eye's orbital layer:
//   • live public satellites (comms, navigation, weather, science)
//   • live aircraft sample (air freight / airspace)
//   • a recent NASA GIBS true-colour snapshot of the selected region
//
// Deliberately NOT here: cameras, RF/SDR, cockpit, transit. They are
// surveillance/gimmick surfaces with no priced exposure.

import { useMemo } from 'react';
import { Orbit, Plane } from '@/lib/icons';
import {
  SATELLITE_CATEGORY_COLOR, SATELLITE_CATEGORY_LABEL,
  type SatelliteCategory, type SatellitePayload, type SatellitePosition,
} from '@/lib/investor-eye/satellites';
import type { FlightsPayload } from '@/lib/investor-eye/flights';
import { cn } from '@/lib/utils';

export function SpacePanel({
  satellites, positions, flights, focus, globeBrightness, onGlobeBrightness,
}: {
  satellites: SatellitePayload | null;
  positions: SatellitePosition[];
  flights: FlightsPayload | null;
  focus: { name: string; lon: number; lat: number } | null;
  globeBrightness: 'dim' | 'standard' | 'bright';
  onGlobeBrightness: (level: 'dim' | 'standard' | 'bright') => void;
}) {
  const byCategory = useMemo(() => {
    const counts = new Map<SatelliteCategory, number>();
    for (const p of positions) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [positions]);

  const notable = useMemo(() => {
    const wanted = /ISS|TIANGONG|HUBBLE|LANDSAT|SENTINEL|NOAA|GOES|METOP|TERRA|AQUA|GPS|STARLINK/i;
    return [...positions]
      .filter((p) => wanted.test(p.name))
      .sort((a, b) => (a.category === 'stations' ? -1 : b.category === 'stations' ? 1 : b.altitudeKm - a.altitudeKm))
      .slice(0, 8);
  }, [positions]);

  const airborne = flights?.status === 'ok' ? flights.flights.length : 0;
  const imagerySrc = `/api/investor-eye/imagery?lat=${encodeURIComponent(String(focus?.lat ?? 20))}&lon=${encodeURIComponent(String(focus?.lon ?? 0))}&span=${focus ? 14 : 40}`;

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-1">
        <Kpi label="Satellites" value={String(positions.length)} icon={Orbit} />
        <Kpi label="Aircraft" value={String(airborne)} icon={Plane} />
        <Kpi label="Catalog" value={satellites?.status === 'ok' ? 'LIVE' : '—'} icon={Orbit} />
      </div>

      <div className="flex flex-wrap gap-1">
        {byCategory.map(([cat, count]) => (
          <span
            key={cat}
            className="flex items-center gap-1 rounded border border-white/10 px-1.5 py-0.5 text-[8px] text-muted-foreground"
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: SATELLITE_CATEGORY_COLOR[cat] }} />
            {SATELLITE_CATEGORY_LABEL[cat]} <span className="font-mono text-foreground/75">{count}</span>
          </span>
        ))}
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">
          <span>Globe exposure</span>
          <span className="font-mono text-[7px] font-normal normal-case tracking-normal text-muted-foreground/45">black · no glow</span>
        </div>
        <div className="flex gap-1">
          {(['dim', 'standard', 'bright'] as const).map((level) => (
            <button
              key={level}
              type="button"
              onClick={() => onGlobeBrightness(level)}
              aria-pressed={globeBrightness === level}
              className={cn(
                'flex-1 rounded border px-1.5 py-1 font-mono text-[7.5px] uppercase tracking-wider cursor-pointer',
                globeBrightness === level
                  ? 'border-primary/40 bg-primary/12 text-primary'
                  : 'border-white/10 text-muted-foreground/65 hover:text-foreground',
              )}
            >
              {level}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1 font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">
          Overhead now
        </div>
        <div className="space-y-0.5">
          {notable.map((p) => (
            <div key={`${p.category}:${p.id}`} className="flex items-center gap-1.5 px-1 py-0.5 text-[9px]">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: SATELLITE_CATEGORY_COLOR[p.category] }} />
              <span className="min-w-0 flex-1 truncate text-foreground/85">{p.name}</span>
              <span className="shrink-0 font-mono text-[8px] text-muted-foreground">
                {Math.round(p.altitudeKm).toLocaleString()} km
              </span>
            </div>
          ))}
          {notable.length === 0 && (
            <div className="px-1 py-3 text-[9px] italic text-muted-foreground/55">
              {satellites?.status === 'ok' ? 'Propagating catalogue…' : 'Satellite catalogue unavailable.'}
            </div>
          )}
        </div>
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">
          <span>Airborne sample</span>
          <span className="font-mono text-[7px] font-normal normal-case tracking-normal text-muted-foreground/45">
            {flights?.status === 'ok' ? `${flights.sampledFrom.toLocaleString()} seen` : 'unavailable'}
          </span>
        </div>
        <div className="space-y-0.5">
          {(flights?.flights ?? []).slice(0, 5).map((f) => (
            <div key={f.icao24} className="flex items-center gap-1.5 px-1 py-0.5 text-[9px]">
              <Plane size={8} className="shrink-0 text-muted-foreground/60" />
              <span className="min-w-0 flex-1 truncate text-foreground/85">{f.callsign}</span>
              <span className="shrink-0 font-mono text-[8px] text-muted-foreground">
                {f.altitudeM == null ? '—' : `${Math.round(f.altitudeM / 100) * 100} m`}
              </span>
            </div>
          ))}
          {airborne === 0 && (
            <div className="px-1 py-2 text-[9px] italic text-muted-foreground/55">No aircraft sample available.</div>
          )}
        </div>
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">
          <span>Recent imagery</span>
          <span className="font-mono text-[7px] font-normal normal-case tracking-normal text-muted-foreground/45">
            {focus?.name ?? 'Global'} · NASA GIBS
          </span>
        </div>
        <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-black">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imagerySrc}
            alt={`Recent satellite imagery for ${focus?.name ?? 'the world'}`}
            className="block aspect-[9/6] w-full object-cover opacity-90"
            loading="lazy"
          />
        </div>
        <div className="mt-1 text-[7px] leading-relaxed text-muted-foreground/40">
          VIIRS true colour, ~2-day composite. Clouds are part of the image; this is not a live feed.
        </div>
      </div>

      <div className="border-t border-white/[0.06] pt-1.5 text-[7.5px] leading-relaxed text-muted-foreground/45">
        {satellites?.attribution ?? 'TLEs: CelesTrak.'} {flights?.attribution ?? ''} Imagery: NASA GIBS (public domain).
      </div>
    </div>
  );
}

function Kpi({ label, value, icon: Icon }: { label: string; value: string; icon: typeof Orbit }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-1.5 py-1">
      <div className="flex items-center gap-1 text-[7px] uppercase tracking-widest text-muted-foreground/55">
        <Icon size={8} /> {label}
      </div>
      <div className={cn('mt-0.5 font-mono text-[12px] font-semibold', value === '—' ? 'text-muted-foreground/50' : 'text-foreground')}>{value}</div>
    </div>
  );
}
