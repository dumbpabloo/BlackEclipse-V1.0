import { twMerge } from 'tailwind-merge';
import type { EditSpec, PropertyKey } from '../shared/types';
import {
  BG_NON_COLOR_PREFIXES,
  FONT_SIZE_TOKENS,
  FONT_WEIGHTS,
  RULE_BY_PROPERTY,
  SPACING_STEPS,
  TEXT_NON_COLOR,
  formatNumber,
  type UtilityRule,
} from './scales';

export interface ClassConfig {
  spacingPx: number;
  radiusPx: number;
}

export interface ClassToken {
  raw: string;
  variants: string[];
  base: string;
  negative: boolean;
}

export function splitClassToken(raw: string): ClassToken {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ':' && depth === 0) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  const basePart = parts.pop() ?? '';
  const negative = basePart.startsWith('-');
  const base = (negative ? basePart.slice(1) : basePart).replace(/^!/, '').replace(/!$/, '');
  return { raw, variants: parts, base, negative };
}

export function splitClasses(text: string): string[] {
  return text.split(/\s+/).map((s) => s.trim()).filter(Boolean);
}

export function normalizeVariant(variant?: string): string {
  if (!variant) return '';
  return variant
    .split(':')
    .map((part) => part.trim().replace(/:$/, ''))
    .filter(Boolean)
    .join(':');
}

function parsePx(value: string): number | null {
  const match = /^(-?\d+(?:\.\d+)?)(px)?$/i.exec(value.trim());
  if (!match) return null;
  return Number(match[1]);
}

