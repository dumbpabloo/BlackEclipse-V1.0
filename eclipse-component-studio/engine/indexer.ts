import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as ts from 'typescript';
import type { ComponentSummary, IndexSummary } from '../shared/types';
import { parseCssProfile, type CssProfile } from './css-profile';
import { inferComponentProps } from './component-props';
import { describeComponent } from './library-meta';
import { collectJsxElements, findCvaConfigs, parseSource } from './source';
import { splitClasses } from './class-engine';

export interface ProjectIndex {
  siteRoot: string;
  repoRoot: string;
  summary: IndexSummary;
  css: CssProfile;
  components: ComponentSummary[];
  usageByComponent: Record<string, number>;
  scannedFiles: number;
  packageName: string;
  packageVersion: string;
}

function walk(dir: string, predicate: (file: string) => boolean, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.next-dev' || entry.name.startsWith('.next-')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, acc);
    else if (predicate(full)) acc.push(full);
  }
  return acc;
}

function rel(siteRoot: string, file: string): string {
  return path.relative(siteRoot, file).replace(/\\/g, '/');
}

function tagName(raw: string): string {
  const parts = raw.split('.');
  return parts[parts.length - 1] ?? raw;
}

function isExported(node: ts.Node): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function collectComponentExports(sf: ts.SourceFile): { exports: string[]; componentDefs: Array<{ name: string; line: number }>; hasCva: boolean; slots: string[]; classNameTargets: number } {
  const exportsList = new Set<string>();
  const componentDefs: Array<{ name: string; line: number }> = [];
  const slots: string[] = [];
  let classNameTargets = 0;
  let hasCva = false;
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      if (isExported(node)) exportsList.add(name);
      if (/^[A-Z]/.test(name)) componentDefs.push({ name, line: lineOf(node) });
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      const exported = isExported(node.parent.parent) || isExported(node.parent);
      if (exported) exportsList.add(name);
      if (/^[A-Z]/.test(name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) componentDefs.push({ name, line: lineOf(node) });
      if (node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(sf) === 'cva') hasCva = true;
    }
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const el of node.exportClause.elements) exportsList.add(el.name.text);
    }
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'data-slot' && node.initializer && ts.isStringLiteral(node.initializer)) {
      slots.push(node.initializer.text);
    }
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'className') classNameTargets += 1;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { exports: [...exportsList], componentDefs, hasCva, slots: [...new Set(slots)], classNameTargets };
}

/** Lightweight usage counter: only needs capitalized JSX tag names, not owners/locations. */
function collectUsageTags(sf: ts.SourceFile): string[] {
  const tags: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const raw = opening.tagName.getText(sf);
      if (/^[A-Z]/.test(raw)) tags.push(tagName(raw));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return tags;
}

export function resolveSiteRoot(input: string): string | null {
  const candidate = path.resolve(input);
  const looksLikeSite = (dir: string) => fs.existsSync(path.join(dir, 'src', 'app', 'globals.css')) && fs.existsSync(path.join(dir, 'package.json'));
  if (looksLikeSite(candidate)) return candidate;
  const nested = path.join(candidate, 'Black-Eclipse-site');
  if (looksLikeSite(nested)) return nested;
  const directChild = candidate.endsWith('Black-Eclipse-site') && fs.existsSync(path.join(candidate, 'src', 'app', 'globals.css'));
  return directChild ? candidate : null;
}

