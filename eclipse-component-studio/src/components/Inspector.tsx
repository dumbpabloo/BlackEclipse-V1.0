import React from 'react';
import { Code, Cube, Info, PaintBucket, Ruler, SlidersHorizontal, TextT, Warning } from '@phosphor-icons/react';
import type { EditSpec, GuardrailIssue, PropertyKey, TargetState, TokenInfo } from '../../shared/types';
import { activeTarget, useStudio } from '../store';
import type { ComputedStyle } from '../types';
import { Badge, EmptyHint, FieldLabel, Section, Segmented, cx } from '../ui/primitives';

function useDraft(external: string, commit: (value: string) => void, delay = 300) {
  const [value, setValue] = React.useState(external);
  const focused = React.useRef(false);
  const commitRef = React.useRef(commit);
  commitRef.current = commit;

  React.useEffect(() => {
    if (!focused.current) setValue(external);
  }, [external]);

  React.useEffect(() => {
    if (!focused.current || value === external) return;
    const timer = window.setTimeout(() => commitRef.current(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, external, delay]);

  return {
    value,
    setValue,
    onFocus: () => {
      focused.current = true;
    },
    onBlur: () => {
      focused.current = false;
      if (value !== external) commitRef.current(value);
    },
  };
}

function NumField({
  label,
  value,
  placeholder,
  unit = 'px',
  disabled,
  title,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder?: string;
  unit?: string | null;
  disabled?: boolean;
  title?: string;
  onCommit: (value: string) => void;
}) {
  const draft = useDraft(value, onCommit);
  return (
    <div className="flex items-center gap-2" title={title}>
      <FieldLabel>{label}</FieldLabel>
      <div className={cx('flex h-8 min-w-0 flex-1 items-center rounded-lg border bg-studio-panel px-2 transition-colors focus-within:border-studio-accent/55', disabled ? 'border-studio-border-soft opacity-50' : 'border-studio-border hover:border-[#323946]')}>
        <input
          type="text"
          inputMode="decimal"
          disabled={disabled}
          value={draft.value}
          placeholder={placeholder ?? '—'}
          onChange={(event) => draft.setValue(event.target.value)}
          onFocus={draft.onFocus}
          onBlur={draft.onBlur}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          className="min-w-0 flex-1 bg-transparent text-right font-mono-ui text-[11px] text-studio-text outline-none placeholder:text-studio-dim/70"
        />
        {unit ? <span className="ml-1 shrink-0 text-[10px] text-studio-dim">{unit}</span> : null}
      </div>
    </div>
  );
}

function TextField({
  label,
  value,
  placeholder,
  disabled,
  title,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  onCommit: (value: string) => void;
}) {
  const draft = useDraft(value, onCommit);
  return (
    <div className="flex items-center gap-2" title={title}>
      <FieldLabel>{label}</FieldLabel>
      <input
        type="text"
        disabled={disabled}
        value={draft.value}
        placeholder={placeholder ?? 'auto'}
        onChange={(event) => draft.setValue(event.target.value)}
        onFocus={draft.onFocus}
        onBlur={draft.onBlur}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className={cx(
          'h-8 min-w-0 flex-1 rounded-lg border bg-studio-panel px-2.5 font-mono-ui text-[11px] text-studio-text outline-none transition-colors placeholder:text-studio-dim/70 focus:border-studio-accent/55',
          disabled ? 'border-studio-border-soft opacity-50' : 'border-studio-border hover:border-[#323946]',
        )}
      />
    </div>
  );
}

function SelectField({
  label,
  value,
  options,
  disabled,
  title,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
  title?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex items-center gap-2" title={title}>
      <FieldLabel>{label}</FieldLabel>
      <select
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cx('studio-select h-8 min-w-0 flex-1 rounded-lg border bg-studio-panel px-2.5 text-[11px] text-studio-text outline-none transition-colors focus:border-studio-accent/55', disabled ? 'border-studio-border-soft opacity-50' : 'border-studio-border hover:border-[#323946]')}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function cssColorToHex(color: string): string {
  if (!color) return '#000000';
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hex) return color.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(color.trim());
  if (short) return `#${short[1].split('').map((c) => c + c).join('')}`;
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color.trim());
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
      return `#${parts.slice(0, 3).map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('')}`;
    }
  }
  return '#000000';
}