function uniqueSortedSteps(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function isTextColorCandidate(base: string): boolean {
  if (!base.startsWith('text-')) return false;
  const rest = base.slice(5);
  if (!rest) return false;
  if (/^shadow($|-)/.test(rest)) return false;
  if (TEXT_NON_COLOR.has(rest)) return false;
  if (/^\[.*\]$/.test(rest)) {
    const inner = rest.slice(1, -1);
    if (/^-?\d*\.?\d+(px|rem|em|pt|ch|ex|%)$/i.test(inner)) return false;
    if (/^(length|size):/i.test(inner)) return false;
    return true;
  }
  return true;
}

function isFontSizeCandidate(base: string): boolean {
  if (!base.startsWith('text-')) return false;
  const rest = base.slice(5);
  if (!rest) return false;
  if (FONT_SIZE_TOKENS.some(([name]) => rest === name || rest.startsWith(`${name}/`))) return true;
  if (/^\[.*\]$/.test(rest)) {
    const inner = rest.slice(1, -1).split('/')[0];
    if (/^-?\d*\.?\d+(px|rem|em|pt|ch|ex|%)$/i.test(inner)) return true;
    if (/^(length|size):/i.test(inner)) return true;
  }
  return false;
}

const DISPLAY_SET = new Set(['block', 'inline-block', 'inline', 'flex', 'inline-flex', 'grid', 'inline-grid', 'hidden', 'contents']);
const FLEX_DIRECTION_SET = new Set(['flex-row', 'flex-row-reverse', 'flex-col', 'flex-col-reverse']);
const FLEX_WRAP_SET = new Set(['flex-wrap', 'flex-wrap-reverse', 'flex-nowrap']);
const TEXT_ALIGN_SET = new Set(['text-left', 'text-center', 'text-right', 'text-justify', 'text-start', 'text-end']);
const BORDER_STYLE_SET = new Set(['solid', 'dashed', 'dotted', 'double', 'none', 'hidden']);
const BORDER_STYLE_CLASSES = new Set(['border-solid', 'border-dashed', 'border-dotted', 'border-double', 'border-none', 'border-hidden']);
const FONT_FAMILY_CLASSES = new Set(['font-sans', 'font-serif', 'font-mono', 'font-heading']);
const TEXT_TRANSFORM_CLASSES = new Set(['uppercase', 'lowercase', 'capitalize', 'normal-case']);
const LETTER_SPACING_CLASSES = new Set(['tracking-tighter', 'tracking-tight', 'tracking-normal', 'tracking-wide', 'tracking-wider', 'tracking-widest']);
const LINE_HEIGHT_KEYWORDS = new Set(['leading-none', 'leading-tight', 'leading-snug', 'leading-normal', 'leading-relaxed', 'leading-loose']);
const OVERFLOW_SET = new Set(['overflow-visible', 'overflow-hidden', 'overflow-clip', 'overflow-auto', 'overflow-scroll']);
const POSITION_SET = new Set(['static', 'fixed', 'absolute', 'relative', 'sticky']);
const FONT_STYLE_SET = new Set(['italic', 'not-italic']);
const TEXT_DECORATION_SET = new Set(['underline', 'overline', 'line-through', 'no-underline']);

function isBackgroundImageUtility(base: string): boolean {
  if (!base.startsWith('bg-')) return false;
  const rest = base.slice(3);
  if (rest === 'none') return true;
  if (/^(linear|radial|conic|gradient)/.test(rest)) return true;
  if (/^\[.*\]$/.test(rest)) {
    const inner = rest.slice(1, -1);
    if (/^(image|url|linear-gradient|radial-gradient|conic-gradient|repeating-|cross-fade|image-set)/i.test(inner)) return true;
    if (/gradient\(|url\(/i.test(inner)) return true;
  }
  return false;
}

/** Exact conflict groups: setting one property removes only utilities in the same group at the same variant context. */
function conflictGroups(rule: UtilityRule): string[][] {
  switch (rule.property) {
    case 'padding':
      return [['p', 'px', 'py', 'pt', 'pr', 'pb', 'pl']];
    case 'paddingX':
      return [['p', 'px']];
    case 'paddingY':
      return [['p', 'py']];
    case 'paddingTop':
      return [['pt']];
    case 'paddingRight':
      return [['pr']];
    case 'paddingBottom':
      return [['pb']];
    case 'paddingLeft':
      return [['pl']];
    case 'margin':
      return [['m', 'mx', 'my', 'mt', 'mr', 'mb', 'ml']];
    case 'marginX':
      return [['m', 'mx']];
    case 'marginY':
      return [['m', 'my']];
    case 'marginTop':
      return [['mt']];
    case 'marginRight':
      return [['mr']];
    case 'marginBottom':
      return [['mb']];
    case 'marginLeft':
      return [['ml']];
    case 'gap':
      return [['gap', 'gap-x', 'gap-y']];
    case 'gapX':
      return [['gap', 'gap-x']];
    case 'gapY':
      return [['gap', 'gap-y']];
    case 'width':
      return [['w']];
    case 'height':
      return [['h']];
    case 'minWidth':
      return [['min-w']];
    case 'minHeight':
      return [['min-h']];
    case 'maxWidth':
      return [['max-w']];
    case 'maxHeight':
      return [['max-h']];
    case 'top':
      return [['top']];
    case 'right':
      return [['right']];
    case 'bottom':
      return [['bottom']];
    case 'left':
      return [['left']];
    default:
      return [];
  }
}

function removeSpacingPrefix(base: string, prefix: string): boolean {
  return base === prefix || base.startsWith(`${prefix}-`);
}

function shouldRemove(rule: UtilityRule, base: string): boolean {
  const spacing = conflictGroups(rule);
  if (spacing.length > 0) {
    return spacing[0].some((prefix) => removeSpacingPrefix(base, prefix));
  }
  switch (rule.property) {
    case 'fontSize':
      return isFontSizeCandidate(base);
    case 'fontWeight':
      return base.startsWith('font-') && !['font-sans', 'font-serif', 'font-mono', 'font-heading', 'font-stretch'].some((p) => base.startsWith(p));
    case 'fontFamily':
      return FONT_FAMILY_CLASSES.has(base);
    case 'lineHeight':
      return LINE_HEIGHT_KEYWORDS.has(base) || base.startsWith('leading-[');
    case 'letterSpacing':
      return LETTER_SPACING_CLASSES.has(base) || base.startsWith('tracking-[');
    case 'textColor':
      return isTextColorCandidate(base);
    case 'textAlign':
      return TEXT_ALIGN_SET.has(base);
    case 'textTransform':
      return TEXT_TRANSFORM_CLASSES.has(base);
    case 'whiteSpace':
      return base.startsWith('whitespace-');
    case 'backgroundColor':
      if (!base.startsWith('bg-')) return false;
      if (isBackgroundImageUtility(base)) return false;
      const rest = base.slice(3);
      return !BG_NON_COLOR_PREFIXES.some((p) => rest === p || rest.startsWith(p));
    case 'backgroundImage':
      return isBackgroundImageUtility(base);
    case 'borderWidth':
      if (base === 'border') return true;
      return /^border-(0|2|4|8|\[.*(px|rem|em)\])(\/.*)?$/.test(base);
    case 'borderColor': {
      if (base === 'border' || !base.startsWith('border-')) return false;
      const rest = base.slice(7);
      if (BORDER_STYLE_SET.has(rest)) return false;
      if (/^(0|2|4|8|\[.*(px|rem|em)\])(\/.*)?$/.test(rest)) return false;
      if (/^(x|y|t|r|b|l|s|e)(-|$)/.test(rest)) return false;
      return true;
    }
    case 'borderStyle':
      return BORDER_STYLE_CLASSES.has(base);
    case 'borderRadius':
      return base === 'rounded' || base.startsWith('rounded-');
    case 'borderRadiusTop':
      return base === 'rounded-t' || base.startsWith('rounded-t-');
    case 'borderRadiusRight':
      return base === 'rounded-r' || base.startsWith('rounded-r-');
    case 'borderRadiusBottom':
      return base === 'rounded-b' || base.startsWith('rounded-b-');
    case 'borderRadiusLeft':
      return base === 'rounded-l' || base.startsWith('rounded-l-');
    case 'boxShadow':
      return base === 'shadow' || base.startsWith('shadow-');
    case 'textShadow':
      return base === 'text-shadow' || base.startsWith('text-shadow-');
    case 'blur':
      return base === 'blur' || base.startsWith('blur-');
    case 'backdropBlur':
      return base === 'backdrop-blur' || base.startsWith('backdrop-blur-');
    case 'opacity':
      return base === 'opacity' || base.startsWith('opacity-');
    case 'position':
      return POSITION_SET.has(base);
    case 'zIndex':
      return base === 'z' || base.startsWith('z-');
    case 'fontStyle':
      return FONT_STYLE_SET.has(base);
    case 'textDecoration':
      return TEXT_DECORATION_SET.has(base);
    case 'objectFit':
      return base.startsWith('object-');
    case 'overflow':
      return OVERFLOW_SET.has(base);
    case 'display':
      return DISPLAY_SET.has(base);
    case 'flexDirection':
      return FLEX_DIRECTION_SET.has(base);
    case 'alignItems':
      return base.startsWith('items-');
    case 'justifyContent':
      return base.startsWith('justify-');
    case 'flexWrap':
      return FLEX_WRAP_SET.has(base);
    case 'gridTemplateColumns':
      return base.startsWith('grid-cols-');
    case 'maxWidth':
      return removeSpacingPrefix(base, 'max-w');
    case 'maxHeight':
      return removeSpacingPrefix(base, 'max-h');
    default:
      return false;
  }
}

function radiusTokens(config: ClassConfig): Array<[string, number]> {
  const r = config.radiusPx;
  return [
    ['sm', r - 4],
    ['md', r - 2],
    ['lg', r],
    ['xl', r + 4],
    ['2xl', r * 1.8],
    ['3xl', r * 2.2],
    ['4xl', r * 2.6],
  ];
}

function spacingUtility(prefix: string, value: string, negativePrefix: string, config: ClassConfig): string {
  const valueTrim = value.trim();
  if (/^\[.*\]$/.test(valueTrim)) {
    return `${valueTrim.startsWith('-') ? negativePrefix : prefix}${valueTrim}`;
  }
  const px = parsePx(valueTrim);
  if (px == null) throw new Error(`Expected a pixel value for ${prefix}, got "${value}"`);
  if (Math.abs(px) < 0.001) return `${prefix}-0`;
  const step = uniqueSortedSteps(SPACING_STEPS).find((s) => Math.abs(s * config.spacingPx - Math.abs(px)) < 0.05);
  if (step !== undefined) {
    return `${px < 0 ? negativePrefix : prefix}-${formatNumber(step)}`;
  }
  return `${px < 0 ? negativePrefix : prefix}-[${formatNumber(Math.abs(px))}px]`;
}

export function generateUtility(property: PropertyKey, rawValue: string, config: ClassConfig): { base: string; variantless: string } {
  const rule = RULE_BY_PROPERTY.get(property);
  if (!rule) throw new Error(`Unknown property "${property}"`);
  const value = rawValue.trim();
  if (!value) throw new Error(`A value is required for ${rule.label}`);
  let generated = '';
  switch (rule.kind) {
    case 'spacing': {
      generated = spacingUtility(rule.prefix, value, `-${rule.prefix}`, config);
      break;
    }
    case 'size': {
      const keyword = value.toLowerCase();
      if (rule.keywords?.includes(keyword)) {
        generated = keyword === '0' ? `${rule.prefix}-0` : `${rule.prefix}-${keyword}`;
        break;
      }
      if (/^-?\d+(\.\d+)?%$/.test(value)) {
        generated = `${rule.prefix}-[${value}]`;
        break;
      }
      const px = parsePx(value);
      if (px == null) throw new Error(`Use a pixel value or one of: ${rule.keywords?.join(', ')}`);
      if (px === 0) {
        generated = `${rule.prefix}-0`;
        break;
      }
      const step = uniqueSortedSteps(SPACING_STEPS).find((s) => s > 0 && Math.abs(s * config.spacingPx - Math.abs(px)) < 0.05);
      if (step !== undefined && px > 0) generated = `${rule.prefix}-${formatNumber(step)}`;
      else generated = `${rule.prefix}-[${formatNumber(px)}px]`;
      break;
    }
    case 'fontSize': {
      const keyword = value.toLowerCase();
      if (FONT_SIZE_TOKENS.some(([name]) => name === keyword)) {
        generated = `text-${keyword}`;
        break;
      }
      const px = parsePx(value);
      if (px == null) throw new Error('Font size must be a pixel value or a Tailwind size (xs, sm, base, lg, xl, 2xl…)');
      const token = FONT_SIZE_TOKENS.find(([, tokenPx]) => Math.abs(tokenPx - px) < 0.05);
      generated = token ? `text-${token[0]}` : `text-[${formatNumber(px)}px]`;
      break;
    }
    case 'fontWeight': {
      const asNumber = Number(value);
      if (Number.isFinite(asNumber)) {
        const token = FONT_WEIGHTS.find(([, weight]) => weight === asNumber);
        if (!token) throw new Error('Font weight must be 100–900 in steps of 100');
        generated = `font-${token[0]}`;
      } else if (FONT_WEIGHTS.some(([name]) => name === value.toLowerCase())) {
        generated = `font-${value.toLowerCase()}`;
      } else {
        throw new Error('Unknown font weight');
      }
      break;
    }
    case 'lineHeight': {
      const keyword = value.toLowerCase();
      if (rule.keywords?.includes(keyword)) {
        generated = `leading-${keyword}`;
        break;
      }
      const raw = value.replace(/^\[|\]$/g, '');
      if (/^\d*\.?\d+$/.test(raw)) {
        const n = Number(raw);
        // Values under 5 are unitless ratios (1.4); larger values are pixel heights (20 = 20px).
        generated = n > 0 && n < 5 ? `leading-[${raw}]` : `leading-[${raw}px]`;
        break;
      }
      if (/^\d*\.?\d+(px|rem|em)$/i.test(raw)) {
        generated = `leading-[${raw}]`;
        break;
      }
      throw new Error('Line height must be a ratio (1.4), a pixel value (20px), or a keyword (tight, normal, relaxed…)');
    }
    case 'letterSpacing': {
      const keyword = value.toLowerCase();
      if (rule.keywords?.includes(keyword)) {
        generated = `tracking-${keyword}`;
        break;
      }
      const raw = value.replace(/^\[|\]$/g, '');
      if (/^-?\d*\.?\d+px$/i.test(raw)) {
        if (Math.abs(Number.parseFloat(raw)) < 0.001) generated = 'tracking-normal';
        else generated = `tracking-[${raw}]`;
        break;
      }
      if (/^-?\d*\.?\d+(em|rem)$/i.test(raw)) {
        generated = `tracking-[${raw}]`;
        break;
      }
      throw new Error('Letter spacing must be a pixel/em value or a keyword (tight, normal, wide…)');
    }
    case 'color': {
      if (value.startsWith('token:')) {
        const token = value.slice(6).trim();
        if (!/^[a-z0-9-]+(\/\d{1,3})?$/i.test(token)) throw new Error(`Invalid token reference "${value}"`);
        generated = `${rule.prefix}-${token}`;
      } else {
        const custom = value.replace(/\s+/g, '_');
        generated = `${rule.prefix}-[${custom}]`;
      }
      break;
    }
    case 'borderWidth': {
      const px = parsePx(value);
      if (px == null || px < 0) throw new Error('Border width must be a non-negative pixel value');
      if (px === 1) generated = 'border';
      else if (px === 0 || px === 2 || px === 4 || px === 8) generated = `border-${px}`;
      else generated = `border-[${formatNumber(px)}px]`;
      break;
    }
    case 'radius': {
      const keyword = value.toLowerCase();
      const prefix = rule.prefix || 'rounded';
      if (keyword === 'full') {
        generated = `${prefix}-full`;
        break;
      }
      if (keyword === 'none') {
        generated = `${prefix}-none`;
        break;
      }
      const px = parsePx(value);
      if (px == null) throw new Error('Radius must be a pixel value or "full"');
      if (px === 0) {
        generated = `${prefix}-none`;
        break;
      }
      const token = radiusTokens(config).find(([, tokenPx]) => Math.abs(tokenPx - px) < 0.05);
      generated = token ? `${prefix}-${token[0]}` : `${prefix}-[${formatNumber(px)}px]`;
      break;
    }
    case 'shadow': {
      const keyword = value.toLowerCase();
      if (rule.keywords?.includes(keyword)) {
        generated = keyword === 'none' ? `${rule.prefix}-none` : `${rule.prefix}-${keyword}`;
        break;
      }
      const rawShadow = /^\[.*\]$/.test(value) ? value.slice(1, -1) : value;
      const shadowWithoutFunctions = rawShadow.replace(/[a-z-]+\([^)]*\)/gi, ' ');
      const shadowNumbers = shadowWithoutFunctions.match(/-?\d*\.?\d+(?:px|rem|em)?/gi) ?? [];
      if (!rawShadow.trim() || /[;{}]/.test(rawShadow) || (shadowNumbers.length < 2 && !/(var|calc)\(/i.test(rawShadow))) {
        throw new Error('Shadow must be one of: none, sm, md, lg, xl, 2xl (or 2xs/xs) — or a CSS shadow value with at least two lengths');
      }
      generated = `${rule.prefix}-[${rawShadow.trim().replace(/\s+/g, '_')}]`;
      break;
    }
    case 'image': {
      const keyword = value.toLowerCase();
      if (keyword === 'none') {
        generated = `${rule.prefix}-none`;
        break;
      }
      if (!/(gradient|url|image-set|element)\(/i.test(value)) {
        throw new Error('Background image must be a CSS gradient/url(...) value or "none"');
      }
      const raw = value.replace(/^\[|\]$/g, '').trim().replace(/\s+/g, '_');
      generated = `${rule.prefix}-[image:${raw}]`;
      break;
    }
    case 'blur': {
      const keyword = value.toLowerCase();
      if (rule.keywords?.includes(keyword)) {
        generated = `${rule.prefix}-${keyword}`;
        break;
      }
      const raw = value.replace(/^\[|\]$/g, '').trim();
      if (/^\d*\.?\d+(px|rem|em)$/i.test(raw)) {
        generated = `${rule.prefix}-[${raw}]`;
        break;
      }
      const px = parsePx(raw);
      if (px == null || px < 0) throw new Error('Blur must be a preset (none, xs, sm, md, lg, xl, 2xl, 3xl) or a non-negative length');
      generated = `${rule.prefix}-[${formatNumber(px)}px]`;
      break;
    }
    case 'offset': {
      const keyword = value.toLowerCase();
      if (keyword === 'auto' || keyword === 'full') {
        generated = `${rule.prefix}-${keyword}`;
        break;
      }
      if (/^-?\d+(\.\d+)?%$/.test(value)) {
        generated = `${rule.prefix}-[${value}]`;
        break;
      }
      generated = spacingUtility(rule.prefix, value, `-${rule.prefix}`, config);
      break;
    }
    case 'zIndex': {
      const keyword = value.toLowerCase();
      if (keyword === 'auto') {
        generated = 'z-auto';
        break;
      }
      if (!/^-?\d+$/.test(value)) throw new Error('Z index must be an integer or "auto"');
      const n = Number(value);
      generated = n >= 0 && n <= 50 && n % 10 === 0 ? `z-${n}` : `z-[${n}]`;
      break;
    }
    case 'opacity': {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('Opacity must be between 0 and 100');
      if (n % 5 === 0) generated = `opacity-${n}`;
      else generated = `opacity-[${formatNumber(n / 100)}]`;
      break;
    }
    case 'keyword': {
      const keyword = value.toLowerCase();
      if (!rule.keywords?.includes(keyword)) throw new Error(`Expected one of: ${rule.keywords?.join(', ')}`);
      generated = rule.prefix ? `${rule.prefix}-${keyword}` : keyword;
      break;
    }
    default:
      throw new Error(`Unsupported property "${property}"`);
  }
  return { base: generated, variantless: generated };
}

export function utilityForEdit(edit: EditSpec, config: ClassConfig): string {
  const variant = normalizeVariant(edit.variant);
  const rule = RULE_BY_PROPERTY.get(edit.property);
  if (!rule) throw new Error(`Unknown property "${edit.property}"`);
  if (!edit.value.trim()) return '';
  const { base } = generateUtility(edit.property, edit.value, config);
  return variant ? `${variant}:${base}` : base;
}

export interface ApplyResult {
  classes: string[];
  added: string[];
  removed: string[];
  errors: string[];
}

function oppositeAxisReplacement(rule: UtilityRule, token: ClassToken): string | null {
  // Editing one axis must not silently reset the other axis that was set by an all-sides utility.
  // `md:p-5` + edit padding-x → `md:py-5` + the new md:px-* utility.
  if (token.variants.join(':') !== '') {
    // handled by caller, which knows the target variant; this helper only builds the base utility
  }
  const base = token.base;
  const neg = token.negative ? '-' : '';
  const withAxis = (axis: 'x' | 'y'): string | null => {
    if (rule.property === 'paddingX' && /^p-(?!x-|y-)/.test(base)) return `py-${base.slice(2)}`;
    if (rule.property === 'paddingY' && /^p-(?!x-|y-)/.test(base)) return `px-${base.slice(2)}`;
    if (rule.property === 'marginX' && /^m-(?!x-|y-)/.test(base)) return `${neg}my-${base.slice(2)}`;
    if (rule.property === 'marginY' && /^m-(?!x-|y-)/.test(base)) return `${neg}mx-${base.slice(2)}`;
    if (rule.property === 'gapX' && /^gap-/.test(base)) return `gap-y-${base.slice(4)}`;
    if (rule.property === 'gapY' && /^gap-/.test(base)) return `gap-x-${base.slice(4)}`;
    void axis;
    return null;
  };
  return withAxis((rule.property === 'paddingX' || rule.property === 'marginX' || rule.property === 'gapX') ? 'x' : 'y');
}

/** Remove utilities conflicting with `rule` at exactly the given variant context. */
export function removeConflictingClasses(rule: UtilityRule, variant: string | undefined, classes: string[]): { kept: string[]; removed: string[] } {
  const targetVariantKey = normalizeVariant(variant);
  const kept: string[] = [];
  const removed: string[] = [];
  for (const raw of classes) {
    const token = splitClassToken(raw);
    if (token.variants.join(':') === targetVariantKey && shouldRemove(rule, token.base)) {
      removed.push(raw);
      const preserved = oppositeAxisReplacement(rule, token);
      if (preserved) kept.push(token.variants.length > 0 ? `${token.variants.join(':')}:${preserved}` : preserved);
    } else {
      kept.push(raw);
    }
  }
  return { kept, removed };
}

/**
 * Apply semantic edits to a class list. This is the single class-level compiler used for
 * both preview and source literals. Conflict removal is explicit and variant-scoped.
 */
export function applyEditsToClasses(input: string[], edits: EditSpec[], config: ClassConfig): ApplyResult {
  let classes = [...input];
  const added: string[] = [];
  const removed: string[] = [];
  const errors: string[] = [];

  for (const edit of edits) {
    const rule = RULE_BY_PROPERTY.get(edit.property);
    if (!rule) {
      errors.push(`Unknown property "${edit.property}"`);
      continue;
    }
    const conflict = removeConflictingClasses(rule, edit.variant, classes);
    removed.push(...conflict.removed);
    classes = conflict.kept;
    if (edit.value.trim()) {
      try {
        const utility = utilityForEdit(edit, config);
        if (utility) {
          classes.push(utility);
          added.push(utility);
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  // Preserve unknown custom classes while letting tailwind-merge settle ordering for known utilities.
  const merged = twMerge(classes.join(' '));
  return { classes: splitClasses(merged), added, removed, errors };
}

export function mergedClassString(input: string[], edits: EditSpec[], config: ClassConfig): string {
  const result = applyEditsToClasses(input, edits, config);
  return result.classes.join(' ');
}
