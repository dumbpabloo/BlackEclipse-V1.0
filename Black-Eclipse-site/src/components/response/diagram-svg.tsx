'use client';

// Shared SVG painter for `diagram` and `node_graph`. It only draws geometry the
// layout adapter measured/verified — it never guesses label positions.

import { DIAGRAM_FONT_FAMILY, DIAGRAM_TEXT } from '@/lib/response/diagram-text';
import type { DiagramLayout, DiagramLegendEntry, LaidOutNode } from '@/lib/response/diagram-layout';
import type { DiagramNode } from '@/lib/response/contract';
import { cn } from '@/lib/utils';

const NODE_TONE: Record<DiagramNode['tone'], { fill: string; stroke: string; text: string }> = {
  neutral: { fill: 'rgba(148,163,184,0.10)', stroke: 'rgba(148,163,184,0.45)', text: 'currentColor' },
  info: { fill: 'rgba(96,165,250,0.12)', stroke: 'rgba(96,165,250,0.55)', text: 'currentColor' },
  success: { fill: 'rgba(34,197,94,0.12)', stroke: 'rgba(34,197,94,0.55)', text: 'currentColor' },
  warning: { fill: 'rgba(251,191,36,0.12)', stroke: 'rgba(251,191,36,0.55)', text: 'currentColor' },
  danger: { fill: 'rgba(244,63,94,0.12)', stroke: 'rgba(244,63,94,0.55)', text: 'currentColor' },
};

export interface DiagramSvgProps {
  layout: DiagramLayout;
  /** Unique per mounted diagram; keeps arrow marker ids from colliding. */
  markerId: string;
  zoom?: number;
  interactive?: boolean;
  selectedId?: string | null;
  detailIds?: ReadonlySet<string>;
  onSelect?: (id: string) => void;
  onNodeKeyDown?: (event: React.KeyboardEvent<SVGGElement>, id: string) => void;
}

function NodeText({
  node,
  tone,
}: {
  node: LaidOutNode;
  tone: { text: string };
}) {
  const lineHeight = DIAGRAM_TEXT.nodeLineHeight;
  const count = node.lines.length;
  const firstY = node.y + node.height / 2 - ((count - 1) * lineHeight) / 2;
  const x = node.x + node.width / 2;
  return (
    <text
      textAnchor="middle"
      fontSize={DIAGRAM_TEXT.nodeFontSize}
      fill={tone.text}
      style={{ fontFamily: DIAGRAM_FONT_FAMILY }}
    >
      {node.lines.map((line, i) => (
        <tspan key={i} x={x} y={firstY + i * lineHeight} dominantBaseline="middle">
          {line}
        </tspan>
      ))}
    </text>
  );
}