function ColorField({
  label,
  tokenValue,
  computedColor,
  tokens,
  disabled,
  onToken,
  onCustom,
}: {
  label: string;
  tokenValue: string;
  computedColor: string;
  tokens: TokenInfo[];
  disabled?: boolean;
  onToken: (name: string) => void;
  onCustom: (hex: string) => void;
}) {
  const activeToken = tokenValue.startsWith('token:') ? tokenValue.slice(6).split('/')[0] : '';
  const hex = tokenValue && !tokenValue.startsWith('token:') ? cssColorToHex(tokenValue) : cssColorToHex(computedColor);
  return (
    <div className="flex items-center gap-2">
      <FieldLabel>{label}</FieldLabel>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <select
          disabled={disabled}
          aria-label={`${label} token`}
          value={activeToken}
          onChange={(event) => {
            if (event.target.value) onToken(event.target.value);
          }}
          className={cx('studio-select h-8 min-w-0 flex-1 rounded-lg border bg-studio-panel px-2.5 text-[11px] text-studio-text outline-none transition-colors focus:border-studio-accent/55', disabled ? 'border-studio-border-soft opacity-50' : 'border-studio-border hover:border-[#323946]')}
        >
          <option value="">{activeToken ? 'Choose token…' : tokenValue ? 'Custom color' : 'Choose token…'}</option>
          {tokens.map((token) => (
            <option key={token.name} value={token.name}>
              {token.label} · {token.name}
            </option>
          ))}
        </select>
        <label className="relative h-8 w-8 shrink-0 cursor-pointer overflow-hidden rounded-lg border border-studio-border bg-studio-panel" title={`Custom color (${hex})`}>
          <input
            type="color"
            disabled={disabled}
            value={hex}
            onChange={(event) => onCustom(event.target.value)}
            className="h-full w-full cursor-pointer"
            aria-label={`${label} custom color`}
          />
        </label>
      </div>
    </div>
  );
}

