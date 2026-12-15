import React from 'react';
import { buildBoxShadow, DEFAULT_BOX_SHADOW, parseBoxShadow, type BoxShadowParts } from '../styles-css';
import { FieldLabel, cx } from '../ui/primitives';

const PRESETS: Array<{ value: string; label: string }> = [
  { value: '', label: 'Keep current' },
  { value: 'none', label: 'None' },
  { value: '2xs', label: '2XS' },
  { value: 'xs', label: 'XS' },
  { value: 'sm', label: 'Small' },
  { value: 'md', label: 'Medium' },
  { value: 'lg', label: 'Large' },
  { value: 'xl', label: 'Extra large' },
  { value: '2xl', label: '2XL' },
  { value: 'custom', label: 'Custom shadow' },
];

const NUMBER_FIELDS: Array<{ key: 'x' | 'y' | 'blur' | 'spread'; label: string; title: string }> = [
  { key: 'x', label: 'X', title: 'Horizontal offset (px)' },
  { key: 'y', label: 'Y', title: 'Vertical offset (px)' },
  { key: 'blur', label: 'Blur', title: 'Blur radius (px)' },
  { key: 'spread', label: 'Spread', title: 'Spread radius (px)' },
];

export function ShadowEditor({
  value,
  computed,
  disabled,
  onCommit,
}: {
  value: string;
  computed?: string;
  disabled?: boolean;
  onCommit: (value: string) => void;
}) {
  const isCustom = Boolean(parseBoxShadow(value));
  const selectValue = isCustom ? 'custom' : value;
  const [parts, setParts] = React.useState<BoxShadowParts>(() => parseBoxShadow(value) ?? parseBoxShadow(computed) ?? DEFAULT_BOX_SHADOW);

  React.useEffect(() => {
    const parsed = parseBoxShadow(value);
    if (parsed) setParts(parsed);
    else if (!value && computed) {
      const fromComputed = parseBoxShadow(computed);
      if (fromComputed) setParts(fromComputed);
    }
  }, [value, computed]);

  const commit = (next: BoxShadowParts) => {
    setParts(next);
    onCommit(buildBoxShadow(next));
  };

  const inputClass = cx(
    'h-7 w-full rounded-md border bg-studio-panel px-1.5 text-right font-mono-ui text-[10.5px] text-studio-text outline-none transition-colors focus:border-studio-accent/55',
    disabled ? 'border-studio-border-soft opacity-50' : 'border-studio-border hover:border-[#323946]',
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2" title="shadow-* presets or a custom CSS box-shadow">
        <FieldLabel>Shadow</FieldLabel>
        <select
          aria-label="Shadow"
          disabled={disabled}
          value={selectValue}
          onChange={(event) => {
            const next = event.target.value;
            if (next === 'custom') commit(parts);
            else if (next) onCommit(next);
          }}
          className={cx(
            'studio-select h-8 min-w-0 flex-1 rounded-lg border bg-studio-panel px-2.5 text-[11px] text-studio-text outline-none transition-colors focus:border-studio-accent/55',
            disabled ? 'border-studio-border-soft opacity-50' : 'border-studio-border hover:border-[#323946]',
          )}
        >
          {PRESETS.map((preset) => (
            <option key={preset.value || 'keep'} value={preset.value}>
              {preset.label}
            </option>
          ))}
        </select>
      </div>

      <div className="rounded-lg border border-studio-border-soft bg-[#0c0e11] px-2 py-2">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[10px] font-medium text-studio-dim">Custom shadow</span>
          <span className="font-mono-ui text-[9.5px] text-studio-dim">x · y · blur · spread</span>
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {NUMBER_FIELDS.map((field) => (
            <label key={field.key} className="block" title={field.title}>
              <span className="mb-0.5 block text-center text-[9.5px] text-studio-dim">{field.label}</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label={`Shadow ${field.label}`}
                disabled={disabled}
                value={String(parts[field.key])}
                onChange={(event) => {
                  const n = Number.parseFloat(event.target.value);
                  setParts((current) => ({ ...current, [field.key]: Number.isFinite(n) ? n : 0 }));
                }}
                onBlur={() => commit(parts)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
                className={inputClass}
              />
            </label>
          ))}
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          <input
            type="color"
            aria-label="Shadow color"
            disabled={disabled}
            value={parts.color}
            onChange={(event) => setParts((current) => ({ ...current, color: event.target.value }))}
            onBlur={() => commit(parts)}
            className="h-7 w-7 shrink-0 cursor-pointer rounded-md border border-studio-border bg-studio-panel"
            title="Shadow color"
          />
          <label className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md border border-studio-border bg-studio-panel px-1.5" title="Shadow color opacity %">
            <input
              type="text"
              inputMode="decimal"
              aria-label="Shadow alpha"
              disabled={disabled}
              value={String(parts.alpha)}
              onChange={(event) => {
                const n = Number.parseFloat(event.target.value);
                setParts((current) => ({ ...current, alpha: Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0 }));
              }}
              onBlur={() => commit(parts)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              className="min-w-0 flex-1 bg-transparent text-right font-mono-ui text-[10.5px] text-studio-text outline-none"
            />
            <span className="text-[9.5px] text-studio-dim">% alpha</span>
          </label>
          <label className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-studio-border bg-studio-panel px-1.5 text-[10px] text-studio-muted" title="Inner shadow">
            <input
              type="checkbox"
              aria-label="Shadow inset"
              disabled={disabled}
              checked={parts.inset}
              onChange={(event) => commit({ ...parts, inset: event.target.checked })}
              className="h-3 w-3 accent-[#a3ff4a]"
            />
            Inset
          </label>
        </div>
      </div>
    </div>
  );
}
