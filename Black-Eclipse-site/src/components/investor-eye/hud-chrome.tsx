'use client';

// ── Investor Eye — HUD chrome ────────────────────────────────────────────────
// The visual layer that makes the page read as a geospatial console instead of
// a dashboard: full-bleed scan surface, corner brackets, reticle, edge ticks,
// vertical icon rails, and the floating glass panel frame.
//
// Everything here is presentation. It owns no data and never invents a readout;
// callers pass real counts, targets and coordinates.

import type { LucideIcon } from '@/lib/icons';
import { cn } from '@/lib/utils';

export interface HudRailItem {
  id: string;
  label: string;
  icon: LucideIcon;
  active?: boolean;
  badge?: string | number;
  onClick: () => void;
}

/** Thin vertical icon rail, God's Eye style. */
export function HudIconRail({
  items, side = 'left', className,
}: { items: HudRailItem[]; side?: 'left' | 'right'; className?: string }) {
  return (
    <div
      className={cn(
        'pointer-events-auto flex flex-col gap-1 rounded-xl border border-white/10 bg-[#05080a]/70 p-1 shadow-[0_8px_30px_rgba(0,0,0,0.55)] backdrop-blur-xl',
        className,
      )}
      role="toolbar"
      aria-orientation="vertical"
      aria-label={`${side === 'left' ? 'Map' : 'Analysis'} tools`}
    >
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            onClick={item.onClick}
            title={item.label}
            aria-label={item.label}
            aria-pressed={item.active}
            className={cn(
              'group relative flex h-8 w-8 items-center justify-center rounded-lg border transition-colors cursor-pointer',
              item.active
                ? 'border-primary/45 bg-primary/15 text-primary'
                : 'border-transparent text-muted-foreground/70 hover:border-white/10 hover:bg-white/[0.05] hover:text-foreground',
            )}
          >
            <Icon size={14} />
            {item.badge !== undefined && item.badge !== 0 && (
              <span className="absolute -right-0.5 -top-0.5 rounded-sm bg-primary px-1 font-mono text-[7px] font-bold leading-[10px] text-black">
                {item.badge}
              </span>
            )}
            <span className="pointer-events-none absolute left-full z-50 ml-2 hidden whitespace-nowrap rounded border border-white/10 bg-black/90 px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-widest text-foreground group-hover:block">
              {item.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Floating glass panel frame used by both HUD rails. */
export function HudPanel({
  children, side, className,
}: { children: React.ReactNode; side: 'left' | 'right'; className?: string }) {
  return (
    <div
      className={cn(
        'pointer-events-auto absolute top-[58px] bottom-[138px] z-30 overflow-hidden rounded-xl border border-white/10 bg-[#05080a]/72 shadow-[0_18px_60px_rgba(0,0,0,0.65)] backdrop-blur-2xl',
        side === 'left' ? 'left-[52px] w-[286px]' : 'right-[52px] w-[368px]',
        className,
      )}
    >
      {/* Corner accents keep the panel in the HUD language without a heavy card. */}
      <span className="pointer-events-none absolute left-0 top-0 h-3 w-3 border-l border-t border-primary/45" />
      <span className="pointer-events-none absolute right-0 top-0 h-3 w-3 border-r border-t border-primary/45" />
      <span className="pointer-events-none absolute bottom-0 left-0 h-3 w-3 border-b border-l border-primary/45" />
      <span className="pointer-events-none absolute bottom-0 right-0 h-3 w-3 border-b border-r border-primary/45" />
      {children}
    </div>
  );
}

/**
 * Full-bleed map HUD: vignette, scanlines, corner brackets, centre reticle and
 * edge ticks. All `pointer-events: none` so the globe stays usable underneath.
 */
export function HudOverlay({
  mode, targetLabel, targetCoords, critical, high, scopeKm,
}: {
  mode: '2d' | 'globe';
  targetLabel?: string | null;
  targetCoords?: { lat: number; lon: number } | null;
  critical: number;
  high: number;
  scopeKm: number;
}) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-[3] overflow-hidden">
      <div
        className="absolute inset-0"
        style={{ background: 'radial-gradient(ellipse at center, transparent 38%, rgba(0,0,0,0.58) 100%)' }}
      />
      <div
        className="absolute inset-0 opacity-40"
        style={{
          backgroundImage:
            'linear-gradient(rgba(180,255,66,0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(180,255,66,0.045) 1px, transparent 1px)',
          backgroundSize: '72px 72px',
          maskImage: 'radial-gradient(ellipse at center, black 20%, transparent 78%)',
          WebkitMaskImage: 'radial-gradient(ellipse at center, black 20%, transparent 78%)',
        }}
      />
      <div
        className="absolute inset-0 opacity-[0.16]"
        style={{
          backgroundImage:
            'repeating-linear-gradient(0deg, rgba(255,255,255,0.10) 0px, rgba(255,255,255,0.10) 1px, transparent 1px, transparent 3px)',
        }}
      />

      <span className="absolute left-2 top-2 h-4 w-4 border-l border-t border-primary/40" />
      <span className="absolute right-2 top-2 h-4 w-4 border-r border-t border-primary/40" />
      <span className="absolute bottom-2 left-2 h-4 w-4 border-b border-l border-primary/40" />
      <span className="absolute bottom-2 right-2 h-4 w-4 border-b border-r border-primary/40" />

      {/* Centre reticle: a viewfinder, not a claim that the target is centred. */}
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 opacity-70">
        <div className="relative h-16 w-16">
          <span className="absolute left-1/2 top-0 h-2 w-px -translate-x-1/2 bg-primary/50" />
          <span className="absolute bottom-0 left-1/2 h-2 w-px -translate-x-1/2 bg-primary/50" />
          <span className="absolute left-0 top-1/2 h-px w-2 -translate-y-1/2 bg-primary/50" />
          <span className="absolute right-0 top-1/2 h-px w-2 -translate-y-1/2 bg-primary/50" />
          <span className="absolute left-1/2 top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-primary/25" />
          <span className="absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/70" />
        </div>
      </div>

      {/* Edge ticks: a console frame, deliberately faint. */}
      <div className="absolute left-0 top-1/2 flex -translate-y-1/2 flex-col gap-1.5 pl-1">
        {Array.from({ length: 9 }).map((_, i) => (
          <span key={i} className={cn('h-px bg-primary/30', i % 3 === 0 ? 'w-2.5' : 'w-1.5')} />
        ))}
      </div>
      <div className="absolute right-0 top-1/2 flex -translate-y-1/2 flex-col items-end gap-1.5 pr-1">
        {Array.from({ length: 9 }).map((_, i) => (
          <span key={i} className={cn('h-px bg-primary/30', i % 3 === 0 ? 'w-2.5' : 'w-1.5')} />
        ))}
      </div>

      {/* Corner telemetry. Only real values are printed. */}
      <div className="absolute left-3 top-[62px] font-mono text-[7px] uppercase tracking-[0.18em] text-primary/55">
        <div>{mode === 'globe' ? 'GLOBE · 3D' : 'EQUIRECTANGULAR · 2D'}</div>
        <div className="text-muted-foreground/45">NATURAL EARTH · WGS84</div>
      </div>
      <div className="absolute right-3 top-[62px] text-right font-mono text-[7px] uppercase tracking-[0.18em] text-primary/55">
        <div>{critical} CRITICAL · {high} HIGH</div>
        <div className="text-muted-foreground/45">{scopeKm > 0 ? `SCOPE ${scopeKm} KM` : 'SCOPE OFF'}</div>
      </div>

      {targetLabel && (
        <div className="absolute left-1/2 top-[calc(50%+52px)] -translate-x-1/2 text-center">
          <div className="font-mono text-[8px] uppercase tracking-[0.22em] text-primary/80">{targetLabel}</div>
          {targetCoords && (
            <div className="mt-0.5 font-mono text-[7px] tracking-[0.16em] text-muted-foreground/55">
              {Math.abs(targetCoords.lat).toFixed(2)}°{targetCoords.lat >= 0 ? 'N' : 'S'} ·{' '}
              {Math.abs(targetCoords.lon).toFixed(2)}°{targetCoords.lon >= 0 ? 'E' : 'W'}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
