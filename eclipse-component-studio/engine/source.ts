import * as ts from 'typescript';
import { twMerge } from 'tailwind-merge';
import type { EditSpec, IncomingTarget, TargetInfo, TargetSiteInfo } from '../shared/types';
import { applyEditsToClasses, normalizeVariant, removeConflictingClasses, splitClasses, utilityForEdit, type ClassConfig } from './class-engine';
import { RULE_BY_PROPERTY } from './scales';

export interface LiteralDef {
  text: string;
  start: number;
  end: number;
  quote: string;
  line: number;
  column: number;
}

export interface CvaConfig {
  name: string;
  line: number;
  column: number;
  base?: LiteralDef;
  groups: Record<string, Record<string, LiteralDef>>;
  defaults: Record<string, string>;
}

export interface JsxElementRecord {
  tag: string;
  line: number;
  column: number;
  start: number;
  classNameAttr: ts.JsxAttribute | null;
  node: ts.JsxElement | ts.JsxSelfClosingElement;
  componentName: string | null;
  owners: string[];
}

export interface TargetModel {
  info: TargetInfo;
  /** Original source text of the whole file, used to build snippets/diffs. */
  sourceText: string;
}

export interface AppliedSites {
  sites: TargetSiteInfo[];
  previewClassName: string;
  added: string[];
  removed: string[];
  errors: string[];
}

export function lineColumn(sf: ts.SourceFile, pos: number): { line: number; column: number } {
  const lc = sf.getLineAndCharacterOfPosition(pos);
  return { line: lc.line + 1, column: lc.character + 1 };
}

export function parseSource(text: string, fileName = 'source.tsx'): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function literalDef(node: ts.Expression, sf: ts.SourceFile): LiteralDef | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    const start = node.getStart(sf);
    const end = node.getEnd();
    const raw = node.getText(sf);
    const quote = raw[0] ?? '"';
    if (raw.startsWith('`') && raw.includes('${')) return null;
    const { line, column } = lineColumn(sf, start);
    return { text: node.text, start, end, quote, line, column };
  }
  return null;
}

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return null;
}

export function findCvaConfigs(sf: ts.SourceFile): CvaConfig[] {
  const configs: CvaConfig[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
      const call = node.initializer;
      const callee = call.expression.getText(sf);
      if (callee === 'cva' || callee.endsWith('.cva')) {
        const { line, column } = lineColumn(sf, call.getStart(sf));
        const config: CvaConfig = { name: node.name.text, line, column, groups: {}, defaults: {} };
        const baseLiteral = call.arguments[0] ? literalDef(call.arguments[0], sf) : null;
        if (baseLiteral) config.base = baseLiteral;
        const options = call.arguments[1];
        if (options && ts.isObjectLiteralExpression(options)) {
          for (const prop of options.properties) {
            if (!ts.isPropertyAssignment(prop)) continue;
            const key = propertyName(prop.name);
            if (!key || !ts.isObjectLiteralExpression(prop.initializer)) continue;
            if (key === 'variants') {
              for (const groupProp of prop.initializer.properties) {
                if (!ts.isPropertyAssignment(groupProp) || !ts.isObjectLiteralExpression(groupProp.initializer)) continue;
                const groupName = propertyName(groupProp.name);
                if (!groupName) continue;
                const group: Record<string, LiteralDef> = {};
                for (const variantProp of groupProp.initializer.properties) {
                  if (!ts.isPropertyAssignment(variantProp)) continue;
                  const variantName = propertyName(variantProp.name);
                  const def = literalDef(variantProp.initializer, sf);
                  if (variantName && def) group[variantName] = def;
                }
                config.groups[groupName] = group;
              }
            } else if (key === 'defaultVariants') {
              for (const defProp of prop.initializer.properties) {
                if (!ts.isPropertyAssignment(defProp)) continue;
                const variantName = propertyName(defProp.name);
                if (variantName && ts.isStringLiteral(defProp.initializer)) config.defaults[variantName] = defProp.initializer.text;
              }
            }
          }
        }
        configs.push(config);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return configs;
}

function ownerNames(node: ts.Node): string[] {
  const names: string[] = [];
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isFunctionDeclaration(current) && current.name) {
      names.push(current.name.text);
    } else if ((ts.isArrowFunction(current) || ts.isFunctionExpression(current)) && current.parent && ts.isVariableDeclaration(current.parent) && ts.isIdentifier(current.parent.name)) {
      names.push(current.parent.name.text);
    } else if (ts.isMethodDeclaration(current) && current.name) {
      names.push(current.name.getText());
    }
    current = current.parent;
  }
  return names;
}

function classNameAttrOf(opening: ts.JsxOpeningLikeElement): ts.JsxAttribute | null {
  for (const prop of opening.attributes.properties) {
    if (ts.isJsxAttribute(prop) && prop.name.getText() === 'className') return prop;
  }
  return null;
}

