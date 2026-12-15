import { describe, expect, it } from 'vitest';
import type { EditSpec, IncomingTarget } from '../shared/types';
import { buildHandoff, compileTarget } from '../engine/codegen';
import type { ClassConfig } from '../engine/class-engine';
import { buildTargetModel, collectJsxElements, parseSource } from '../engine/source';

const config: ClassConfig = { spacingPx: 4.32, radiusPx: 9.6 };

const fixture = `import { cva } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex h-8 items-center rounded-lg bg-primary px-2.5 text-sm font-medium text-primary-foreground",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        outline: "border border-border bg-background text-foreground",
      },
      size: {
        default: "h-8 gap-1.5 px-2.5",
        sm: "h-7 gap-1 px-2.5",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  }
);

export function Button({ variant = "default", size = "default", className, ...props }) {
  return <button className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export function Card({ className }) {
  return (
    <div className={cn("rounded-2xl glass-card p-4 md:p-5", className)}>
      <p className="text-xs text-muted-foreground">Preview fixture</p>
    </div>
  );
}

export function Dynamic({ cls }) {
  return <div className={cls}>Dynamic</div>;
}
`;

function anchorFor(tag: string, index = 0): string {
  const sf = parseSource(fixture, 'src/components/fixture.tsx');
  const matches = collectJsxElements(sf).filter((el) => el.tag === tag);
  const el = matches[index];
  if (!el) throw new Error(`No JSX element <${tag}>[${index}] in fixture`);
  return `src/components/fixture.tsx:${el.line}:${el.column}`;
}

function incoming(tag: string, anchor: string, context?: Record<string, string>, index = 0): IncomingTarget {
  return { anchor, instanceId: `i${index + 1}`, classes: [], tag, ecsContext: context ?? null };
}

function targetFor(tag: string, context?: Record<string, string>, index = 0) {
  const anchor = anchorFor(tag, index);
  const model = buildTargetModel({ file: 'src/components/fixture.tsx', text: fixture, anchor, usageCount: 12, incoming: incoming(tag, anchor, context, index) });
  if ('error' in model) throw new Error(model.error);
  return model;
}

describe('source target resolution', () => {
  it('resolves a cn() literal argument and ignores the dynamic className argument', () => {
    const model = targetFor('div', undefined, 0);
    expect(model.info.siteKind).toBe('cn');
    expect(model.info.editable).toBe(true);
    expect(model.info.sites).toHaveLength(1);
    expect(model.info.sites[0].text).toBe('rounded-2xl glass-card p-4 md:p-5');
    expect(fixture.slice(model.info.sites[0].start, model.info.sites[0].end)).toBe(model.info.sites[0].text);
  });

  it('maps a cva variant/size selection to the right literal strings', () => {
    const model = targetFor('button', { variant: 'outline', size: 'sm' });
    expect(model.info.siteKind).toBe('cva');
    expect(model.info.context).toEqual({ variant: 'outline', size: 'sm' });
    expect(model.info.sites.map((s) => s.kind)).toEqual(['cva-base', 'cva-variant', 'cva-size']);
    expect(model.info.sites[1].text).toBe('border border-border bg-background text-foreground');
    expect(model.info.sites[2].text).toBe('h-7 gap-1 px-2.5');
  });

  it('refuses a dynamic class expression with an actionable reason', () => {
    const model = targetFor('div', undefined, 1);
    expect(model.info.editable).toBe(false);
    expect(model.info.reason).toMatch(/dynamic expression/i);
  });
});