function IssueList({ issues }: { issues: GuardrailIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {issues.map((issue, index) => {
        const tone = issue.severity === 'error' ? 'red' : issue.severity === 'warning' ? 'amber' : 'blue';
        return (
          <div
            key={`${issue.rule}:${index}`}
            className={cx(
              'flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[10.5px] leading-relaxed',
              tone === 'red' ? 'border-[rgba(255,107,107,0.24)] bg-[rgba(255,107,107,0.07)] text-[#ffc2c2]' : tone === 'amber' ? 'border-[rgba(255,200,87,0.22)] bg-[rgba(255,200,87,0.06)] text-[#ffe1a6]' : 'border-[rgba(114,185,255,0.2)] bg-[rgba(114,185,255,0.06)] text-[#c2e0ff]',
            )}
          >
            {issue.severity === 'info' ? <Info size={13} className="mt-0.5 shrink-0" /> : <Warning size={13} className="mt-0.5 shrink-0" />}
            <span>
              <span className="font-mono-ui text-[9.5px] opacity-70">{issue.rule}</span>
              <span className="block">{issue.message}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

const VARIANT_CHIPS: Array<{ value: string; label: string; title: string }> = [
  { value: '', label: 'Base', title: 'Write the utility in the base state' },
  { value: 'hover', label: 'hover', title: 'Write a hover: variant (real hover also previews it)' },
  { value: 'md', label: 'md', title: 'Write an md: variant (applies at ≥768px; the default 1180px preview shows it)' },
  { value: 'dark', label: 'dark', title: 'Write a dark: variant' },
  { value: 'md:hover', label: 'md:hover', title: 'Write a responsive hover variant' },
];

function DiffView({ diff }: { diff: string }) {
  const lines = diff.split('\n').filter((line) => !line.startsWith('====') && !line.startsWith('--- ') && !line.startsWith('+++ '));
  return (
    <pre className="code-scroll max-h-[340px] rounded-xl border border-studio-border-soft bg-[#0a0c0f] p-3 text-studio-muted">
      {lines.map((line, index) => (
        <div
          key={index}
          className={cx(
            line.startsWith('+') ? 'bg-[rgba(163,255,74,0.08)] text-[#c8f7a2]' : line.startsWith('-') ? 'bg-[rgba(255,107,107,0.08)] text-[#ffb3b3]' : line.startsWith('@@') ? 'text-studio-blue' : '',
          )}
        >
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}

function SnippetBlock({ title, text, tone }: { title: string; text: string; tone: 'before' | 'after' }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[10px] font-medium text-studio-dim">{title}</span>
        <span className={cx('font-mono-ui text-[9.5px]', tone === 'before' ? 'text-studio-dim' : 'text-studio-accent')}>{tone === 'before' ? 'source' : 'generated'}</span>
      </div>
      <pre className={cx('code-scroll max-h-[180px] rounded-xl border p-3', tone === 'before' ? 'border-studio-border-soft bg-[#0a0c0f] text-studio-muted' : 'border-[rgba(163,255,74,0.18)] bg-[rgba(163,255,74,0.04)] text-[#d6f5b8]')}>
        {text || '// no change'}
      </pre>
    </div>
  );
}

function DesignPanel({ target, computed, tokens, disabled }: { target: TargetState; computed: ComputedStyle | undefined; tokens: TokenInfo[]; disabled: boolean }) {
  const variant = useStudio((s) => s.variant);
  const setVariant = useStudio((s) => s.setVariant);
  const editActive = useStudio((s) => s.editActive);
  const info = target.info;

  const editFor = (property: PropertyKey): EditSpec | undefined => target.edits.find((edit) => edit.property === property && (edit.variant ?? '') === variant);
  const commit = (property: PropertyKey) => (value: string) => {
    void editActive(property, value, variant || undefined);
  };

  const num = (property: PropertyKey, computedValue: number | undefined): string => {
    const edit = editFor(property);
    if (edit) return edit.value === '' ? '' : String(Number.parseFloat(edit.value.replace(/px$/, '')));
    if (variant !== '') return '';
    return computedValue == null ? '' : String(Math.round(computedValue * 100) / 100);
  };
  const placeholder = (property: PropertyKey, computedValue: number | undefined): string => {
    if (computedValue == null) return variant ? 'auto' : '—';
    return variant ? `now ${Math.round(computedValue * 100) / 100}` : 'auto';
  };
  const textValue = (property: PropertyKey, computedValue: string | undefined): string => {
    const edit = editFor(property);
    if (edit) return edit.value;
    if (variant !== '') return '';
    return computedValue ?? '';
  };
  const keywordValue = (property: PropertyKey, computedKeyword: string, fallback = ''): string => {
    const edit = editFor(property);
    if (edit) return edit.value;
    return variant !== '' ? '' : computedKeyword || fallback;
  };
  const keywordOptions = (options: Array<{ value: string; label: string }>): Array<{ value: string; label: string }> => {
    if (variant !== '' && !editFor('display') && !editFor('textAlign') && !editFor('fontWeight') && !editFor('boxShadow')) {
      return options;
    }
    return options;
  };

  const glassClass = info.sourceClasses.find((cls) => /^glass-(card|card-subtle|card-strong|drawer|tooltip|button)$/.test(cls));
  const weightOptions = ['400', '500', '600', '700', '800', '900'].map((w) => ({ value: w, label: `${w} · ${{ 400: 'normal', 500: 'medium', 600: 'semibold', 700: 'bold', 800: 'extrabold', 900: 'black' }[w]}` }));
  const weight = editFor('fontWeight')?.value ?? (variant === '' && computed ? String(computed.fontWeight) : '');
  const alignValue = keywordValue('textAlign', computed?.textAlign ?? 'left');
  const displayValue = keywordValue('display', computed?.display ?? 'block');
  const directionValue = keywordValue('flexDirection', computed?.flexDirection === 'column' ? 'col' : computed?.flexDirection === 'column-reverse' ? 'col-reverse' : computed?.flexDirection ?? 'row');
  const itemsValue = keywordValue('alignItems', computed?.alignItems ?? 'stretch');
  const justifyRaw = computed?.justifyContent ?? 'flex-start';
  const justifyMap: Record<string, string> = { 'flex-start': 'start', 'flex-end': 'end', 'space-between': 'between', 'space-around': 'around', 'space-evenly': 'evenly', center: 'center', stretch: 'stretch' };
  const justifyValue = keywordValue('justifyContent', justifyMap[justifyRaw] ?? 'start');
  const wrapValue = keywordValue('flexWrap', computed?.flexWrap ?? 'nowrap');
  const overflowValue = keywordValue('overflow', computed?.overflowX ?? 'visible');

  return (
    <>
      <div className="border-b border-studio-border-soft px-4 py-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[10px] font-medium text-studio-dim">Write utilities at</span>
          {variant ? <span className="font-mono-ui text-[9.5px] text-studio-blue">{variant}: prefix</span> : <span className="font-mono-ui text-[9.5px] text-studio-dim">no prefix</span>}
        </div>
        <div className="flex flex-wrap gap-1">
          {VARIANT_CHIPS.map((chip) => (
            <button
              key={chip.value || 'base'}
              type="button"
              title={chip.title}
              onClick={() => setVariant(chip.value)}
              className={cx(
                'h-6 rounded-md border px-2 font-mono-ui text-[10px] transition-colors',
                variant === chip.value ? 'border-[rgba(163,255,74,0.35)] bg-[rgba(163,255,74,0.12)] text-studio-accent' : 'border-studio-border bg-studio-panel text-studio-muted hover:text-studio-text',
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>
        {variant === 'hover' || variant === 'md:hover' ? (
          <p className="mt-1.5 text-[10px] leading-relaxed text-studio-dim">Hover variants apply while the pointer is over the element. Select Base to edit the resting style.</p>
        ) : null}
      </div>

      <Section title="Spacing" hint="px · blank removes">
        <div className="mb-1 text-[10px] font-medium text-studio-dim">Padding</div>
        <NumField label="All" value={num('padding', computed?.paddingTop)} placeholder={placeholder('padding', computed?.paddingTop)} disabled={disabled} onCommit={commit('padding')} title="p-*" />
        <div className="grid grid-cols-2 gap-2">
          <NumField label="X" value={num('paddingX', computed?.paddingLeft)} placeholder={placeholder('paddingX', computed?.paddingLeft)} disabled={disabled} onCommit={commit('paddingX')} title="px-*" />
          <NumField label="Y" value={num('paddingY', computed?.paddingTop)} placeholder={placeholder('paddingY', computed?.paddingTop)} disabled={disabled} onCommit={commit('paddingY')} title="py-*" />
        </div>
        <div className="mb-1 pt-1.5 text-[10px] font-medium text-studio-dim">Margin</div>
        <div className="grid grid-cols-2 gap-2">
          <NumField label="X" value={num('marginX', computed?.marginLeft)} placeholder={placeholder('marginX', computed?.marginLeft)} disabled={disabled} onCommit={commit('marginX')} title="mx-*" />
          <NumField label="Y" value={num('marginY', computed?.marginTop)} placeholder={placeholder('marginY', computed?.marginTop)} disabled={disabled} onCommit={commit('marginY')} title="my-*" />
        </div>
        <div className="mb-1 pt-1.5 text-[10px] font-medium text-studio-dim">Gap</div>
        <NumField label="All" value={num('gap', computed?.gap)} placeholder={placeholder('gap', computed?.gap)} disabled={disabled} onCommit={commit('gap')} title="gap-*" />
        <div className="grid grid-cols-2 gap-2">
          <NumField label="X" value={num('gapX', computed?.gap)} placeholder={placeholder('gapX', computed?.gap)} disabled={disabled} onCommit={commit('gapX')} title="gap-x-*" />
          <NumField label="Y" value={num('gapY', computed?.rowGap)} placeholder={placeholder('gapY', computed?.rowGap)} disabled={disabled} onCommit={commit('gapY')} title="gap-y-*" />
        </div>
      </Section>

      <Section title="Dimensions" hint="px or keyword">
        <TextField label="Width" value={textValue('width', computed ? `${Math.round(computed.width)}px` : '')} placeholder={variant ? 'auto' : 'auto'} disabled={disabled} onCommit={commit('width')} title="w-*" />
        <TextField label="Height" value={textValue('height', computed ? `${Math.round(computed.height)}px` : '')} placeholder={variant ? 'auto' : 'auto'} disabled={disabled} onCommit={commit('height')} title="h-*" />
        <TextField label="Min width" value={textValue('minWidth', '')} placeholder="0 or 240px" disabled={disabled} onCommit={commit('minWidth')} title="min-w-*" />
        <TextField label="Min height" value={textValue('minHeight', '')} placeholder="0 or 120px" disabled={disabled} onCommit={commit('minHeight')} title="min-h-*" />
      </Section>

      <Section title="Typography" hint={variant ? 'variant context' : 'computed base'}>
        <NumField label="Size" value={num('fontSize', computed?.fontSize)} placeholder={placeholder('fontSize', computed?.fontSize)} disabled={disabled} onCommit={commit('fontSize')} title="text-xs … text-[14px]; below 10px is blocked" />
        <SelectField label="Weight" value={weight} options={[{ value: '', label: 'Keep current' }, ...weightOptions]} disabled={disabled} onChange={(value) => void editActive('fontWeight', value, variant || undefined)} title="font-*" />
        <div className="flex items-center gap-2">
          <FieldLabel>Align</FieldLabel>
          <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded-lg border border-studio-border bg-studio-panel p-0.5">
            {(['left', 'center', 'right', 'justify'] as const).map((value) => (
              <button
                key={value}
                type="button"
                disabled={disabled}
                onClick={() => void editActive('textAlign', value, variant || undefined)}
                className={cx('h-7 flex-1 rounded-md text-[10px] font-medium capitalize transition-colors', alignValue === value ? 'bg-studio-raised text-studio-text' : 'text-studio-muted hover:text-studio-text')}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
        <ColorField label="Color" tokenValue={editFor('textColor')?.value ?? ''} computedColor={computed?.color ?? '#ffffff'} tokens={tokens} disabled={disabled} onToken={(name) => void editActive('textColor', `token:${name}`, variant || undefined)} onCustom={(hex) => void editActive('textColor', hex, variant || undefined)} />
      </Section>

      <Section title="Fill & glass" hint={glassClass ?? 'background'}>
        <ColorField label="Background" tokenValue={editFor('backgroundColor')?.value ?? ''} computedColor={computed?.backgroundColor && computed.backgroundColor !== 'rgba(0, 0, 0, 0)' ? computed.backgroundColor : '#121214'} tokens={tokens} disabled={disabled} onToken={(name) => void editActive('backgroundColor', `token:${name}`, variant || undefined)} onCustom={(hex) => void editActive('backgroundColor', hex, variant || undefined)} />
        {glassClass ? (
          <EmptyHint>
            <span className="font-mono-ui text-studio-muted">{glassClass}</span> owns its tint and blur. Prefer token edits for the recipe; a literal opaque background can hide the frost and is flagged by guardrails.
          </EmptyHint>
        ) : null}
      </Section>

      <Section title="Border & radius" hint="px">
        <div className="grid grid-cols-2 gap-2">
          <NumField label="Width" value={num('borderWidth', computed?.borderTopWidth)} placeholder={placeholder('borderWidth', computed?.borderTopWidth)} disabled={disabled} onCommit={commit('borderWidth')} title="border, border-2, border-[Npx]" />
          <NumField label="Radius" value={num('borderRadius', computed?.borderRadius)} placeholder={placeholder('borderRadius', computed?.borderRadius)} disabled={disabled} onCommit={commit('borderRadius')} title="rounded-*; derived from Eclipse --radius" />
        </div>
        <ColorField label="Border color" tokenValue={editFor('borderColor')?.value ?? ''} computedColor={computed?.borderColor ?? '#2a2a2e'} tokens={tokens} disabled={disabled} onToken={(name) => void editActive('borderColor', `token:${name}`, variant || undefined)} onCustom={(hex) => void editActive('borderColor', hex, variant || undefined)} />
      </Section>

      <Section title="Effects" hint="shadow · opacity">
        <SelectField
          label="Shadow"
          value={editFor('boxShadow')?.value ?? ''}
          options={[
            { value: '', label: 'Keep current' },
            { value: 'none', label: 'None' },
            { value: 'sm', label: 'Small' },
            { value: 'md', label: 'Medium' },
            { value: 'lg', label: 'Large' },
            { value: 'xl', label: 'Extra large' },
            { value: '2xl', label: '2XL' },
          ]}
          disabled={disabled}
          onChange={(value) => void editActive('boxShadow', value, variant || undefined)}
          title="shadow-*; glass-card has its own layered shadow"
        />
        <NumField label="Opacity" value={num('opacity', computed?.opacity)} placeholder={placeholder('opacity', computed?.opacity)} unit="%" disabled={disabled} onCommit={commit('opacity')} title="opacity-[0–100]" />
      </Section>

      <Section title="Layout & alignment" hint="flex · grid">
        <SelectField
          label="Display"
          value={displayValue}
          options={[
            { value: 'block', label: 'Block' },
            { value: 'flex', label: 'Flex' },
            { value: 'inline-flex', label: 'Inline flex' },
            { value: 'grid', label: 'Grid' },
            { value: 'inline-block', label: 'Inline block' },
            { value: 'hidden', label: 'Hidden' },
            { value: 'contents', label: 'Contents' },
          ]}
          disabled={disabled}
          onChange={(value) => void editActive('display', value, variant || undefined)}
          title="display utility"
        />
        <SelectField
          label="Direction"
          value={directionValue}
          options={[
            { value: 'row', label: 'Row' },
            { value: 'row-reverse', label: 'Row reverse' },
            { value: 'col', label: 'Column' },
            { value: 'col-reverse', label: 'Column reverse' },
          ]}
          disabled={disabled}
          onChange={(value) => void editActive('flexDirection', value, variant || undefined)}
          title="flex-direction"
        />
        <SelectField
          label="Align items"
          value={itemsValue}
          options={[
            { value: 'start', label: 'Start' },
            { value: 'center', label: 'Center' },
            { value: 'end', label: 'End' },
            { value: 'stretch', label: 'Stretch' },
            { value: 'baseline', label: 'Baseline' },
          ]}
          disabled={disabled}
          onChange={(value) => void editActive('alignItems', value, variant || undefined)}
          title="items-*"
        />
        <SelectField
          label="Justify"
          value={justifyValue}
          options={[
            { value: 'start', label: 'Start' },
            { value: 'center', label: 'Center' },
            { value: 'end', label: 'End' },
            { value: 'between', label: 'Space between' },
            { value: 'around', label: 'Space around' },
            { value: 'evenly', label: 'Space evenly' },
            { value: 'stretch', label: 'Stretch' },
          ]}
          disabled={disabled}
          onChange={(value) => void editActive('justifyContent', value, variant || undefined)}
          title="justify-*"
        />
        <SelectField
          label="Wrap"
          value={wrapValue}
          options={[
            { value: 'nowrap', label: 'No wrap' },
            { value: 'wrap', label: 'Wrap' },
            { value: 'wrap-reverse', label: 'Wrap reverse' },
          ]}
          disabled={disabled}
          onChange={(value) => void editActive('flexWrap', value, variant || undefined)}
          title="flex-wrap"
        />
        <SelectField
          label="Overflow"
          value={overflowValue}
          options={[
            { value: 'visible', label: 'Visible' },
            { value: 'hidden', label: 'Hidden' },
            { value: 'clip', label: 'Clip' },
            { value: 'auto', label: 'Auto' },
            { value: 'scroll', label: 'Scroll' },
          ]}
          disabled={disabled}
          onChange={(value) => void editActive('overflow', value, variant || undefined)}
          title="overflow-*"
        />
      </Section>
    </>
  );
}

function CodePanel({ target }: { target: TargetState }) {
  const setChangesOpen = useStudio((s) => s.setChangesOpen);
  const session = useStudio((s) => s.session);
  const changed = target.code.sites.some((site) => site.changed);
  const status = session?.handoff.changeSet.status ?? 'clean';
  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[11px] font-medium text-studio-text">Generated change</p>
          <p className="mt-0.5 text-[10.5px] text-studio-dim">{changed ? 'Deterministic AST replacement · preview-only attributes stripped' : 'No edits on this target yet'}</p>
        </div>
        <Badge tone={status === 'blocked' ? 'red' : status === 'needs-review' ? 'amber' : changed ? 'accent' : 'neutral'}>
          {status === 'blocked' ? 'Blocked' : status === 'needs-review' ? 'Needs review' : changed ? 'Ready' : 'Clean'}
        </Badge>
      </div>

      {target.issues.length > 0 ? <IssueList issues={target.issues} /> : null}

      {changed ? (
        <>
          <SnippetBlock title="Before" text={target.code.snippetBefore} tone="before" />
          <SnippetBlock title="After" text={target.code.snippetAfter} tone="after" />
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[10px] font-medium text-studio-dim">Unified diff</span>
              <span className="font-mono-ui text-[9.5px] text-studio-dim">{target.info.file.split('/').pop()}</span>
            </div>
            <DiffView diff={target.code.diff} />
          </div>
          <button
            type="button"
            onClick={() => setChangesOpen(true)}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-studio-border bg-studio-raised text-[11px] font-medium text-studio-text transition-colors hover:border-[rgba(163,255,74,0.3)]"
          >
            <Code size={13} />
            Review full OpenCode handoff
          </button>
        </>
      ) : (
        <>
          <SnippetBlock title="Current source class string" text={target.info.sites.map((site) => `// ${site.label} · line ${site.line}\n${site.text}`).join('\n\n')} tone="before" />
          <EmptyHint>Change a property in the Design tab. The generated snippet, diff and guardrail result appear here.</EmptyHint>
        </>
      )}
    </div>
  );
}

function InspectorEmpty() {
  return (
    <div className="flex h-full flex-col items-center justify-center px-7 text-center">
      <div className="relative mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-studio-border bg-studio-panel">
        <div className="absolute inset-0 rounded-2xl bg-[radial-gradient(circle_at_50%_20%,rgba(163,255,74,0.14),transparent_70%)]" />
        <Cube size={23} className="relative text-studio-muted" />
        <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-studio-accent text-[10px] font-bold text-studio-accent-ink">1</span>
      </div>
      <p className="text-[13px] font-medium text-studio-text">Select a component</p>
      <p className="mt-1.5 max-w-[230px] text-[11px] leading-relaxed text-studio-muted">
        Click anything in the preview, or pick a layer on the left. Real Eclipse components map back to their exact source class string.
      </p>
      <div className="mt-5 w-full space-y-2 text-left">
        {[
          ['Click', 'Select an anchored element. Buttons and cards map to their source definition.'],
          ['Edit', 'Change spacing, size, type, color, radius, shadow or alignment. Preview updates instantly.'],
          ['Hand off', 'Review the diff and guardrail notes, then copy the OpenCode bundle.'],
        ].map(([step, text], index) => (
          <div key={step} className="flex gap-2.5 rounded-xl border border-studio-border-soft bg-studio-panel px-2.5 py-2.5">
            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-studio-border font-mono-ui text-[9px] text-studio-dim">{index + 1}</span>
            <div>
              <span className="text-[10.5px] font-medium text-studio-text">{step}</span>
              <span className="mt-0.5 block text-[10px] leading-relaxed text-studio-dim">{text}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Inspector() {
  const session = useStudio((s) => s.session);
  const index = useStudio((s) => s.index);
  const inspectorTab = useStudio((s) => s.inspectorTab);
  const setInspectorTab = useStudio((s) => s.setInspectorTab);
  const computedMap = useStudio((s) => s.computed);
  const resetActive = useStudio((s) => s.resetActive);
  const target = activeTarget(session);

  if (!target) {
    return (
      <aside className="flex w-[338px] shrink-0 flex-col border-l border-studio-border bg-studio-panel">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-studio-border-soft px-4">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-studio-muted">
            <SlidersHorizontal size={13} />
            Inspector
          </span>
        </div>
        <InspectorEmpty />
      </aside>
    );
  }

  const info = target.info;
  const computed = computedMap[info.instanceId];
  const disabled = !info.editable;
  const tokens = index?.colorTokens ?? [];
  const hasEdits = target.edits.length > 0;

  return (
    <aside className="flex w-[338px] shrink-0 flex-col border-l border-studio-border bg-studio-panel">
      {/* Target header */}
      <div className="shrink-0 border-b border-studio-border-soft px-4 pb-3 pt-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-studio-border bg-studio-raised text-studio-accent">
                <Cube size={11} />
              </span>
              <span className="truncate text-[13px] font-semibold text-studio-text">{info.componentName ?? info.tag}</span>
              <Badge tone="neutral">{info.tag}</Badge>
              {info.context ? <Badge tone="blue">{info.context.variant} / {info.context.size}</Badge> : null}
            </div>
            <p className="mt-1.5 truncate font-mono-ui text-[10px] text-studio-muted" title={`${info.file}:${info.line}:${info.column}`}>
              {info.file.replace('src/components/', '')}:{info.line}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Badge tone={disabled ? 'amber' : 'accent'}>{disabled ? 'Not editable' : 'Editable'}</Badge>
            {hasEdits ? <span className="font-mono-ui text-[9.5px] text-studio-accent">{target.edits.length} edit{target.edits.length === 1 ? '' : 's'}</span> : null}
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md border border-studio-border-soft bg-studio-panel px-1.5 py-0.5 text-[10px] text-studio-muted">
            <Code size={10} />
            {info.siteSummary}
          </span>
          <span className="inline-flex items-center gap-1 rounded-md border border-studio-border-soft bg-studio-panel px-1.5 py-0.5 text-[10px] text-studio-muted" title="JSX usages counted across the indexed Eclipse src/ tree">
            <SlidersHorizontal size={10} />
            {info.usageCount > 0 ? `used ${info.usageCount}× in index` : 'usage count unavailable'}
          </span>
          {hasEdits ? (
            <button type="button" onClick={() => void resetActive()} className="ml-auto rounded-md px-1.5 py-0.5 text-[10px] text-studio-dim transition-colors hover:bg-studio-raised hover:text-studio-text" title="Reset all edits on this target">
              Reset
            </button>
          ) : null}
        </div>
      </div>

      {disabled ? (
        <div className="shrink-0 space-y-2 border-b border-studio-border-soft px-4 py-3">
          <IssueList issues={target.issues} />
          <p className="text-[10.5px] leading-relaxed text-studio-dim">The preview still explains what this element is. Editing stays off until the source shape has a literal class string to rewrite.</p>
        </div>
      ) : null}

      {/* Tabs */}
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-studio-border-soft px-3">
        {(['design', 'code'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setInspectorTab(tab)}
            className={cx(
              'relative inline-flex h-10 items-center gap-1.5 px-2.5 text-[11px] font-medium transition-colors',
              inspectorTab === tab ? 'text-studio-text' : 'text-studio-dim hover:text-studio-muted',
            )}
          >
            {tab === 'design' ? <SlidersHorizontal size={12} /> : <Code size={12} />}
            {tab === 'design' ? 'Design' : 'Code'}
            {tab === 'code' && hasEdits ? <span className="h-1.5 w-1.5 rounded-full bg-studio-accent" /> : null}
            {inspectorTab === tab ? <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-studio-accent" /> : null}
          </button>
        ))}
        <span className="ml-auto truncate font-mono-ui text-[9.5px] text-studio-dim">
          {inspectorTab === 'design' ? 'live preview' : `${target.code.sites.filter((s) => s.changed).length} site${target.code.sites.filter((s) => s.changed).length === 1 ? '' : 's'} changed`}
        </span>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {inspectorTab === 'design' ? (
          <>
            {target.issues.some((issue) => issue.severity !== 'info') ? (
              <div className="border-b border-studio-border-soft px-4 py-3">
                <IssueList issues={target.issues.filter((issue) => issue.severity !== 'info')} />
              </div>
            ) : null}
            {disabled ? (
              <div className="space-y-2 p-4 opacity-60">
                <div className="flex items-center gap-2 text-[11px] text-studio-muted">
                  <Ruler size={13} /> Read-only target
                </div>
                <EmptyHint>Design controls unlock for elements whose className is a string literal, cn() literal argument, or cva variant string.</EmptyHint>
              </div>
            ) : (
              <DesignPanel target={target} computed={computed} tokens={tokens} disabled={false} />
            )}
          </>
        ) : (
          <CodePanel target={target} />
        )}
      </div>
    </aside>
  );
}
