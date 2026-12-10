"use client";

import type { SignalDiagnostics } from "@/lib/backtest/backtest-client";

/**
 * Why a backtest placed no trades.
 *
 * A valid strategy that never fires is the most common way a broken idea is
 * mistaken for a finished one: the equity line is flat, and nothing says whether
 * the rules lost or never spoke. The engine traces every rule node, so this panel
 * names the conditions that were evaluable and never true instead of reporting a
 * bare zero.
 *
 * It renders nothing when the run never needed the diagnosis (it traded), and it
 * never claims the strategy is bad — only that these conditions did not activate
 * on this data.
 */
export function SignalDiagnosticsPanel({
  diagnostics,
  tradeCount,
}: {
  diagnostics?: SignalDiagnostics;
  tradeCount?: number | null;
}) {
  const diag = diagnostics;
  if (!diag || !diag.consulted) return null;

  const dead = diag.deadConditions ?? [];
  const neverFired = diag.entryBars > 0 && diag.entryFired === 0;
  const firedButNothing = (tradeCount ?? 0) === 0 && diag.entryFired > 0;

  // Nothing to explain: the strategy acted, so the flat stretches are real.
  if (!neverFired && !firedButNothing) return null;

  const sides = Object.entries(diag.sides ?? {}).filter(([name]) =>
    name.startsWith("entry."),
  );

  return (
    <div className="glass-card rounded-2xl p-4">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
        <span
          aria-hidden
          className={neverFired ? "text-amber-400" : "text-muted-foreground"}
        >
          {neverFired ? "▲" : "·"}
        </span>
        {neverFired ? "Why it never traded" : "Why it did not fill"}
      </h3>

      {neverFired ? (
        <>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            The entry rule was evaluated on{" "}
            <span className="font-mono text-foreground">{diag.entryBars}</span> bars
            and never fired. This is not a losing strategy — it never opened a
            position. Change the condition or its threshold, then re-run.
          </p>
          {dead.length > 0 && (
            <ul className="mt-2 space-y-1">
              {dead.slice(0, 6).map((item) => (
                <li
                  key={item.path}
                  className="font-mono text-[10px] text-muted-foreground"
                >
                  <span className="text-amber-400">never true</span>{" "}
                  {item.label}{" "}
                  <span className="text-muted-foreground/60">
                    (0/{item.evaluated} bars)
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          The entry rule fired{" "}
          <span className="font-mono text-foreground">{diag.entryFired}</span>{" "}
          times, but no order filled — risk, sizing or execution rejected them.
          Inspect the warnings above before changing the rule.
        </p>
      )}

      {sides.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
          {sides.map(([name, side]) => (
            <div key={name} className="flex items-baseline justify-between gap-2">
              <dt className="font-mono">{name}</dt>
              <dd className="font-mono text-foreground">
                {side.fired}/{side.evaluated}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
