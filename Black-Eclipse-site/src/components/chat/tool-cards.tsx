"use client";

import { cn } from "@/lib/utils";
import type { ActivityItem } from "@/lib/agent/response-model";
import { isDisplayableToolCard, type ToolCard } from "@/lib/agent/tool-cards";

const KIND_LABEL: Record<ToolCard["kind"], string> = {
  quote: "Quote",
  price_history: "Price history",
  screener: "Screener",
  options_chain: "Options",
  sec_filing: "Filing",
  web_search: "Web search",
  generic: "Tool result",
};

function shortSha(value: string): string {
  return value ? value.slice(0, 12) : "";
}

function StatusMark({ status }: { status: ToolCard["status"] }) {
  const label = status === "stale" ? "STALE" : status === "unavailable" ? "UNAVAILABLE" : "LIVE";
  const tone =
    status === "stale"
      ? "text-amber-500"
      : status === "unavailable"
        ? "text-rose-500"
        : "text-emerald-500";
  return <span className={cn("font-mono text-[9px] uppercase tracking-wide", tone)}>{label}</span>;
}

function Value({ field }: { field: ToolCard["fields"][number] }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-[9px] uppercase tracking-wide text-muted-foreground/70">
        {field.label}
      </div>
      <div className="truncate font-mono text-[12px] text-foreground tabular-nums">
        {field.value}
        {field.unit ? <span className="ml-0.5 text-[9px] text-muted-foreground">{field.unit}</span> : null}
        {typeof field.delta === "number" ? (
          <span
            className={cn(
              "ml-1 text-[9px]",
              field.delta > 0 ? "text-emerald-500" : field.delta < 0 ? "text-rose-500" : "text-muted-foreground",
            )}
          >
            {field.delta > 0 ? "+" : ""}
            {field.delta}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function ToolCardView({ card, compact = false }: { card: ToolCard; compact?: boolean }) {
  return (
    <section
      className={cn(
        "glass-card-subtle min-w-0 rounded-lg border border-border/30 px-3 py-2",
        compact ? "text-[11px]" : "",
      )}
      data-tool-card={card.kind}
    >
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="rounded border border-border/40 px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-wide text-muted-foreground">
          {KIND_LABEL[card.kind]}
        </span>
        <span className="truncate text-[11px] font-medium text-foreground">
          {card.symbol || card.title}
        </span>
        {card.symbol && card.title && card.title !== card.symbol ? (
          <span className="truncate text-[10px] text-muted-foreground">{card.title}</span>
        ) : null}
        <span className="ml-auto">
          <StatusMark status={card.status} />
        </span>
      </header>

      {card.fields.length > 0 && (
        <div className={cn("mt-2 grid gap-x-3 gap-y-1.5", compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-3")}>
          {card.fields.map((field) => (
            <Value key={`${field.label}:${field.value}`} field={field} />
          ))}
        </div>
      )}

      {card.table && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-[10px]">
            <thead>
              <tr className="text-left text-[8px] uppercase tracking-wide text-muted-foreground/70">
                {card.table.columns.map((column) => (
                  <th
                    key={column.key}
                    className={cn(
                      "whitespace-nowrap py-0.5 pr-3 font-normal",
                      column.align === "right" ? "text-right" : column.align === "center" ? "text-center" : "text-left",
                    )}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {card.table.rows.map((row, index) => (
                <tr key={index} className="border-t border-border/20">
                  {card.table!.columns.map((column) => (
                    <td
                      key={column.key}
                      className={cn(
                        "max-w-[180px] truncate py-0.5 pr-3 font-mono tabular-nums",
                        column.align === "right" ? "text-right" : column.align === "center" ? "text-center" : "text-left",
                      )}
                    >
                      {row[column.key] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(card.note || card.source || card.asOf || card.payloadSha256) && (
        <footer className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[8px] text-muted-foreground/70">
          {card.source ? <span>{card.source}</span> : null}
          {card.asOf ? <span>as of {card.asOf}</span> : null}
          {card.payloadSha256 ? <span>sha {shortSha(card.payloadSha256)}</span> : null}
          {card.note ? <span>{card.note}</span> : null}
        </footer>
      )}
    </section>
  );
}

/**
 * Cards for one assistant turn. They come from the persisted activity list, so
 * reopening a thread shows the same payload-derived figures. Generic
 * "tool result" dumps are dropped here (see `isDisplayableToolCard`), so past
 * turns lose them too instead of only new ones.
 */
export function ToolCards({ activities, compact = false }: { activities?: ActivityItem[]; compact?: boolean }) {
  const cards = (activities ?? [])
    .filter((item): item is ActivityItem & { card: ToolCard } => Boolean(item.card) && isDisplayableToolCard(item.card!))
    .slice(0, 6);
  if (cards.length === 0) return null;
  return (
    <div className={cn("mt-2 grid min-w-0 gap-2", compact ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-2")}>
      {cards.map((item) => (
        <ToolCardView key={item.id} card={item.card} compact={compact} />
      ))}
    </div>
  );
}