export function DiagramSvg({
  layout,
  markerId,
  zoom = 1,
  interactive = false,
  selectedId = null,
  detailIds,
  onSelect,
  onNodeKeyDown,
}: DiagramSvgProps) {
  const arrowId = `${markerId}-arrow`;
  return (
    <svg
      role={interactive ? 'group' : 'img'}
      viewBox={`0 0 ${Math.max(1, layout.width)} ${Math.max(1, layout.height)}`}
      width={Math.max(1, layout.width * zoom)}
      height={Math.max(1, layout.height * zoom)}
      className="max-w-none"
      style={{ fontFamily: DIAGRAM_FONT_FAMILY }}
    >
      <defs>
        <marker
          id={arrowId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="rgba(148,163,184,0.75)" />
        </marker>
      </defs>

      {layout.edges.map((edge, i) => {
        const active = !selectedId || edge.from === selectedId || edge.to === selectedId;
        return (
          <g key={i} opacity={active ? 1 : 0.4}>
            {edge.path && (
              <path
                d={edge.path}
                fill="none"
                stroke="rgba(148,163,184,0.6)"
                strokeWidth={1.5}
                strokeDasharray={edge.dashed ? '5 4' : undefined}
                markerEnd={`url(#${arrowId})`}
              />
            )}
            {edge.badge && (
              <g>
                <circle cx={edge.badge.x} cy={edge.badge.y} r={9} fill="#0f1115" stroke="rgba(148,163,184,0.55)" strokeWidth={1} />
                <text
                  x={edge.badge.x}
                  y={edge.badge.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={10}
                  fill="#cbd5e1"
                  style={{ fontFamily: DIAGRAM_FONT_FAMILY }}
                >
                  {edge.badge.index}
                </text>
              </g>
            )}
            {edge.labelBox && (
              <g>
                <title>{edge.labelBox.text}</title>
                <rect
                  x={edge.labelBox.x}
                  y={edge.labelBox.y}
                  width={edge.labelBox.width}
                  height={edge.labelBox.height}
                  rx={5}
                  fill="rgba(9,10,12,0.88)"
                  stroke="rgba(148,163,184,0.28)"
                  strokeWidth={1}
                />
                {edge.labelBox.lines.map((line, lineIndex) => {
                  const count = edge.labelBox!.lines.length;
                  const firstY =
                    edge.labelBox!.y + edge.labelBox!.height / 2 -
                    ((count - 1) * DIAGRAM_TEXT.edgeLineHeight) / 2;
                  return (
                    <text
                      key={lineIndex}
                      x={edge.labelBox!.x + edge.labelBox!.width / 2}
                      y={firstY + lineIndex * DIAGRAM_TEXT.edgeLineHeight}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fontSize={DIAGRAM_TEXT.edgeFontSize}
                      fill="#cbd5e1"
                      style={{ fontFamily: DIAGRAM_FONT_FAMILY }}
                    >
                      {line}
                    </text>
                  );
                })}
              </g>
            )}
          </g>
        );
      })}

      {layout.nodes.map((node) => {
        const tone = NODE_TONE[node.tone];
        const active = node.id === selectedId;
        const hasDetail = detailIds?.has(node.id) ?? false;
        const common = {
          fill: tone.fill,
          stroke: tone.stroke,
          strokeWidth: active && interactive ? 2.5 : 1.25,
        };
        if (!interactive) {
          return (
            <g key={node.id}>
              <title>{node.label}</title>
              <rect
                x={node.x}
                y={node.y}
                width={node.width}
                height={node.height}
                rx={10}
                {...common}
              />
              <NodeText node={node} tone={tone} />
            </g>
          );
        }
        return (
          <g
            key={node.id}
            role="button"
            tabIndex={0}
            aria-pressed={active}
            aria-label={node.label + (hasDetail ? ' — has details' : '')}
            style={{ cursor: 'pointer' }}
            className="outline-none focus-visible:opacity-80"
            onClick={() => onSelect?.(node.id)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onNodeKeyDown?.(event, node.id);
                onSelect?.(node.id);
              }
            }}
          >
            <title>{node.label}</title>
            <rect
              x={node.x}
              y={node.y}
              width={node.width}
              height={node.height}
              rx={10}
              {...common}
              className="transition-[stroke-width]"
            />
            <NodeText node={node} tone={tone} />
            {hasDetail && (
              <circle cx={node.x + node.width - 8} cy={node.y + 8} r={2.5} fill="rgba(148,163,184,0.8)" />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** Numbered edge-label list for legend-mode layouts (dense graphs). */
export function DiagramLegend({
  legend,
  className,
}: {
  legend: DiagramLegendEntry[];
  className?: string;
}) {
  if (legend.length === 0) return null;
  return (
    <ol className={cn('mt-2 space-y-1 rounded-lg border border-border/30 bg-white/[0.02] p-2.5 text-[11px] text-muted-foreground', className)}>
      {legend.map((entry) => (
        <li key={entry.index} className="flex gap-2">
          <span className="mt-px inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border/50 font-mono text-[9px] text-foreground/80">
            {entry.index}
          </span>
          <span className="min-w-0 break-words text-foreground/80">
            <span className="text-muted-foreground/70">{entry.fromLabel} → {entry.toLabel}:</span>{' '}
            {entry.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Full text for any label that was ellipsized inside its box. */
export function DiagramLabelNotes({
  layout,
  className,
}: {
  layout: DiagramLayout;
  className?: string;
}) {
  const notes: string[] = [];
  for (const node of layout.nodes) {
    if (node.truncated) notes.push(`Node — ${node.label}`);
  }
  for (const edge of layout.edges) {
    if (edge.labelBox?.truncated && edge.labelBox.text) {
      notes.push(`Edge — ${edge.labelBox.text}`);
    }
  }
  if (notes.length === 0) return null;
  return (
    <details className={cn('mt-2 text-[11px] text-muted-foreground', className)}>
      <summary className="cursor-pointer select-none hover:text-foreground">Full labels</summary>
      <ul className="mt-1 space-y-0.5 break-words">
        {notes.map((note, i) => (
          <li key={i}>{note}</li>
        ))}
      </ul>
    </details>
  );
}
