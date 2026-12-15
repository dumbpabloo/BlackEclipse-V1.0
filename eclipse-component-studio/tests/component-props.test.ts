import { describe, expect, it } from 'vitest';
import { inferComponentProps } from '../engine/component-props';
import { parseSource } from '../engine/source';

const fixture = `
type Tone = "bullish" | "bearish" | "neutral";

interface TileProps {
  label: string;
  value: React.ReactNode;
  tone?: "bullish" | "bearish" | "neutral";
  delta?: number;
  active?: boolean;
  onSelect?: (id: string) => void;
  items?: string[];
  meta?: { nested: true };
}

export function Tile({ label, value, tone, delta, active, onSelect, items, meta }: TileProps) {
  return <div>{label}{value}</div>;
}

export function Pill({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "bullish" | "bearish" | "neutral"; className?: string }) {
  return <span>{children}</span>;
}

export function DomCard(props: React.ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return <div {...props} />;
}

export function Plain(props: { disabled?: boolean; count: number; ratio?: number }) {
  return <div>{props.count}</div>;
}

export function NoProps() { return <div />; }

export function Imported({ tone, data }: { tone: Tone; data: SomeImportedType }) { return <div />; }

export function Unions({
  value,
  status,
  options,
  columns,
}: {
  value: number | null | undefined;
  status: EvaluationStatus | string;
  options: string[];
  columns: { key: string; label: string; align?: 'left' | 'center' | 'right' }[];
}) { return <div />; }
`;

describe('component prop inference', () => {
  const sf = parseSource(fixture, 'src/components/fixture.tsx');

  it('reads an interface prop contract including enums, nodes, functions and arrays', () => {
    const { props, inferred } = inferComponentProps(sf, 'Tile');
    expect(inferred).toBe(true);
    const byName = Object.fromEntries(props.map((p) => [p.name, p]));
    expect(byName.label).toMatchObject({ optional: false, hint: 'string' });
    expect(byName.value).toMatchObject({ optional: false, hint: 'node' });
    expect(byName.tone).toMatchObject({ optional: true, hint: 'enum', values: ['bullish', 'bearish', 'neutral'] });
    expect(byName.delta).toMatchObject({ optional: true, hint: 'number' });
    expect(byName.active).toMatchObject({ optional: true, hint: 'boolean' });
    expect(byName.onSelect).toMatchObject({ optional: true, hint: 'function' });
    expect(byName.items).toMatchObject({ optional: true, hint: 'array' });
    expect(byName.meta).toMatchObject({ optional: true, hint: 'unknown' });
  });

  it('reads a literal prop type, including children and enum', () => {
    const { props, inferred } = inferComponentProps(sf, 'Pill');
    expect(inferred).toBe(true);
    const byName = Object.fromEntries(props.map((p) => [p.name, p]));
    expect(byName.children).toMatchObject({ optional: false, hint: 'node' });
    expect(byName.tone).toMatchObject({ optional: true, hint: 'enum' });
    expect(byName.className).toMatchObject({ optional: true, hint: 'string' });
  });

  it('treats DOM ComponentProps intersections as structural props with a valid contract', () => {
    const { props, inferred } = inferComponentProps(sf, 'DomCard');
    expect(inferred).toBe(true);
    expect(props).toEqual([{ name: 'size', optional: true, hint: 'enum', values: ['default', 'sm'] }]);
  });

  it('classifies required and optional primitives', () => {
    const { props } = inferComponentProps(sf, 'Plain');
    const byName = Object.fromEntries(props.map((p) => [p.name, p]));
    expect(byName.disabled).toMatchObject({ optional: true, hint: 'boolean' });
    expect(byName.count).toMatchObject({ optional: false, hint: 'number' });
    expect(byName.ratio).toMatchObject({ optional: true, hint: 'number' });
  });

  it('resolves nullable primitives, alias-or-string unions and array element kinds', () => {
    const { props } = inferComponentProps(sf, 'Unions');
    const byName = Object.fromEntries(props.map((p) => [p.name, p]));
    expect(byName.value).toMatchObject({ optional: false, hint: 'number' });
    expect(byName.status).toMatchObject({ optional: false, hint: 'string' });
    expect(byName.options).toMatchObject({ optional: false, hint: 'array', arrayOf: 'string' });
    // Object-element arrays with a literal union inside must stay arrays, not enums.
    expect(byName.columns).toMatchObject({ optional: false, hint: 'array', arrayOf: 'object' });
  });

  it('marks open/opaque contracts as uninferred instead of inventing props', () => {
    expect(inferComponentProps(sf, 'NoProps')).toEqual({ props: [], inferred: false });
    const imported = inferComponentProps(sf, 'Imported');
    expect(imported.inferred).toBe(false);
    expect(imported.props).toEqual([
      { name: 'tone', optional: false, hint: 'unknown' },
      { name: 'data', optional: false, hint: 'unknown' },
    ]);
  });
});