describe('target compilation and handoff', () => {
  it('edits the cva variant string for a color and the size string for height', () => {
    const model = targetFor('button', { variant: 'outline', size: 'sm' });
    const edits: EditSpec[] = [
      { property: 'backgroundColor', value: 'token:muted' },
      { property: 'height', value: '28px' },
    ];
    const state = compileTarget(model.info, edits, fixture, config);
    expect(state.code.sites[1].after).toBe('border border-border text-foreground bg-muted');
    expect(state.code.sites[2].after).toContain('h-[28px]');
    // Editing an outline-variant background must not strip bg-primary from the shared base.
    expect(state.code.sites[0].after).toBe(model.info.sites[0].text);
    expect(state.previewClassName).toContain('bg-muted');
    expect(state.previewClassName).toContain('h-[28px]');
    expect(state.code.diff).toContain(`-        outline: "border border-border bg-background text-foreground",`);
    expect(state.code.diff).toContain(`+        outline: "border border-border text-foreground bg-muted",`);
  });

  it('produces a ready handoff with exact literal replacements and preserved quotes', () => {
    const model = targetFor('div', undefined, 0);
    const edits: EditSpec[] = [
      { property: 'paddingX', value: '24px', variant: 'md' },
      { property: 'paddingY', value: '20px', variant: 'md' },
      { property: 'borderRadius', value: '16px' },
    ];
    const state = compileTarget(model.info, edits, fixture, config);
    expect(state.issues.filter((i) => i.severity !== 'info')).toEqual([]);
    expect(state.previewClassName).toContain('md:px-[24px]');
    expect(state.previewClassName).toContain('md:py-[20px]');
    expect(state.previewClassName).toContain('rounded-[16px]');
    expect(state.previewClassName).not.toContain('md:p-5');

    const handoff = buildHandoff([state], {
      projectName: 'black-eclipse 0.4.40',
      fingerprint: 'abc123',
      baseRevision: 'deadbee',
      indexedAt: '2026-12-14T00:00:00.000Z',
      sourceTexts: { 'src/components/fixture.tsx': fixture },
      config,
    });
    expect(handoff.changeSet.status).toBe('ready');
    expect(handoff.changeSet.files).toHaveLength(1);
    const { before, after, diff } = handoff.changeSet.files[0];
    expect(after).toContain('"glass-card p-4 md:px-[24px] md:py-[20px] rounded-[16px]"');
    expect(after).not.toContain('md:p-5');
    expect(after).not.toContain('data-ecs');
    expect(diff).toContain('md:px-[24px]');
    expect(handoff.markdown).toContain('src/components/fixture.tsx');
    expect(handoff.markdown).toContain('Find this class string:');
    expect(handoff.markdown).toContain('glass-card p-4 md:px-[24px] md:py-[20px] rounded-[16px]');
    expect(handoff.markdown).toContain('npx tsc --noEmit');
    expect(handoff.markdown).toContain('npm run desktop:refresh');
    expect(handoff.markdown).not.toContain('data-ecs-source');
    expect(after).not.toContain('data-ecs-source');
    expect(before).not.toBe(after);
  });

  it('blocks a handoff for a guardrail error such as 9px text', () => {
    const model = targetFor('p', undefined, 0);
    const state = compileTarget(model.info, [{ property: 'fontSize', value: '9px' }], fixture, config);
    expect(state.issues.some((i) => i.rule === 'type/min-size' && i.severity === 'error')).toBe(true);
    const handoff = buildHandoff([state], {
      projectName: 'fixture',
      fingerprint: 'f',
      baseRevision: 'r',
      indexedAt: 'now',
      sourceTexts: { 'src/components/fixture.tsx': fixture },
      config,
    });
    expect(handoff.changeSet.status).toBe('blocked');
    expect(handoff.markdown).toContain('Blocked');
    expect(handoff.markdown).toContain('type/min-size');
  });

  it('returns clean for no edits and never claims file changes', () => {
    const handoff = buildHandoff([], {
      projectName: 'fixture',
      fingerprint: 'f',
      baseRevision: 'r',
      indexedAt: 'now',
      sourceTexts: {},
      config,
    });
    expect(handoff.changeSet.status).toBe('clean');
    expect(handoff.changeSet.files).toHaveLength(0);
    expect(handoff.markdown).toContain('No edits have been made yet');
  });
});
