import { X } from '@phosphor-icons/react';
import { activeTarget, useStudio } from '../store';
import { cx } from '../ui/primitives';

export function LayersPanel({ onClose }: { onClose?: () => void }) {
  const layers = useStudio((s) => s.layers);
  const session = useStudio((s) => s.session);
  const selectLayer = useStudio((s) => s.selectLayer);
  const active = activeTarget(session);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-studio-border-soft px-3.5">
        <div className="flex items-baseline gap-2">
          <span className="text-[11.5px] font-medium text-studio-text">Layers on canvas</span>
          <span className="font-mono-ui text-[10px] tabular-nums text-studio-dim">{layers.length}</span>
        </div>
        {onClose ? (
          <button type="button" onClick={onClose} aria-label="Close layers" title="Close layers" className="flex h-7 w-7 items-center justify-center rounded-md text-studio-dim hover:bg-studio-raised hover:text-studio-text">
            <X size={13} />
          </button>
        ) : null}
      </div>
      <p className="shrink-0 px-3.5 pt-2.5 text-[10.5px] leading-relaxed text-studio-dim">Anchored elements in the current preview. Click one to select it on the canvas.</p>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto py-2">
        {layers.map((layer) => {
          const selected = Boolean(active && active.info.instanceId === layer.instanceId && active.info.anchor === layer.anchor);
          return (
            <button
              key={layer.instanceId}
              type="button"
              onClick={() => selectLayer(layer.instanceId)}
              className={cx(
                'group flex w-full items-center gap-1.5 border-l-2 py-1 pr-2 text-left transition-colors',
                selected ? 'border-studio-accent bg-studio-raised' : 'border-transparent hover:bg-studio-panel',
              )}
              style={{ paddingLeft: 10 + Math.min(layer.depth, 8) * 11 }}
              title={`${layer.anchor}\n${layer.text}`}
            >
              <span className={cx('h-1 w-1 shrink-0 rounded-full', selected ? 'bg-studio-accent' : layer.slot ? 'bg-studio-blue/70' : 'bg-studio-dim/60')} />
              <span className={cx('min-w-0 max-w-[55%] shrink-0 truncate text-[11px] font-medium', selected ? 'text-studio-text' : 'text-studio-muted')}>{layer.label}</span>
              {layer.text ? <span className="min-w-0 flex-1 truncate text-[10px] text-studio-dim">{layer.text}</span> : null}
            </button>
          );
        })}
        {layers.length === 0 ? (
          <div className="mx-3 mt-2 rounded-lg border border-dashed border-studio-border px-3 py-4 text-[11px] leading-relaxed text-studio-dim">
            No anchored elements yet. If this component needs providers or open state to render, the preview explains what it could not seed.
          </div>
        ) : null}
      </div>
    </div>
  );
}