export function collectJsxElements(sf: ts.SourceFile): JsxElementRecord[] {
  const records: JsxElementRecord[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const start = opening.getStart(sf);
      const { line, column } = lineColumn(sf, start);
      const owners = ownerNames(node);
      records.push({
        tag: opening.tagName.getText(sf),
        line,
        column,
        start,
        classNameAttr: classNameAttrOf(opening),
        node,
        componentName: owners[0] ?? null,
        owners,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return records;
}

function siteFromLiteral(file: string, kind: TargetSiteInfo['kind'], label: string, def: LiteralDef): TargetSiteInfo {
  // start/end span the CONTENT between the quotes, so replacing [start, end) preserves
  // the original quote style and every surrounding token in the JSX expression.
  const contentStart = def.start + 1;
  const contentEnd = def.end - 1;
  return {
    id: `${file}:${contentStart}:${contentEnd}`,
    label,
    kind,
    classes: splitClasses(def.text),
    text: def.text,
    file,
    start: contentStart,
    end: contentEnd,
    line: def.line,
    column: def.column,
  };
}

function cvaSiteSelection(config: CvaConfig, context: Record<string, string> | null | undefined): { variant?: string; size?: string } {
  const pick = (group: string): string | undefined => {
    const values = config.groups[group];
    if (!values) return undefined;
    const wanted = context?.[group] ?? config.defaults[group];
    if (wanted && values[wanted]) return wanted;
    const fallback = config.defaults[group];
    if (fallback && values[fallback]) return fallback;
    return Object.keys(values)[0];
  };
  return { variant: pick('variant'), size: pick('size') };
}

function whileClassExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

export function parseAnchor(anchor: string): { file: string; line: number; column: number } | null {
  const match = /^(.*):(\d+):(\d+)$/.exec(anchor);
  if (!match) return null;
  return { file: match[1].replace(/\\/g, '/'), line: Number(match[2]), column: Number(match[3]) };
}

export function buildTargetModel(args: {
  file: string;
  text: string;
  anchor: string;
  usageCount: number;
  incoming: IncomingTarget;
}): TargetModel | { error: string } {
  const { file, text, anchor, usageCount, incoming } = args;
  const sf = parseSource(text, file);
  const elements = collectJsxElements(sf);
  const parsed = parseAnchor(anchor);
  if (!parsed) return { error: `Malformed source anchor "${anchor}"` };
  const record = elements.find((el) => el.line === parsed.line && el.column === parsed.column)
    ?? elements.filter((el) => el.line === parsed.line).sort((a, b) => Math.abs(a.column - parsed.column) - Math.abs(b.column - parsed.column))[0];
  if (!record) return { error: `No JSX element found at ${anchor}. The source may have changed; re-index and reload the preview.` };

  const cvaConfigs = findCvaConfigs(sf);
  let sites: TargetSiteInfo[] = [];
  let siteKind: TargetInfo['siteKind'] = 'unsupported';
  let reason: string | undefined;
  let context: TargetInfo['context'] = null;

  const attr = record.classNameAttr;
  if (!attr) {
    reason = 'This element has no className attribute to edit.';
  } else if (!attr.initializer) {
    reason = 'className is a boolean attribute with no value.';
  } else if (ts.isStringLiteral(attr.initializer)) {
    const def = literalDef(attr.initializer, sf);
    if (def) {
      sites = [siteFromLiteral(file, 'literal', 'className literal', def)];
      siteKind = 'literal';
    }
  } else if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
    const expr = whileClassExpression(attr.initializer.expression);
    const exprText = expr.getText(sf);
    const cva = cvaConfigs.find((config) => new RegExp(`\\b${config.name}\\b`).test(exprText));
    if (cva) {
      const selected = cvaSiteSelection(cva, incoming.ecsContext ?? null);
      context = { variant: selected.variant, size: selected.size };
      if (cva.base) sites.push(siteFromLiteral(file, 'cva-base', 'cva base', cva.base));
      if (selected.variant && cva.groups.variant?.[selected.variant]) {
        sites.push(siteFromLiteral(file, 'cva-variant', `variant "${selected.variant}"`, cva.groups.variant[selected.variant]));
      }
      if (selected.size && cva.groups.size?.[selected.size]) {
        sites.push(siteFromLiteral(file, 'cva-size', `size "${selected.size}"`, cva.groups.size[selected.size]));
      }
      if (sites.length > 0) {
        siteKind = 'cva';
      } else {
        reason = `Found ${cva.name}, but its cva() base/variants are not plain string literals.`;
      }
    } else if (ts.isCallExpression(expr) && ['cn', 'clsx', 'twMerge'].includes(expr.expression.getText(sf).split('.').pop() ?? '')) {
      const literals: TargetSiteInfo[] = [];
      expr.arguments.forEach((arg, index) => {
        const def = literalDef(arg, sf);
        if (def) literals.push(siteFromLiteral(file, 'cn-arg', `cn() argument ${index + 1}`, def));
      });
      if (literals.length > 0) {
        sites = literals;
        siteKind = 'cn';
      } else {
        reason = 'className is built from dynamic arguments inside cn(); no literal class string to rewrite safely.';
      }
    } else {
      reason = `className is a dynamic expression (${exprText.slice(0, 60)}${exprText.length > 60 ? '…' : ''}); ECS does not guess where the class belongs.`;
    }
  } else {
    reason = 'className is not a literal or a supported expression.';
  }

  const sourceClasses = sites.length > 0
    ? splitClasses(twMerge(sites.flatMap((site) => site.classes).join(' ')))
    : splitClasses(incoming.classes.join(' '));

  // Prefer the real rendered DOM tag for the inspector badge and guardrails (ButtonPrimitive → button).
  const tag = incoming.tag || record.tag;
  const siteSummary = siteKind === 'cva'
    ? `${record.componentName ?? 'Component'} cva variants${context?.variant ? ` · ${context.variant}` : ''}${context?.size ? ` · ${context.size}` : ''}`
    : siteKind === 'cn'
      ? 'cn() literal arguments'
      : siteKind === 'literal'
        ? 'className literal'
        : 'Not editable';

  const info: TargetInfo = {
    key: `${incoming.instanceId}:${anchor}`,
    instanceId: incoming.instanceId,
    anchor,
    file,
    tag,
    line: record.line,
    column: record.column,
    componentName: record.componentName,
    displayName: incoming.displayName || record.componentName || tag.charAt(0).toUpperCase() + tag.slice(1),
    owners: record.owners,
    siteKind,
    siteSummary,
    editable: sites.length > 0,
    reason,
    context,
    usageCount,
    sourceClasses,
    sites,
  };

  return { info, sourceText: text };
}

/**
 * Apply semantic edits to a target's class sites. Each edit removes conflicting utilities
 * from every site, then adds the generated utility to the last site that held a conflict
 * (or to the base/first site when introducing a new property).
 */
export function applyEditsToSites(originalSites: TargetSiteInfo[], edits: EditSpec[], config: ClassConfig): AppliedSites {
  const sites = originalSites.map((site) => ({ ...site, classes: [...site.classes] }));
  const added: string[] = [];
  const removed: string[] = [];
  const errors: string[] = [];

  for (const edit of edits) {
    const rule = RULE_BY_PROPERTY.get(edit.property);
    if (!rule) {
      errors.push(`Unknown property "${edit.property}"`);
      continue;
    }
    const variant = normalizeVariant(edit.variant);
    let targetSite: TargetSiteInfo | null = null;
    const isCva = sites.some((site) => site.kind === 'cva-base');

    if (isCva) {
      // CVA scope: if the selected variant/size owns the utility, change only that
      // variant/size literal. Base utilities are shared by every variant, so they are
      // touched only when no selected variant/size site contains the conflicting utility.
      const nonBase = sites.filter((site) => site.kind !== 'cva-base');
      let hit: TargetSiteInfo | null = null;
      for (const site of nonBase) {
        const conflict = removeConflictingClasses(rule, variant, site.classes);
        if (conflict.removed.length > 0) {
          removed.push(...conflict.removed);
          site.classes = conflict.kept;
          hit = site;
        }
      }
      if (hit) {
        targetSite = hit;
      } else {
        const baseSite = sites.find((site) => site.kind === 'cva-base');
        if (baseSite) {
          const conflict = removeConflictingClasses(rule, variant, baseSite.classes);
          removed.push(...conflict.removed);
          baseSite.classes = conflict.kept;
          targetSite = baseSite;
        }
      }
    } else {
      for (const site of sites) {
        const conflict = removeConflictingClasses(rule, variant, site.classes);
        if (conflict.removed.length > 0) {
          removed.push(...conflict.removed);
          site.classes = conflict.kept;
          targetSite = site;
        }
      }
    }
    if (edit.value.trim()) {
      try {
        const utility = utilityForEdit(edit, config);
        if (utility) {
          if (!targetSite) targetSite = sites[0] ?? null;
          if (targetSite) {
            targetSite.classes.push(utility);
            added.push(utility);
          }
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  const combined = splitClasses(twMerge(sites.flatMap((site) => site.classes).join(' ')));
  return {
    sites: sites.map((site) => ({ ...site, text: site.classes.join(' ') })),
    previewClassName: combined.join(' '),
    added,
    removed,
    errors,
  };
}

export function previewClassesFor(info: TargetInfo, edits: EditSpec[], config: ClassConfig): string {
  if (!info.editable) return info.sourceClasses.join(' ');
  return applyEditsToSites(info.sites, edits, config).previewClassName;
}

/** Used by unit tests and the indexer: resolve an edit directly against a class list. */
export function applyEditsToClassList(classes: string[], edits: EditSpec[], config: ClassConfig): string {
  return applyEditsToClasses(classes, edits, config).classes.join(' ');
}
