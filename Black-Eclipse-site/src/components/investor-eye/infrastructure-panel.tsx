'use client';

// ── Investor Eye — strategic infrastructure ──────────────────────────────────
// Regional capex context an equity investor can actually use:
//   · datacenter sites (AI/cloud build-out, power demand)
//   · major hydro dams by nameplate output (power supply / drought sensitivity)
//
// Data is a curated ODbL subset of OpenStreetMap; it is context, not a site
// survey, and the attribution stays on the panel.

import { useMemo } from 'react';
import { Database, Zap } from '@/lib/icons';
import {
  INFRASTRUCTURE_ATTRIBUTION, INFRASTRUCTURE_NODES,
} from '@/lib/investor-eye/infrastructure-data';
import {
  CABLE_ATTRIBUTION, CABLE_SYSTEMS, cableLandingCount,
} from '@/lib/investor-eye/cables-data';

export function InfrastructurePanel() {
  const { dams, operators } = useMemo(() => {
    const dams = INFRASTRUCTURE_NODES
      .filter((n) => n.kind === 'dam')
      .sort((a, b) => (b.capacityMw ?? 0) - (a.capacityMw ?? 0));
    const counts = new Map<string, number>();
    for (const node of INFRASTRUCTURE_NODES) {
      if (node.kind !== 'datacenter' || !node.operator) continue;
      counts.set(node.operator, (counts.get(node.operator) ?? 0) + 1);
    }
    const operators = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
    return { dams, operators };
  }, []);
  const dcCount = INFRASTRUCTURE_NODES.filter((n) => n.kind === 'datacenter').length;
  const totalMw = dams.reduce((sum, d) => sum + (d.capacityMw ?? 0), 0);
  const cableCount = CABLE_SYSTEMS.length;
  const landingCount = cableLandingCount();
  const cableOwners = useMemo(() => {
    const counts = new Map<string, number>();
    for (const system of CABLE_SYSTEMS) {
      for (const owner of system.owners) counts.set(owner, (counts.get(owner) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, []);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-1">
        <Kpi label="DC sites" value={String(dcCount)} icon={Database} />
        <Kpi label="Dams" value={String(dams.length)} icon={Zap} />
        <Kpi label="Hydro MW" value={Math.round(totalMw).toLocaleString()} icon={Zap} />
      </div>

      <div>
        <div className="mb-1 font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">
          Top operators by mapped sites
        </div>
        <div className="flex flex-wrap gap-1">
          {operators.map(([name, count]) => (
            <span key={name} className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[8px] text-muted-foreground">
              {name} <span className="font-mono text-foreground/70">{count}</span>
            </span>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1 font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">
          Largest hydro assets
        </div>
        <div className="space-y-0.5">
          {dams.slice(0, 7).map((dam) => (
            <div key={dam.id} className="flex items-center gap-2 px-1 py-0.5 text-[9px]">
              <span className="min-w-0 flex-1 truncate text-foreground/85">{dam.name}</span>
              <span className="shrink-0 font-mono text-[8px] text-muted-foreground">{dam.capacityMw?.toLocaleString()} MW</span>
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1 font-mono text-[8px] font-bold uppercase tracking-[0.16em] text-muted-foreground/60">
          Submarine cables
        </div>
        <div className="mb-1 grid grid-cols-3 gap-1">
          <Mini label="Systems" value={String(cableCount)} />
          <Mini label="Landings" value={String(landingCount)} />
          <Mini label="Top owner" value={cableOwners[0]?.[0] ?? '—'} />
        </div>
        <div className="flex flex-wrap gap-1">
          {cableOwners.map(([name, count]) => (
            <span key={name} className="rounded border border-teal-400/15 bg-teal-400/[0.04] px-1.5 py-0.5 text-[8px] text-muted-foreground">
              {name} <span className="font-mono text-teal-300/80">{count}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="border-t border-white/[0.06] pt-1.5 text-[7.5px] leading-relaxed text-muted-foreground/45">
        {INFRASTRUCTURE_ATTRIBUTION}. {CABLE_ATTRIBUTION} Regional context only, not a site-level survey.
      </div>
    </div>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-white/[0.06] px-1.5 py-0.5">
      <div className="text-[6.5px] uppercase tracking-widest text-muted-foreground/50">{label}</div>
      <div className="truncate font-mono text-[9px] text-foreground/85">{value}</div>
    </div>
  );
}

function Kpi({ label, value, icon: Icon }: { label: string; value: string; icon: typeof Database }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-1.5 py-1">
      <div className="flex items-center gap-1 text-[7px] uppercase tracking-widest text-muted-foreground/55">
        <Icon size={8} /> {label}
      </div>
      <div className="mt-0.5 font-mono text-[11px] font-semibold text-foreground">{value}</div>
    </div>
  );
}
