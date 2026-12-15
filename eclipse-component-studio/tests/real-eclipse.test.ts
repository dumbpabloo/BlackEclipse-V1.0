import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { indexProject, type ProjectIndex } from '../engine/indexer';
import { SessionManager } from '../engine/session';
import { collectJsxElements, parseSource } from '../engine/source';

const here = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.resolve(here, '..', '..', 'Black-Eclipse-site');
const hasEclipse = fs.existsSync(path.join(siteRoot, 'src', 'app', 'globals.css'));
let index: ProjectIndex;
let manager: SessionManager;
let files: { homePrimitives: string; button: string; globals: string };
let beforeHashes: Record<string, string>;

function sha(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function anchorOf(relativeFile: string, predicate: (el: ReturnType<typeof collectJsxElements>[number]) => boolean): string {
  const text = fs.readFileSync(path.join(siteRoot, relativeFile), 'utf8');
  const sf = parseSource(text, relativeFile);
  const el = collectJsxElements(sf).find(predicate);
  if (!el) throw new Error(`No matching JSX element in ${relativeFile}`);
  return `${relativeFile}:${el.line}:${el.column}`;
}

describe.skipIf(!hasEclipse)('real Eclipse integration', () => {
  beforeAll(() => {
    files = {
      homePrimitives: path.join(siteRoot, 'src/components/screens/dashboard/home-primitives.tsx'),
      button: path.join(siteRoot, 'src/components/ui/button.tsx'),
      globals: path.join(siteRoot, 'src/app/globals.css'),
    };
    beforeHashes = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, sha(file)]));
    index = indexProject(siteRoot);
    manager = new SessionManager(() => index);
  }, 90_000);

  it('indexes the real Eclipse UI and its design system', () => {
    expect(index.summary.tsxFiles).toBeGreaterThan(650);
    expect(index.summary.components).toBeGreaterThan(300);
    expect(index.summary.editableTargets).toBeGreaterThan(5000);
    expect(index.summary.colorTokens.map((t) => t.name)).toEqual(expect.arrayContaining(['primary', 'foreground', 'muted-foreground', 'border', 'chart-1']));
    expect(index.summary.recipes.map((r) => r.name)).toEqual(expect.arrayContaining(['glass-card', 'glass-card-subtle', 'glass-card-strong', 'glass-drawer', 'glass-tooltip', 'glass-button']));
    expect(index.summary.recipes.every((r) => r.blur.includes('blur(') && r.lightOverride)).toBe(true);
    expect(index.summary.spacingPx).toBeCloseTo(4.32, 2);
    expect(index.summary.radiusPx).toBeCloseTo(9.6, 2);
    expect(index.summary.baseRevision).not.toBe('no-git');
    expect(index.summary.fingerprint).toMatch(/^[a-f0-9]{12}$/);

    const button = index.components.find((c) => c.name === 'Button' && c.file === 'src/components/ui/button.tsx');
    expect(button?.cvaGroups).toEqual([{ name: 'variant', values: 6 }, { name: 'size', values: 8 }]);
    expect(button?.description).toMatch(/Primary, outline/);
    const label = index.components.find((c) => c.name === 'Label' && c.file === 'src/components/ui/label.tsx');
    expect(label?.description).toMatch(/form label/i);
    for (const component of index.components.slice(0, 40)) {
      expect(component.description.length).toBeGreaterThan(10);
      expect(Array.isArray(component.cvaGroups)).toBe(true);
    }
  });

  it('edits the real HomeCard cn() literal and yields a ready, quote-preserving handoff', async () => {
    const homeAnchor = anchorOf('src/components/screens/dashboard/home-primitives.tsx', (el) => el.tag === 'section' && /glass-card/.test(el.classNameAttr?.getText() ?? ''));
    const session = manager.start('surfaces/glass-atelier');
    let state = await manager.select(session.id, {
      anchor: homeAnchor,
      instanceId: 'i1',
      classes: [],
      tag: 'section',
      ecsContext: null,
    });
    const target = state.targets[0];
    expect(target.info.componentName).toBe('HomeCard');
    expect(target.info.siteKind).toBe('cn');
    expect(target.info.editable).toBe(true);
    expect(target.info.sourceClasses).toEqual(expect.arrayContaining(['glass-card', 'p-4', 'md:p-5', 'rounded-3xl']));

    state = await manager.edit(session.id, { property: 'paddingX', value: '24px', variant: 'md' });
    state = await manager.edit(session.id, { property: 'paddingY', value: '20px', variant: 'md' });
    state = await manager.edit(session.id, { property: 'borderRadius', value: '17.28px' });
    const edited = state.targets[0];
    expect(edited.previewClassName).toContain('glass-card');
    expect(edited.previewClassName).toContain('p-4');
    expect(edited.previewClassName).toContain('md:px-[24px]');
    expect(edited.previewClassName).toContain('md:py-[20px]');
    expect(edited.previewClassName).toContain('rounded-2xl');
    expect(edited.previewClassName).not.toMatch(/(^|\s)md:p-5(\s|$)/);
    expect(state.previewCss.length).toBeGreaterThan(1000);
    expect(state.previewCss).toContain('24px');
    expect(state.handoff.changeSet.status).toBe('ready');
    expect(state.handoff.changeSet.files).toHaveLength(1);
    const handoffFile = state.handoff.changeSet.files[0];
    expect(handoffFile.file).toBe('src/components/screens/dashboard/home-primitives.tsx');
    const changedLine = (handoffFile.after.split('\n').find((line) => line.includes('glass-card') && line.includes('md:px-[24px]')) ?? '').trim();
    expect(changedLine.startsWith("'relative flex min-w-0 flex-col overflow-hidden ")).toBe(true);
    expect(changedLine).toContain('glass-card');
    expect(changedLine).toMatch(/\bp-4\b/);
    expect(changedLine).toContain('md:px-[24px]');
    expect(changedLine).toContain('md:py-[20px]');
    expect(changedLine).toContain('rounded-2xl');
    expect(changedLine.endsWith("',")).toBe(true);
    expect(changedLine).not.toContain('md:p-5');
    expect(handoffFile.diff).toContain('md:px-[24px]');
    expect(state.handoff.markdown).toContain('HomeCard · cn() literal arguments');
    expect(state.handoff.markdown).toContain('npx tsc --noEmit');
    expect(state.handoff.markdown).toContain('npm run test');
    expect(state.handoff.markdown).toContain('npm run desktop:refresh');
    expect(state.handoff.markdown).not.toContain('data-ecs-source');
    expect(handoffFile.after).not.toContain('data-ecs-source');
    expect(state.handoff.markdown).not.toContain('PREVIEW FIXTURE');
    expect(edited.issues.filter((i) => i.severity !== 'info')).toEqual([]);

    // Undo / redo round-trip comes from the engine's history, not a UI-local guess.
    const beforeUndo = edited.previewClassName;
    state = await manager.undo(session.id);
    expect(state.targets[0].previewClassName).not.toBe(beforeUndo);
    expect(state.targets[0].edits.some((e) => e.property === 'borderRadius')).toBe(false);
    state = await manager.redo(session.id);
    expect(state.targets[0].previewClassName).toBe(beforeUndo);
    expect(state.canUndo).toBe(true);
  });

  it('edits the real cva Button size + variant strings through context', async () => {
    const buttonAnchor = anchorOf('src/components/ui/button.tsx', (el) => el.tag === 'ButtonPrimitive');
    const session = manager.start('primitives/buttons');
    let state = await manager.select(session.id, {
      anchor: buttonAnchor,
      instanceId: 'b1',
      classes: [],
      tag: 'button',
      ecsContext: { variant: 'outline', size: 'sm' },
    });
    const target = state.targets[0];
    expect(target.info.siteKind).toBe('cva');
    expect(target.info.context).toEqual({ variant: 'outline', size: 'sm' });
    expect(target.info.sites.map((s) => s.kind)).toEqual(['cva-base', 'cva-variant', 'cva-size']);

    state = await manager.edit(session.id, { property: 'borderRadius', value: '7.6px' });
    state = await manager.edit(session.id, { property: 'height', value: '29px' });
    const edited = state.targets[0];
    const changed = edited.code.sites.filter((site) => site.changed);
    // Both properties are owned by the size="sm" literal, so the shared base and the
    // outline variant literal stay byte-for-byte unchanged.
    expect(changed.map((site) => site.label)).toEqual(['size "sm"']);
    const sizeSite = changed[0];
    expect(sizeSite.after).toContain('h-[29px]');
    expect(sizeSite.after).toContain('rounded-md');
    const sizeTokens = sizeSite.after.split(/\s+/);
    expect(sizeTokens).not.toContain('h-7');
    expect(sizeTokens).not.toContain('rounded-lg');
    expect(sizeTokens).toContain('rounded-md');
    // Variant-prefixed utilities such as in-data-[slot=button-group]:rounded-lg are untouched.
    expect(sizeSite.after).toContain('in-data-[slot=button-group]:rounded-lg');
    expect(edited.code.sites.find((site) => site.label === 'cva base')?.after).toBe(target.info.sites[0].text);
    expect(edited.code.sites.find((site) => site.label === 'variant "outline"')?.after).toBe(target.info.sites[1].text);
    expect(edited.previewClassName).toContain('h-[29px]');
    expect(edited.previewClassName).toContain('rounded-md');
    expect(state.handoff.changeSet.status).toBe('ready');
    expect(state.handoff.changeSet.files[0].file).toBe('src/components/ui/button.tsx');
    expect(state.handoff.changeSet.files[0].diff).toContain('h-[29px]');
    expect(state.handoff.changeSet.files[0].after).toContain('sm: "gap-1 px-2.5 text-[0.8rem]');
    expect(state.handoff.changeSet.files[0].after).toContain('rounded-md h-[29px]"');
    expect(state.handoff.changeSet.files[0].after).not.toContain('sm: "h-7 gap-1 rounded-lg');
    expect(state.handoff.markdown).toContain('Button cva variants · outline · sm');
  });

  it('never modifies the Eclipse checkout (hash audit after index, sessions and handoffs)', () => {
    const after = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, sha(file)]));
    expect(after).toEqual(beforeHashes);
  });
});