export function indexProject(siteRootInput: string): ProjectIndex {
  const startedAt = Date.now();
  const siteRoot = resolveSiteRoot(siteRootInput);
  if (!siteRoot) throw new Error('Not a Black Eclipse checkout: expected Black-Eclipse-site/src/app/globals.css and package.json');
  const repoRoot = path.basename(siteRoot) === 'Black-Eclipse-site' ? path.dirname(siteRoot) : siteRoot;

  const pkg = JSON.parse(fs.readFileSync(path.join(siteRoot, 'package.json'), 'utf8')) as { name?: string; version?: string };
  const cssPath = path.join(siteRoot, 'src', 'app', 'globals.css');
  const cssText = fs.readFileSync(cssPath, 'utf8');
  const css = parseCssProfile(cssText);

  const allTsx = walk(path.join(siteRoot, 'src'), (file) => /\.(tsx|jsx)$/.test(file));
  const usageByComponent: Record<string, number> = {};
  let scannedFiles = 0;
  let editableTargets = 0;
  let cvaComponents = 0;
  const components: ComponentSummary[] = [];
  const componentFacts: Array<{ relative: string; kind: ComponentSummary['kind']; exports: string[]; defs: Array<{ name: string; line: number }>; hasCva: boolean; cvaGroups: ComponentSummary['cvaGroups']; slots: string[]; editable: number; client: boolean; propInfo: Record<string, { props: ComponentSummary['props']; inferred: boolean }> }> = [];

  // One parse per file: count JSX usages everywhere and collect component facts in the
  // same pass, so the heavy owner/location walk only runs for src/components files.
  for (const file of allTsx) {
    const text = fs.readFileSync(file, 'utf8');
    scannedFiles += 1;
    const sf = parseSource(text, file);
    for (const name of collectUsageTags(sf)) usageByComponent[name] = (usageByComponent[name] ?? 0) + 1;

    const relative = rel(siteRoot, file);
    if (!relative.startsWith('src/components/')) continue;
    const info = collectComponentExports(sf);
    const cvas = findCvaConfigs(sf);
    const elements = collectJsxElements(sf);
    let fileEditable = 0;
    for (const el of elements) {
      const attr = el.classNameAttr;
      if (!attr || !attr.initializer) continue;
      if (ts.isStringLiteral(attr.initializer)) fileEditable += 1;
      else if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
        const expr = attr.initializer.expression;
        if (ts.isCallExpression(expr)) {
          const textExpr = expr.getText(sf);
          if (cvas.some((c) => new RegExp(`\\b${c.name}\\b`).test(textExpr))) fileEditable += 1;
          else if (['cn', 'clsx', 'twMerge'].includes(expr.expression.getText(sf).split('.').pop() ?? '') && expr.arguments.some((a) => ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) fileEditable += 1;
        }
      }
    }
    editableTargets += fileEditable;
    if (cvas.length > 0) cvaComponents += 1;
    const dir = relative.split('/')[2] ?? 'other';
    const kind: ComponentSummary['kind'] = dir === 'ui' ? 'primitive' : dir === 'screens' ? 'screen' : dir === 'layout' ? 'layout' : 'other';
    const propInfo: Record<string, { props: ComponentSummary['props']; inferred: boolean }> = {};
    for (const def of info.componentDefs) {
      if (info.exports.includes(def.name)) propInfo[def.name] = inferComponentProps(sf, def.name);
    }
    const firstCva = cvas[0];
    const cvaGroups: ComponentSummary['cvaGroups'] = firstCva
      ? Object.entries(firstCva.groups).map(([name, values]) => ({ name, values: Object.keys(values).length }))
      : [];
    componentFacts.push({
      relative,
      kind,
      exports: info.exports,
      defs: info.componentDefs,
      hasCva: info.hasCva,
      cvaGroups,
      slots: info.slots,
      editable: fileEditable,
      client: /^\s*['"]use client['"]/.test(text),
      propInfo,
    });
  }

  for (const fact of componentFacts) {
    for (const def of fact.defs) {
      if (!fact.exports.includes(def.name)) continue;
      components.push({
        name: def.name,
        file: fact.relative,
        line: def.line,
        exports: fact.exports,
        kind: fact.kind,
        usageCount: usageByComponent[def.name] ?? 0,
        hasCva: fact.hasCva,
        slots: fact.slots,
        editableTargets: fact.editable,
        client: fact.client,
        props: fact.propInfo[def.name]?.props ?? [],
        propsInferred: fact.propInfo[def.name]?.inferred ?? false,
        description: describeComponent({ name: def.name, kind: fact.kind, file: fact.relative, slot: fact.slots[0] }),
        cvaGroups: fact.cvaGroups,
      });
    }
  }

  components.sort((a, b) => b.usageCount - a.usageCount || a.name.localeCompare(b.name));
  // Several screens define their own component with the same display name. Keep those
  // real entries in `components`, but present one highest-usage row per name in topComponents.
  const seenTop = new Set<string>();
  const topComponents: ComponentSummary[] = [];
  for (const component of components) {
    if (seenTop.has(component.name)) continue;
    seenTop.add(component.name);
    topComponents.push(component);
    if (topComponents.length >= 80) break;
  }

  let baseRevision = 'no-git';
  const git = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' });
  if (git.status === 0 && git.stdout.trim()) baseRevision = git.stdout.trim();

  const hash = crypto.createHash('sha1');
  hash.update(pkg.version ?? '');
  hash.update(baseRevision);
  hash.update(cssText);
  for (const file of allTsx.sort()) {
    const stat = fs.statSync(file);
    hash.update(`${rel(siteRoot, file)}:${stat.size}:${Math.round(stat.mtimeMs)}`);
  }
  const fingerprint = hash.digest('hex').slice(0, 12);
  const indexedAt = new Date().toISOString();

  const summary: IndexSummary = {
    root: siteRoot,
    fingerprint,
    baseRevision,
    indexedAt,
    filesParsed: allTsx.length,
    tsxFiles: allTsx.filter((f) => f.endsWith('.tsx')).length,
    guiFiles: allTsx.length,
    editableTargets,
    cvaComponents,
    components: components.length,
    primitives: components.filter((c) => c.kind === 'primitive').length,
    tokenCount: css.tokens.length,
    recipeCount: css.recipes.length,
    colorTokens: css.colorTokens,
    tokens: css.tokens,
    recipes: css.recipes,
    spacingPx: css.spacingPx,
    radiusPx: css.radiusPx,
    topComponents,
    indexMs: Date.now() - startedAt,
  };

  return {
    siteRoot,
    repoRoot,
    summary,
    css,
    components,
    usageByComponent,
    scannedFiles,
    packageName: pkg.name ?? 'black-eclipse',
    packageVersion: pkg.version ?? '0.0.0',
  };
}

export function readProjectFile(index: ProjectIndex, relativeFile: string): string | null {
  const normalized = relativeFile.replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(index.siteRoot, normalized);
  const rootWithSep = path.resolve(index.siteRoot) + path.sep;
  if (!full.startsWith(rootWithSep)) return null;
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
  return fs.readFileSync(full, 'utf8');
}

export function usageForComponent(index: ProjectIndex, name: string | null): number {
  if (!name) return 0;
  return index.usageByComponent[name] ?? 0;
}

/** Resolve the file-level component name used for the handoff's scope line. */
export { tagName as normalizeJsxTagName, splitClasses as splitClassText };
