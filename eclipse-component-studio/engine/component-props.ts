import * as ts from 'typescript';
import type { ComponentPropHint } from '../shared/types';

interface RawProp {
  name: string;
  optional: boolean;
  typeText: string;
}

function propName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return null;
}

function resolveMembers(typeNode: ts.TypeNode, sf: ts.SourceFile, seen = new Set<string>()): RawProp[] {
  if (ts.isTypeLiteralNode(typeNode)) {
    return typeNode.members.filter(ts.isPropertySignature).map((member) => ({
      name: propName(member.name) ?? '',
      optional: Boolean(member.questionToken),
      typeText: member.type?.getText(sf) ?? '',
    })).filter((p) => p.name);
  }
  if (ts.isParenthesizedTypeNode(typeNode)) return resolveMembers(typeNode.type, sf, seen);

  if (ts.isIntersectionTypeNode(typeNode)) {
    const merged: RawProp[] = [];
    for (const part of typeNode.types) merged.push(...resolveMembers(part, sf, seen));
    return merged;
  }

  if (ts.isTypeReferenceNode(typeNode)) {
    const name = typeNode.typeName.getText(sf);
    // React's DOM prop helpers and CVA's VariantProps do not describe a closed prop list.
    if (/ComponentProps|HTMLAttributes|SVGAttributes|VariantProps|ButtonPrimitive|ComponentPropsWithoutRef/.test(name)) return [];
    if (seen.has(name)) return [];
    seen.add(name);
    for (const statement of sf.statements) {
      if (ts.isInterfaceDeclaration(statement) && statement.name.text === name) {
        const base = (statement.heritageClauses ?? []).flatMap((clause) => clause.types.flatMap((t) => resolveMembers(t, sf, seen)));
        const own = statement.members.filter(ts.isPropertySignature).map((member) => ({
          name: propName(member.name) ?? '',
          optional: Boolean(member.questionToken),
          typeText: member.type?.getText(sf) ?? '',
        })).filter((p) => p.name);
        return [...base, ...own];
      }
      if (ts.isTypeAliasDeclaration(statement) && statement.name.text === name) {
        return resolveMembers(statement.type, sf, new Set(seen));
      }
    }
    return [];
  }
  return [];
}

function classifyProp(raw: RawProp): ComponentPropHint {
  const text = raw.typeText.trim();
  const clean = text.replace(/^\(+|\)+$/g, '').trim();
  const lower = clean.toLowerCase();

  if (/=>/.test(text) || /^\([^)]*\)\s*=>/.test(text)) return { name: raw.name, optional: raw.optional, hint: 'function' };

  // Array types take priority over literal unions inside object elements, e.g.
  // `{ key: string; align?: 'left' | 'right' }[]` must stay an array prop.
  if (/(\[\]|\bArray<|\bReadonlyArray<|^\[)/.test(clean)) {
    let arrayOf: ComponentPropHint['arrayOf'] = 'object';
    if (/^(?:string|\(string\))(?:\[\]|\s*>)/.test(lower) || /\b(?:Array|ReadonlyArray)<\s*string\s*>/.test(lower)) arrayOf = 'string';
    else if (/^(?:number|\(number\))(?:\[\]|\s*>)/.test(lower) || /\b(?:Array|ReadonlyArray)<\s*number\s*>/.test(lower)) arrayOf = 'number';
    else if (/^(?:boolean|\(boolean\))(?:\[\]|\s*>)/.test(lower) || /\b(?:Array|ReadonlyArray)<\s*boolean\s*>/.test(lower)) arrayOf = 'boolean';
    return { name: raw.name, optional: raw.optional, hint: 'array', arrayOf };
  }

  const parts = clean.split('|').map((part) => part.trim()).filter(Boolean);
  const literalParts = parts.filter((part) => !/^(null|undefined)$/i.test(part));
  const allLiteral = literalParts.length > 0 && literalParts.every((part) => /^(['"]).*\1$/.test(part));
  if (allLiteral) {
    const values = [...new Set(literalParts.map((part) => part.slice(1, -1)))];
    return { name: raw.name, optional: raw.optional, hint: 'enum', values };
  }

  if (/\b(ReactNode|React\.ReactNode|JSX\.Element|ReactElement|React\.ReactElement|React\.ComponentType|ComponentType|ElementType)\b/.test(text)) {
    return { name: raw.name, optional: raw.optional, hint: 'node' };
  }
  const primitiveParts = parts.filter((part) => !/^(null|undefined)$/i.test(part));
  if (primitiveParts.length > 0 && primitiveParts.every((part) => /^(boolean|true|false)$/i.test(part))) {
    return { name: raw.name, optional: raw.optional, hint: 'boolean' };
  }
  if (primitiveParts.length > 0 && primitiveParts.every((part) => /^number$/i.test(part))) {
    return { name: raw.name, optional: raw.optional, hint: 'number' };
  }
  // `EvaluationStatus | string` / `string | null | undefined` behaves as a string prop.
  if (!/[{}[\]]/.test(clean) && primitiveParts.some((part) => /^string$/i.test(part))) {
    return { name: raw.name, optional: raw.optional, hint: 'string' };
  }
  if (raw.name === 'children') return { name: raw.name, optional: raw.optional, hint: 'node' };
  return { name: raw.name, optional: raw.optional, hint: 'unknown' };
}

function findComponentPropsNode(sf: ts.SourceFile, componentName: string): ts.TypeNode | null {
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === componentName) {
      const param = statement.parameters[0];
      return param?.type ?? null;
    }
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.name.text !== componentName) continue;
        if (decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
          return decl.initializer.parameters[0]?.type ?? null;
        }
      }
    }
  }
  return null;
}

/**
 * Infer a prop contract from a component's first parameter type. This is intentionally
 * best-effort: it seeds readable preview props for plain object/interface prop types and
 * returns [] for opaque types (React.ComponentProps, CVA VariantProps, imported generics).
 */
export function inferComponentProps(sf: ts.SourceFile, componentName: string): { props: ComponentPropHint[]; inferred: boolean } {
  const typeNode = findComponentPropsNode(sf, componentName);
  if (!typeNode) return { props: [], inferred: false };
  const raw = resolveMembers(typeNode, sf);
  const unique = new Map<string, RawProp>();
  for (const prop of raw) if (!unique.has(prop.name)) unique.set(prop.name, prop);
  const props = [...unique.values()].map(classifyProp);
  // An empty result for a concrete type literal is still a valid "no props" contract;
  // opaque helper types (ComponentProps, VariantProps) are marked uninferred.
  const concrete = ts.isTypeLiteralNode(typeNode) || ts.isIntersectionTypeNode(typeNode) || ts.isTypeReferenceNode(typeNode);
  const opaque = ts.isTypeReferenceNode(typeNode) && /ComponentProps|HTMLAttributes|SVGAttributes|VariantProps|ButtonPrimitive/.test(typeNode.typeName.getText(sf));
  const inferred = props.some((p) => p.hint !== 'unknown') || (props.length === 0 && concrete && !opaque);
  return { props, inferred };
}
